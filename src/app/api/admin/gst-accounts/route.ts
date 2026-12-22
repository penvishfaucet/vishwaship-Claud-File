import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/audit";
import type { Permission } from "@/server/auth/rbac";
import { apiStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { newId } from "@/server/util/ids";
import { FinError, TOPICS, recordApproval, setLive, type Topic } from "@/server/fin/approvals";
import { SERVICE_KEYS } from "@/server/fin/tax";
import { istYmd, isPeriod, periodOf } from "@/lib/fin";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Admin → GST Accounts. Every write needs its own permission and is audited; file uploads come as multipart with the same `op`. */
const id = z.string().trim().min(3).max(120), day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"), text = (n = 300) => z.string().trim().max(n).default(""), must = (n = 300) => z.string().trim().min(3, "Please write a short note").max(n);
const rupees = z.coerce.number().min(0).max(1e9).transform((n) => Math.round(n * 100)), period = z.string().refine(isPeriod, "Choose a month");
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("draft_create"), orgId: id, from: day, to: day, note: text() }),
  z.object({ op: z.literal("draft_move"), id, step: z.enum(["approve", "reject", "issue"]) }),
  z.object({ op: z.literal("external_add"), orgId: id, kind: z.enum(["invoice", "credit_note", "debit_note"]), number: z.string().trim().min(1).max(60), docDate: day, from: text(10), to: text(10), taxable: rupees, cgst: rupees, sgst: rupees, igst: rupees, gstin: text(15), name: text(160), pos: text(60), sac: text(12), reason: text(), originalNumber: text(60) }),
  z.object({ op: z.literal("external_publish"), id }),
  z.object({ op: z.literal("irn"), id, irn: z.string().trim(), ackNo: z.string().trim(), ackAt: day, qr: z.string().trim().min(20, "Paste the signed QR text from the portal").max(5000) }),
  z.object({ op: z.literal("email"), id }),
  z.object({ op: z.literal("config_add"), service: z.enum(SERVICE_KEYS as [string, ...string[]]), name: must(80), sac: z.string().trim().regex(/^99\d{4}$/, "A SAC has 6 digits and starts with 99"), ratePct: z.coerce.number().min(0).max(40), priceBasis: z.enum(["exclusive", "inclusive"]), taxability: z.enum(["taxable", "nil", "exempt", "non_gst"]), mechanism: z.enum(["forward", "reverse"]), effectiveFrom: day, notificationRef: must(200), note: text() }),
  z.object({ op: z.literal("config_decide"), id, decision: z.enum(["approved", "rejected"]), caName: must(100) }),
  z.object({ op: z.literal("approval"), topic: z.enum(Object.keys(TOPICS) as [Topic, ...Topic[]]), decision: z.enum(["approved", "rejected"]), choice: text(40), caName: must(100), caMembership: text(20), reference: must(200), note: text(1000) }),
  z.object({ op: z.literal("live"), on: z.enum(["yes", "no"]) }),
  z.object({ op: z.literal("twob"), period }),
  z.object({ op: z.literal("twob_match"), period }),
  z.object({ op: z.literal("bank"), account: must(60) }),
  z.object({ op: z.literal("bank_match") }),
  z.object({ op: z.literal("bank_resolve"), id, action: z.enum(["accept", "settlement", "ignore", "reopen"]), gross: rupees.default(0), note: text() }),
  z.object({ op: z.literal("filing"), type: z.enum(["GSTR-1", "GSTR-3B"]), period, step: z.enum(["verified", "ca_approved", "exported", "filed", "reconciled", "reopen"]), arn: text(20), filedOn: text(10), note: text() }),
  z.object({ op: z.literal("checks"), period }),
  z.object({ op: z.literal("period_move"), period, step: z.enum(["review", "approve", "lock"]), note: text() }),
  z.object({ op: z.literal("vouchers"), period }),
  z.object({ op: z.literal("ledger_sync") }),
  z.object({ op: z.literal("fee_rule"), scope: z.enum(["org", "plan"]), scopeId: id, pct: z.coerce.number().min(0).max(10), from: day, note: must() }),
  z.object({ op: z.literal("fee_return"), order: id, returned: rupees, reason: must() }),
  z.object({ op: z.literal("reg_verify"), id, status: z.enum(["verified", "invalid"]), businessStatus: must(40), note: must() }),
  z.object({ op: z.literal("export"), from: day, to: day, format: z.enum(["zip", "pdf", "register"]), kind: text(12), ids: z.array(id).max(500).optional() }),
]);
type B = z.infer<typeof Body>;
const PERM: Record<B["op"], Permission> = {
  draft_create: "finance.adjust", draft_move: "finance.adjust", external_add: "finance.adjust", external_publish: "finance.adjust", irn: "finance.adjust", email: "finance.adjust", config_add: "finance.adjust", vouchers: "finance.adjust", fee_rule: "finance.adjust", fee_return: "finance.adjust", reg_verify: "finance.adjust",
  config_decide: "gst.approve", approval: "gst.approve", live: "gst.close", twob: "gst.review", twob_match: "gst.review", bank: "finance.adjust", bank_match: "gst.review", bank_resolve: "finance.adjust", filing: "gst.review", checks: "gst.review", period_move: "gst.review", ledger_sync: "gst.review", export: "reports.export",
};
/** A step inside an operation that needs more than the operation itself. */
const stepPerm = (b: B): Permission | null => (b.op === "filing" && b.step === "ca_approved") || (b.op === "period_move" && b.step === "approve") ? "gst.approve" : b.op === "period_move" && b.step === "lock" ? "gst.close" : null;

export async function POST(req: Request) {
  let raw: Record<string, unknown>, file: Buffer | null = null, fileName = "";
  if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    if (!(await apiStaff("finance.read"))) return apiError(403, "forbidden", "Not allowed");
    const fd = await req.formData(), f = fd.get("file");
    raw = Object.fromEntries([...fd.entries()].filter(([, v]) => typeof v === "string"));
    if (f instanceof File && f.size) { if (f.size > 15 * 1024 * 1024) return apiError(422, "validation_error", "File is larger than 15 MB"); file = Buffer.from(await f.arrayBuffer()); fileName = f.name; }
  } else raw = await req.json().catch(() => ({}));
  const p = Body.safeParse(raw);
  if (!p.success) return apiError(422, "validation_error", p.error.issues[0]?.message ?? "Check the form");
  const b = p.data, s = await apiStaff(PERM[b.op]), more = stepPerm(b);
  if (!s || (more && !(await apiStaff(more)))) return apiError(403, "forbidden", "Your role cannot do this");
  try {
    return NextResponse.json({ ok: true, message: await run(b, s, file, fileName) });
  } catch (e) {
    if (e instanceof FinError) return apiError(409, "conflict", e.message);
    throw e;
  }
}

async function run(b: B, s: { userId: string; role: string }, file: Buffer | null, fileName: string): Promise<string> {
  const need = () => { if (!file) throw new FinError("Choose a file"); return file; }, u = s.userId, db = await getDb();
  switch (b.op) {
    case "draft_create": await (await import("@/server/fin/invoices")).createDraft(u, b.orgId, new Date(`${b.from}T00:00:00+05:30`), new Date(`${b.to}T23:59:59.999+05:30`), b.note); return "Draft made. Check it, approve it, then issue it.";
    case "draft_move": return (await import("@/server/fin/invoices")).moveDraft(u, b.id, b.step);
    case "external_add": { const r = await (await import("@/server/fin/invoices")).addExternal(u, { ...b, taxablePaise: b.taxable, cgstPaise: b.cgst, sgstPaise: b.sgst, igstPaise: b.igst }, need()); return `${r.number} added to the sales register. Press Publish to show it to the customer.`; }
    case "external_publish": return `${await (await import("@/server/fin/invoices")).publishExternal(u, b.id)} is now visible to the customer`;
    case "irn": return `IRN saved on ${await (await import("@/server/fin/invoices")).recordIrn(u, b.id, b)}`;
    case "email": { const r = await (await import("@/server/gst/monthly")).sendInvoiceEmail(b.id, String(Date.now())); if (r.status !== "sent") throw new FinError(r.error ?? `Email ${r.status}`); await audit({ actorUserId: u, actorKind: "staff", action: "gst.document_email", targetType: "billing_document", targetId: b.id }); return "Email sent"; }
    case "config_add": {
      if (b.effectiveFrom < `${periodOf(new Date())}-01`) throw new FinError("Start this month or later. Earlier supplies keep the rule they were billed with.");
      const T = schema.gstServiceConfigs, r = await db.insert(T).values({ id: newId("gsv"), service: b.service, name: b.name, category: b.service, sac: b.sac, rateBps: Math.round(b.ratePct * 100), priceBasis: b.priceBasis, taxability: b.taxability, mechanism: b.mechanism, posRule: ["shipping", "same_day"].includes(b.service) ? "transport_goods" : "recipient", effectiveFrom: b.effectiveFrom, notificationRef: b.notificationRef, note: b.note || null, createdBy: u }).onConflictDoNothing().returning({ id: T.id });
      if (!r.length) throw new FinError("This service already has a rule from that date");
      await audit({ actorUserId: u, actorKind: "staff", action: "gst.config_add", targetType: "gst_service_config", targetId: r[0].id, details: { ...b } });
      return "Rule saved. It is used only after the CA approves it.";
    }
    case "config_decide": {
      const T = schema.gstServiceConfigs, [r] = await db.update(T).set({ caStatus: b.decision, caBy: b.caName, caAt: new Date() }).where(eq(T.id, b.id)).returning();
      if (!r) throw new FinError("Rule not found");
      await audit({ actorUserId: u, actorKind: "staff", action: "gst.config_decide", targetType: "gst_service_config", targetId: b.id, details: { decision: b.decision, caName: b.caName } });
      return `${r.name}: ${b.decision}`;
    }
    case "approval": {
      let evidenceKey: string | undefined;
      if (file) { const { newKey, putPrivate, sniffUpload } = await import("@/server/storage"), k = sniffUpload(file); if (!k) throw new FinError("Attach a PDF, PNG or JPG"); evidenceKey = newKey("ca-approvals", k.ext); await putPrivate(evidenceKey, file); }
      await recordApproval(s, { ...b, evidenceKey }); return `${TOPICS[b.topic].title}: ${b.decision}`;
    }
    case "live": await setLive(u, b.on === "yes"); return b.on === "yes" ? "Automatic GST billing is on" : "Automatic GST billing is off";
    case "twob": { const r = await (await import("@/server/fin/imports")).importTwoB(need(), fileName, b.period, u); return `${r.documents} documents: ${r.matched} matched, ${r.exceptions} to check, ${r.missingIn2b} of our bills not in GSTR-2B`; }
    case "twob_match": { const r = await (await import("@/server/fin/imports")).matchTwoB(b.period); return `${r.matched} matched, ${r.exceptions} to check, ${r.missingIn2b} of our bills not in GSTR-2B`; }
    case "bank": { const r = await (await import("@/server/fin/imports")).importBank(need(), fileName, b.account, u); return `${r.rows} rows read, ${r.added} new. ${r.matched} matched, ${r.check} to check.`; }
    case "bank_match": { const r = await (await import("@/server/fin/imports")).matchBank(); return `${r.matched} matched, ${r.check} to check`; }
    case "bank_resolve": await (await import("@/server/fin/imports")).resolveBank(u, b.id, { action: b.action, grossPaise: b.gross, note: b.note }); return "Saved";
    case "filing": await (await import("@/server/fin/returns")).moveFiling(s, b.type, b.period, b.step, { arn: b.arn, filedOn: b.filedOn, note: b.note, evidence: file ?? undefined }); return `${b.type} ${b.period}: ${b.step.replace("_", " ")}`;
    case "checks": { const c = await (await import("@/server/fin/periods")).runChecks(b.period, u); return `${c.filter((x) => x.ok).length} of ${c.length} checks are fine`; }
    case "period_move": await (await import("@/server/fin/periods")).movePeriod(u, b.period, b.step, b.note); return b.step === "lock" ? "Month closed" : b.step === "approve" ? "CA approval saved" : "Marked reviewed";
    case "vouchers": { const r = await (await import("@/server/fin/returns")).advanceVouchers(b.period); await audit({ actorUserId: u, actorKind: "staff", action: "gst.vouchers", details: { period: b.period, ...r } }); return `${r.receipts} receipt voucher(s), ${r.adjustments} adjustment(s)`; }
    case "ledger_sync": { const r = await (await import("@/server/fin/ledger")).syncLedger(); return `${r.posted} new entries`; }
    case "fee_rule": await (await import("@/server/fin/store-fees")).setFeeRule(u, { ...b, feeBps: Math.round(b.pct * 100) }); return `Store fee ${b.pct}% from ${b.from}`;
    case "fee_return": { const r = await (await import("@/server/fin/store-fees")).returnStoreFee(u, b.order, b.returned, b.reason); return `Credit note ${r.number}: ₹${(r.backPaise / 100).toFixed(2)} returned to the wallet`; }
    case "reg_verify": await (await import("@/server/fin/registrations")).verifyRegistration(u, b.id, b.status, b.businessStatus, b.note); return `GSTIN marked ${b.status}`;
    case "export": {
      if (b.from > b.to || +new Date(b.to) - +new Date(b.from) > 400 * 86400_000) throw new FinError("Choose a period of up to one financial year");
      await (await import("@/server/fin/exports")).requestExport({ userId: u, kind: "staff" }, null, { from: b.from, to: b.to, format: b.format, kind: b.kind || undefined, ids: b.ids }); return "Being prepared. It appears under Downloads in a minute or two.";
    }
  }
}

/** GET ?draft=<id> (PDF preview) · ?export=<id> (prepared file) · ?evidence=<key owner id> */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams, s = await apiStaff("finance.read");
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const send = (data: Uint8Array, type: string, name: string, how = "attachment") => new Response(new Uint8Array(data), { headers: { "content-type": type, "content-disposition": `${how}; filename="${name}"`, "cache-control": "no-store" } });
  try {
    if (q.get("draft")) return send(await (await import("@/server/fin/invoices")).draftPdf(q.get("draft")!), "application/pdf", "draft.pdf", "inline");
    if (q.get("export")) {
      if (!(await apiStaff("reports.export"))) return apiError(403, "forbidden", "Not allowed");
      const f = await (await import("@/server/fin/exports")).exportFile(q.get("export")!, null);
      if (!f) return apiError(404, "not_found", "File not found");
      await audit({ actorUserId: s.userId, actorKind: "staff", action: "gst.export", details: { file: f.name, on: istYmd(new Date()) } });
      return send(f.data, "application/octet-stream", f.name);
    }
    if (q.get("evidence")) {
      const db = await getDb(), key = q.get("evidence")!;
      const [a] = await db.select({ k: schema.caApprovals.evidenceKey }).from(schema.caApprovals).where(eq(schema.caApprovals.id, key));
      const [f] = a ? [a] : await db.select({ k: schema.gstFilings.evidenceKey }).from(schema.gstFilings).where(eq(schema.gstFilings.id, key));
      if (!f?.k) return apiError(404, "not_found", "File not found");
      const data = await (await import("@/server/storage")).getPrivate(f.k), ext = f.k.split(".").pop()!;
      return send(data, ext === "pdf" ? "application/pdf" : `image/${ext === "jpg" ? "jpeg" : ext}`, `evidence.${ext}`, "inline");
    }
  } catch (e) { if (e instanceof FinError) return apiError(409, "conflict", e.message); throw e; }
  return apiError(422, "validation_error", "Unknown download");
}
