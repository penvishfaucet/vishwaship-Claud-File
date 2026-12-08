/**
 * Rate Chart math (pure, no server code): zones, RTO from a priced quote, and the Flat (all-India average) rate.
 *
 * Never a loss:
 *   - Forward and RTO cells come from the same pricing engine as booking: cost × (1 + the client's margin), margin ≥ 0.
 *   - The Flat rate is the client's average over their own zone mix, never below the average courier cost over that
 *     mix + a safety margin (FLAT_SAFETY_BPS). Owner 2026-12-07: no longer lifted to the costliest zone's cost (that
 *     made the flat price too high for the client); instead booking charges a lane that costs more than the flat price
 *     at its actual cost (applyFlatPlan), so no single shipment is ever at a loss.
 */
import { guessPincode } from "./pincodes";

export type Zone = "A" | "B" | "C" | "D" | "E";

const METRO = new Set(["110", "400", "560", "600", "700", "500", "411", "380"]);
/** A metro pickup PIN: only these have a "metro to metro" zone C (owner 2026-12-08: hidden for other pickups). */
export const isMetroPin = (pin: string) => METRO.has(pin.slice(0, 3));
/**
 * Delhi NCR (Delhi, Faridabad, Gurugram, Noida / Ghaziabad): couriers price it as one city (owner 2026-12-08: from
 * Faridabad, Gurugram cost the same as Faridabad itself), so a lane inside NCR is zone A and zone B is the region around it.
 */
const NCR = new Set(["110", "121", "122", "201"]);
export const isNcrPin = (pin: string) => NCR.has(pin.slice(0, 3));
const isNeJk = (pin: string) => /^(78|79|18|19)/.test(pin) || pin.startsWith("744");

/** Zone of a lane, the way Indian courier rate cards define it. */
export function zoneOf(origin: string, dest: string): Zone {
  if (isNeJk(dest)) return "E";
  if (origin.slice(0, 3) === dest.slice(0, 3)) return "A";
  if (isNcrPin(origin) && isNcrPin(dest)) return "A";
  const so = guessPincode(origin).state, sd = guessPincode(dest).state;
  if (so && so === sd) return "B";
  if (isRegional(origin, dest)) return "B";
  if (METRO.has(origin.slice(0, 3)) && METRO.has(dest.slice(0, 3))) return "C";
  return "D";
}

/** Two big cities per state (head-office PINs) — a "within state" sample destination for any pickup PIN. */
const STATE_PINS: Record<string, string[]> = {
  "Delhi": ["110092", "110001"], "Haryana": ["122001", "132001"], "Punjab": ["141001", "143001"], "Chandigarh": ["140301", "141001"],
  "Himachal Pradesh": ["171001", "176001"], "Jammu & Kashmir": ["190001", "180001"], "Ladakh": ["194101", "190001"],
  "Uttar Pradesh": ["226001", "208001"], "Uttarakhand": ["248001", "249401"], "Rajasthan": ["302001", "342001"], "Gujarat": ["380001", "395003"],
  "Maharashtra": ["400001", "411001"], "Goa": ["403001", "403601"], "Madhya Pradesh": ["452001", "462001"], "Chhattisgarh": ["492001", "490001"],
  "Telangana": ["500001", "506002"], "Andhra Pradesh": ["520001", "530001"], "Karnataka": ["560001", "570001"], "Tamil Nadu": ["600001", "641001"],
  "Kerala": ["682001", "695001"], "West Bengal": ["700001", "734001"], "Sikkim": ["737101", "734001"], "Odisha": ["751001", "753001"],
  "Assam": ["781001", "786001"], "Bihar": ["800001", "842001"], "Jharkhand": ["834001", "831001"],
};

/**
 * One-city states and UTs have no "other city" in the state: their within-state / regional lane is the
 * neighbouring city that courier rate cards put in the same zone (Delhi → Gurgaon / Noida / Faridabad).
 */
const REGION_PINS: Record<string, string[]> = { "Delhi": NCR_REGION_PINS(), "Chandigarh": ["160062", "134109"] };
/** Zone B samples for an NCR pickup: the region around NCR (Panipat, Meerut, Karnal, Chandigarh), never NCR itself. */
function NCR_REGION_PINS() { return ["132103", "250001", "132001", "160017"]; }

/** Neighbouring cities courier rate cards zone together (Delhi ↔ Gurgaon / Noida / Faridabad), either way round. */
function isRegional(a: string, b: string): boolean {
  const near = (x: string, y: string) => { const st = isNcrPin(x) ? "Delhi" : guessPincode(x).state; return !!st && (REGION_PINS[st] ?? []).some((p) => p.slice(0, 3) === y.slice(0, 3)); };
  return near(a, b) || near(b, a);
}

/** Zone names as shown to clients (Shipmozo-style). */
export const ZONE_LABELS: Record<Zone, string> = {
  A: "Within city", B: "Within state / nearby region", C: "Metro to metro", D: "Rest of India", E: "North East, J&K",
};

/**
 * Zone matrix for a pickup PIN: every state's big cities with the zone a parcel from this pickup falls in
 * (the usual rate-card rule; a courier may zone a lane its own way, which Zone search shows).
 */
export function zoneMatrix(origin: string): Array<{ state: string; city: string; pin: string; zone: Zone }> {
  if (!/^[1-9]\d{5}$/.test(origin)) return [];
  const order = "ABCDE";
  return MATRIX_CITIES.map(([state, city, pin]) => ({ state, city, pin, zone: zoneOf(origin, pin) }))
    .sort((x, y) => order.indexOf(x.zone) - order.indexOf(y.zone) || x.state.localeCompare(y.state) || x.city.localeCompare(y.city));
}

/** Big cities per state / UT for the zone matrix (head-office PINs). */
export const MATRIX_CITIES: Array<[string, string, string]> = [
  ["Delhi", "New Delhi", "110001"], ["Haryana", "Gurugram", "122001"], ["Haryana", "Faridabad", "121001"], ["Haryana", "Panipat", "132103"],
  ["Uttar Pradesh", "Noida", "201301"], ["Uttar Pradesh", "Lucknow", "226001"], ["Uttar Pradesh", "Kanpur", "208001"], ["Uttar Pradesh", "Varanasi", "221001"],
  ["Uttarakhand", "Dehradun", "248001"], ["Uttarakhand", "Haridwar", "249401"], ["Punjab", "Ludhiana", "141001"], ["Punjab", "Amritsar", "143001"],
  ["Chandigarh", "Chandigarh", "160017"], ["Himachal Pradesh", "Shimla", "171001"], ["Rajasthan", "Jaipur", "302001"], ["Rajasthan", "Jodhpur", "342001"],
  ["Gujarat", "Ahmedabad", "380001"], ["Gujarat", "Surat", "395003"], ["Maharashtra", "Mumbai", "400001"], ["Maharashtra", "Pune", "411001"],
  ["Maharashtra", "Nagpur", "440001"], ["Goa", "Panaji", "403001"], ["Madhya Pradesh", "Indore", "452001"], ["Madhya Pradesh", "Bhopal", "462001"],
  ["Chhattisgarh", "Raipur", "492001"], ["Telangana", "Hyderabad", "500001"], ["Andhra Pradesh", "Vijayawada", "520001"], ["Andhra Pradesh", "Visakhapatnam", "530001"],
  ["Karnataka", "Bengaluru", "560001"], ["Karnataka", "Mysuru", "570001"], ["Tamil Nadu", "Chennai", "600001"], ["Tamil Nadu", "Coimbatore", "641001"],
  ["Kerala", "Kochi", "682001"], ["Kerala", "Thiruvananthapuram", "695001"], ["West Bengal", "Kolkata", "700001"], ["West Bengal", "Siliguri", "734001"],
  ["Odisha", "Bhubaneswar", "751001"], ["Bihar", "Patna", "800001"], ["Jharkhand", "Ranchi", "834001"], ["Jharkhand", "Jamshedpur", "831001"],
  ["Assam", "Guwahati", "781001"], ["Tripura", "Agartala", "799001"], ["Meghalaya", "Shillong", "793001"], ["Manipur", "Imphal", "795001"],
  ["Sikkim", "Gangtok", "737101"], ["Jammu & Kashmir", "Jammu", "180001"], ["Jammu & Kashmir", "Srinagar", "190001"], ["Ladakh", "Leh", "194101"],
  ["Andaman & Nicobar", "Port Blair", "744101"],
];

/** A PIN in the pickup's state but another city (or its regional neighbour), or null when the state is unknown. */
export function withinStatePin(origin: string): string | null {
  return zoneSamplePins(origin, "B")[0] ?? null;
}

/** Big-city sample PINs for zones C, D and E (head-office PINs, served by every national courier). */
const METRO_PINS = ["400001", "560001", "600001", "700001", "110001", "500001"];
const ROI_PINS = ["302001", "452001", "226001", "800001", "751001", "641001"];
const NEJK_PINS = ["781001", "180001", "190001", "799001"];

/**
 * Sample delivery PINs for one zone from this pickup, best first (owner 2026-12-08: every courier must show all five
 * zones). The Rate Chart asks the first; a courier that does not serve it is asked the next, so a "-" means the courier
 * serves none of them. `configured` (Admin → zone settings) goes first when set.
 */
export function zoneSamplePins(origin: string, zone: Zone, configured?: string): string[] {
  const st = guessPincode(origin).state;
  const pfx = origin.slice(0, 3);
  const otherCity = (p: string) => p.slice(0, 3) !== pfx;
  const otherState = (p: string) => otherCity(p) && (!st || guessPincode(p).state !== st);
  if (zone === "A") return [origin];
  if (zone === "C" && !isMetroPin(origin)) return []; // no metro-to-metro lane from a non-metro pickup
  const cfg = configured && /^[1-9]\d{5}$/.test(configured) ? [configured] : [];
  const list = zone === "B" && isNcrPin(origin) ? [...cfg, ...NCR_REGION_PINS(), ...(st ? STATE_PINS[st] ?? [] : [])].filter((p) => !isNcrPin(p))
    : zone === "B" ? [...cfg, ...(st ? STATE_PINS[st] ?? [] : []), ...(st ? REGION_PINS[st] ?? [] : [])].filter(otherCity)
    : [...cfg, ...(zone === "C" ? METRO_PINS : zone === "D" ? ROI_PINS : NEJK_PINS)].filter(otherState);
  return [...new Set(list)].slice(0, 4);
}

/** Where orders usually go when the client has too little history (percent per zone). Admin can change it. */
export const DEFAULT_ZONE_MIX: Record<Zone, number> = { A: 10, B: 20, C: 20, D: 40, E: 10 };

/** The client's own zone mix from their recent orders (origin → destination PINs); null below `min` orders. */
export function zoneMixFrom(lanes: Array<{ origin: string; dest: string }>, min = 20): Record<Zone, number> | null {
  const valid = lanes.filter((l) => /^[1-9]\d{5}$/.test(l.origin) && /^[1-9]\d{5}$/.test(l.dest));
  if (valid.length < min) return null;
  const n: Record<Zone, number> = { A: 0, B: 0, C: 0, D: 0, E: 0 };
  for (const l of valid) n[zoneOf(l.origin, l.dest)]++;
  const pct = {} as Record<Zone, number>;
  for (const z of Object.keys(n) as Zone[]) pct[z] = Math.round((n[z] / valid.length) * 1000) / 10;
  return pct;
}

type Line = { code: string; costPreTax: number; sellPreTax: number };

/**
 * RTO charge for a priced forward quote, incl. GST — the same rule Vishwaship uses to estimate an RTO charge
 * (src/server/rto/charges.ts): the quote's RTO line when the courier gives one, otherwise the forward freight + fuel.
 * Returns the client's price and Vishwaship's cost.
 */
export function rtoOf(lines: Line[], gstBps: number): { sell: number; cost: number } {
  const sum = (codes: string[], k: "costPreTax" | "sellPreTax") => lines.filter((l) => codes.includes(l.code)).reduce((t, l) => t + l[k], 0);
  const withGst = (x: number) => Math.round((x * (10_000 + gstBps)) / 10_000);
  const codes = sum(["rto"], "sellPreTax") > 0 ? ["rto"] : ["freight", "fuel"];
  return { sell: withGst(sum(codes, "sellPreTax")), cost: withGst(sum(codes, "costPreTax")) };
}

/** Whole rupees, rounded up (a chart price never rounds below the real rate). */
export const ceilRupee = (paise: number) => Math.ceil(paise / 100) * 100;

/** Flat rate safety margin over the average courier cost of the client's zone mix (500 = 5%). */
export const FLAT_SAFETY_BPS = 500;

/**
 * Flat (all-India) rate for one courier service and weight: the client's average price over their zone mix, never
 * below the average courier cost over that mix + FLAT_SAFETY_BPS (`floor`). Zones the courier does not serve are left
 * out. A lane costing more than the flat price is charged at its own cost at booking (applyFlatPlan).
 */
export function flatRate(cells: Array<{ zone: Zone; sell: number; cost: number }>, mix: Record<Zone, number>): { flat: number; average: number; floor: number } | null {
  const served = cells.filter((c) => c.sell > 0);
  if (!served.length) return null;
  const weight = served.reduce((t, c) => t + (mix[c.zone] ?? 0), 0);
  const average = weight > 0
    ? served.reduce((t, c) => t + c.sell * (mix[c.zone] ?? 0), 0) / weight
    : served.reduce((t, c) => t + c.sell, 0) / served.length;
  const avgCost = weight > 0
    ? served.reduce((t, c) => t + c.cost * (mix[c.zone] ?? 0), 0) / weight
    : served.reduce((t, c) => t + c.cost, 0) / served.length;
  const floor = Math.ceil((avgCost * (10_000 + FLAT_SAFETY_BPS)) / 10_000);
  return { flat: ceilRupee(Math.max(average, floor)), average: Math.round(average), floor };
}

/** Flat plan: the Flat rate slab for a chargeable weight — the smallest chart slab that covers it, else none. */
export function flatSlab(slabs: number[], chargeableGrams: number): number | null {
  return [...slabs].sort((a, b) => a - b).find((s) => s >= chargeableGrams) ?? null;
}

type Priced = { lines: Array<{ code: string; costPreTax: number; sellPreTax: number }>; sellingSubtotal: number; gst: number; total: number; gstBps: number; costPreTax: number };

/**
 * Flat plan at booking: the client pays the Flat (all-India) rate for this courier and weight slab instead of the zone
 * price, plus the COD charge when it is a COD order. Never below Vishwaship's actual cost for this very shipment
 * — so a costlier-than-usual lane is never shipped at a loss. GST once on the result.
 * The difference goes on the largest non-COD line, so the breakdown still adds up exactly.
 */
export function applyFlatPlan<T extends Priced>(p: T, flatInclGst: number): T {
  const cod = p.lines.filter((l) => l.code === "cod_fee").reduce((t, l) => t + l.sellPreTax, 0);
  const flatPre = Math.round((flatInclGst * 10_000) / (10_000 + p.gstBps));
  const target = Math.max(flatPre + cod, p.costPreTax);
  const delta = target - p.sellingSubtotal;
  const lines = p.lines.map((l) => ({ ...l }));
  const main = lines.filter((l) => l.code !== "cod_fee").sort((a, b) => b.sellPreTax - a.sellPreTax)[0] ?? lines[0];
  if (main) main.sellPreTax += delta;
  const gst = Math.round((target * p.gstBps) / 10_000);
  return { ...p, lines, sellingSubtotal: target, gst, total: target + gst };
}
