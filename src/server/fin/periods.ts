import "server-only";
import { and, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { formatINR } from "@/lib/money";
import { gstinProblem } from "@/lib/gst";
import { fyOf, isPeriod, periodLabel, periodOf, periodRange } from "@/lib/fin";
import { FinError } from "./approvals";

/** Monthly closing: checks → reviewed → CA approved → locked. A locked month takes no new document; corrections go in the open month. */
export type Check = { key: string; label: string; ok: boolean; blocking: boolean; detail: string; href?: string };
export type Period = typeof schema.finPeriods.$inferSelect;

export async function periodRow(period: string): Promise<Period> {
  const db = await getDb();
  const [r] = await db.select().from(schema.finPeriods).where(eq(schema.finPeriods.period, period));
  return r ?? { period, status: "open", checks: [], checkedAt: null, reviewedBy: null, reviewedAt: null, approvedBy: null, approvedAt: null, lockedBy: null, lockedAt: null, note: null };
}
/** No tax document can be dated in a locked month. */
export async function assertOpen(docDate: Date) {
  const p = periodOf(docDate);
  if ((await periodRow(p)).status === "locked") throw new FinError(`${periodLabel(p)} is closed. Issue a credit / debit note in the current month instead.`);
}

/** Missing or repeated numbers in each series of platform documents (`numbers`: the whole financial year up to a date). */
export async function yearNumbers(to: Date) {
  const db = await getDb(), D = schema.billingDocuments;
  return (await db.select({ n: D.number }).from(D).where(and(eq(D.source, "system"), isNull(D.issuerFranchiseId), gte(D.docDate, new Date(`${fyOf(to)}-04-01T00:00:00+05:30`)), lte(D.docDate, to)))).map((x) => x.n);
}
export function numberGaps(numbers: string[]) {
  const by = new Map<string, number[]>();
  for (const n of numbers) { const m = /^(.*\/)(\d+)$/.exec(n); if (m) { const a = by.get(m[1]) ?? []; a.push(Number(m[2])); by.set(m[1], a); } }
  const missing: string[] = [], repeated: string[] = [];
  for (const [s, ns] of by) {
    const set = new Set(ns);
    if (set.size !== ns.length) repeated.push(s);
    for (let i = 1; i <= Math.max(...ns); i++) if (!set.has(i)) missing.push(`${s}${String(i).padStart(5, "0")}`);
  }
  return { missing, repeated };
}

export async function runChecks(period: string, actor: string | null = null): Promise<Check[]> {
  if (!isPeriod(period)) throw new FinError("Choose a month");
  const cur = await periodRow(period);
  if (cur.status === "locked") return cur.checks as Check[];
  const db = await getDb();
  const { from, to } = periodRange(period), D = schema.billingDocuments;
  const { syncLedger, balances, statement, walletControl } = await import("./ledger");
  const { candidates } = await import("@/server/gst/monthly");
  const { collectInvoiceLines } = await import("@/server/gst/invoicing");
  const { getSetting } = await import("@/server/quotes/service");
  const bps = (await getSetting<number>("gst_bps", 1800)).value;
  await syncLedger();
  const out: Check[] = [];
  const add = (key: string, label: string, ok: boolean, blocking: boolean, detail: string, href?: string) => out.push({ key, label, ok, blocking, detail, href });
  const ended = to.getTime() < Date.now();
  add("ended", "The month is over", ended, true, ended ? "Yes" : "Wait until the month ends");

  let missing = 0, missingPaise = 0;
  const names: string[] = [];
  for (const id of await candidates(from, to)) {
    const { lines } = await collectInvoiceLines(id, from, to, bps);
    if (!lines.length) continue;
    missing++; missingPaise += lines.reduce((t, l) => t + l.taxablePaise + l.gstPaise, 0);
    if (names.length < 5) { const [o] = await db.select({ n: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, id)); names.push(o?.n ?? id); }
  }
  add("invoiced", "Every charge of the month is on a tax invoice", missing === 0, true, missing ? `${missing} customer(s), ${formatINR(missingPaise)} not invoiced: ${names.join(", ")}` : "All charges invoiced", "?tab=invoices");

  const docs = await db.select().from(D).where(and(gte(D.docDate, from), lte(D.docDate, to), isNull(D.issuerFranchiseId)));
  const fy = fyOf(from);
  const all = await db.select({ n: D.number }).from(D).where(and(eq(D.source, "system"), isNull(D.issuerFranchiseId), gte(D.docDate, new Date(`${fy}-04-01T00:00:00+05:30`)), lte(D.docDate, new Date(`${fy + 1}-03-31T23:59:59+05:30`))));
  const g = numberGaps(all.map((x) => x.n));
  add("numbers", "Document numbers are consecutive", !g.missing.length && !g.repeated.length, true, g.missing.length ? `Missing: ${g.missing.slice(0, 5).join(", ")}` : `${docs.length} documents this month, no gaps`);
  const bad = docs.filter((d) => d.taxSnapshotAt && ((d.cgstPaise ?? 0) + (d.sgstPaise ?? 0) + (d.utgstPaise ?? 0) + (d.igstPaise ?? 0) !== d.gstPaise || d.taxablePaise + d.gstPaise !== d.totalPaise));
  add("tax", "GST on every document adds up", !bad.length, true, bad.length ? bad.map((d) => d.number).slice(0, 5).join(", ") : "Taxable + CGST + SGST + IGST = total on every document");
  const st = statement(await balances(to)), wc = await walletControl();
  add("books", "The books balance", st.balanced, true, st.balanced ? "Debits = credits" : "Debits and credits differ: contact support");
  add("wallets", "Customer wallets equal the books", wc.walletsPaise === wc.booksPaise, true, `Wallets ${formatINR(wc.walletsPaise)}, books ${formatINR(wc.booksPaise)}`);

  const R = schema.codReceipts;
  const codBad = await db.select({ id: R.id }).from(R).where(and(inArray(R.status, ["short", "excess", "unknown_awb"]), sql`coalesce(${R.remittedOn}, ${R.createdAt}) <= ${to.toISOString()}`));
  add("cod", "COD received from couriers is matched", !codBad.length, false, codBad.length ? `${codBad.length} AWB(s) short, extra or unknown` : "No open difference", "?tab=cod");
  const B = schema.bankLines;
  const bank = await db.select({ s: B.status, n: sql<number>`count(*)::int` }).from(B).where(and(gte(B.txnDate, from), lte(B.txnDate, to))).groupBy(B.status);
  const open = bank.filter((b) => ["unmatched", "suggested"].includes(b.s)).reduce((t, b) => t + b.n, 0), total = bank.reduce((t, b) => t + b.n, 0);
  add("bank", "Bank statement is imported and matched", total > 0 && !open, false, total ? `${open} of ${total} rows not matched` : "No bank statement imported for this month", "?tab=bank");
  const bills = await db.select().from(schema.courierBills).where(eq(schema.courierBills.taxPeriod, period));
  add("purchases", "Courier bills are entered with the supplier's GSTIN", bills.length > 0 && bills.every((b) => b.supplierGstin), false, bills.length ? `${bills.length} bill(s), ${bills.filter((b) => !b.supplierGstin).length} without GSTIN` : "No courier bill entered for this month", "/admin/finance-gst/?tab=purchases");
  const T = schema.gstr2bLines;
  const [tb] = await db.select({ n: sql<number>`count(*)::int`, bad: sql<number>`(count(*) filter (where ${T.status} <> 'matched'))::int` }).from(T).where(eq(T.period, period));
  add("gstr2b", "GSTR-2B is imported and matched", !!tb?.n && !tb.bad, false, tb?.n ? `${tb.bad} of ${tb.n} rows need a look` : "GSTR-2B not imported (download it from the GST portal)", "?tab=gstr2b");
  const billed = [...new Set(docs.map((d) => d.orgId).filter((x): x is string => !!x))];
  const orgs = billed.length ? await db.select().from(schema.orgs).where(inArray(schema.orgs.id, billed)) : [];
  const poor = orgs.filter((o) => gstinProblem(o.gstin) || !(o.address as { state?: string } | null)?.state);
  add("profiles", "Billed customers have a complete GST profile", !poor.length, false, poor.length ? `${poor.length}: ${poor.slice(0, 5).map((o) => o.businessName).join(", ")}` : "GSTIN format and State present for all", "/admin/customers/");
  await db.insert(schema.finPeriods).values({ period, checks: out, checkedAt: new Date() }).onConflictDoUpdate({ target: schema.finPeriods.period, set: { checks: out, checkedAt: new Date() } });
  if (actor) await audit({ actorUserId: actor, actorKind: "staff", action: "gst.close_check", targetType: "fin_period", targetId: period, details: { failed: out.filter((c) => !c.ok).map((c) => c.key) } });
  return out;
}

/** Move a month one step. The blocking checks are run again for every step. */
export async function movePeriod(actor: string, period: string, step: "review" | "approve" | "lock", note?: string) {
  const checks = await runChecks(period);
  const failed = checks.filter((c) => c.blocking && !c.ok);
  if (failed.length) throw new FinError(`Not possible yet: ${failed.map((c) => `${c.label} (${c.detail})`).join("; ")}`);
  const cur = await periodRow(period);
  const need = { review: "open", approve: "reviewed", lock: "approved" }[step], next = { review: "reviewed", approve: "approved", lock: "locked" }[step];
  if (cur.status !== need) throw new FinError(`${periodLabel(period)} is "${cur.status}"; this step needs "${need}"`);
  const db = await getDb(), now = new Date();
  const who = step === "review" ? { reviewedBy: actor, reviewedAt: now } : step === "approve" ? { approvedBy: actor, approvedAt: now } : { lockedBy: actor, lockedAt: now };
  const u = await db.update(schema.finPeriods).set({ status: next, note: note || cur.note, ...who }).where(and(eq(schema.finPeriods.period, period), eq(schema.finPeriods.status, need))).returning({ p: schema.finPeriods.period });
  if (!u.length) throw new FinError("Someone else changed this month just now. Reload the page.");
  await audit({ actorUserId: actor, actorKind: "staff", action: `gst.period_${step}`, targetType: "fin_period", targetId: period, details: { note: note ?? null, warnings: checks.filter((c) => !c.ok).map((c) => c.key) } });
}
