import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/audit";
import type { Permission } from "@/server/auth/rbac";
import { apiStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { BASES, FREQUENCIES, fcPeriod, reportFile, type Basis } from "@/lib/finance-center";
import { ExpenseError, addExpense, deleteExpense } from "@/server/finance/expenses";
import { XLSX_TYPE } from "@/server/xlsx";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Admin → Finance & Accounts: downloads (GET) and every change (POST). Courier costs are inside, so that permission is always needed. */
const send = (body: Uint8Array | string, type: string, name: string, inline = false) => new NextResponse(body as BodyInit, { headers: { "content-type": type, "content-disposition": `${inline ? "inline" : "attachment"}; filename="${name}"`, "cache-control": "private, no-store", "x-content-type-options": "nosniff" } });

export async function GET(req: Request) {
  const s = await apiStaff("shipments.cost.read"), q = new URL(req.url).searchParams, what = q.get("what") ?? "";
  if (!s) return apiError(403, "forbidden", "Your role cannot see this");
  if (what === "file") {
    const [e] = await (await getDb()).select({ k: schema.businessExpenses.fileKey }).from(schema.businessExpenses).where(eq(schema.businessExpenses.id, q.get("id") ?? ""));
    if (!e?.k) return apiError(404, "not_found", "No file");
    const { getPrivate, sniffUpload } = await import("@/server/storage"), buf = await getPrivate(e.k), kind = sniffUpload(buf);
    return send(new Uint8Array(buf), kind?.mime ?? "application/octet-stream", `expense-bill.${kind?.ext ?? "bin"}`, !!kind);
  }
  if (what === "wallets_live") { const live = await import("@/server/finance/wallet-live"), { failed } = await live.refreshLive({ maxAgeMs: 50_000 }); return NextResponse.json({ failed, stamp: await live.liveStamp() }, { headers: { "cache-control": "no-store" } }); }
  if (what === "template") { const { toCsv } = await import("@/lib/csv"), { EXPENSE_COLUMNS } = await import("@/server/finance/center/recurring"); return send(toCsv(EXPENSE_COLUMNS, []), "text/csv; charset=utf-8", "Vishwaship_Expenses.csv"); }
  if (!(await apiStaff("reports.export"))) return apiError(403, "forbidden", "Your role cannot download reports");
  const p = fcPeriod(q.get("preset") ?? undefined, new Date(), { from: q.get("from") ?? undefined, to: q.get("to") ?? undefined }), basis = (q.get("basis") && q.get("basis")! in BASES ? q.get("basis") : "booking") as Basis;
  const { snapshot } = await import("@/server/finance/center/engine"), { findings } = await import("@/server/finance/center/reconcile"), snap = await snapshot(p, basis, { trend: what.startsWith("pdf") });
  let out: Response | null = null;
  if (what === "xlsx" || what === "pdf" || what === "pdf_detailed") {
    const { balances } = await import("@/server/finance/center/balances"), [b, f] = await Promise.all([balances(p.to, p.from), findings(snap)]);
    if (what === "xlsx") out = send(new Uint8Array(await (await import("@/server/finance/center/excel")).workbook(snap, b, f)), XLSX_TYPE, reportFile(p, "xlsx"));
    else out = send(await (await import("@/server/finance/center/pdf")).reportPdf(snap, b, f, what === "pdf_detailed"), "application/pdf", reportFile(p, "pdf", what === "pdf" ? "Executive_Summary" : "Detailed_Report"));
  } else if (what === "csv") {
    const kind = q.get("kind") ?? "", csv = await (await import("@/server/finance/center/excel")).csvReport(kind, snap, () => findings(snap));
    if (csv != null) out = send(csv, "text/csv; charset=utf-8", reportFile(p, "csv", kind));
  }
  if (!out) return apiError(404, "not_found", "Report not found");
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "finance.export", targetType: "report", targetId: what, details: { from: p.from, to: p.to, basis, kind: q.get("kind") } });
  return out;
}

const id = z.string().trim().min(3).max(160), day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Choose a date"), text = (n: number) => z.string().trim().max(n).default(""), rupees = z.coerce.number().min(0).max(1e8);
const yes = z.union([z.boolean(), z.string()]).optional().transform((v) => v === true || v === "on" || v === "true" || v === "yes");
const blank = z.union([z.string(), z.number(), z.null()]).optional().transform((v, c) => { const t = String(v ?? "").trim(); if (!t) return null; const x = Number(t); if (!Number.isFinite(x) || x < 0 || x > 1e8) { c.addIssue({ code: "custom", message: "Enter an amount, or leave it blank" }); return z.NEVER; } return Math.round(x * 100); });
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("expense_add"), category: text(60), other: text(60), title: text(100), vendor: text(100), date: day, amount: rupees, gst: rupees.default(0), gstCredit: yes, billingPeriod: text(60), paymentMethod: text(40), paymentStatus: z.enum(["paid", "unpaid"]).default("paid"), invoiceNumber: text(60), note: text(200) }),
  z.object({ op: z.literal("expense_delete"), id }), z.object({ op: z.literal("expense_paid"), id, method: text(40) }), z.object({ op: z.literal("expense_import") }),
  z.object({ op: z.literal("schedule_add"), category: text(60), other: text(60), title: text(100), vendor: text(100), amount: rupees, gst: rupees.default(0), gstCredit: yes, frequency: z.enum(Object.keys(FREQUENCIES) as [string, ...string[]]), spread: yes, startsOn: day, endsOn: z.union([day, z.literal("")]).default(""), paymentMethod: text(40), note: text(200) }),
  z.object({ op: z.literal("schedule_stop"), id }),
  z.object({ op: z.literal("wallet_terms"), id, hold: blank, deposit: blank, credit: blank }),
  z.object({ op: z.literal("wallet_balance"), id, balance: z.string().trim().or(z.number()).transform((v, c) => { const x = v === "" ? NaN : Number(v); if (!Number.isFinite(x) || Math.abs(x) > 1e8) { c.addIssue({ code: "custom", message: "Enter the balance the partner panel shows" }); return z.NEVER; } return Math.round(x * 100); }) }),
  z.object({ op: z.literal("finding"), key: id, status: z.enum(["disputed", "resolved", "reopen"]), note: text(300), paise: z.coerce.number().int() }),
  z.object({ op: z.literal("alerts"), loss: rupees, margin: z.coerce.number().min(-100).max(100), rto: z.coerce.number().min(1).max(100), expense: z.coerce.number().min(1).max(1000), codDays: z.coerce.number().int().min(1).max(90), dueDays: z.coerce.number().int().min(0).max(60) }).catchall(z.unknown()),
  z.object({ op: z.literal("sync") }),
]);
type B = z.infer<typeof Body>;
const WRITE: Permission = "finance.adjust";
const WHY: Record<string, string> = { category: "Choose a category. Meta ads and the WhatsApp bill come by themselves.", date: "Check the date", amount: "Enter an amount above zero", gst: "The GST must be less than the amount paid", closed: "This month is closed. Enter it in the open month.", recurring: "This row comes from a recurring bill. Stop the recurring bill instead." };

export async function POST(req: Request) {
  const s = await apiStaff(WRITE);
  if (!s || !(await apiStaff("shipments.cost.read"))) return apiError(403, "forbidden", "Your role cannot do this");
  let raw: Record<string, unknown>, file: Buffer | null = null, name = "";
  if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
    const fd = await req.formData(), f = fd.get("file");
    raw = Object.fromEntries([...fd.entries()].filter(([, v]) => typeof v === "string"));
    if (f instanceof File && f.size) { if (f.size > 10 * 1024 * 1024) return apiError(422, "validation_error", "File is larger than 10 MB"); file = Buffer.from(await f.arrayBuffer()); name = f.name; }
  } else raw = await req.json().catch(() => ({}));
  const p = Body.safeParse(raw);
  if (!p.success) return apiError(422, "validation_error", p.error.issues[0]?.message ?? "Check the form");
  try { return NextResponse.json({ ok: true, message: await run(p.data, s.userId, file, name) }); } catch (e) {
    if (e instanceof ExpenseError) return apiError(409, "conflict", WHY[e.message] ?? e.message);
    throw e;
  }
}

async function run(b: B, u: string, file: Buffer | null, name: string): Promise<string> {
  const R = () => import("@/server/finance/center/recurring"), cat = (x: { category: string; other: string }) => x.other || x.category;
  switch (b.op) {
    case "expense_add": {
      let fileKey: string | undefined;
      if (file) { const { newKey, putPrivate, sniffUpload } = await import("@/server/storage"), k = sniffUpload(file); if (!k) throw new ExpenseError("Attach a PDF, PNG or JPG"); fileKey = newKey("expenses", k.ext); await putPrivate(fileKey, file); }
      await addExpense(u, { ...b, category: cat(b), amountRupees: b.amount, gstRupees: b.gst, fileKey }); return "Expense added";
    }
    case "expense_delete": await deleteExpense(u, b.id); return "Expense removed";
    case "expense_paid": await (await R()).markPaid(u, b.id, b.method); return "Marked paid";
    case "expense_import": if (!file) throw new ExpenseError("Choose a file"); return (await R()).importExpenses(u, name, file);
    case "schedule_add": { if (b.gst >= b.amount) throw new ExpenseError("gst"); const gstPaise = Math.round(b.gst * 100), r = await (await R()).addSchedule(u, { ...b, category: cat(b), amountPaise: Math.round(b.amount * 100) - gstPaise, gstPaise }); return `Recurring expense saved, ${r.added} entr${r.added === 1 ? "y" : "ies"} made so far`; }
    case "schedule_stop": await (await R()).stopSchedule(u, b.id); return "Stopped from today";
    case "wallet_terms": {
      const T = schema.partnerWallets, [r] = await (await getDb()).update(T).set({ holdPaise: b.hold, depositPaise: b.deposit, creditLimitPaise: b.credit, termsAt: new Date() }).where(eq(T.id, b.id)).returning({ label: T.label });
      if (!r) throw new ExpenseError("Courier account not found");
      await audit({ actorUserId: u, actorKind: "staff", action: "partner_wallet.terms", targetType: "partner_wallet", targetId: b.id, details: { hold: b.hold, deposit: b.deposit, credit: b.credit } }); return `${r.label}: saved`;
    }
    case "wallet_balance": { const P = await import("@/server/finance/partner-wallets"), w = await P.getWallet(b.id).catch(() => { throw new ExpenseError("Courier account not found"); }); await P.recordReading(b.id, b.balance, "manual", u); return `${w.label}: balance saved`; }
    case "finding": await (await import("@/server/finance/center/reconcile")).decideFinding(u, b); return b.status === "reopen" ? "Opened again" : `Marked ${b.status}`;
    case "alerts": { const A = await import("@/server/finance/center/alerts"); await A.saveAlertConfig(u, { off: Object.keys(A.ALERTS).filter((k) => { const v = (b as Record<string, unknown>)[`on_${k}`]; return !(v === true || v === "on"); }), lossPaise: Math.round(b.loss * 100), marginPct: b.margin, rtoPct: b.rto, expensePct: b.expense, codDays: b.codDays, dueDays: b.dueDays }); return "Alert settings saved"; }
    case "sync": { const r = await (await import("@/server/finance/center/sync")).syncAll(u); return r.parts.map((x) => `${x.name}: ${x.ok ? x.text : `failed (${x.text})`}`).join(" · "); }
  }
}
