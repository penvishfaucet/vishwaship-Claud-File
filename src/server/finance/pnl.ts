import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";

/**
 * Profit & loss per customer and overall (Admin only — figures include Vishwaship's own costs).
 *
 * Wallet based: what the customer actually paid into the wallet, minus everything it cost Vishwaship.
 *
 * Money received (incl. GST, as credited to the wallet):
 *   - gateway recharges (Razorpay / Cashfree …)
 *   - manual UPI recharges — the full wallet credit; the discount given is an expense below
 *   - staff wallet credits (manual payments booked by staff) minus staff wallet debits
 * Expenses:
 *   - courier: the courier's actual final charge (after weight discrepancy / RTO, entered by Admin or reported
 *     by the courier), else the quoted cost — pre-GST, since the courier's GST comes back as input credit
 *   - manual payment discounts given on manual UPI recharges
 *   - credit notes credited to the wallet (given away)
 *   - WhatsApp messages sent through Vishwaship's account (provider rate per message, Admin setting)
 *   - AI NDR calls placed through Vishwaship's Bolna account (provider rate per minute, Admin setting)
 *   - GST payable on what the customer used (shipping, weight charges, notification credits)
 * Profit = money received − expenses. Unused wallet balance is part of the money received; it is shown alongside.
 * Cancelled shipments are left out (their charge was refunded to the wallet).
 */
export type PnlRow = {
  orgId: string; name: string;
  // money received
  gatewayRecharges: number; manualRecharges: number; staffCredits: number; staffDebits: number; received: number;
  // expenses
  courierCost: number; quotedCost: number; carrierExtra: number; manualDiscounts: number; creditNotes: number;
  whatsappCost: number; whatsappMessages: number; aiCallCost: number; aiCallSeconds: number; gstPayable: number; expenses: number;
  profit: number; marginPct: number | null;
  // per-shipment margin and money flow (information)
  shipments: number; shippingGross: number; shippingRevenue: number; shippingMargin: number;
  weightNet: number; consumed: number; walletBalance: number; fodFreight: number; openDisputes: number; lossShipments: number;
};
export type PnlRange = { from: Date; to: Date } | null;

/** What Vishwaship pays its providers (pre-GST paise): one WhatsApp message, one minute of AI calling. */
export type ProviderCosts = { whatsappMsgPaise: number; aiCallMinutePaise: number };
export const PROVIDER_COSTS_KEY = "pnl_provider_costs";
export const PROVIDER_COSTS_DEFAULT: ProviderCosts = { whatsappMsgPaise: 0, aiCallMinutePaise: 0 };
export const providerCosts = async (): Promise<ProviderCosts> => ({ ...PROVIDER_COSTS_DEFAULT, ...(await getSetting<Partial<ProviderCosts>>(PROVIDER_COSTS_KEY, PROVIDER_COSTS_DEFAULT)).value });

type Q = Record<string, string | number | null>;
const rowsOf = (r: unknown) => (((r as { rows?: Q[] }).rows ?? (r as Q[])) as Q[]);
const n = (v: unknown) => Number(v ?? 0) || 0;

export async function pnlByOrg(range: PnlRange, orgId?: string): Promise<{ rows: PnlRow[]; total: PnlRow; gstBps: number; costs: ProviderCosts }> {
  const db = await getDb();
  const [gstBps, costs] = await Promise.all([getSetting<number>("gst_bps", 1800).then((s) => Number(s.value) || 1800), providerCosts()]);
  const pre = (paise: number) => Math.round((paise * 10_000) / (10_000 + gstBps));
  const sw = (col: ReturnType<typeof sql>) => range ? sql`and ${col} >= ${range.from} and ${col} <= ${range.to}` : sql``;
  const org = (col: ReturnType<typeof sql>) => orgId ? sql`and ${col} = ${orgId}` : sql``;

  const [orgs, ships, ledger, recharges, credits, disputes, wallets, wa, calls] = await Promise.all([
    db.execute(sql`select id, coalesce(nullif(business_name, ''), name) as name from orgs where true ${org(sql`id`)}`),
    db.execute(sql`
      select s.org_id,
        count(*)::int as shipments,
        coalesce(sum(s.sell_paise), 0)::bigint as sell,
        coalesce(sum(coalesce(s.carrier_charge_paise, s.cost_paise)), 0)::bigint as cost,
        coalesce(sum(s.cost_paise), 0)::bigint as quoted,
        coalesce(sum(greatest(coalesce(s.carrier_charge_paise, s.cost_paise) - s.cost_paise, 0)), 0)::bigint as extra,
        coalesce(sum(case when s.freight_payer = 'receiver' then s.receiver_freight_paise else 0 end), 0)::bigint as fod,
        count(*) filter (where (s.sell_paise + case when s.freight_payer = 'receiver' then s.receiver_freight_paise else 0 end) * 10000 / (10000 + ${gstBps}) < coalesce(s.carrier_charge_paise, s.cost_paise))::int as loss
      from shipments s
      where s.booking_status = 'confirmed' and s.status <> 'cancelled' ${sw(sql`s.created_at`)} ${org(sql`s.org_id`)}
      group by s.org_id`),
    db.execute(sql`
      select w.org_id, l.kind, coalesce(l.ref_type, '') as ref_type, coalesce(sum(l.amount_paise), 0)::bigint as amt
      from ledger_entries l join wallets w on w.id = l.wallet_id
      where l.kind in ('recharge_credit', 'weight_charge', 'weight_reversal', 'adjustment_credit', 'adjustment_debit', 'reserve_settle', 'credits_purchase', 'refund_credit', 'refund_debit')
        ${sw(sql`l.created_at`)} ${org(sql`w.org_id`)}
      group by w.org_id, l.kind, coalesce(l.ref_type, '')`),
    // recharge credits split by method, with the manual discount given
    db.execute(sql`
      select w.org_id, coalesce((r.method = 'manual')::int, 0) as manual, coalesce(sum(l.amount_paise), 0)::bigint as amt, coalesce(sum(r.discount_paise), 0)::bigint as discount
      from ledger_entries l join wallets w on w.id = l.wallet_id left join recharges r on r.id = l.ref_id
      where l.kind = 'recharge_credit' ${sw(sql`l.created_at`)} ${org(sql`w.org_id`)}
      group by w.org_id, coalesce((r.method = 'manual')::int, 0)`),
    db.execute(sql`select org_id, coalesce(sum(gst_paise), 0)::bigint as gst from credit_entries where kind = 'purchase' ${sw(sql`created_at`)} ${org(sql`org_id`)} group by org_id`),
    db.execute(sql`select org_id, count(*)::int as open from weight_disputes where status in ('open', 'disputed') ${org(sql`org_id`)} group by org_id`),
    db.execute(sql`select org_id, (posted_paise - reserved_paise)::bigint as bal from wallets where true ${org(sql`org_id`)}`),
    // messages sent through Vishwaship's WhatsApp account (the client's own account and demo mode cost Vishwaship nothing)
    db.execute(sql`select org_id, count(*)::int as msgs from whatsapp_messages
      where is_demo = false and credits_charged > 0 and status in ('sent', 'delivered', 'read') ${sw(sql`created_at`)} ${org(sql`org_id`)} group by org_id`),
    // connected AI NDR calls through Vishwaship's Bolna account (credits > 0; the client's own Bolna is free to Vishwaship)
    db.execute(sql`select org_id, coalesce(sum((request_payload->'aiCall'->>'durationSec')::numeric), 0)::bigint as secs from ndr_cases
      where request_payload->'aiCall'->>'state' = 'completed' and coalesce((request_payload->'aiCall'->>'credits')::numeric, 0) > 0
        ${sw(sql`created_at`)} ${org(sql`org_id`)} group by org_id`),
  ]);

  const by = <T,>(r: unknown, f: (x: Q) => T) => new Map(rowsOf(r).map((x) => [String(x.org_id), f(x)]));
  const S = by(ships, (x) => x), CG = by(credits, (x) => n(x.gst)), D = by(disputes, (x) => n(x.open)), W = by(wallets, (x) => n(x.bal));
  const WA = by(wa, (x) => n(x.msgs)), AI = by(calls, (x) => n(x.secs));
  const L = new Map<string, Record<string, number>>();
  for (const x of rowsOf(ledger)) {
    const k = String(x.org_id); const m = L.get(k) ?? {};
    m[String(x.kind)] = (m[String(x.kind)] ?? 0) + n(x.amt);
    m[`${x.kind}:${x.ref_type}`] = (m[`${x.kind}:${x.ref_type}`] ?? 0) + n(x.amt);
    L.set(k, m);
  }
  const R = new Map<string, { gateway: number; manual: number; discount: number }>();
  for (const x of rowsOf(recharges)) {
    const k = String(x.org_id); const m = R.get(k) ?? { gateway: 0, manual: 0, discount: 0 };
    if (n(x.manual) === 1) { m.manual += n(x.amt); m.discount += n(x.discount); } else m.gateway += n(x.amt);
    R.set(k, m);
  }

  const rows: PnlRow[] = rowsOf(orgs).map((o) => {
    const id = String(o.id), s = S.get(id), l = L.get(id) ?? {}, rc = R.get(id) ?? { gateway: 0, manual: 0, discount: 0 };
    // money received
    const staffCredits = l["adjustment_credit:staff"] ?? 0;
    const creditNotes = (l.adjustment_credit ?? 0) - staffCredits; // credit notes and other non-staff credits
    const staffDebits = -(l.adjustment_debit ?? 0); // debits are stored negative
    const received = rc.gateway + rc.manual + staffCredits - staffDebits;
    // usage and GST
    const shippingGross = n(s?.sell), shippingRevenue = pre(shippingGross), courierCost = n(s?.cost);
    const weightNet = -(l.weight_charge ?? 0) - (l.weight_reversal ?? 0); // charges are negative, reversals positive
    const gstPayable = shippingGross - shippingRevenue + Math.max(weightNet, 0) - pre(Math.max(weightNet, 0)) + (CG.get(id) ?? 0);
    const whatsappMessages = WA.get(id) ?? 0, aiCallSeconds = AI.get(id) ?? 0;
    const whatsappCost = whatsappMessages * costs.whatsappMsgPaise;
    const aiCallCost = Math.round((aiCallSeconds * costs.aiCallMinutePaise) / 60);
    const expenses = courierCost + rc.discount + creditNotes + whatsappCost + aiCallCost + gstPayable;
    const profit = received - expenses;
    const consumed = -((l.reserve_settle ?? 0) + (l.weight_charge ?? 0) + (l.credits_purchase ?? 0) + (l.adjustment_debit ?? 0) + (l.refund_debit ?? 0)) - (l.weight_reversal ?? 0) - (l.refund_credit ?? 0);
    return {
      orgId: id, name: String(o.name ?? id),
      gatewayRecharges: rc.gateway, manualRecharges: rc.manual, staffCredits, staffDebits, received,
      courierCost, quotedCost: n(s?.quoted), carrierExtra: n(s?.extra), manualDiscounts: rc.discount, creditNotes,
      whatsappCost, whatsappMessages, aiCallCost, aiCallSeconds, gstPayable, expenses,
      profit, marginPct: received > 0 ? Math.round((profit * 1000) / received) / 10 : null,
      shipments: n(s?.shipments), shippingGross, shippingRevenue, shippingMargin: shippingRevenue - courierCost,
      weightNet, consumed, walletBalance: W.get(id) ?? 0, fodFreight: n(s?.fod), openDisputes: D.get(id) ?? 0, lossShipments: n(s?.loss),
    };
  });
  rows.sort((a, b) => b.profit - a.profit);
  const keys: Array<keyof PnlRow> = ["gatewayRecharges", "manualRecharges", "staffCredits", "staffDebits", "received", "courierCost", "quotedCost", "carrierExtra", "manualDiscounts", "creditNotes",
    "whatsappCost", "whatsappMessages", "aiCallCost", "aiCallSeconds", "gstPayable", "expenses", "profit", "shipments", "shippingGross", "shippingRevenue", "shippingMargin",
    "weightNet", "consumed", "walletBalance", "fodFreight", "openDisputes", "lossShipments"];
  const total = { orgId: "all", name: "All customers", marginPct: null } as PnlRow;
  for (const k of keys) (total as Record<string, unknown>)[k] = rows.reduce((t, r) => t + (r[k] as number), 0);
  total.marginPct = total.received > 0 ? Math.round((total.profit * 1000) / total.received) / 10 : null;
  return { rows, total, gstBps, costs };
}

/**
 * Admin enters the courier's actual final charge (pre-GST, after weight discrepancy / RTO) per AWB, one per line:
 * "AWB, amount in ₹". Returns what was updated and the lines that could not be matched.
 */
export function parseFinalCharges(text: string) {
  const ok: Array<{ awb: string; paise: number }> = [], bad: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = /^([A-Za-z0-9-]{4,40})[\s,;\t]+₹?\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)$/.exec(line);
    const paise = m ? Math.round(Number(m[2].replace(/,/g, "")) * 100) : NaN;
    if (!m || !Number.isFinite(paise) || paise < 0) bad.push(line); else ok.push({ awb: m[1], paise });
  }
  return { ok, bad };
}
