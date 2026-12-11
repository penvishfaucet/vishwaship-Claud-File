import "server-only";
import { type LinkPricing, getQuotes, getSetting } from "@/server/quotes/service";
import { carrierKey } from "@/lib/carrier-key";
import { MATRIX_CITIES, type Zone, ZONE_LABELS, zoneOf, zoneSamplePins } from "@/lib/rate-chart";
import { getDb, schema } from "@/server/db/client";
import { guessPincode } from "@/lib/pincodes";

export interface ZoneCheckRow {
  carrierName: string;
  serviceName: string;
  /** The zone this courier prices the lane at (its lane cost equals its cost to that zone's sample city), or null. */
  zone: Zone | null;
  /** This account's price for the lane (incl. GST), exactly as booking shows it. */
  pricePaise: number;
  etaDays: number | null;
}

export interface ZoneCheck {
  mode: "B2C" | "B2B";
  origin: { pin: string; city?: string; state?: string };
  dest: { pin: string; city?: string; state?: string };
  grams: number;
  /** The usual rate-card zone (city / state / metro / rest of India / NE-J&K). */
  ruleZone: Zone;
  /** The zone most couriers put this lane in, when the live rates show it. */
  courierZone: Zone | null;
  rows: ZoneCheckRow[];
}

const ZONES: Zone[] = ["A", "B", "C", "D", "E"];
const PIN = /^[1-9]\d{5}$/;

/**
 * Zone search (owner 2026-12-08): which zone a pickup → delivery PIN pair falls in. Couriers zone lanes their own way
 * (Haridwar → Delhi is "within region" for some), so besides the usual rule this asks the couriers: the lane's cost is
 * compared with each zone's sample-city cost (the same cities as the Rate Chart), per courier. Prices shown are this
 * account's own booking prices (orgId null = the website's default prices), so they equal the calculator and the PDF.
 */
export async function zoneCheck(mode: "B2C" | "B2B", origin: string, dest: string, orgId: string | null, grams = mode === "B2C" ? 500 : 20_000, linkPricing?: LinkPricing): Promise<ZoneCheck | { error: string }> {
  if (!PIN.test(origin)) return { error: "Enter a 6-digit pickup PIN code." };
  if (!PIN.test(dest)) return { error: "Enter a 6-digit delivery PIN code." };
  const pkg = mode === "B2C"
    ? [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: grams }]
    : [{ count: 1, lengthMm: 400, breadthMm: 400, heightMm: 400, actualWeightGrams: grams }];
  const req = (to: string) => ({ mode, originPincode: origin, destinationPincode: to, paymentType: "prepaid" as const, declaredValue: 100_000, direction: "forward" as const, packages: pkg });
  const cost = (to: string) => getQuotes(req(to), orgId, { persist: false, flat: false, markupBps: 0, partnerPick: false }).then((r) => r.offers).catch(() => []);
  // the first two sample cities per zone (a courier that skips the first is matched on the second)
  const samples = ZONES.flatMap((z) => zoneSamplePins(origin, z).slice(0, z === "A" ? 1 : 2).map((pin) => ({ zone: z, pin })));
  const [sell, laneCost, ...zoneCosts] = await Promise.all([
    getQuotes(req(dest), orgId, { persist: false, ...(linkPricing ? { linkPricing } : {}) }).then((r) => r.offers).catch(() => []),
    cost(dest),
    ...samples.map((s) => cost(s.pin)),
  ]);
  const key = (o: { carrierCode: string; serviceName: string }) => `${o.carrierCode}|${o.serviceName}`;
  const laneBy = new Map(laneCost.map((o) => [key(o), o.costPreTax]));
  const zoneOfOffer = (k: string): Zone | null => {
    const c = laneBy.get(k);
    if (c == null) return null;
    for (const z of ZONES) for (let i = 0; i < samples.length; i++) {
      if (samples[i].zone !== z) continue;
      const hit = zoneCosts[i].find((o) => key(o) === k);
      if (hit && hit.costPreTax === c) return z;
    }
    return null;
  };
  // cheapest service per courier, at this account's price
  const best = new Map<string, (typeof sell)[number]>();
  for (const o of sell) { const k = carrierKey(o.carrierCode) + "|" + o.carrierName; const b = best.get(k); if (!b || o.total < b.total) best.set(k, o); }
  const rows: ZoneCheckRow[] = [...best.values()].sort((a, b) => a.total - b.total)
    .map((o) => ({ carrierName: o.carrierName, serviceName: o.serviceName, zone: zoneOfOffer(key(o)), pricePaise: o.total, etaDays: o.etaDays ?? null }));
  const votes = new Map<Zone, number>();
  for (const r of rows) if (r.zone) votes.set(r.zone, (votes.get(r.zone) ?? 0) + 1);
  const courierZone = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  return { mode, origin: { pin: origin, ...guessPincode(origin) }, dest: { pin: dest, ...guessPincode(dest) }, grams, ruleZone: zoneOf(origin, dest), courierZone, rows };
}

export { ZONE_LABELS };

export interface CityZone { state: string; city: string; pin: string; zone: Zone; byCouriers: boolean }
interface CityZonesCache { at: string; mode: "B2C" | "B2B"; origin: string; cities: CityZone[] }
const CITY_TTL_MS = 12 * 3600_000;
const cityKey = (mode: string, origin: string) => `city_zones_v2:${mode}:${origin}`;

/** The saved courier zone of every matrix city from this pickup (12 h), or null. */
export async function readCityZones(mode: "B2C" | "B2B", origin: string): Promise<CityZone[] | null> {
  const c = (await getSetting<CityZonesCache | null>(cityKey(mode, origin), null)).value;
  return c && Date.now() - Date.parse(c.at) < CITY_TTL_MS ? c.cities : null;
}

/**
 * Zone matrix from the couriers' own zoning (owner 2026-12-08: Haridwar → Delhi is zone B with every courier, not
 * "rest of India"): each big city's courier cost is matched with the zone sample cities' costs, courier by courier, and
 * the zone most couriers charge wins. Costs only (the margin does not change a zone); saved for 12 h. ~30 s.
 */
export async function cityZones(mode: "B2C" | "B2B", origin: string): Promise<CityZone[]> {
  if (!PIN.test(origin)) return [];
  const grams = mode === "B2C" ? 500 : 20_000;
  const pkg = mode === "B2C"
    ? [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: grams }]
    : [{ count: 1, lengthMm: 400, breadthMm: 400, heightMm: 400, actualWeightGrams: grams }];
  let running = 0; const queue: Array<() => void> = [];
  const limited = <T,>(fn: () => Promise<T>) => new Promise<T>((resolve, reject) => {
    const go = () => { running++; fn().then(resolve, reject).finally(() => { running--; queue.shift()?.(); }); };
    if (running < 8) go(); else queue.push(go);
  });
  const cost = (to: string) => limited(() => getQuotes({ mode, originPincode: origin, destinationPincode: to, paymentType: "prepaid", declaredValue: 100_000, direction: "forward", packages: pkg }, null, { persist: false, flat: false, markupBps: 0, partnerPick: false })
    .then((r) => r.offers).catch(() => []));
  const samples = ZONES.flatMap((z) => zoneSamplePins(origin, z).slice(0, z === "A" ? 1 : 2).map((pin) => ({ zone: z, pin })));
  const [sampleCosts, cityCosts] = await Promise.all([Promise.all(samples.map((s) => cost(s.pin))), Promise.all(MATRIX_CITIES.map(([, , pin]) => cost(pin)))]);
  const key = (o: { carrierCode: string; serviceName: string }) => `${o.carrierCode}|${o.serviceName}`;
  const zoneCost = new Map<string, Map<number, Set<Zone>>>(); // service → cost → zones at that cost
  samples.forEach((s, i) => { for (const o of sampleCosts[i]) { const m = zoneCost.get(key(o)) ?? new Map<number, Set<Zone>>(); zoneCost.set(key(o), m); m.set(o.costPreTax, (m.get(o.costPreTax) ?? new Set<Zone>()).add(s.zone)); } });
  const cities: CityZone[] = MATRIX_CITIES.map(([state, city, pin], i) => {
    const rule = zoneOf(origin, pin);
    const votes = new Map<Zone, number>();
    for (const o of cityCosts[i]) for (const z of zoneCost.get(key(o))?.get(o.costPreTax) ?? []) votes.set(z, (votes.get(z) ?? 0) + 1);
    const top = Math.max(0, ...votes.values());
    if (!top) return { state, city, pin, zone: rule, byCouriers: false };
    const best = ZONES.filter((z) => votes.get(z) === top);
    return { state, city, pin, zone: best.includes(rule) ? rule : best[0], byCouriers: true };
  });
  const order = "ABCDE";
  cities.sort((x, y) => order.indexOf(x.zone) - order.indexOf(y.zone) || x.state.localeCompare(y.state) || x.city.localeCompare(y.city));
  if (cities.some((c) => c.byCouriers)) {
    const value: CityZonesCache = { at: new Date().toISOString(), mode, origin, cities };
    const db = await getDb();
    await db.insert(schema.pricingSettings).values({ key: cityKey(mode, origin), value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  }
  return cities;
}

/** "Zone B: New Delhi, Gurugram, ..." lines for the PDF. */
export function cityZoneLines(cities: CityZone[]): string[] {
  return ZONES.map((z) => ({ z, list: cities.filter((c) => c.zone === z).map((c) => c.city) }))
    .filter((x) => x.list.length).map((x) => `Zone ${x.z} (${ZONE_LABELS[x.z]}): ${x.list.join(", ")}.`);
}
