import "server-only";
import { sql, type SQL } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { istFrom, istTo } from "@/lib/gst";
import { addMonths, istYmd, periodOf } from "@/lib/fin";
import { FINISHED, groupOf, marginPct, previousPeriod, type Basis, type Group } from "@/lib/finance-center";
import { statusLabel } from "@/lib/status";
import { getSetting } from "@/server/quotes/service";
import { handRefundPaise } from "@/server/shipments/refund";
import { earlyCodFees } from "@/server/fin/cod-fees";
import { FINISHED_AT, gatewayFee, pnlShipments, providerCosts, type ShipPnl } from "../pnl";
import { expensesIn, rowGstCredit, type Expense } from "../expenses";
import { ownAccountIds } from "../own-accounts";

/**
 * Finance & Accounts: the ONE calculation behind the screen, the Excel report, the PDF and the alerts (owner 2026-12-25).
 *
 * It stands on pnlShipments (the shipment P&L used everywhere in Admin) and adds what that leaves out:
 *  - cancelled shipments: normally zero, but only what the records say. The freight is a refund to the customer, never
 *    revenue; an extra charge that stayed in the wallet is revenue; money the courier took and did not give back is a cost.
 *  - Early COD fees and Online Store fees taken out of COD payouts (they never pass through the wallet).
 * Revenue and costs are before GST. COD principal, wallet balances and recharges are never revenue or cost.
 * The owner's own accounts are left out, as in Profit & Loss.
 */
type Row = Record<string, unknown>;
const rowsOf = (r: unknown) => ((r as { rows?: Row[] }).rows ?? (r as Row[]));
const n = (v: unknown) => Number(v ?? 0) || 0;
const day = (v: unknown) => (v ? new Date(v as string) : null);

export type Recon = "Reconciled" | "Pending" | "Mismatch Detected" | "Missing Data" | "Disputed" | "Resolved";
export type Money = { pre: number; gst: number };
const M = (incl: number, pre: number): Money => ({ pre, gst: incl - pre });
export const incl = (m: Money) => m.pre + m.gst;
export type Line = {
  id: string; orgId: string; customer: string; merchantId: string; consignee: string; orderId: string; orderNumber: string; awb: string | null;
  bookedAt: Date; finishedAt: Date | null; deliveredAt: Date | null; courier: string; partner: string; partnerId: string; service: string; mode: string; payMode: "COD" | "Prepaid" | "FOD";
  status: string; statusText: string; group: Group; boxes: number; actualGrams: number; chargeGrams: number; pieces: string[];
  // charged to the customer / paid to the courier
  chFwd: Money; chRto: Money; chWeight: Money; chCod: Money; chOther: Money; coFwd: Money; coRto: Money; coWeight: Money; coCod: Money; coOther: Money;
  /** messages and AI calls inside chOther / coOther, before GST */
  chMsg: number; chAi: number; coMsg: number; coAi: number;
  walletDebit: number; walletCredit: number; courierRefund: number; codPaise: number; secureFund: number; fodGst: number;
  revenue: number; cost: number; gstOut: number; gstIn: number; profit: number;
  basis: string; recon: Recon; final: boolean; remarks: string[];
  /** cancelled, but the freight is still with us: owed to the customer, not revenue */
  refundDue: number; pendingRecovery: number;
  /** what the wallet took, less what the shipment's charges come to (0 = right) */
  walletOff: number;
};
export const result = (l: Line) => (l.profit > 0 ? "Profitable" : l.profit < 0 ? "Loss Making" : "Break Even");

const inIds = (ids: string[]): SQL => sql`(${sql.join(ids.map((i) => sql`${i}`), sql`, `)})`;
async function chunked<T>(ids: string[], f: (part: string[]) => Promise<T[]>) { const out: T[] = []; for (let i = 0; i < ids.length; i += 4000) out.push(...(await f(ids.slice(i, i + 4000)))); return out; }

/** All shipments whose date (by `basis`) is in the range, cancelled ones included. from/to null = everything. */
export async function financeLines(range: { from: Date; to: Date } | null, basis: Basis = "booking", orgId?: string): Promise<Line[]> {
  const db = await getDb();
  const gstBps = n((await getSetting<number>("gst_bps", 1800)).value) || 1800, pre = (p: number) => Math.round((p * 10_000) / (10_000 + gstBps));
  const on = basis === "delivery" ? sql`coalesce(${FINISHED_AT}, case when status = 'cancelled' or booking_status = 'cancelled' then coalesce(last_event_at, created_at) end)` : sql`created_at`;
  const [{ rows: ships }, own, cancelled, decided] = await Promise.all([
    pnlShipments(range, orgId, undefined, undefined, undefined, basis), orgId ? Promise.resolve([]) : ownAccountIds(),
    db.execute(sql`select id from shipments where (booking_status = 'cancelled' or (booking_status = 'confirmed' and status = 'cancelled')) ${range ? sql`and ${on} >= ${range.from} and ${on} <= ${range.to}` : sql``} ${orgId ? sql`and org_id = ${orgId}` : sql``}`),
    db.execute(sql`select substr(key, strpos(key, ':') + 1) as key, status from fin_findings where split_part(key, ':', 1) in ('cost_missing', 'wallet', 'refund_customer', 'refund_courier')`),
  ]);
  const skip = new Set(own), P = new Map(ships.filter((s) => !skip.has(s.orgId)).map((s) => [s.id, s]));
  const ids = [...P.keys(), ...rowsOf(cancelled).map((x) => String(x.id))];
  if (!ids.length) return [];
  const Fnd = new Map(rowsOf(decided).map((x) => [String(x.key), String(x.status)]));
  const [info, wallet, bank, bills, disputes] = await Promise.all([
    chunked(ids, async (p) => rowsOf(await db.execute(sql`
      select s.id, s.org_id, s.order_id, s.awb, s.lr_number, s.created_at, s.delivered_at, s.status, s.booking_status, s.carrier_name, s.service_name, s.provider_account_id, s.chargeable_weight_grams, s.sell_paise, s.piece_ids, s.freight_payer,
        ${sql.raw("coalesce(s.delivered_at, case when s.status in ('delivered', 'rto_delivered', 'reverse_delivered', 'lost', 'damaged', 'cancelled') then coalesce(s.last_event_at, s.created_at) end)")} as finished,
        g.business_name, g.merchant_id, o.order_number, o.mode, o.payment_type, o.cod_amount_paise, o.consignee->>'name' as consignee, a.label as partner, w.id as wallet_id,
        (select coalesce(sum(count), 0) from packages k where k.order_id = o.id) as boxes, (select coalesce(sum(count * actual_weight_grams), 0) from packages k where k.order_id = o.id) as grams
      from shipments s join orgs g on g.id = s.org_id join orders o on o.id = s.order_id left join provider_accounts a on a.id = s.provider_account_id left join wallets w on w.org_id = s.org_id
      where s.id in ${inIds(p)}`))),
    // every wallet entry that belongs to a shipment: freight, refund, RTO, other courier charges, and weight (through its dispute)
    chunked(ids, async (p) => rowsOf(await db.execute(sql`
      select x.sid, coalesce(sum(-x.amount) filter (where x.amount < 0), 0) as debit, coalesce(sum(x.amount) filter (where x.amount > 0), 0) as credit,
        coalesce(sum(-x.amount) filter (where x.kind in ('rto_charge', 'rto_credit', 'courier_charge', 'courier_charge_refund', 'weight_charge', 'weight_reversal')), 0) as extras
      from (select ref_id as sid, amount_paise as amount, kind from ledger_entries where ref_type = 'shipment' and ref_id in ${inIds(p)}
        union all select d.shipment_id, l.amount_paise, l.kind from weight_disputes d join ledger_entries l on l.ref_type = 'weight_dispute' and l.ref_id = d.id where d.shipment_id in ${inIds(p)}) x group by x.sid`))),
    chunked(ids, async (p) => rowsOf(await db.execute(sql`
      select shipment_id as sid, coalesce(sum(-amount_paise) filter (where amount_paise < 0), 0) as taken, coalesce(sum(amount_paise) filter (where amount_paise > 0), 0) as back,
        count(*) filter (where verdict in ('over', 'duplicate', 'unknown', 'not_ours') and resolution is null) as bad, count(*) filter (where verdict = 'ok') as good
      from partner_statement_lines where shipment_id in ${inIds(p)} group by shipment_id`))),
    chunked(ids, async (p) => rowsOf(await db.execute(sql`
      select l.shipment_id as sid, sum(case when b.kind = 'credit_note' then -l.taxable_paise else l.taxable_paise end) as pre, sum(case when b.kind = 'credit_note' then -l.gst_paise else l.gst_paise end) as gst,
        coalesce(sum(l.total_paise) filter (where b.kind = 'credit_note'), 0) as notes
      from courier_bill_lines l join courier_bills b on b.id = l.bill_id where l.shipment_id in ${inIds(p)} group by l.shipment_id`))),
    chunked(ids, async (p) => rowsOf(await db.execute(sql`select distinct shipment_id as sid from weight_disputes where status in ('open', 'disputed') and shipment_id in ${inIds(p)}`))),
  ]);
  const by = (r: Row[]) => new Map(r.map((x) => [String(x.sid), x]));
  const W = by(wallet), B = by(bank), I = by(bills), D = by(disputes), out: Line[] = [];
  for (const x of info) {
    const id = String(x.id), org = String(x.org_id);
    if (skip.has(org)) continue;
    const p: ShipPnl | undefined = P.get(id), w = W.get(id), b = B.get(id), bill = I.get(id), status = p ? String(x.status) : "cancelled", remarks: string[] = [];
    const Z: Money = { pre: 0, gst: 0 };
    const pieces = (Array.isArray(x.piece_ids) ? (x.piece_ids as unknown[]) : []).map((v) => (typeof v === "string" ? v : String((v as { awb?: string; id?: string } | null)?.awb ?? (v as { id?: string } | null)?.id ?? ""))).filter(Boolean);
    const l: Line = {
      id, orgId: org, customer: String(x.business_name ?? ""), merchantId: String(x.merchant_id ?? ""), consignee: String(x.consignee ?? ""), orderId: String(x.order_id), orderNumber: String(x.order_number), awb: (x.awb as string | null) ?? (x.lr_number as string | null) ?? null,
      bookedAt: new Date(x.created_at as string), finishedAt: day(x.finished), deliveredAt: day(x.delivered_at), courier: String(x.carrier_name), partner: String(x.partner ?? "Not known"), partnerId: String(x.provider_account_id), service: String(x.service_name), mode: String(x.mode),
      payMode: x.freight_payer === "receiver" ? "FOD" : x.payment_type === "cod" ? "COD" : "Prepaid", status, statusText: statusLabel(status), group: groupOf(status), boxes: Math.max(1, n(x.boxes)), actualGrams: n(x.grams), chargeGrams: n(x.chargeable_weight_grams), pieces,
      chFwd: Z, chRto: Z, chWeight: Z, chCod: Z, chOther: Z, coFwd: Z, coRto: Z, coWeight: Z, coCod: Z, coOther: Z, chMsg: 0, chAi: 0, coMsg: 0, coAi: 0,
      walletDebit: n(w?.debit), walletCredit: n(w?.credit), courierRefund: n(bill?.notes) || n(b?.back), codPaise: n(x.cod_amount_paise), secureFund: 0, fodGst: 0, revenue: 0, cost: 0, gstOut: 0, gstIn: 0, profit: 0,
      basis: "", recon: "Pending", final: false, remarks, refundDue: 0, pendingRecovery: p?.pendingRecovery ?? 0, walletOff: 0,
    };
    if (p) {
      const q = p.pre, codGst = Math.round((q.chCod * gstBps) / 10_000), coCodGst = Math.round((q.coCod * gstBps) / 10_000);
      l.chCod = { pre: q.chCod, gst: codGst }; l.chFwd = { pre: q.chFreight, gst: p.chFreight - q.chFreight - q.chCod - codGst };
      l.chRto = M(p.chRto, q.chRto); l.chWeight = M(p.chWeight, q.chWeight); l.chOther = M(p.chOther + p.chMessages + p.chAiCalls, q.chOther + q.chMessages + q.chAiCalls);
      l.coCod = { pre: q.coCod, gst: coCodGst }; l.coFwd = { pre: q.coCourier, gst: p.coCourier - q.coCourier - q.coCod - coCodGst };
      l.coRto = M(p.coRto, q.coRto); l.coWeight = M(p.coWeight, q.coWeight); l.coOther = M(p.coOther + p.coMessages + p.coAiCalls, q.coOther + q.coMessages + q.coAiCalls);
      Object.assign(l, { chMsg: q.chMessages, chAi: q.chAiCalls, coMsg: q.coMessages, coAi: q.coAiCalls, secureFund: p.secureFund, gstOut: p.gst, gstIn: p.gstIn, profit: p.profit, basis: { billed: "Courier bill", confirmed: "Confirmed by courier", quoted: "Rate card (estimate)", fod: "Receiver pays" }[p.basis] });
      l.revenue = q.chFreight + q.chCod + q.chWeight + q.chRto + q.chOther + q.chMessages + q.chAiCalls;
      l.cost = q.coCourier + q.coCod + q.coWeight + q.coRto + q.coOther + q.coMessages + q.coAiCalls;
      // input GST the owner claims on FoD weight charges: the only part of the profit that is not revenue − cost
      l.fodGst = p.profit - (l.revenue - l.cost);
      const secureIncl = p.secureFund + Math.round((p.secureFund * gstBps) / 10_000);
      const sell = n(x.sell_paise), due = sell + p.chWeight + p.chRto + p.chOther, took = l.walletDebit - l.walletCredit;
      const noCost = p.basis !== "fod" && p.coCourier <= 0, off = Math.abs(due - took) > 100, rtoOpen = status.startsWith("rto") && p.coRto === 0;
      if (secureIncl) remarks.push("Vishwaship Secure fee kept apart");
      if (noCost) remarks.push("Courier cost missing");
      l.walletOff = took - due;
      if (sell > 0 && !w) remarks.push("No wallet entry");
      else if (off) remarks.push(`Wallet ${took > due ? "took more" : "took less"} than the charges`);
      if (n(b?.bad)) remarks.push("Courier passbook line to check");
      if (rtoOpen) remarks.push("RTO cost not known yet");
      if (p.pendingRecovery > 0) remarks.push("Weight charge not yet recovered from customer");
      if (p.profit < 0) remarks.push("Loss");
      l.recon = D.has(id) ? "Disputed" : noCost || (sell > 0 && !w) ? "Missing Data" : off || n(b?.bad) ? "Mismatch Detected" : p.basis === "billed" || n(b?.good) ? "Reconciled" : "Pending";
      l.final = FINISHED.includes(status) && !noCost && !rtoOpen && (p.basis !== "quoted" || n(b?.good) > 0) && !D.has(id) && p.pendingRecovery <= 0;
    } else {
      // cancelled: only what the records say
      const extras = n(w?.extras), kept = l.walletDebit - l.walletCredit - extras;
      l.refundDue = kept > 100 && x.wallet_id ? Math.max(0, kept - (await handRefundPaise(String(x.wallet_id), { id, awb: x.awb as string | null, sellPaise: n(x.sell_paise), createdAt: l.bookedAt }, l.orderNumber))) : 0;
      if (l.refundDue <= 100) l.refundDue = 0;
      const taken = bill ? n(bill.pre) + n(bill.gst) : n(b?.taken) - n(b?.back), cost = Math.max(0, taken), cp = bill ? Math.max(0, n(bill.pre)) : pre(cost);
      l.chOther = M(extras, pre(extras)); l.coFwd = { pre: cp, gst: cost ? cost - cp : 0 };
      l.revenue = l.chOther.pre; l.cost = cp; l.gstOut = l.chOther.gst; l.gstIn = l.coFwd.gst; l.profit = l.revenue - l.cost;
      l.basis = bill ? "Courier bill" : b ? "Courier passbook" : "No charge on record";
      if (l.refundDue) remarks.push("Refund to customer not complete");
      if (cost > 100) remarks.push("Courier has not returned its charge");
      l.recon = l.refundDue || cost > 100 ? "Mismatch Detected" : b || bill ? "Reconciled" : "Pending";
      l.final = !l.refundDue && cost <= 100;
    }
    const f = Fnd.get(id);
    if (f && l.recon !== "Reconciled") l.recon = f === "disputed" ? "Disputed" : "Resolved";
    out.push(l);
  }
  return out.sort((a, b) => +b.bookedAt - +a.bookedAt);
}

/** Money outside shipments, one row per event, so any period can be added up from the same rows. */
type Outside = { at: Date; orgId: string; kind: "store" | "store_cod" | "early_cod" | "discount" | "credit_note" | "razorpay" | "cashfree" | "commission" | "courier_cashback"; paise: number };
async function outsideRows(range: { from: Date; to: Date } | null, orgId?: string): Promise<Outside[]> {
  const db = await getDb(), w = (c: string) => (range ? sql`and ${sql.raw(c)} >= ${range.from} and ${sql.raw(c)} <= ${range.to}` : sql``), o = (c: string) => (orgId ? sql`and ${sql.raw(c)} = ${orgId}` : sql``);
  const [led, com, store, early, cashback] = await Promise.all([
    db.execute(sql`select w.org_id, l.created_at as at, l.kind, l.amount_paise as amt, r.method, coalesce(r.discount_paise, 0) as disc, coalesce(r.paid_paise, r.payable_paise, r.amount_paise) as paid
      from ledger_entries l join wallets w on w.id = l.wallet_id left join recharges r on l.kind = 'recharge_credit' and r.id = l.ref_id
      where (l.kind in ('store_plan', 'store_fee', 'recharge_credit') or (l.kind = 'adjustment_credit' and coalesce(l.ref_type, '') <> 'staff')) ${w("l.created_at")} ${o("w.org_id")}`),
    db.execute(sql`select org_id, earned_at as at, amount_paise as amt from sales_commissions where status = 'earned' ${w("earned_at")} ${o("org_id")}`),
    db.execute(sql`select org_id, fee_charged_at as at, fee_paise as amt from store_orders where fee_via = 'cod' and coalesce(fee_paise, 0) > 0 and fee_charged_at is not null ${w("fee_charged_at")} ${o("org_id")}`),
    earlyCodFees({ orgId, from: range?.from ?? new Date(0), to: range?.to ?? new Date(Date.now() + 86400_000) }),
    // given to us, not to a customer: left out of a single customer's figures
    orgId ? Promise.resolve([]) : db.execute(sql`select at, amount_paise as amt from partner_wallet_moves where kind = 'cashback' ${w("at")}`),
  ]);
  const own = new Set(orgId ? [] : await ownAccountIds()), out: Outside[] = [];
  const add = (x: Row, kind: Outside["kind"], paise: number) => { if (paise) out.push({ at: new Date(x.at as string), orgId: String(x.org_id), kind, paise }); };
  for (const x of rowsOf(led)) {
    if (x.kind === "store_plan" || x.kind === "store_fee") add(x, "store", -n(x.amt));
    else if (x.kind === "adjustment_credit") add(x, "credit_note", n(x.amt));
    else if (x.method === "manual") add(x, "discount", n(x.disc));
    else if (x.method === "razorpay" || x.method === "cashfree") add(x, x.method, n(x.paid));
  }
  for (const x of rowsOf(com)) add(x, "commission", n(x.amt));
  for (const x of rowsOf(store)) add(x, "store_cod", n(x.amt));
  for (const e of early) out.push({ at: e.at, orgId: e.orgId, kind: "early_cod", paise: e.totalPaise });
  for (const x of rowsOf(cashback)) out.push({ at: new Date(x.at as string), orgId: "", kind: "courier_cashback", paise: n(x.amt) });
  return out.filter((x) => !own.has(x.orgId));
}

export type Item = { key: string; label: string; paise: number; note?: string };
export type Statement = {
  revenue: Item[]; netRevenue: number; direct: Item[]; directTotal: number; gross: number; opex: Item[]; opexTotal: number; net: number; grossPct: number | null; netPct: number | null;
  gst: { output: number; inputCourier: number; inputExpenses: number; payable: number; notClaimable: number };
  /** Gross profit split: shipments finished with a known cost, and the rest. */
  finalGross: number; provisionalGross: number; provisionalShipments: number;
  chargedIncl: number; courierIncl: number; shipments: number; losses: number; refundDue: number;
};
type Ctx = { gstBps: number; rzBps: number; cfBps: number; ads: boolean; wa: boolean };
const sum = <T,>(l: T[], f: (x: T) => number) => l.reduce((t, x) => t + f(x), 0);

/** Statement of any set of lines + outside rows + expenses. Used for the period, the period before, every month and every customer. */
export function statement(lines: Line[], outside: Outside[], expenses: Expense[], c: Ctx): Statement {
  const pre = (p: number) => Math.round((p * 10_000) / (10_000 + c.gstBps)), live = lines.filter((l) => l.group !== "cancelled"), gone = lines.filter((l) => l.group === "cancelled");
  // rounded per customer, exactly as Profit & Loss does
  const perOrg = (k: Outside["kind"][], f: (p: number) => number) => { const m = new Map<string, number>(); for (const x of outside) if (k.includes(x.kind)) m.set(x.orgId, (m.get(x.orgId) ?? 0) + x.paise); return [...m.values()].reduce((t, v) => t + f(v), 0); };
  const total = (k: Outside["kind"]) => sum(outside.filter((x) => x.kind === k), (x) => x.paise);
  const store = perOrg(["store"], pre), storeCod = perOrg(["store_cod"], pre), early = perOrg(["early_cod"], pre);
  const revenue: Item[] = [
    { key: "shipping", label: "Shipping service", paise: sum(live, (l) => l.chFwd.pre) }, { key: "cod", label: "COD handling fee", paise: sum(live, (l) => l.chCod.pre) + early, note: "includes Early COD fees" },
    { key: "rto", label: "RTO service", paise: sum(live, (l) => l.chRto.pre) }, { key: "weight", label: "Weight adjustment", paise: sum(live, (l) => l.chWeight.pre) },
    { key: "whatsapp", label: "WhatsApp service", paise: sum(live, (l) => l.chMsg) }, { key: "store", label: "Online Store service", paise: store + storeCod },
    { key: "other", label: "Other services", paise: sum(live, (l) => l.chOther.pre - l.chMsg + l.fodGst) + sum(gone, (l) => l.revenue), note: "other courier charges, AI calls, charges kept on cancelled shipments, input GST claimed on FoD weight" },
    { key: "discounts", label: "Less: recharge discounts", paise: -total("discount") }, { key: "credits", label: "Less: credit notes and corrections", paise: -total("credit_note") },
  ];
  const direct: Item[] = [
    { key: "courier", label: "Forward courier cost", paise: sum(live, (l) => l.coFwd.pre) }, { key: "co_rto", label: "RTO courier cost", paise: sum(live, (l) => l.coRto.pre) }, { key: "co_weight", label: "Weight adjustment cost", paise: sum(live, (l) => l.coWeight.pre) },
    { key: "co_cod", label: "Courier COD handling", paise: sum(live, (l) => l.coCod.pre) }, { key: "co_other", label: "Other direct shipment cost", paise: sum(live, (l) => l.coOther.pre), note: "other courier charges, message and AI-call cost" },
    { key: "co_cancelled", label: "Cancelled, not returned by courier", paise: sum(gone, (l) => l.cost) },
    { key: "co_cashback", label: "Less: courier partner cashback", paise: -total("courier_cashback"), note: "recharge cashback from Shipmozo, in full on the day it came into the wallet" },
  ];
  const ex = new Map<string, number>(); let credit = 0, lost = 0;
  for (const e of expenses) { const ok = rowGstCredit(e, { ads: c.ads, wa: c.wa }); if (ok) credit += e.gstPaise; else lost += e.gstPaise; ex.set(e.category, (ex.get(e.category) ?? 0) + e.amountPaise + (ok ? 0 : e.gstPaise)); }
  const gateway = perOrg(["razorpay"], (p) => gatewayFee(p, c.rzBps, c.gstBps)) + perOrg(["cashfree"], (p) => gatewayFee(p, c.cfBps, c.gstBps));
  const opex: Item[] = [...[...ex].map(([label, paise]) => ({ key: `ex:${label}`, label, paise })).sort((a, b) => b.paise - a.paise), { key: "gateway", label: "Payment gateway charges", paise: gateway, note: "estimated from the % in Provider rates" }, { key: "commission", label: "Sales commission", paise: total("commission") }];
  const netRevenue = sum(revenue, (i) => i.paise), directTotal = sum(direct, (i) => i.paise), opexTotal = sum(opex, (i) => i.paise), gross = netRevenue - directTotal, net = gross - opexTotal;
  const outAll = total("store") + total("store_cod") + total("early_cod"), output = sum(lines, (l) => l.gstOut) + outAll - store - storeCod - early, inputCourier = sum(lines, (l) => l.gstIn);
  const open = lines.filter((l) => !l.final), provisionalGross = sum(open, (l) => l.profit);
  return { revenue, netRevenue, direct, directTotal, gross, opex, opexTotal, net, grossPct: marginPct(gross, netRevenue), netPct: marginPct(net, netRevenue),
    gst: { output, inputCourier, inputExpenses: credit, payable: output - inputCourier - credit, notClaimable: lost }, finalGross: gross - provisionalGross, provisionalGross, provisionalShipments: open.length,
    chargedIncl: sum(lines, chargedIncl) + outAll, courierIncl: sum(lines, costIncl), shipments: lines.length, losses: lines.filter((l) => l.profit < 0).length, refundDue: sum(lines, (l) => l.refundDue) };
}
export const chargedIncl = (l: Line) => incl(l.chFwd) + incl(l.chRto) + incl(l.chWeight) + incl(l.chCod) + incl(l.chOther);
export const costIncl = (l: Line) => incl(l.coFwd) + incl(l.coRto) + incl(l.coWeight) + incl(l.coCod) + incl(l.coOther);

export type Party = { id: string; name: string; sub: string; shipments: number; delivered: number; cancelled: number; rto: number; active: number; deliveryPct: number | null; rtoPct: number | null; chargedIncl: number; revenue: number; cost: number; rtoCost: number; weightCost: number; otherCost: number; refunds: number; gross: number; marginPct: number | null; perShipment: number | null; losses: number };
/** Totals per customer, courier or partner. Delivery and RTO % are of the shipments that are finished (cancelled ones left out). */
export function groupLines(lines: Line[], key: (l: Line) => { id: string; name: string; sub?: string }): Party[] {
  const m = new Map<string, { k: { id: string; name: string; sub?: string }; l: Line[] }>();
  for (const l of lines) { const k = key(l), c = m.get(k.id); if (c) c.l.push(l); else m.set(k.id, { k, l: [l] }); }
  return [...m.values()].map(({ k, l }) => {
    const c = (g: Group) => l.filter((x) => x.group === g).length, delivered = c("delivered"), rto = c("rto"), cancelled = c("cancelled"), lost = c("lost"), done = delivered + rto + lost;
    const revenue = sum(l, (x) => x.revenue + x.fodGst), cost = sum(l, (x) => x.cost), gross = sum(l, (x) => x.profit), moved = l.length - cancelled;
    return { id: k.id, name: k.name, sub: k.sub ?? "", shipments: l.length, delivered, cancelled, rto, active: moved - done, deliveryPct: marginPct(delivered, done), rtoPct: marginPct(rto, done), chargedIncl: sum(l, chargedIncl), revenue, cost, rtoCost: sum(l, (x) => x.coRto.pre), weightCost: sum(l, (x) => x.coWeight.pre), otherCost: sum(l, (x) => x.coOther.pre + x.coCod.pre),
      refunds: sum(l, (x) => x.walletCredit), gross, marginPct: marginPct(gross, revenue), perShipment: moved ? Math.round(gross / moved) : null, losses: l.filter((x) => x.profit < 0).length };
  }).sort((a, b) => b.gross - a.gross);
}
export const byCustomer = (l: Line[]) => groupLines(l, (x) => ({ id: x.orgId, name: x.customer, sub: x.merchantId }));
/** The company that carries the parcel … */
export const byCourier = (l: Line[]) => groupLines(l, (x) => { const name = x.courier.replace(/\s+/g, " ").trim(); return { id: name.toLowerCase(), name }; });
/** … and the account it was booked through. The same shipments seen two ways: never add the two together. */
export const byPartner = (l: Line[]) => groupLines(l, (x) => ({ id: x.partnerId, name: x.partner }));

export type Snapshot = {
  period: { from: string; to: string; label: string }; basis: Basis; madeAt: Date; lines: Line[]; now: Statement; before: Statement | null; beforePeriod: { from: string; to: string } | null;
  months: Array<{ period: string; s: Statement }>; expenses: Expense[]; expenseGstCredit: (e: Expense) => boolean;
  completeness: { shipments: number; reconciled: number; final: number; missing: number; mismatch: number; pct: number | null };
};
const within = (d: Date | null, r: { from: string; to: string }) => { if (!d) return false; const y = istYmd(d); return y >= r.from && y <= r.to; };

export async function snapshot(p: { from: string; to: string; label: string; preset?: string }, basis: Basis = "booking", o: { trend?: boolean; compare?: boolean } = {}): Promise<Snapshot> {
  const prev = o.compare === false ? null : previousPeriod(p), trendFrom = `${addMonths(p.to.slice(0, 7), -11)}-01`;
  const from = [p.from, prev?.from, o.trend === false ? undefined : trendFrom].filter((x): x is string => !!x).sort()[0], wide = { from: istFrom(from), to: istTo(p.to) };
  const [lines, outside, exp, costs, gst] = await Promise.all([financeLines(wide, basis), outsideRows(wide), expensesIn(wide), providerCosts(), getSetting<number>("gst_bps", 1800)]);
  const c: Ctx = { gstBps: n(gst.value) || 1800, rzBps: costs.razorpayFeeBps, cfBps: costs.cashfreeFeeBps, ads: exp.gstCredit, wa: exp.waGstCredit };
  const dateOf = (l: Line) => (basis === "delivery" ? l.finishedAt : l.bookedAt);
  const cut = (r: { from: string; to: string }) => statement(lines.filter((l) => within(dateOf(l), r)), outside.filter((x) => within(x.at, r)), exp.rows.filter((e) => within(e.spentOn, r)), c);
  const mine = lines.filter((l) => within(dateOf(l), p)), months: Snapshot["months"] = [];
  if (o.trend !== false) for (let m = trendFrom.slice(0, 7); m <= p.to.slice(0, 7); m = addMonths(m, 1)) months.push({ period: m, s: cut({ from: `${m}-01`, to: `${m}-31` }) });
  while (months.length > 1 && !months[0].s.shipments && !months[0].s.opexTotal && !months[0].s.netRevenue) months.shift(); // months before the business began
  const k = (f: (l: Line) => boolean) => mine.filter(f).length, reconciled = k((l) => l.recon === "Reconciled" || l.recon === "Resolved");
  return { period: p, basis, madeAt: new Date(), lines: mine, now: cut(p), before: prev ? cut(prev) : null, beforePeriod: prev, months, expenses: exp.rows.filter((e) => within(e.spentOn, p)), expenseGstCredit: (e) => rowGstCredit(e, { ads: c.ads, wa: c.wa }),
    completeness: { shipments: mine.length, reconciled, final: k((l) => l.final), missing: k((l) => l.recon === "Missing Data"), mismatch: k((l) => l.recon === "Mismatch Detected"), pct: marginPct(reconciled, mine.length) } };
}
export const monthOf = (d: Date) => periodOf(d);
