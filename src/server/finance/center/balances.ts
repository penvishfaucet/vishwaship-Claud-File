import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { istTo } from "@/lib/gst";
import { istYmd } from "@/lib/fin";
import { codDashboard } from "@/server/cod/dashboard";
import { expectedBalance, listWallets, refundsMissing, walletFund, walletLedger, type LedgerLine } from "../partner-wallets";
import { ownAccountIds } from "../own-accounts";

/** Money that is not profit: customers' wallets, courier wallets, COD. A figure nobody has given is null ("Not available"), never zero. */
type Row = Record<string, unknown>;
const rowsOf = (r: unknown) => ((r as { rows?: Row[] }).rows ?? (r as Row[])), n = (v: unknown) => Number(v ?? 0) || 0;

/** Every customer's wallet at the end of an IST day (from the wallet ledger, so any past day is exact). */
export async function customerWallets(asOf: string) {
  const db = await getDb(), own = new Set(await ownAccountIds()), until = istTo(asOf);
  const rows = rowsOf(await db.execute(sql`
    select o.id, o.business_name as name, o.merchant_id, coalesce(e.balance_after_paise, 0) as posted, coalesce(e.reserved_after_paise, 0) as held, e.created_at as at
    from wallets w join orgs o on o.id = w.org_id left join lateral (select balance_after_paise, reserved_after_paise, created_at from ledger_entries l where l.wallet_id = w.id and l.created_at <= ${until} order by l.created_at desc, l.id desc limit 1) e on true
    order by posted desc`)).map((x) => ({ orgId: String(x.id), name: String(x.name), merchantId: String(x.merchant_id ?? ""), posted: n(x.posted), held: n(x.held), last: x.at ? new Date(x.at as string) : null, own: own.has(String(x.id)) }));
  // today: the wallet itself is the truth (entries of the same instant cannot be ordered)
  if (asOf >= istYmd(new Date())) { const now = new Map(rowsOf(await db.execute(sql`select org_id, posted_paise, reserved_paise from wallets`)).map((x) => [String(x.org_id), x])); for (const r of rows) { const w = now.get(r.orgId); if (w) { r.posted = n(w.posted_paise); r.held = n(w.reserved_paise); } } }
  const mine = rows.filter((r) => !r.own);
  return { rows: mine, liability: mine.reduce((t, r) => t + Math.max(0, r.posted), 0), owed: mine.reduce((t, r) => t + Math.max(0, -r.posted), 0), held: mine.reduce((t, r) => t + r.held, 0) };
}
export async function customerWalletEntries(from: Date, to: Date, orgId?: string, limit = 20_000) {
  const own = new Set(orgId ? [] : await ownAccountIds());
  return rowsOf(await (await getDb()).execute(sql`select l.id, l.created_at, l.kind, l.amount_paise, l.balance_after_paise, l.memo, o.id as org_id, o.business_name, coalesce(s.awb, sd.awb) as awb
    from ledger_entries l join wallets w on w.id = l.wallet_id join orgs o on o.id = w.org_id left join shipments s on l.ref_type = 'shipment' and s.id = l.ref_id left join weight_disputes d on l.ref_type = 'weight_dispute' and d.id = l.ref_id left join shipments sd on sd.id = d.shipment_id
    where l.amount_paise <> 0 and l.created_at >= ${from} and l.created_at <= ${to} ${orgId ? sql`and o.id = ${orgId}` : sql``} order by l.created_at desc limit ${limit}`))
    .filter((x) => !own.has(String(x.org_id))).map((x) => ({ id: String(x.id), at: new Date(x.created_at as string), kind: String(x.kind), paise: n(x.amount_paise), balance: n(x.balance_after_paise), memo: String(x.memo ?? ""), orgId: String(x.org_id), customer: String(x.business_name), awb: (x.awb as string | null) ?? null }));
}

/** Courier wallets at the end of an IST day: worked out from our own records, next to the last balance the partner showed. */
export async function courierWallets(asOf: string, from?: string) {
  const db = await getDb(), until = asOf >= istYmd(new Date()) ? new Date() : istTo(asOf), wallets = (await listWallets()).filter((x) => x.active);
  const out = await Promise.all(wallets.map(async (w) => {
    const began = w.openingAt <= until;
    const [e, ledger, reading, taken, missing] = await Promise.all([
      expectedBalance(w, until), walletLedger(w, until),
      db.execute(sql`select actual_paise, at, status, source from partner_wallet_readings where wallet_id = ${w.id} and at <= ${until} order by at desc limit 1`),
      db.execute(sql`select coalesce(sum(-amount_paise), 0) as rto from partner_statement_lines where wallet_id = ${w.id} and note like 'RTO charge%' and amount_paise < 0 and at >= ${w.openingAt} and at <= ${until}`),
      refundsMissing(w, until),
    ]);
    const r = rowsOf(reading)[0], rto = n(rowsOf(taken)[0]?.rto), span = ledger.filter((l) => l.kind !== "opening" && (!from || istYmd(l.at) >= from)), add = (k: LedgerLine["kind"][], s: LedgerLine[] = span) => s.filter((l) => k.includes(l.kind)).reduce((t, l) => t + l.amountPaise, 0);
    const stale = !r || +until - +new Date(r.at as string) > 2 * 86400_000;
    const fund = await walletFund(w, ledger, until), calculated = began ? e.expectedPaise - rto : null;
    return { wallet: w, fund, /** our records differ from the partner by this much (+ = the partner has more) */ gap: r && fund.paise != null && calculated != null ? fund.paise - calculated : 0, postpaid: w.billing === "postpaid", calculated, shown: r ? { paise: n(r.actual_paise), at: new Date(r.at as string), status: String(r.status), source: String(r.source) } : null,
      hold: w.holdPaise, deposit: w.depositPaise, creditLimit: w.creditLimitPaise, termsAt: w.termsAt, refundPending: missing.reduce((t, m) => t + m.paise, 0), rtoOpen: Math.max(0, e.rtoOpenPaise - rto),
      recharged: add(["recharge"]), deducted: -add(["booking", "weight"]), returned: add(["cancel_refund", "refund", "cashback"]), adjusted: add(["adjustment"]), ledger: span,
      sync: w.lastSyncError ? `Failed: ${w.lastSyncError.slice(0, 80)}` : fund.basis === "live" ? "Live from the partner" : !r ? "Not synced" : stale ? "Old: type today's balance" : "Entered by staff", syncedAt: fund.at };
  }));
  const pre = out.filter((x) => !x.postpaid), known = (f: (x: (typeof out)[number]) => number | null) => { const v = out.map(f).filter((x): x is number => x != null); return v.length ? v.reduce((t, x) => t + x, 0) : null; };
  const calc = pre.map((x) => x.fund.paise).filter((x): x is number => x != null), total = calc.length ? calc.reduce((t, x) => t + x, 0) : null, hold = known((x) => x.hold);
  return { wallets: out, total, hold, available: total == null ? null : total - (hold ?? 0), deposits: known((x) => x.deposit), refunds: out.reduce((t, x) => t + x.refundPending, 0), owed: out.filter((x) => x.postpaid).reduce((t, x) => t + Math.max(0, -(x.fund.paise ?? 0)), 0) };
}

/** COD is customers' money: what couriers still have to pay us and what we still have to pay customers (as of now). */
export async function codPosition() {
  const d = await codDashboard({});
  return { receivable: d.admin?.awaitingCourier ?? 0, payable: d.totals.due, waiting: d.totals.deliveredUnpaid, scheduled: d.totals.scheduled, received: d.admin?.receivedFromCourier ?? 0, paid: d.totals.paid };
}
/** One row per delivered COD parcel of the period. */
export async function codRows(from: Date, to: Date, limit = 20_000) {
  return rowsOf(await (await getDb()).execute(sql`select s.id, s.awb, s.carrier_name, s.delivered_at, o.cod_amount_paise, o.order_number, g.business_name, r.amount_paise as got, r.remitted_on, r.status as rstatus, r.utr, m.status as mstatus, m.paid_at, m.reference
    from shipments s join orders o on o.id = s.order_id join orgs g on g.id = s.org_id left join cod_receipts r on r.shipment_id = s.id left join cod_remittance_items i on i.shipment_id = s.id left join cod_remittances m on m.id = i.remittance_id and m.status <> 'cancelled'
    where s.status = 'delivered' and o.cod_amount_paise > 0 and s.delivered_at >= ${from} and s.delivered_at <= ${to} order by s.delivered_at desc limit ${limit}`))
    .map((x) => ({ id: String(x.id), awb: (x.awb as string | null) ?? "", customer: String(x.business_name), order: String(x.order_number), courier: String(x.carrier_name), deliveredAt: new Date(x.delivered_at as string), cod: n(x.cod_amount_paise), got: x.got == null ? null : n(x.got), gotOn: x.remitted_on ? new Date(x.remitted_on as string) : null, receipt: (x.rstatus as string | null) ?? null, utr: (x.utr as string | null) ?? "",
      paidOut: x.mstatus === "paid", paidAt: x.paid_at ? new Date(x.paid_at as string) : null, payRef: (x.reference as string | null) ?? "" }));
}
/** Courier bills not fully paid (postpaid partners and anything entered in Courier purchases). */
export async function unpaidBills() {
  const { billBalances } = await import("@/server/gst/courier");
  return (await billBalances()).filter((b) => b.outstandingPaise > 100 && b.kind !== "credit_note").reduce((t, b) => t + b.outstandingPaise, 0);
}
export async function balances(asOf: string, from?: string) {
  const [customers, couriers, cod, bills] = await Promise.all([customerWallets(asOf), courierWallets(asOf, from), codPosition(), unpaidBills()]);
  // a postpaid partner's bill can be in both lists: show the larger, never the two added together
  return { asOf, customers, couriers, cod, courierOwed: Math.max(bills, couriers.owed) };
}
export type Balances = Awaited<ReturnType<typeof balances>>;
