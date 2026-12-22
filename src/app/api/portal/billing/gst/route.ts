import { NextResponse } from "next/server";
import { z } from "zod";
import { and, eq, gte, lte, sql } from "drizzle-orm";
import { apiCustomer } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError, parseJson } from "@/server/http";
import { presetRange, istFrom, istTo, type PresetKey } from "@/lib/gst";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { audit } from "@/server/audit";
import { FinError } from "@/server/fin/approvals";
import { build, exportFile, requestExport, type ExportParams } from "@/server/fin/exports";
import { makeDefault, saveRegistration } from "@/server/fin/registrations";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const FORMAT: Record<string, ExportParams["format"]> = { zip: "package", package: "package", xlsx: "xlsx", pdfs: "zip", pdf: "pdf" };
/** More documents than this are prepared in the background instead of while the customer waits. */
const DIRECT = 40;

/** GET ?preset=…&from=&to=&format=zip|xlsx|pdfs|pdf&kind=&ids= — the customer's own documents only. ?file=<id> = a prepared download. */
export async function GET(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!(await rateLimit(`gst-pack:${s.orgId}:${clientIp(req)}`, 20, 600)).ok) return apiError(429, "rate_limited", "Too many downloads. Please wait a few minutes.");
  const u = new URL(req.url), by = { userId: s.userId, kind: s.impersonatorId ? "staff" as const : "customer" as const };
  const file = u.searchParams.get("file");
  if (file) {
    const f = await exportFile(file, s.orgId);
    return f ? new Response(new Uint8Array(f.data), { headers: { "content-type": "application/octet-stream", "content-disposition": `attachment; filename="${f.name}"`, "cache-control": "no-store" } }) : apiError(404, "not_found", "File not found");
  }
  const r = presetRange((u.searchParams.get("preset") ?? "custom") as PresetKey, new Date(), { from: u.searchParams.get("from") ?? undefined, to: u.searchParams.get("to") ?? undefined });
  const from = istFrom(r.from), to = istTo(r.to);
  if (to.getTime() - from.getTime() > 400 * 86400_000) return apiError(422, "validation_error", "Choose a period of up to one financial year");
  const kind = u.searchParams.get("kind") ?? "", ids = [...u.searchParams.getAll("id"), ...(u.searchParams.get("ids") ?? "").split(",")].filter(Boolean).slice(0, 100);
  const p: ExportParams = { from: r.from, to: r.to, format: FORMAT[u.searchParams.get("format") ?? "zip"] ?? "package", ...(ids.length ? { ids } : {}), ...(["invoice", "credit_note", "debit_note"].includes(kind) ? { kind } : {}) };
  await audit({ actorUserId: s.userId, actorKind: by.kind, orgId: s.orgId, action: "billing.gst_pack", details: { from: r.from, to: r.to, format: p.format, ids: ids.length } });
  try {
    if (p.format !== "xlsx" && !ids.length) {
      const db = await getDb(), D = schema.billingDocuments;
      const [c] = await db.select({ n: sql<number>`count(*)::int` }).from(D).where(and(eq(D.orgId, s.orgId), gte(D.docDate, from), lte(D.docDate, to)));
      if (c.n > DIRECT) { await requestExport(by, s.orgId, p); return new Response(null, { status: 303, headers: { location: "/portal/billing/gst/?tab=reports&prepared=1" } }); }
    }
    const f = await build(s.orgId, p);
    return new Response(new Uint8Array(f.data), { headers: { "content-type": f.mime, "content-disposition": `attachment; filename="${f.name}"`, "cache-control": "no-store" } });
  } catch (e) { if (e instanceof FinError) return apiError(409, "conflict", e.message); throw e; }
}

const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("reg_save"), gstin: z.string().trim().max(15), legalName: z.string().trim().min(2, "Legal name is required").max(160), tradeName: z.string().trim().max(160).default(""), line1: z.string().trim().min(3, "Address is required").max(200), line2: z.string().trim().max(200).default(""), city: z.string().trim().min(2, "City is required").max(60), state: z.string().trim().min(2, "State is required").max(60), pincode: z.string().trim().regex(/^[1-9]\d{5}$/, "PIN code is 6 digits"), billingEmail: z.string().trim().max(160).refine((v) => !v || /^\S+@\S+\.\S+$/.test(v), "Check the email").default(""), contactName: z.string().trim().max(100).default(""), contactPhone: z.string().trim().refine((v) => !v || /^\+?[\d\s-]{10,15}$/.test(v), "Check the phone number").default("") }),
  z.object({ op: z.literal("reg_default"), gstin: z.string().trim().max(15) }),
]);
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const by = { userId: s.userId, kind: s.impersonatorId ? "staff" as const : "customer" as const };
  try {
    if (p.data.op === "reg_save") { await saveRegistration(s.orgId, by, p.data); return NextResponse.json({ ok: true, message: "GST registration saved" }); }
    await makeDefault(s.orgId, by, p.data.gstin);
    return NextResponse.json({ ok: true, message: "New invoices will use this GSTIN. Issued invoices do not change." });
  } catch (e) { if (e instanceof FinError) return apiError(422, "validation_error", e.message); throw e; }
}
