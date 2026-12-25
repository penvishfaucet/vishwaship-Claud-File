import "server-only";
import { and, eq, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { ACCOUNTS, accountName, addMonths, periodOf, periodRange } from "@/lib/fin";
import { companyTax, docTax, type DocLine } from "@/server/gst/posting";
import { serviceOf } from "@/server/gst/sections";

/**
 * Double-entry books derived from what the platform already records (wallet ledger, GST documents, COD receipts and
 * payouts, courier bills and payments, expenses, matched bank lines). Nothing here moves money.
 *
 *  - Each source record has one key; posting it again only posts the DIFFERENCE between what it should be and what is
 *    already posted. So a retried job changes nothing, and a corrected record gets a correcting entry, never an edit.
 *  - Wallet recharge = liability (2100). Using the wallet clears the customer account (1100); the tax invoice then puts
 *    revenue and output GST. Until the invoice, the customer account shows a credit: "used, not invoiced yet".
 *  - COD principal: bank ↔ 2300 "COD payable to customers" only.
 *  - An entry that belongs to a locked month is dated the first day of the next open month and says so.
 */
export type Line = { account: string; party?: string | null; amount: number }; // + debit, − credit
export type Source = { type: string; id: string; date: Date; memo: string; orgId?: string | null; lines: Line[] };
const org = (id: string) => `org:${id}`;

/** Wallet ledger entry → accounts. amountPaise: + into the wallet, − out of it. */
export function walletLines(e: { kind: string; amountPaise: number; idempotencyKey: string }, orgId: string, recharge?: { method: string; payablePaise: number | null; amountPaise: number } | null): Line[] {
  const p = org(orgId), a = e.amountPaise;
  if (!a) return [];
  const to = (account: string, party: string | null = p): Line[] => [{ account, party, amount: a }, { account: "2100", party: p, amount: -a }];
  switch (e.kind) {
    case "recharge_credit": {
      const manual = recharge?.method === "manual", paid = manual ? Math.min(a, recharge?.payablePaise ?? a) : a;
      return [{ account: manual ? "1000" : "1010", amount: paid }, ...(paid < a ? [{ account: "5210", amount: a - paid }] : []), { account: "2100", party: p, amount: -a }];
    }
    case "store_deposit": case "store_deposit_refund": return to("2110");
    case "cod_offset": case "cod_offset_reversal": return to("2300");
    case "adjustment_credit": case "adjustment_debit":
      if (/^(doc|same_day_final):/.test(e.idempotencyKey)) return to("1100");
      if (/^secure_claim:/.test(e.idempotencyKey)) return to("5500", null);
      return to("2900"); // staff adjustment: an accountant decides what it was
    default: return to("1100"); // services used and their refunds
  }
}

const REVENUE: Record<string, string> = { same_day: "4110", notifications: "4200", store: "4300", early_cod: "4900", subscription: "4400", other: "4900" };
const revenueAccount = (l: DocLine) => { const s = serviceOf(l); return s === "shipping" ? (["rto", "weight", "reverse", "other"].includes(l.chargeType ?? "") ? "4110" : "4100") : REVENUE[s]; };
type Doc = typeof schema.billingDocuments.$inferSelect;
export function documentLines(d: Doc, t?: { cgstPaise: number; sgstPaise: number; utgstPaise: number; igstPaise: number }): Line[] {
  const s = d.kind === "credit_note" ? -1 : 1;
  // a franchise's own invoice to its customer: Vishwaship only collected that money for the franchise
  if (d.issuerFranchiseId) return [{ account: "1100", party: org(d.orgId!), amount: s * d.totalPaise }, { account: "1100", party: `franchise:${d.issuerFranchiseId}`, amount: -s * d.totalPaise }];
  const party = d.orgId ? org(d.orgId) : `franchise:${d.recipientFranchiseId}`;
  const out: Line[] = [{ account: "1100", party, amount: s * d.totalPaise }];
  const lines = (d.lines as DocLine[] | null) ?? [];
  let left = d.taxablePaise;
  for (const l of lines) { out.push({ account: revenueAccount(l), amount: -s * l.taxablePaise }); left -= l.taxablePaise; }
  if (left) out.push({ account: lines.length ? "4990" : "4900", amount: -s * left });
  const x = t ?? { cgstPaise: d.cgstPaise ?? 0, sgstPaise: d.sgstPaise ?? 0, utgstPaise: d.utgstPaise ?? 0, igstPaise: d.igstPaise ?? 0 };
  const tax = [x.cgstPaise, x.sgstPaise + x.utgstPaise, x.igstPaise];
  ["2410", "2420", "2430"].forEach((account, i) => out.push({ account, amount: -s * tax[i] }));
  const diff = d.totalPaise - d.taxablePaise - tax[0] - tax[1] - tax[2];
  if (diff) out.push({ account: "4990", amount: -s * diff });
  return out;
}

/** Same account + party added up, zero lines dropped. */
export function compact(lines: Line[]): Line[] {
  const m = new Map<string, Line>();
  for (const l of lines) { const k = `${l.account}|${l.party ?? ""}`; const c = m.get(k); if (c) c.amount += l.amount; else m.set(k, { account: l.account, party: l.party ?? null, amount: l.amount }); }
  return [...m.values()].filter((l) => l.amount !== 0);
}

export async function lockedPeriods() {
  const db = await getDb();
  return new Set((await db.select({ p: schema.finPeriods.period }).from(schema.finPeriods).where(eq(schema.finPeriods.status, "locked"))).map((r) => r.p));
}

/** Post sources (difference only). Returns how many journals were written. */
export async function post(sources: Source[], actor: string | null = null) {
  if (!sources.length) return 0;
  const db = await getDb();
  const locked = await lockedPeriods();
  const J = schema.accJournals, L = schema.accLines;
  let n = 0;
  for (let i = 0; i < sources.length; i += 200) {
    const part = sources.slice(i, i + 200);
    await db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext('fin-ledger'))`);
      const keys = part.map((s) => `${s.type}|${s.id}`);
      const had = await tx.select({ t: J.sourceType, s: J.sourceId, seq: J.seq, account: L.account, party: L.party, d: L.debitPaise, c: L.creditPaise }).from(J).innerJoin(L, eq(L.journalId, J.id))
        .where(sql`${J.sourceType} || '|' || ${J.sourceId} in (${sql.join(keys.map((k) => sql`${k}`), sql`, `)})`);
      const seqs = new Map<string, number>(), posted = new Map<string, Line[]>();
      for (const h of had) {
        const k = `${h.t}|${h.s}`;
        seqs.set(k, Math.max(seqs.get(k) ?? 0, h.seq));
        const ls = posted.get(k) ?? []; ls.push({ account: h.account, party: h.party, amount: h.c - h.d }); posted.set(k, ls);
      }
      const js: Array<typeof J.$inferInsert> = [], ls: Array<typeof L.$inferInsert> = [];
      for (const s of part) {
        const k = `${s.type}|${s.id}`, lines = compact([...s.lines, ...(posted.get(k) ?? [])]);
        if (!lines.length) continue;
        if (lines.reduce((t, l) => t + l.amount, 0) !== 0) throw new Error(`Journal ${k} does not balance`);
        let period = periodOf(s.date), date = s.date;
        while (locked.has(period)) { period = addMonths(period, 1); date = periodRange(period).from; }
        const seq = (seqs.get(k) ?? 0) + 1, id = newId("jrn");
        js.push({ id, entryDate: date, period, sourceType: s.type, sourceId: s.id, seq, orgId: s.orgId ?? null, createdBy: actor,
          memo: `${seq > 1 ? "Correction: " : ""}${s.memo}${date === s.date ? "" : ` (belongs to ${periodOf(s.date)}, which is closed)`}`.slice(0, 300) });
        for (const l of lines) ls.push({ id: newId("jl"), journalId: id, account: l.account, party: l.party ?? null, debitPaise: Math.max(0, l.amount), creditPaise: Math.max(0, -l.amount) });
      }
      if (js.length) { await tx.insert(J).values(js); for (let q = 0; q < ls.length; q += 500) await tx.insert(L).values(ls.slice(q, q + 500)); }
      n += js.length;
    });
  }
  return n;
}

/** Read every source not posted yet (or changed) and post it. Run hourly and before every closing check. */
export async function syncLedger(): Promise<{ posted: number }> {
  const db = await getDb();
  const J = schema.accJournals, E = schema.ledgerEntries, D = schema.billingDocuments, B = schema.bankLines;
  let posted = 0;
  const company = await companyTax();
  // append-only sources: only the ones without a journal
  for (;;) {
    const rows = await db.select({ e: E, orgId: schema.wallets.orgId, method: schema.recharges.method, payable: schema.recharges.payablePaise, amount: schema.recharges.amountPaise }).from(E).innerJoin(schema.wallets, eq(schema.wallets.id, E.walletId))
      .leftJoin(schema.recharges, and(eq(E.kind, "recharge_credit"), eq(schema.recharges.id, E.refId))).leftJoin(J, and(eq(J.sourceType, "wallet"), eq(J.sourceId, E.id)))
      .where(and(isNull(J.id), sql`${E.amountPaise} <> 0`)).orderBy(E.createdAt).limit(1000);
    if (!rows.length) break;
    posted += await post(rows.map(({ e, orgId, method, payable, amount }) => ({ type: "wallet", id: e.id, date: e.createdAt, orgId, memo: e.memo || e.kind, lines: walletLines(e, orgId, method ? { method, payablePaise: payable, amountPaise: amount! } : null) })));
  }
  for (;;) {
    const rows = await db.select({ d: D, org: { businessName: schema.orgs.businessName, gstLegalName: schema.orgs.gstLegalName, gstin: schema.orgs.gstin, address: schema.orgs.address } }).from(D).leftJoin(schema.orgs, eq(schema.orgs.id, D.orgId)).leftJoin(J, and(eq(J.sourceType, "document"), eq(J.sourceId, D.id))).where(and(isNull(J.id), sql`${D.totalPaise} <> 0`)).orderBy(D.docDate).limit(300);
    if (!rows.length) break;
    posted += await post(rows.map(({ d, org: o }) => ({ type: "document", id: d.id, date: d.docDate, orgId: d.orgId, memo: `${d.kind.replace("_", " ")} ${d.number}`, lines: documentLines(d, docTax(d, company, o?.businessName != null ? o : { businessName: d.recipientName ?? "", gstin: d.recipientGstin, address: null })) })));
  }
  // records that can still change: compared with what is posted
  const out: Source[] = [];
  for (const r of await db.select().from(schema.codReceipts)) {
    const known = !!r.orgId && ["matched", "short", "excess", "accepted"].includes(r.status);
    out.push({ type: "cod_receipt", id: r.id, date: r.remittedOn ?? r.createdAt, orgId: r.orgId, memo: `COD received from courier, AWB ${r.awb}${r.utr ? `, UTR ${r.utr}` : ""}`, lines: [{ account: "1000", amount: r.amountPaise }, { account: known ? "2300" : "2310", party: known ? org(r.orgId!) : null, amount: -r.amountPaise }] });
  }
  for (const r of await db.select().from(schema.codRemittances).where(eq(schema.codRemittances.status, "paid"))) {
    const p = org(r.orgId), fees = r.deductionsPaise - r.walletOffsetPaise;
    out.push({ type: "cod_payout", id: r.id, date: r.paidAt ?? r.cycleDate, orgId: r.orgId, memo: `COD payout, ref ${r.reference ?? "-"}`, lines: [{ account: "2300", party: p, amount: r.netPaise + fees }, { account: "1000", amount: -r.netPaise }, { account: "1100", party: p, amount: -fees }] });
  }
  for (const b of await db.select().from(schema.courierBills)) {
    const s = b.kind === "credit_note" ? -1 : 1, sg = b.sgstPaise + b.utgstPaise, tax = b.cgstPaise + sg + b.igstPaise;
    const input: Line[] = ["ineligible", "blocked"].includes(b.itcStatus) ? [{ account: "5400", amount: s * tax }]
      : b.itcStatus === "eligible" ? [{ account: "1310", amount: s * b.cgstPaise }, { account: "1320", amount: s * sg }, { account: "1330", amount: s * b.igstPaise }] : [{ account: "1390", amount: s * tax }];
    out.push({ type: "courier_bill", id: b.id, date: b.docDate, memo: `${b.supplierName} ${b.kind.replace("_", " ")} ${b.number}`, lines: [{ account: "5100", amount: s * (b.totalPaise - tax) }, ...input, { account: "2200", party: `supplier:${b.supplierName}`, amount: -s * b.totalPaise }] });
  }
  for (const r of await db.select().from(schema.courierPayments)) out.push({ type: "courier_payment", id: r.id, date: r.paidAt, memo: `Paid ${r.supplierName}, ref ${r.reference}`, lines: [{ account: "2200", party: `supplier:${r.supplierName}`, amount: r.amountPaise }, { account: "1000", amount: -r.amountPaise }] });
  // expenses by day and category (Meta rows are replaced on every sync, so their ids change but the day's total stays)
  const exp = new Map<string, Source>();
  for (const x of await db.select().from(schema.businessExpenses)) {
    const id = `${new Date(+x.spentOn + 5.5 * 3600_000).toISOString().slice(0, 10)}:${x.category}`;
    const s = exp.get(id) ?? { type: "expense", id, date: x.spentOn, memo: x.category, lines: [] };
    s.lines.push({ account: "5200", amount: x.amountPaise + (x.gstCredit ? 0 : x.gstPaise) }, { account: "1390", amount: x.gstCredit ? x.gstPaise : 0 }, x.paymentStatus === "unpaid" ? { account: "2200", party: `supplier:${x.vendor || x.category}`, amount: -x.amountPaise - x.gstPaise } : { account: "1000", amount: -x.amountPaise - x.gstPaise });
    exp.set(id, s);
  }
  for (const r of await db.selectDistinct({ id: J.sourceId }).from(J).where(eq(J.sourceType, "expense"))) if (!exp.has(r.id)) out.push({ type: "expense", id: r.id, date: new Date(`${r.id.slice(0, 10)}T12:00:00+05:30`), memo: `${r.id.slice(11)} (entry removed)`, lines: [] });
  out.push(...exp.values());
  const settled = new Set((await db.selectDistinct({ id: J.sourceId }).from(J).where(eq(J.sourceType, "bank_settlement"))).map((r) => r.id));
  for (const b of await db.select().from(B)) {
    const on = b.status === "matched" && b.matchType === "settlement";
    if (!on && !settled.has(b.id)) continue;
    out.push({ type: "bank_settlement", id: b.id, date: b.txnDate, memo: `Gateway settlement ${b.reference ?? ""}`.trim(), lines: on ? [{ account: "1000", amount: b.amountPaise }, { account: "5300", amount: b.differencePaise }, { account: "1010", amount: -b.amountPaise - b.differencePaise }] : [] });
  }
  posted += await post(out);
  return { posted };
}

// ---------- reports ----------
export type Balance = { account: string; name: string; type: string; debitPaise: number; creditPaise: number; balancePaise: number };
/** Account totals. `from` empty = since the beginning (trial balance / balance sheet as on `to`). */
export async function balances(to: Date, from?: Date): Promise<Balance[]> {
  const db = await getDb();
  const J = schema.accJournals, L = schema.accLines;
  const rows = await db.select({ account: L.account, d: sql<string>`sum(${L.debitPaise})`, c: sql<string>`sum(${L.creditPaise})` }).from(L).innerJoin(J, eq(J.id, L.journalId))
    .where(and(sql`${J.entryDate} <= ${to.toISOString()}`, from ? sql`${J.entryDate} >= ${from.toISOString()}` : undefined)).groupBy(L.account).orderBy(L.account);
  return rows.map((r) => ({ account: r.account, name: accountName(r.account), type: ACCOUNTS[r.account]?.type ?? "asset", debitPaise: Number(r.d), creditPaise: Number(r.c), balancePaise: Number(r.d) - Number(r.c) }));
}
export async function partyNames() {
  const db = await getDb();
  const o = new Map((await db.select({ id: schema.orgs.id, n: schema.orgs.businessName }).from(schema.orgs)).map((r) => [`org:${r.id}`, r.n]));
  for (const f of await db.select({ id: schema.franchises.id, n: schema.franchises.businessName }).from(schema.franchises)) o.set(`franchise:${f.id}`, `${f.n} (franchise)`);
  return (p: string | null) => (p ? o.get(p) ?? p.replace(/^supplier:/, "") : "—");
}
export async function partyBalances(account: string, to = new Date()) {
  const db = await getDb();
  const J = schema.accJournals, L = schema.accLines;
  const rows = await db.select({ party: L.party, b: sql<string>`sum(${L.debitPaise} - ${L.creditPaise})` }).from(L).innerJoin(J, eq(J.id, L.journalId)).where(and(eq(L.account, account), sql`${J.entryDate} <= ${to.toISOString()}`)).groupBy(L.party);
  const names = await partyNames();
  return rows.map((r) => ({ party: r.party, name: names(r.party), balancePaise: Number(r.b) })).filter((r) => r.balancePaise !== 0).sort((a, b) => Math.abs(b.balancePaise) - Math.abs(a.balancePaise));
}
export async function ledgerRows(f: { account?: string; party?: string; from: Date; to: Date; limit?: number }) {
  const db = await getDb();
  const J = schema.accJournals, L = schema.accLines;
  const base = [f.account ? eq(L.account, f.account) : undefined, f.party ? eq(L.party, f.party) : undefined];
  const [o] = await db.select({ b: sql<string>`coalesce(sum(${L.debitPaise} - ${L.creditPaise}), 0)` }).from(L).innerJoin(J, eq(J.id, L.journalId)).where(and(...base, sql`${J.entryDate} < ${f.from.toISOString()}`));
  const rows = await db.select({ date: J.entryDate, memo: J.memo, sourceType: J.sourceType, sourceId: J.sourceId, journalId: J.id, account: L.account, party: L.party, debitPaise: L.debitPaise, creditPaise: L.creditPaise }).from(L).innerJoin(J, eq(J.id, L.journalId))
    .where(and(...base, sql`${J.entryDate} >= ${f.from.toISOString()}`, sql`${J.entryDate} <= ${f.to.toISOString()}`)).orderBy(J.entryDate, J.id).limit(f.limit ?? 5000);
  let bal = Number(o?.b ?? 0);
  return { openingPaise: Number(o?.b ?? 0), rows: rows.map((r) => ({ ...r, balancePaise: (bal += r.debitPaise - r.creditPaise) })), closingPaise: bal };
}
export function statement(b: Balance[]) {
  const sum = (t: string, sign: 1 | -1) => b.filter((x) => x.type === t).reduce((n, x) => n + sign * x.balancePaise, 0);
  const income = sum("income", -1), expense = sum("expense", 1);
  return { incomePaise: income, expensePaise: expense, profitPaise: income - expense, assetsPaise: sum("asset", 1), liabilitiesPaise: sum("liability", -1), balanced: b.reduce((t, x) => t + x.balancePaise, 0) === 0 };
}
/** The books against the live wallets: both must be the same number. */
export async function walletControl() {
  const db = await getDb();
  const [w] = await db.select({ s: sql<string>`coalesce(sum(${schema.wallets.postedPaise}), 0)` }).from(schema.wallets);
  const b = (await balances(new Date(Date.now() + 366 * 86400_000))).find((x) => x.account === "2100");
  return { walletsPaise: Number(w?.s ?? 0), booksPaise: 0 - (b?.balancePaise ?? 0) };
}
