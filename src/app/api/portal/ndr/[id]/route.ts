import { NextResponse } from "next/server";
import { z } from "zod";
import { apiCustomer } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { requestNdrAction } from "@/server/ndr/service";

const Mobile = z.string().trim().regex(/^(\+?91[\s-]?|0)?[6-9]\d{4}[\s-]?\d{5}$/, "Enter a 10-digit mobile number").transform((v) => v.replace(/\D/g, "").slice(-10)).optional().or(z.literal("").transform(() => undefined));
const day = (plus: number) => new Date(Date.now() + 5.5 * 3600_000 + plus * 86_400_000).toISOString().slice(0, 10);
const When = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => d >= day(1) && d <= day(7), "Choose a date in the next 7 days").optional().or(z.literal("").transform(() => undefined));
const Note = z.string().trim().max(200).transform((v) => v || undefined).optional();
const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("reattempt"), mobile: Mobile, date: When, comments: Note }),
  z.object({ action: z.literal("rto") }),
  z.object({ action: z.literal("update_address"), line1: z.string().trim().min(5).max(200), mobile: Mobile, date: When, comments: Note }),
]);

/** NDR action: courier NDR API where available, else queued for the Vishwaship team to pass on (never a dead end). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const { id } = await params;
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const { action: _a, ...given } = p.data;
  const payload = Object.fromEntries(Object.entries(given).filter(([, v]) => v != null)) as { line1?: string; mobile?: string; date?: string; comments?: string };
  const r = await requestNdrAction({ caseId: id, orgId: s.orgId, kind: p.data.action, payload, source: "client", actorUserId: s.userId });
  if (!r.ok) return apiError(r.message.includes("not found") ? 404 : 409, r.message.includes("not found") ? "not_found" : "conflict", r.message);
  return NextResponse.json({ ok: true, status: r.status, message: r.message });
}
