import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";
import { ownAccountIds } from "@/server/finance/own-accounts";
import { creditPrice } from "@/server/notifications/credits";

/**
 * Profit & loss, shipment by shipment (Admin only — figures include Vishwaship's own costs).
 * Every charge and cost is shown as actually charged / paid, i.e. INCLUDING GST. GST then has its own box:
 * collected from the customer (output) − paid to the courier and providers (input credit) = GST payable.
 * Profit = charged − cost − GST payable (the same as the margin before GST). The wallet balance is the customer's own
 * money and is never profit.
 *
 * Per shipment (booked, not cancelled; dated by booking):
 *   Charged to the customer (incl. GST)
 *     - freight: the booking charge (incl. the freight an FOD receiver pays)
 *     - weight discrepancy charged to the wallet (courier extra + the booking margin + GST)
 *     - RTO charge moved through the wallet
 *     - WhatsApp messages for the order / shipment (COD confirmation, delivery updates …): credits used × credit price
 *     - AI NDR calls on the shipment: credits used × credit price
 *   Cost to Vishwaship (incl. GST)
 *     - courier: the courier bill's AWB lines (forward, COD, fuel … less courier credit notes) when billed, else the
 *       courier-confirmed charge, else the quoted cost, + GST. FoD (courier collects its freight from the receiver):
 *       exactly the receiver's freight, which is also inside "charged" — so the profit is the margin only
 *     - weight discrepancy: the courier bill's weight lines, else the extra the courier stated (its latest revision,
 *       even one not yet debited from the client), + GST
 *     - RTO: the courier bill's RTO lines
 *     - WhatsApp / AI calling: provider rate (Admin setting, excl. GST) + GST
 *   GST: output on everything charged; input = the courier bill's GST where billed, else 18% on the pre-GST cost.
 * Outside shipments: Online Store plan + order fees (income), manual payment discounts, credit notes and payment gateway
 * charges on wallet recharges paid online (Razorpay / Cashfree: the gateway's % of the amount paid + GST; expenses).
 * Net profit = shipment profit + those. The owner's own accounts are left out of the overall totals (`own`).
 */
export type ShipPnl = {
  id: string; orgId: string; orderId: string; awb: string | null; carrierName: string; serviceName: string; createdAt: Date; fod: boolean; billed: boolean;
  /** Charged to the customer, incl. GST. */
  chFreight: number; chWeight: number; chRto: number; chOther: number; chMessages: number; chAiCalls: number; charged: number;
  /** Cost to Vishwaship, incl. GST. */
  coCourier: number; coWeight: number; coRto: number; coOther: number; coMessages: number; coAiCalls: number; cost: number;
  /** GST collected from the customer (output), GST paid on the costs (input credit), GST payable = output − input. */
  gst: number; gstIn: number; gstNet: number;
  /** Vishwaship Secure fee (pre-tax) collected on this shipment: it goes to the Secure Fund, so it is NOT in charged / gst / profit. */
  secureFund: number;
  /** Input GST on FoD weight-discrepancy charges (the receiver pays the courier; owner: the GST is claimed). Inside gstIn. */
  gstInFod: number;
  /** charged − cost − GST payable. */
  profit: number; messages: number; aiCredits: number; aiSeconds: number;
  /** The same parts before GST (Finance & Accounts). chCod / coCod: the COD fee inside the freight. */
  pre: { chFreight: number; chCod: number; chWeight: number; chRto: number; chOther: number; chMessages: number; chAiCalls: number; coCourier: number; coCod: number; coWeight: number; coRto: number; coOther: number; coMessages: number; coAiCalls: number };
  /** Where the courier cost comes from: the courier's bill, the charge it confirmed at booking, the rate quoted, or FoD (receiver pays). */
  basis: "billed" | "confirmed" | "quoted" | "fod";
  /** A courier revision of the weight charge not yet debited from the client (incl. GST): waits for the owner's approval. */
  pendingRecovery: number;
};

const SHIP_SUMS = ["chFreight", "chWeight", "chRto", "chOther", "chMessages", "chAiCalls", "charged", "gst", "gstIn", "gstNet", "gstInFod", "coCourier", "coWeight", "coRto", "coOther", "coMessages", "coAiCalls", "cost", "profit", "messages", "aiCredits", "aiSeconds", "pendingRecovery"] as const;
type ShipSums = Record<(typeof SHIP_SUMS)[number], number>;

export type PnlRow = ShipSums & {
  orgId: string; name: string;
  shipments: number; billedShipments: number; lossShipments: number; marginPct: number | null;
  // outside shipments
  /** Money the customer owes now (wallet below zero): charged but not received yet. Shown as a loss until paid. */
  uncollected: number;
  /** Online Store plan + order fees incl. GST, and the GST inside. */
  storeIncome: number; storeGst: number; manualDiscounts: number; creditNotes: number; netProfit: number;
  /** Payment gateway charges (incl. GST) on this customer's online wallet recharges in the period (a cost; inside netProfit). */
  gatewayFees: number;
  /** Sales team commission earned on this customer in the period (a cost; inside netProfit). */
  salesCommission: number;
  /** GST collected in all (shipments + Online Store), GST paid on costs (input credit), net GST payable. */
  gstTotal: number; gstInTotal: number; gstPayable: number;
  // information only (customer's money, not profit)
  walletBalance: number; openDisputes: number;
};
export type PnlRange = { from: Date; to: Date } | null;

/** What Vishwaship pays its providers (pre-GST): one WhatsApp message, one minute of AI calling (paise);
 * the payment gateways' charge on an online recharge (basis points of the amount paid, e.g. 200 = 2%). */
export type ProviderCosts = { whatsappMsgPaise: number; aiCallMinutePaise: number; razorpayFeeBps: number; cashfreeFeeBps: number };
export const PROVIDER_COSTS_KEY = "pnl_provider_costs";
export const PROVIDER_COSTS_DEFAULT: ProviderCosts = { whatsappMsgPaise: 0, aiCallMinutePaise: 0, razorpayFeeBps: 200, cashfreeFeeBps: 200 };

/** Gateway charge incl. GST on an amount paid online. */
export const gatewayFee = (paidPaise: number, feeBps: number, gstBps: number) => Math.round((paidPaise * feeBps * (10_000 + gstBps)) / 1e8);
export const providerCosts = async (): Promise<ProviderCosts> => ({ ...PROVIDER_COSTS_DEFAULT, ...(await getSetting<Partial<ProviderCosts>>(PROVIDER_COSTS_KEY, PROVIDER_COSTS_DEFAULT)).value });

type Q = Record<string, unknown>;
const rowsOf = (r: unknown) => (((r as { rows?: Q[] }).rows ?? (r as Q[])) as Q[]);
const n = (v: unknown) => Number(v ?? 0) || 0;

async function settings() {
  const [gst, costs, price] = await Promise.all([getSetting<number>("gst_bps", 1800), providerCosts(), creditPrice()]);
  const gstBps = Number(gst.value) || 1800;
  return { gstBps, costs, price, pre: (paise: number) => Math.round((paise * 10_000) / (10_000 + gstBps)) };
}

/** When a shipment was finished (delivered, returned, lost); null while it is still moving. */
export const FINISHED_AT = sql`coalesce(delivered_at, case when status in ('delivered', 'rto_delivered', 'reverse_delivered', 'lost', 'damaged') then coalesce(last_event_at, created_at) end)`;

/** Every booked shipment in the period with what it was charged and what it cost. Newest first. */
export async function pnlShipments(range: PnlRange, orgId?: string, limit?: number, shipmentId?: string, /** only these shipments (Admin view of a customer's orders) */ shipmentIds?: string[], /** the date that puts a shipment in the period: booked, or delivered / returned / lost */ dated: "booking" | "delivery" = "booking"): Promise<{ rows: ShipPnl[]; gstBps: number; costs: ProviderCosts }> {
  const db = await getDb();
  const { gstBps, costs, price, pre } = await settings();
  const on = dated === "delivery" ? FINISHED_AT : sql`created_at`;
  const sw = range ? sql`and ${on} >= ${range.from} and ${on} <= ${range.to}` : dated === "delivery" ? sql`and ${on} is not null` : sql``;
  const org = orgId ? sql`and org_id = ${orgId}` : sql``;
  const one = shipmentId ? sql`and id = ${shipmentId}` : shipmentIds ? (shipmentIds.length ? sql`and id in (${sql.join(shipmentIds.map((i) => sql`${i}`), sql`, `)})` : sql`and false`) : sql``;
  const lim = limit ? sql`limit ${limit}` : sql``;
  const res = await db.execute(sql`
    with s as (
      select id, org_id, order_id, awb, carrier_name, service_name, created_at, freight_payer = 'receiver' as fod,
        sell_paise + case when freight_payer = 'receiver' then receiver_freight_paise else 0 end as sell, cost_paise, carrier_charge_paise,
        receiver_freight_paise as recv, (select q.priced->'payer'->>'basis' from quotes q where q.id = shipments.quote_id) as fod_basis,
        coalesce((select (q.priced->'secure'->>'feePrePaise')::numeric from quotes q where q.id = shipments.quote_id), 0) as secure_pre,
        (select sum((l->>'sellPreTax')::numeric) from quotes q, jsonb_array_elements(case when jsonb_typeof(q.priced->'lines') = 'array' then q.priced->'lines' else '[]'::jsonb end) l where q.id = shipments.quote_id and l->>'code' = 'cod_fee') as cod_sell,
        (select sum((l->>'costPreTax')::numeric) from quotes q, jsonb_array_elements(case when jsonb_typeof(q.priced->'lines') = 'array' then q.priced->'lines' else '[]'::jsonb end) l where q.id = shipments.quote_id and l->>'code' = 'cod_fee') as cod_cost
      from shipments where booking_status = 'confirmed' and status <> 'cancelled' ${sw} ${org} ${one}
      order by created_at desc ${lim}),
    bl as (
      select bl.shipment_id,
        sum(case when bl.charge_type in ('weight', 'rto') then 0 when b.kind = 'credit_note' then -bl.taxable_paise else bl.taxable_paise end) as fwd,
        sum(case when bl.charge_type <> 'weight' then 0 when b.kind = 'credit_note' then -bl.taxable_paise else bl.taxable_paise end) as wt,
        sum(case when bl.charge_type <> 'rto' then 0 when b.kind = 'credit_note' then -bl.taxable_paise else bl.taxable_paise end) as rto,
        sum(case when bl.charge_type in ('weight', 'rto') then 0 when b.kind = 'credit_note' then -bl.gst_paise else bl.gst_paise end) as fwd_gst,
        sum(case when bl.charge_type <> 'weight' then 0 when b.kind = 'credit_note' then -bl.gst_paise else bl.gst_paise end) as wt_gst,
        sum(case when bl.charge_type <> 'rto' then 0 when b.kind = 'credit_note' then -bl.gst_paise else bl.gst_paise end) as rto_gst,
        count(*) filter (where bl.charge_type not in ('weight', 'rto')) as fwd_lines,
        count(*) filter (where bl.charge_type = 'weight') as wt_lines,
        count(*) filter (where bl.charge_type = 'rto') as rto_lines
      from courier_bill_lines bl join courier_bills b on b.id = bl.bill_id
      where bl.shipment_id in (select id from s) group by bl.shipment_id),
    wd as (
      select shipment_id,
        sum(case when status <> 'waived' and (charged_at is not null or status = 'charged') then charge_paise else 0 end) as charged,
        -- what the courier charges Vishwaship for the extra weight: as the courier stated it, else re-rated at the booking rate.
        -- The courier's LATEST figure counts (owner 2026-12-05): a later revision still waiting for the owner's approval
        -- (pendingRevision) or one the client already covers (courierCost) is a cost now, even before the client pays it.
        -- Not a Vishwaship cost when waived (the courier accepted the dispute) or on FoD (the receiver pays the courier at delivery).
        sum(case when status = 'waived' or calc->>'fod' = 'true' then 0
          else greatest(coalesce(courier_extra_paise, (calc->>'extraCostPreTax')::numeric, 0),
            coalesce((calc->'pendingRevision'->>'extraCostPreTax')::numeric, 0), coalesce((calc->'courierCost'->>'extraCostPreTax')::numeric, 0)) end) as extra,
        -- courier revisions not yet debited from the client (incl. GST): waiting for the owner's approval
        sum(case when status = 'waived' or calc->>'fod' = 'true' then 0 else coalesce((calc->'pendingRevision'->>'deltaPaise')::numeric, 0) end) as pending,
        -- FoD: not our cost, but the courier's GST on it is claimed as input credit (owner 2026-12-02)
        sum(case when status <> 'waived' and calc->>'fod' = 'true' then coalesce(courier_extra_paise, (calc->>'extraCostPreTax')::numeric, 0) else 0 end) as fod_extra
      from weight_disputes where shipment_id in (select id from s) group by shipment_id),
    rc as (select shipment_id, sum(charged_paise) as charged, sum(courier_pre_paise) as co_pre, sum(courier_gst_paise) as co_gst from rto_charges where shipment_id in (select id from s) group by shipment_id),
    -- other courier charges (rto/extra.ts): what the courier took is a cost even while a line waits for a person
    xc as (select shipment_id, sum(case when state = 'charged' then charge_paise else 0 end) as charged, sum(case when kind = 'credit' or hold_reason in ('Charged as RTO', 'Charged as a weight discrepancy') then 0 else courier_pre_paise end) as co_pre,
      sum(case when kind = 'credit' or hold_reason in ('Charged as RTO', 'Charged as a weight discrepancy') then 0 else courier_gst_paise end) as co_gst from courier_extra_charges where shipment_id in (select id from s) group by shipment_id),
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
    select s.*, bl.fwd, bl.wt, bl.rto, bl.fwd_gst, bl.wt_gst, bl.rto_gst, coalesce(bl.fwd_lines, 0) as fwd_lines, coalesce(bl.wt_lines, 0) as wt_lines,
      coalesce(wd.charged, 0) as wd_charged, coalesce(wd.extra, 0) as wd_extra, coalesce(wd.pending, 0) as wd_pending, coalesce(wd.fod_extra, 0) as wd_fod_extra, coalesce(rc.charged, 0) as rto_charged, coalesce(bl.rto_lines, 0) as rto_lines, coalesce(rc.co_pre, 0) as rto_co_pre, coalesce(rc.co_gst, 0) as rto_co_gst, coalesce(xc.charged, 0) as xc_charged, coalesce(xc.co_pre, 0) as xc_pre, coalesce(xc.co_gst, 0) as xc_gst,
      coalesce(wa.credits, 0) as wa_credits, coalesce(wa.msgs, 0) as wa_msgs, coalesce(ai.credits, 0) as ai_credits, coalesce(aisec.secs, 0) as ai_secs
    from s left join bl on bl.shipment_id = s.id left join wd on wd.shipment_id = s.id left join rc on rc.shipment_id = s.id left join xc on xc.shipment_id = s.id
      left join wa on wa.shipment_id = s.id left join ai on ai.shipment_id = s.id left join aisec on aisec.shipment_id = s.id
    order by s.created_at desc`);

  // notification credits: the credit price may or may not include GST
  const creditsCharge = (credits: number) => {
    const gross = credits * price.paisePerCredit;
    return price.gstInclusive ? { base: pre(gross), gst: gross - pre(gross) } : { base: gross, gst: Math.round((gross * gstBps) / 10_000) };
  };
  const rows = rowsOf(res).map((x): ShipPnl => {
    // Vishwaship Secure (owner 2026-12-14): its fee + GST on it belong to the Secure Fund, not to this shipment's profit
    const securePre = n(x.secure_pre), secureIncl = securePre + Math.round((securePre * gstBps) / 10_000);
    const sell = n(x.sell) - secureIncl, wdCharged = n(x.wd_charged), rtoCharged = n(x.rto_charged);
    const msg = creditsCharge(n(x.wa_credits)), ai = creditsCharge(Math.max(n(x.ai_credits), 0));
    // charged, incl. GST, and the GST inside it
    const chFreight = sell, chWeight = wdCharged, chRto = rtoCharged, chOther = n(x.xc_charged), chMessages = msg.base + msg.gst, chAiCalls = ai.base + ai.gst;
    const charged = chFreight + chWeight + chRto + chOther + chMessages + chAiCalls;
    const gst = (sell - pre(sell)) + (wdCharged - pre(wdCharged)) + (rtoCharged - pre(rtoCharged)) + (chOther - pre(chOther)) + msg.gst + ai.gst;
    // cost: pre-GST amount + the GST paid on it (the courier bill's GST where billed, else the standard rate)
    const at = (paise: number) => Math.round((paise * gstBps) / 10_000);
    const fwdBilled = n(x.fwd_lines) > 0, wtBilled = n(x.wt_lines) > 0;
    // FoD where the courier collects its own freight from the receiver (owner 2026-12-09, LR 323687389 showed a profit
    // of ₹3,521.70 instead of the ₹285 margin): that freight is counted in "charged", so the same amount is the courier
    // cost — it goes from the receiver straight to the courier. Whatever the courier re-weighs, the profit stays the margin.
    const recv = n(x.recv);
    const fodPass = (x.fod === true || String(x.fod) === "true") && !fwdBilled && recv > 0 && String(x.fod_basis ?? "") !== "vishwaship_rate";
    const courierPre = fwdBilled ? n(x.fwd) : fodPass ? pre(recv) : n(x.carrier_charge_paise ?? x.cost_paise);
    const courierGst = fwdBilled ? n(x.fwd_gst) : fodPass ? recv - courierPre : at(courierPre);
    const weightPre = wtBilled ? n(x.wt) : n(x.wd_extra), weightGst = wtBilled ? n(x.wt_gst) : at(weightPre);
    // RTO: the courier's bill once imported, else what the courier partner really took (rto/auto.ts)
    const rtoBilled = n(x.rto_lines) > 0;
    const rtoPre = rtoBilled ? n(x.rto) : n(x.rto_co_pre), rtoGst = rtoBilled ? n(x.rto_gst) : n(x.rto_co_gst);
    // a courier bill already lists these inside its own "other" lines
    const otherPre = fwdBilled ? 0 : n(x.xc_pre), otherGst = fwdBilled ? 0 : n(x.xc_gst);
    const messages = n(x.wa_msgs), aiSeconds = n(x.ai_secs);
    const msgPre = messages * costs.whatsappMsgPaise, aiPre = Math.round((aiSeconds * costs.aiCallMinutePaise) / 60);
    const coCourier = courierPre + courierGst, coWeight = weightPre + weightGst, coRto = rtoPre + rtoGst, coOther = otherPre + otherGst, coMessages = msgPre + at(msgPre), coAiCalls = aiPre + at(aiPre);
    const cost = coCourier + coWeight + coRto + coOther + coMessages + coAiCalls;
    // FoD weight charge: its GST is claimed (owner 2026-12-02). With fodPass it is already inside the courier GST above.
    const gstInFod = fodPass ? Math.min(at(n(x.wd_fod_extra)), courierGst) : at(n(x.wd_fod_extra));
    const gstIn = courierGst + weightGst + rtoGst + otherGst + at(msgPre) + at(aiPre) + (fodPass ? 0 : gstInFod);
    const freightPre = pre(sell), chCod = Math.min(Math.max(n(x.cod_sell), 0), Math.max(freightPre, 0)), coCod = fwdBilled || fodPass ? 0 : Math.min(Math.max(n(x.cod_cost), 0), Math.max(courierPre, 0));
    return {
      pre: { chFreight: freightPre - chCod, chCod, chWeight: pre(wdCharged), chRto: pre(rtoCharged), chOther: pre(chOther), chMessages: msg.base, chAiCalls: ai.base, coCourier: courierPre - coCod, coCod, coWeight: weightPre, coRto: rtoPre, coOther: otherPre, coMessages: msgPre, coAiCalls: aiPre },
      basis: fwdBilled ? "billed" : fodPass ? "fod" : x.carrier_charge_paise != null ? "confirmed" : "quoted",
      id: String(x.id), orgId: String(x.org_id), orderId: String(x.order_id), awb: (x.awb as string | null) ?? null, carrierName: String(x.carrier_name), serviceName: String(x.service_name),
      createdAt: new Date(x.created_at as string), fod: x.fod === true || String(x.fod) === "true", billed: n(x.fwd_lines) + n(x.wt_lines) > 0 || x.rto != null,
      chFreight, chWeight, chRto, chOther, chMessages, chAiCalls, charged, coCourier, coWeight, coRto, coOther, coMessages, coAiCalls, cost,
      gst, gstIn, gstInFod, gstNet: gst - gstIn, secureFund: securePre, profit: charged - cost - (gst - gstIn), messages, aiCredits: Math.max(n(x.ai_credits), 0), aiSeconds,
      pendingRecovery: n(x.wd_pending),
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
        coalesce(sum(r.discount_paise) filter (where l.kind = 'recharge_credit' and r.method = 'manual'), 0)::bigint as discounts,
        -- amount paid through each payment gateway (its charge is a cost)
        coalesce(sum(coalesce(r.paid_paise, r.payable_paise, r.amount_paise)) filter (where l.kind = 'recharge_credit' and r.method = 'razorpay'), 0)::bigint as paid_razorpay,
        coalesce(sum(coalesce(r.paid_paise, r.payable_paise, r.amount_paise)) filter (where l.kind = 'recharge_credit' and r.method = 'cashfree'), 0)::bigint as paid_cashfree
      from ledger_entries l join wallets w on w.id = l.wallet_id left join recharges r on l.kind = 'recharge_credit' and r.id = l.ref_id
      where l.kind in ('store_plan', 'store_fee', 'adjustment_credit', 'recharge_credit') ${sw(sql`l.created_at`)} ${org(sql`w.org_id`)}
      group by w.org_id`),
    db.execute(sql`select org_id, count(*)::int as open from weight_disputes where status in ('open', 'disputed') ${org(sql`org_id`)} group by org_id`),
    db.execute(sql`select org_id, (posted_paise - reserved_paise)::bigint as bal from wallets where true ${org(sql`org_id`)}`),
  ]);
  const C = await (await import("@/server/crm/sales")).commissionByOrg(range, orgId);
  const by = <T,>(r: unknown, f: (x: Q) => T) => new Map(rowsOf(r).map((x) => [String(x.org_id), f(x)]));
  const O = by(other, (x) => x), D = by(disputes, (x) => n(x.open)), W = by(wallets, (x) => n(x.bal));
  const S = new Map<string, ShipPnl[]>();
  for (const s of ships) S.set(s.orgId, [...(S.get(s.orgId) ?? []), s]);

  const rows: PnlRow[] = rowsOf(orgs).map((o) => {
    const id = String(o.id), list = S.get(id) ?? [], x = O.get(id);
    const sums = Object.fromEntries(SHIP_SUMS.map((k) => [k, list.reduce((t, s) => t + s[k], 0)])) as ShipSums;
    // Online Store plan + order fees, incl. GST, and the GST inside
    const storeIncome = Math.max(n(x?.store), 0), storeGst = storeIncome - pre(storeIncome);
    const manualDiscounts = n(x?.discounts), creditNotes = n(x?.credit_notes), salesCommission = C.get(id) ?? 0;
    const gatewayFees = gatewayFee(n(x?.paid_razorpay), costs.razorpayFeeBps, gstBps) + gatewayFee(n(x?.paid_cashfree), costs.cashfreeFeeBps, gstBps);
    return {
      ...sums, orgId: id, name: String(o.name ?? id),
      shipments: list.length, billedShipments: list.filter((s) => s.billed).length, lossShipments: list.filter((s) => s.profit < 0).length,
      marginPct: sums.charged > 0 ? Math.round((sums.profit * 1000) / sums.charged) / 10 : null,
      storeIncome, storeGst, manualDiscounts, creditNotes, salesCommission, gatewayFees, netProfit: sums.profit + storeIncome - storeGst - manualDiscounts - creditNotes - salesCommission - gatewayFees,
      gstTotal: sums.gst + storeGst, gstInTotal: sums.gstIn, gstPayable: sums.gst + storeGst - sums.gstIn,
      walletBalance: W.get(id) ?? 0, uncollected: Math.max(0, -(W.get(id) ?? 0)), openDisputes: D.get(id) ?? 0,
    };
  });
  rows.sort((a, b) => b.netProfit - a.netProfit);
  // the owner's own accounts are left out of the overall P&L (a single customer's own P&L still shows them)
  const ownIds = new Set(orgId ? [] : await ownAccountIds());
  const own = rows.filter((r) => ownIds.has(r.orgId));
  const counted = rows.filter((r) => !ownIds.has(r.orgId));
  const keys: Array<keyof PnlRow> = [...SHIP_SUMS, "shipments", "billedShipments", "lossShipments", "storeIncome", "storeGst", "manualDiscounts", "creditNotes", "salesCommission", "gatewayFees", "netProfit", "gstTotal", "gstInTotal", "gstPayable", "walletBalance", "uncollected", "openDisputes"];
  const total = { orgId: "all", name: "All customers", marginPct: null } as PnlRow;
  for (const k of keys) (total as Record<string, unknown>)[k] = counted.reduce((t, r) => t + (r[k] as number), 0);
  total.marginPct = total.charged > 0 ? Math.round((total.profit * 1000) / total.charged) / 10 : null;
  return { rows: counted, own, total, gstBps, costs };
}
