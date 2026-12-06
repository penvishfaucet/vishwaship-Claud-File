import "server-only";
import { sql } from "drizzle-orm";
import { getDb } from "@/server/db/client";
import { mobileHash } from "@/server/risk/partner-history";
import { AREA_MIN, PIN_MIN, type BuyerCounts, type PinCounts, type RtoRisk, rtoRiskOf } from "@/lib/rto-risk";

/**
 * RTO risk for a page of orders in a few queries (not one per order): the buyers' records by mobile number and the
 * delivery PINs' RTO rates, from Vishwaship's shipments plus the courier partners' records of our accounts
 * (partner_shipments, each AWB once). Aggregated counts only — never another client's orders or names.
 */
export type RiskOrder = { id: string; mobile?: string | null; pincode?: string | null; cod: boolean };

const rowsOf = <T,>(r: unknown) => ((r as { rows?: T[] }).rows ?? (r as T[])) as T[];
const cleanMobile = (m?: string | null) => { const x = String(m ?? "").replace(/\D/g, "").slice(-10); return /^[6-9]\d{9}$/.test(x) ? x : null; };
const cleanPin = (p?: string | null) => { const x = String(p ?? "").trim(); return /^[1-9]\d{5}$/.test(x) ? x : null; };
const list = (xs: string[]) => sql.join(xs.map((x) => sql`${x}`), sql`, `);

export async function orderRtoRisks(orders: RiskOrder[]): Promise<Map<string, RtoRisk>> {
  const out = new Map<string, RtoRisk>();
  if (!orders.length) return out;
  const mobiles = [...new Set(orders.map((o) => cleanMobile(o.mobile)).filter((x): x is string => !!x))];
  const pins = [...new Set(orders.map((o) => cleanPin(o.pincode)).filter((x): x is string => !!x))];
  const areas = [...new Set(pins.map((p) => p.slice(0, 3)))];
  const db = await getDb();
  const M = sql`right(regexp_replace(o.consignee->>'mobile', '\\D', '', 'g'), 10)`;
  const none = Promise.resolve([] as unknown);
  const hashOf = new Map(mobiles.map((m) => [mobileHash(m)!, m]));

  const [b1, b2, b3, p1, p2, a1, a2] = await Promise.all([
    mobiles.length ? db.execute(sql`
      select ${M} as k, count(*) filter (where s.status = 'delivered')::int as delivered,
        count(*) filter (where s.status in ('rto_initiated','rto_in_transit','rto_delivered'))::int as returned
      from orders o join shipments s on s.order_id = o.id and s.booking_status = 'confirmed'
      where o.direction = 'forward' and ${M} in (${list(mobiles)}) group by 1`) : none,
    mobiles.length ? db.execute(sql`
      select ${M} as k, count(*)::int as refused from cod_confirmations c join orders o on o.id = c.order_id
      where c.status = 'rejected' and ${M} in (${list(mobiles)}) group by 1`) : none,
    mobiles.length ? db.execute(sql`
      select p.mobile_hash as k, count(*) filter (where p.outcome = 'delivered')::int as delivered, count(*) filter (where p.outcome = 'rto')::int as returned
      from partner_shipments p where p.mobile_hash in (${list([...hashOf.keys()])}) and not exists (select 1 from shipments s where s.awb = p.awb) group by 1`) : none,
    pins.length ? db.execute(sql`
      select o.consignee->>'pincode' as k, count(*) filter (where s.status = 'delivered')::int as delivered,
        count(*) filter (where s.status in ('rto_initiated','rto_in_transit','rto_delivered'))::int as rto
      from shipments s join orders o on o.id = s.order_id
      where s.booking_status = 'confirmed' and o.direction = 'forward' and o.consignee->>'pincode' in (${list(pins)}) group by 1`) : none,
    pins.length ? db.execute(sql`
      select p.pincode as k, count(*) filter (where p.outcome = 'delivered')::int as delivered, count(*) filter (where p.outcome = 'rto')::int as rto
      from partner_shipments p where p.pincode in (${list(pins)}) and not exists (select 1 from shipments s where s.awb = p.awb) group by 1`) : none,
    areas.length ? db.execute(sql`
      select left(o.consignee->>'pincode', 3) as k, count(*) filter (where s.status = 'delivered')::int as delivered,
        count(*) filter (where s.status in ('rto_initiated','rto_in_transit','rto_delivered'))::int as rto
      from shipments s join orders o on o.id = s.order_id
      where s.booking_status = 'confirmed' and o.direction = 'forward' and left(o.consignee->>'pincode', 3) in (${list(areas)}) group by 1`) : none,
    areas.length ? db.execute(sql`
      select left(p.pincode, 3) as k, count(*) filter (where p.outcome = 'delivered')::int as delivered, count(*) filter (where p.outcome = 'rto')::int as rto
      from partner_shipments p where left(p.pincode, 3) in (${list(areas)}) and not exists (select 1 from shipments s where s.awb = p.awb) group by 1`) : none,
  ]);

  type R = { k: string; delivered?: number | string; returned?: number | string; rto?: number | string; refused?: number | string };
  const buyers = new Map<string, BuyerCounts>();
  const buyer = (k: string) => { let b = buyers.get(k); if (!b) buyers.set(k, (b = { delivered: 0, returned: 0, refused: 0 })); return b; };
  for (const r of rowsOf<R>(b1)) { const b = buyer(r.k); b.delivered += Number(r.delivered ?? 0); b.returned += Number(r.returned ?? 0); }
  for (const r of rowsOf<R>(b2)) buyer(r.k).refused += Number(r.refused ?? 0);
  for (const r of rowsOf<R>(b3)) { const m = hashOf.get(r.k); if (!m) continue; const b = buyer(m); b.delivered += Number(r.delivered ?? 0); b.returned += Number(r.returned ?? 0); }
  const sum = (...sets: unknown[]) => {
    const m = new Map<string, { delivered: number; rto: number }>();
    for (const set of sets) for (const r of rowsOf<R>(set)) { const x = m.get(r.k) ?? { delivered: 0, rto: 0 }; x.delivered += Number(r.delivered ?? 0); x.rto += Number(r.rto ?? 0); m.set(r.k, x); }
    return m;
  };
  const pinStat = sum(p1, p2), areaStat = sum(a1, a2);
  const pinOf = (pin: string | null): PinCounts | null => {
    if (!pin) return null;
    const p = pinStat.get(pin);
    if (p && p.delivered + p.rto >= PIN_MIN) return { ...p, scope: "pin" };
    const a = areaStat.get(pin.slice(0, 3));
    return a && a.delivered + a.rto >= AREA_MIN ? { ...a, scope: "area" } : null;
  };

  for (const o of orders) {
    const m = cleanMobile(o.mobile);
    const b = m ? buyers.get(m) ?? null : null;
    out.set(o.id, rtoRiskOf(o.cod, b && b.delivered + b.returned + b.refused > 0 ? b : null, pinOf(cleanPin(o.pincode))));
  }
  return out;
}
