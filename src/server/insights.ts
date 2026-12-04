import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { carrierKey } from "@/lib/carrier-key";
import { mobileHash } from "@/server/risk/partner-history";

/**
 * Delivery insights from Vishwaship's own shipment history (all clients, aggregated — never another
 * client's orders or names):
 *  - per courier, for a delivery PIN: delivered vs returned (RTO) on finished shipments, and how many booked
 *    shipments the courier actually picked up; a PIN with too few shipments falls back to its 3-digit area.
 *    The same courier booked through different courier partners counts as one (see carrierKey).
 *  - per buyer mobile number: how often they accepted delivery vs refused / returned, and a COD risk level.
 * Both also count the courier partners' own records of our accounts' past shipments (partner_shipments: Shiprocket
 * order list, panel exports), each AWB once — a shipment booked through Vishwaship is counted from shipments only.
 * Courier partner scores (where a partner's rate reply carries them) come with the quote itself, not from here.
 */
const MIN_PIN = 5, MIN_AREA = 5;
/** A booked shipment counts for the pickup ratio once it is this old (a fresh booking is not "missed" yet). */
const PICKUP_GRACE_DAYS = 2;
export type CarrierStat = {
  carrierCode: string; carrierName: string; delivered: number; rto: number; finished: number; deliveredPct: number; rtoPct: number;
  /** Booked shipments old enough to have been picked up, and how many were. pickupPct null when none. */
  pickupDue: number; pickedUp: number; pickupPct: number | null;
  scope: "pin" | "area";
};
export type CodRisk = "new" | "low" | "medium" | "high";
export type BuyerStat = {
  orders: number; finished: number; delivered: number; returned: number; codOrders: number; codDelivered: number; codReturned: number; codRejectedOnWhatsapp: number;
  acceptPct: number | null; label: "new" | "trusted" | "watch" | "risky";
  /** COD only: delivered vs returned / refused (incl. cancelled on WhatsApp COD confirmation). */
  codRisk: CodRisk;
};

const DELIVERED = sql`'delivered'`;
const RETURNED = sql`'rto_initiated','rto_in_transit','rto_delivered'`;
/** Still waiting for the courier to collect the parcel. */
const NOT_PICKED = sql`'booked','pickup_pending'`;

type Row = { carrier_key: string; carrier_name: string; delivered: number | string; rto: number | string; pickup_due: number | string; picked: number | string };
const pct = (a: number, b: number) => (b ? Math.round((a * 1000) / b) / 10 : 0);
const rowsOf = <T,>(r: unknown) => ((r as { rows?: T[] }).rows ?? (r as T[])) as T[];

/** Small server-side cache: the same PIN / buyer is looked up again and again while a client picks a courier. */
const TTL_MS = 5 * 60_000;
const cache = new Map<string, { at: number; v: unknown }>();
async function cached<T>(key: string, load: () => Promise<T>): Promise<T> {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.v as T;
  const v = await load();
  if (cache.size > 2000) cache.clear();
  cache.set(key, { at: Date.now(), v });
  return v;
}
/** Tests only. */
export const _clearInsightsCache = () => cache.clear();

/** COD risk from a buyer's COD history: share of COD orders returned or refused. One bad order alone is "medium". */
export function codRiskOf(codDelivered: number, codBad: number): CodRisk {
  const n = codDelivered + codBad;
  if (!n) return "new";
  const bad = codBad / n;
  if (n >= 2 && bad >= 0.5) return "high";
  if (bad >= 0.2) return "medium";
  return "low";
}

/** Courier delivery, RTO and pickup rates for a delivery PIN (falls back to the PIN's 3-digit area). Keyed by carrierKey. */
export function pinInsights(pin: string): Promise<Record<string, CarrierStat>> {
  if (!/^[1-9]\d{5}$/.test(pin)) return Promise.resolve({});
  return cached(`pin:${pin}`, async () => {
    const db = await getDb();
    const q = (where: ReturnType<typeof sql>) => db.execute(sql`
      select regexp_replace(s.carrier_code, '^(sm|sr|vl|sx)-', '') as carrier_key, max(s.carrier_name) as carrier_name,
        count(*) filter (where s.status = ${DELIVERED})::int as delivered,
        count(*) filter (where s.status in (${RETURNED}))::int as rto,
        count(*) filter (where s.status <> 'cancelled' and (s.status not in (${NOT_PICKED}) or s.created_at < now() - make_interval(days => ${PICKUP_GRACE_DAYS})))::int as pickup_due,
        count(*) filter (where s.status not in (${NOT_PICKED}) and s.status <> 'cancelled')::int as picked
      from shipments s join orders o on o.id = s.order_id
      where s.booking_status = 'confirmed' and o.direction = 'forward' and ${where}
      group by 1`);
    // the courier partners' records of our accounts (not booked through Vishwaship)
    const p = (where: ReturnType<typeof sql>) => db.execute(sql`
      select p.carrier_key, max(p.carrier_name) as carrier_name,
        count(*) filter (where p.outcome = 'delivered')::int as delivered,
        count(*) filter (where p.outcome = 'rto')::int as rto,
        count(*) filter (where p.outcome <> 'cancelled' and (p.picked or p.booked_at < now() - make_interval(days => ${PICKUP_GRACE_DAYS})))::int as pickup_due,
        count(*) filter (where p.picked and p.outcome <> 'cancelled')::int as picked
      from partner_shipments p
      where ${where} and not exists (select 1 from shipments s where s.awb = p.awb)
      group by 1`);
    const merge = (a: Row[], b: Row[]) => {
      const m = new Map<string, Row>();
      for (const r of [...a, ...b]) {
        const k = carrierKey(r.carrier_key), o = m.get(k);
        m.set(k, o ? { carrier_key: k, carrier_name: o.carrier_name, delivered: +o.delivered + +r.delivered, rto: +o.rto + +r.rto, pickup_due: +o.pickup_due + +r.pickup_due, picked: +o.picked + +r.picked } : { ...r, carrier_key: k });
      }
      return [...m.values()];
    };
    const pinW = sql`o.consignee->>'pincode' = ${pin}`, areaW = sql`left(o.consignee->>'pincode', 3) = ${pin.slice(0, 3)}`;
    const [a1, a2, b1, b2] = await Promise.all([q(pinW), q(areaW), p(sql`p.pincode = ${pin}`), p(sql`left(p.pincode, 3) = ${pin.slice(0, 3)}`)]);
    const pinRows = merge(rowsOf<Row>(a1), rowsOf<Row>(b1)).filter((r) => r.carrier_key !== "unknown");
    const areaRows = merge(rowsOf<Row>(a2), rowsOf<Row>(b2)).filter((r) => r.carrier_key !== "unknown");
    const out: Record<string, CarrierStat> = {};
    const add = (r: Row, scope: "pin" | "area") => {
      const d = Number(r.delivered), x = Number(r.rto), f = d + x, due = Number(r.pickup_due), up = Number(r.picked);
      const key = carrierKey(r.carrier_key);
      out[key] = { carrierCode: key, carrierName: r.carrier_name, delivered: d, rto: x, finished: f, deliveredPct: pct(d, f), rtoPct: pct(x, f), pickupDue: due, pickedUp: up, pickupPct: due ? pct(up, due) : null, scope };
    };
    for (const r of areaRows) if (Number(r.delivered) + Number(r.rto) >= MIN_AREA) add(r, "area");
    for (const r of pinRows) if (Number(r.delivered) + Number(r.rto) >= MIN_PIN) add(r, "pin");
    return out;
  });
}

/** A buyer's record by mobile number (last 10 digits) across Vishwaship. */
export function buyerInsights(mobile: string): Promise<BuyerStat | null> {
  const m = String(mobile ?? "").replace(/\D/g, "").slice(-10);
  if (!/^[6-9]\d{9}$/.test(m)) return Promise.resolve(null);
  return cached(`buyer:${m}`, async () => {
    const db = await getDb();
    const r = await db.execute(sql`
      select
        count(distinct o.id)::int as orders,
        count(*) filter (where s.status = ${DELIVERED})::int as delivered,
        count(*) filter (where s.status in (${RETURNED}))::int as returned,
        count(distinct o.id) filter (where o.cod_amount_paise > 0)::int as cod_orders,
        count(*) filter (where o.cod_amount_paise > 0 and s.status = ${DELIVERED})::int as cod_delivered,
        count(*) filter (where o.cod_amount_paise > 0 and s.status in (${RETURNED}))::int as cod_returned,
        (select count(*)::int from cod_confirmations c join orders o2 on o2.id = c.order_id
          where c.status = 'rejected' and right(regexp_replace(o2.consignee->>'mobile', '\\D', '', 'g'), 10) = ${m}) as rejected
      from orders o left join shipments s on s.order_id = o.id and s.booking_status = 'confirmed'
      where o.direction = 'forward' and right(regexp_replace(o.consignee->>'mobile', '\\D', '', 'g'), 10) = ${m}`);
    const row = (rowsOf<Record<string, number>>(r)[0] ?? {}) as Record<string, number>;
    const ph = await db.execute(sql`
      select count(*)::int as orders,
        count(*) filter (where p.outcome = 'delivered')::int as delivered,
        count(*) filter (where p.outcome = 'rto')::int as returned,
        count(*) filter (where p.cod)::int as cod_orders,
        count(*) filter (where p.cod and p.outcome = 'delivered')::int as cod_delivered,
        count(*) filter (where p.cod and p.outcome = 'rto')::int as cod_returned
      from partner_shipments p
      where p.mobile_hash = ${mobileHash(m)} and not exists (select 1 from shipments s where s.awb = p.awb)`);
    const pr = (rowsOf<Record<string, number>>(ph)[0] ?? {}) as Record<string, number>;
    const n = (k: string) => Number(row[k] ?? 0) + Number(pr[k] ?? 0);
    const delivered = n("delivered"), returned = n("returned"), finished = delivered + returned;
    const rejected = Number(row.rejected ?? 0);
    const codDelivered = n("cod_delivered"), codReturned = n("cod_returned");
    const acceptPct = finished ? pct(delivered, finished + rejected) : rejected ? 0 : null;
    // one bad experience alone is a "watch", not a verdict
    const events = finished + rejected;
    const label: BuyerStat["label"] = acceptPct === null ? "new" : acceptPct >= 80 ? "trusted" : acceptPct >= 50 || events < 2 ? "watch" : "risky";
    return { orders: n("orders"), finished, delivered, returned, codOrders: n("cod_orders"), codDelivered, codReturned, codRejectedOnWhatsapp: rejected, acceptPct, label, codRisk: codRiskOf(codDelivered, codReturned + rejected) };
  });
}
