import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";
import { ownAccountIds } from "@/server/finance/own-accounts";
import { creditPrice } from "@/server/notifications/credits";

/**
 * Profit & loss, shipment by shipment (Admin only — figures include Vishwaship's own costs). All amounts pre-GST;
 * GST is shown separately and is never part of the profit. Wallet balance is the customer's own money, not profit.
 *
 * Per shipment (booked, not cancelled; dated by booking):
 *   Charged to the customer
 *     - freight: the booking charge (incl. the freight an FOD receiver pays), ÷ (1 + GST)
 *     - weight discrepancy charged to the wallet (courier extra + the booking margin + GST), ÷ (1 + GST)
 *     - RTO charge moved through the wallet, ÷ (1 + GST)
 *     - WhatsApp messages for the order / shipment (COD confirmation, delivery updates …): credits used × credit price
 *     - AI NDR calls on the shipment: credits used × credit price
 *   Cost to Vishwaship
 *     - courier: the courier bill's AWB lines (forward, COD, fuel … less courier credit notes) when billed, else the
 *       courier-confirmed charge, else the quoted cost
 *     - weight discrepancy: the courier bill's weight lines, else the extra the courier stated for the discrepancy
 *     - RTO: the courier bill's RTO lines
 *     - WhatsApp: messages sent through Vishwaship's account × provider rate (Admin setting)
 *     - AI calling: connected minutes through Vishwaship's Bolna × provider rate (Admin setting)
 *   Profit = charged − cost.
 * Outside shipments (shown below the shipment profit): Online Store plan + order fees (income), manual payment
 * discounts and credit notes (expenses). Net profit = shipment profit + those.
 * The owner's own accounts are left out of the overall totals (returned separately as `own`).
 */
export type ShipPnl = {
  id: string; orgId: string; orderId: string; awb: string | null; carrierName: string; serviceName: string; createdAt: Date; fod: boolean; billed: boolean;
  chFreight: number; chWeight: number; chRto: number; chMessages: number; chAiCalls: number; charged: number; gst: number;
  coCourier: number; coWeight: number; coRto: number; coMessages: number; coAiCalls: number; cost: number;
  profit: number; messages: number; aiCredits: number; aiSeconds: number;
};

const SHIP_SUMS = ["chFreight", "chWeight", "chRto", "chMessages", "chAiCalls", "charged", "gst", "coCourier", "coWeight", "coRto", "coMessages", "coAiCalls", "cost", "profit", "messages", "aiCredits", "aiSeconds"] as const;
type ShipSums = Record<(typeof SHIP_SUMS)[number], number>;

export type PnlRow = ShipSums & {
  orgId: string; name: string;
  shipments: number; billedShipments: number; lossShipments: number; marginPct: number | null;
  // outside shipments
  storeIncome: number; storeGst: number; manualDiscounts: number; creditNotes: number; netProfit: number; gstTotal: number;
  // information only (customer's money, not profit)
  walletBalance: number; openDisputes: number;
};
export type PnlRange = { from: Date; to: Date } | null;

/** What Vishwaship pays its providers (pre-GST paise): one WhatsApp message, one minute of AI calling. */
export type ProviderCosts = { whatsappMsgPaise: number; aiCallMinutePaise: number };
export const PROVIDER_COSTS_KEY = "pnl_provider_costs";
export const PROVIDER_COSTS_DEFAULT: ProviderCosts = { whatsappMsgPaise: 0, aiCallMinutePaise: 0 };
export const providerCosts = async (): Promise<ProviderCosts> => ({ ...PROVIDER_COSTS_DEFAULT, ...(await getSetting<Partial<ProviderCosts>>(PROVIDER_COSTS_KEY, PROVIDER_COSTS_DEFAULT)).value });

type Q = Record<string, unknown>;
const rowsOf = (r: unknown) => (((r as { rows?: Q[] }).rows ?? (r as Q[])) as Q[]);
const n = (v: unknown) => Number(v ?? 0) || 0;

async function settings() {
  const [gst, costs, price] = await Promise.all([getSetting<number>("gst_bps", 1800), providerCosts(), creditPrice()]);
  const gstBps = Number(gst.value) || 1800;
  return { gstBps, costs, price, pre: (paise: number) => Math.round((paise * 10_000) / (10_000 + gstBps)) };
}

/** Every booked shipment in the period with what it was charged and what it cost. Newest first. */
export async function pnlShipments(range: PnlRange, orgId?: string, limit?: number): Promise<{ rows: ShipPnl[]; gstBps: number; costs: ProviderCosts }> {
  const db = await getDb();
  const { gstBps, costs, price, pre } = await settings();
  const sw = range ? sql`and created_at >= ${range.from} and created_at <= ${range.to}` : sql``;
  const org = orgId ? sql`and org_id = ${orgId}` : sql``;
  const lim = limit ? sql`limit ${limit}` : sql``;
  const res = await db.execute(sql`
    with s as (
      select id, org_id, order_id, awb, carrier_name, service_name, created_at, freight_payer = 'receiver' as fod,
        sell_paise + case when freight_payer = 'receiver' then receiver_freight_paise else 0 end as sell, cost_paise, carrier_charge_paise
      from shipments where booking_status = 'confirmed' and status <> 'cancelled' ${sw} ${org}
      order by created_at desc ${lim}),
    bl as (
      select bl.shipment_id,
        sum(case when bl.charge_type in ('weight', 'rto') then 0 when b.kind = 'credit_note' then -bl.taxable_paise else bl.taxable_paise end) as fwd,
        sum(case when bl.charge_type <> 'weight' then 0 when b.kind = 'credit_note' then -bl.taxable_paise else bl.taxable_paise end) as wt,
        sum(case when bl.charge_type <> 'rto' then 0 when b.kind = 'credit_note' then -bl.taxable_paise else bl.taxable_paise end) as rto,
        count(*) filter (where bl.charge_type not in ('weight', 'rto')) as fwd_lines,
        count(*) filter (where bl.charge_type = 'weight') as wt_lines
      from courier_bill_lines bl join courier_bills b on b.id = bl.bill_id
      where bl.shipment_id in (select id from s) group by bl.shipment_id),
    wd as (
      select shipment_id, sum(case when status = 'charged' then charge_paise else 0 end) as charged, sum(coalesce(courier_extra_paise, 0)) as extra
      from weight_disputes where shipment_id in (select id from s) group by shipment_id),
    rc as (select shipment_id, sum(charged_paise) as charged from rto_charges where shipment_id in (select id from s) group by shipment_id),
    wa as (
      select s2.id as shipment_id, sum(m.credits_charged) as credits, count(*) as msgs
      from whatsapp_messages m join s s2 on s2.id = m.shipment_id or (m.shipment_id is null and m.order_id = s2.order_id)
      where m.is_demo = false and m.credits_charged > 0 and m.status in ('sent', 'delivered', 'read') group by s2.id),
    ai as (
      select c.shipment_id, -sum(ce.credits) as credits
      from credit_entries ce join ndr_cases c on c.id = split_part(ce.ref_id, ':', 1)
      where ce.ref_type = 'ndr_ai_call' and c.shipment_id in (select id from s) group by c.shipment_id),
    aisec as (
      select shipment_id, sum((request_payload->'aiCall'->>'durationSec')::numeric) as secs from ndr_cases
      where shipment_id in (select id from s) and request_payload->'aiCall'->>'state' = 'completed' and coalesce((request_payload->'aiCall'->>'credits')::numeric, 0) > 0
      group by shipment_id)
    select s.*, bl.fwd, bl.wt, bl.rto, coalesce(bl.fwd_lines, 0) as fwd_lines, coalesce(bl.wt_lines, 0) as wt_lines,
      coalesce(wd.charged, 0) as wd_charged, coalesce(wd.extra, 0) as wd_extra, coalesce(rc.charged, 0) as rto_charged,
      coalesce(wa.credits, 0) as wa_credits, coalesce(wa.msgs, 0) as wa_msgs, coalesce(ai.credits, 0) as ai_credits, coalesce(aisec.secs, 0) as ai_secs
    from s left join bl on bl.shipment_id = s.id left join wd on wd.shipment_id = s.id left join rc on rc.shipment_id = s.id
      left join wa on wa.shipment_id = s.id left join ai on ai.shipment_id = s.id left join aisec on aisec.shipment_id = s.id
    order by s.created_at desc`);

  // notification credits: the credit price may or may not include GST
  const creditsCharge = (credits: number) => {
    const gross = credits * price.paisePerCredit;
    return price.gstInclusive ? { base: pre(gross), gst: gross - pre(gross) } : { base: gross, gst: Math.round((gross * gstBps) / 10_000) };
  };
  const rows = rowsOf(res).map((x): ShipPnl => {
    const sell = n(x.sell), wdCharged = n(x.wd_charged), rtoCharged = n(x.rto_charged);
    const msg = creditsCharge(n(x.wa_credits)), ai = creditsCharge(Math.max(n(x.ai_credits), 0));
    const chFreight = pre(sell), chWeight = pre(wdCharged), chRto = pre(rtoCharged);
    const gst = (sell - chFreight) + (wdCharged - chWeight) + (rtoCharged - chRto) + msg.gst + ai.gst;
    const charged = chFreight + chWeight + chRto + msg.base + ai.base;
    const coCourier = n(x.fwd_lines) > 0 ? n(x.fwd) : n(x.carrier_charge_paise ?? x.cost_paise);
    const coWeight = n(x.wt_lines) > 0 ? n(x.wt) : n(x.wd_extra);
    const coRto = n(x.rto);
    const messages = n(x.wa_msgs), aiSeconds = n(x.ai_secs);
    const coMessages = messages * costs.whatsappMsgPaise, coAiCalls = Math.round((aiSeconds * costs.aiCallMinutePaise) / 60);
    const cost = coCourier + coWeight + coRto + coMessages + coAiCalls;
    return {
      id: String(x.id), orgId: String(x.org_id), orderId: String(x.order_id), awb: (x.awb as string | null) ?? null, carrierName: String(x.carrier_name), serviceName: String(x.service_name),
      createdAt: new Date(x.created_at as string), fod: x.fod === true || String(x.fod) === "true", billed: n(x.fwd_lines) + n(x.wt_lines) > 0 || x.rto != null,
      chFreight, chWeight, chRto, chMessages: msg.base, chAiCalls: ai.base, charged, gst,
      coCourier, coWeight, coRto, coMessages, coAiCalls, cost, profit: charged - cost, messages, aiCredits: Math.max(n(x.ai_credits), 0), aiSeconds,
    };
  });
  return { rows, gstBps, costs };
}

export async function pnlByOrg(range: PnlRange, orgId?: string): Promise<{ rows: PnlRow[]; own: PnlRow[]; total: PnlRow; gstBps: number; costs: ProviderCosts }> {
  const db = await getDb();
  const { pre } = await settings();
  const sw = (col: ReturnType<typeof sql>) => range ? sql`and ${col} >= ${range.from} and ${col} <= ${range.to}` : sql``;
  const org = (col: ReturnType<typeof sql>) => orgId ? sql`and ${col} = ${orgId}` : sql``;

  const [{ rows: ships, gstBps, costs }, orgs, other, disputes, wallets] = await Promise.all([
    pnlShipments(range, orgId),
    db.execute(sql`select id, coalesce(nullif(business_name, ''), name) as name from orgs where true ${org(sql`id`)}`),
    // outside shipments: Online Store plan / fees (income, incl. GST), manual payment discounts, credit notes
    db.execute(sql`
      select w.org_id,
        -coalesce(sum(l.amount_paise) filter (where l.kind in ('store_plan', 'store_fee')), 0)::bigint as store,
        coalesce(sum(l.amount_paise) filter (where l.kind = 'adjustment_credit' and coalesce(l.ref_type, '') <> 'staff'), 0)::bigint as credit_notes,
        coalesce(sum(r.discount_paise) filter (where l.kind = 'recharge_credit' and r.method = 'manual'), 0)::bigint as discounts
      from ledger_entries l join wallets w on w.id = l.wallet_id left join recharges r on l.kind = 'recharge_credit' and r.id = l.ref_id
      where l.kind in ('store_plan', 'store_fee', 'adjustment_credit', 'recharge_credit') ${sw(sql`l.created_at`)} ${org(sql`w.org_id`)}
      group by w.org_id`),
    db.execute(sql`select org_id, count(*)::int as open from weight_disputes where status in ('open', 'disputed') ${org(sql`org_id`)} group by org_id`),
    db.execute(sql`select org_id, (posted_paise - reserved_paise)::bigint as bal from wallets where true ${org(sql`org_id`)}`),
  ]);
  const by = <T,>(r: unknown, f: (x: Q) => T) => new Map(rowsOf(r).map((x) => [String(x.org_id), f(x)]));
  const O = by(other, (x) => x), D = by(disputes, (x) => n(x.open)), W = by(wallets, (x) => n(x.bal));
  const S = new Map<string, ShipPnl[]>();
  for (const s of ships) S.set(s.orgId, [...(S.get(s.orgId) ?? []), s]);

  const rows: PnlRow[] = rowsOf(orgs).map((o) => {
    const id = String(o.id), list = S.get(id) ?? [], x = O.get(id);
    const sums = Object.fromEntries(SHIP_SUMS.map((k) => [k, list.reduce((t, s) => t + s[k], 0)])) as ShipSums;
    const storeGross = n(x?.store), storeIncome = pre(Math.max(storeGross, 0)), storeGst = Math.max(storeGross, 0) - storeIncome;
    const manualDiscounts = n(x?.discounts), creditNotes = n(x?.credit_notes);
    return {
      ...sums, orgId: id, name: String(o.name ?? id),
      shipments: list.length, billedShipments: list.filter((s) => s.billed).length, lossShipments: list.filter((s) => s.profit < 0).length,
      marginPct: sums.charged > 0 ? Math.round((sums.profit * 1000) / sums.charged) / 10 : null,
      storeIncome, storeGst, manualDiscounts, creditNotes, netProfit: sums.profit + storeIncome - manualDiscounts - creditNotes, gstTotal: sums.gst + storeGst,
      walletBalance: W.get(id) ?? 0, openDisputes: D.get(id) ?? 0,
    };
  });
  rows.sort((a, b) => b.netProfit - a.netProfit);
  // the owner's own accounts are left out of the overall P&L (a single customer's own P&L still shows them)
  const ownIds = new Set(orgId ? [] : await ownAccountIds());
  const own = rows.filter((r) => ownIds.has(r.orgId));
  const counted = rows.filter((r) => !ownIds.has(r.orgId));
  const keys: Array<keyof PnlRow> = [...SHIP_SUMS, "shipments", "billedShipments", "lossShipments", "storeIncome", "storeGst", "manualDiscounts", "creditNotes", "netProfit", "gstTotal", "walletBalance", "openDisputes"];
  const total = { orgId: "all", name: "All customers", marginPct: null } as PnlRow;
  for (const k of keys) (total as Record<string, unknown>)[k] = counted.reduce((t, r) => t + (r[k] as number), 0);
  total.marginPct = total.charged > 0 ? Math.round((total.profit * 1000) / total.charged) / 10 : null;
  return { rows: counted, own, total, gstBps, costs };
}
