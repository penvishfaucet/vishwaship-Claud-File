import type { ProviderQuoteComponent } from "@/server/pricing/engine";
import type { PackageInput } from "./types";

/**
 * The owner's Blue Dart contract card (annexures of the signed agreement, read 2026-12-30). ₹ before GST. Blue Dart has no
 * rate API. Fuel surcharge and CAF change every month on bluedart.com, so they are Service settings with a month: without
 * the current month's figures there is no rate at all, never an old one.
 *
 * Where the contract leaves a doubt the dearer reading is priced, until a real bill says otherwise (each one is named below).
 */
export type BdRegion = "N" | "E" | "W" | "S" | "NE" | "JK";
export type BdPlace = { pin: string; state?: string | null; district?: string | null };
export type BdService = "AIR" | "SURFACE";

const REGION: Record<BdRegion, string[]> = {
  N: ["himachal pradesh", "punjab", "haryana", "uttarakhand", "uttaranchal", "uttar pradesh", "rajasthan", "delhi", "new delhi", "chandigarh"],
  E: ["bihar", "odisha", "orissa", "west bengal", "jharkhand"],
  W: ["maharashtra", "madhya pradesh", "gujarat", "chhattisgarh", "chattisgarh", "goa", "daman and diu", "dadra and nagar haveli", "dadra and nagar haveli and daman and diu", "the dadra and nagar haveli and daman and diu"],
  S: ["karnataka", "tamil nadu", "kerala", "andhra pradesh", "telangana", "puducherry", "pondicherry"],
  NE: ["nagaland", "mizoram", "manipur", "meghalaya", "arunachal pradesh", "tripura", "sikkim", "assam"],
  JK: ["jammu and kashmir", "jammu kashmir", "ladakh"],
};
const stateKey = (s: string | null | undefined) => String(s ?? "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z]+/g, " ").trim();

/** null = not in the contract's region table (Andaman, Lakshadweep) or the state is not known: no rate. */
export function bdRegion(p: BdPlace): BdRegion | null {
  if (/^744/.test(p.pin) || /^68255/.test(p.pin)) return null;
  const s = stateKey(p.state);
  return (Object.keys(REGION) as BdRegion[]).find((r) => REGION[r].includes(s)) ?? null;
}

/* ---------------- monthly surcharges ---------------- */

export interface BdSurcharges {
  fuelAirPct: number; fuelSurfacePct: number; cafPct: number;
  /** Fuel is also charged on CAF and IDC (dearer reading, default). */
  fuelOnAll: boolean;
  /** General price increase on the card's rates, in %. */
  increasePct: number;
  /** ÷ for the volumetric weight of e-com surface parcels: 2700 (contract's surface rule, dearer) or 5000. */
  ecomSurfaceDivisor: 2700 | 5000;
}
/** The contract's rates run to 31 December 2026; Blue Dart announced +9–12% from 1 January 2027. */
const CARD_YEAR = 2026, ANNOUNCED_INCREASE_PCT = 12;

const pct = (v: unknown, max = 300) => { if (v === null || v === undefined || String(v).trim() === "") return null; const n = Number(v); return Number.isFinite(n) && n >= 0 && n <= max ? n : null; };
export const istMonth = (now = new Date()) => new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 7);

export function bdSurcharges(cfg: Record<string, unknown>, now = new Date()): { ok: true; value: BdSurcharges } | { ok: false; reason: string } {
  const month = istMonth(now);
  const air = pct(cfg.bdFuelAir), surface = pct(cfg.bdFuelSurface), caf = pct(cfg.bdCaf);
  if (cfg.bdMonth !== month || air === null || surface === null || caf === null) return { ok: false, reason: `Blue Dart fuel surcharge and CAF for ${month} are not saved yet` };
  const saved = pct(cfg.bdIncrease, 100);
  return { ok: true, value: {
    fuelAirPct: air, fuelSurfacePct: surface, cafPct: caf, fuelOnAll: cfg.bdFuelOnAll !== false,
    increasePct: saved ?? (Number(month.slice(0, 4)) > CARD_YEAR ? ANNOUNCED_INCREASE_PCT : 0),
    ecomSurfaceDivisor: String(cfg.bdEcomDivisor) === "5000" ? 5000 : 2700,
  } };
}

/* ---------------- shared arithmetic ---------------- */

const paise = (rs: number) => Math.round(rs * 100);
const share = (amount: number, p: number) => Math.round((amount * p) / 100);
const raise = (rs: number, s: BdSurcharges) => paise(rs * (1 + s.increasePct / 100));
const boxVolGrams = (p: PackageInput, divisor: number) => ((p.lengthMm / 10) * (p.breadthMm / 10) * (p.heightMm / 10) * 1000) / divisor;

/** IDC (air only), CAF and fuel on `base` = freight and the other movement charges. */
function surcharges(base: number, service: BdService, s: BdSurcharges): ProviderQuoteComponent[] {
  const idc = service === "AIR" ? share(base, 5) : 0, caf = share(base, s.cafPct);
  const fuelPct = service === "AIR" ? s.fuelAirPct : s.fuelSurfacePct;
  return [
    { code: "fuel" as const, label: `Fuel surcharge ${fuelPct}%`, amount: share(s.fuelOnAll ? base + idc + caf : base, fuelPct) },
    { code: "other" as const, label: `CAF ${s.cafPct}%`, amount: caf },
    { code: "other" as const, label: "IDC 5%", amount: idc },
  ].filter((c) => c.amount > 0);
}
/** Valuable cargo handling: value above ₹50,000 per kg → the higher of ₹500 and 0.5%. */
const vchc = (valuePaise: number, kg: number): ProviderQuoteComponent[] =>
  valuePaise > 50_000_00 * kg ? [{ code: "handling", label: "Valuable cargo handling", amount: Math.max(500_00, share(valuePaise, 0.5)) }] : [];

export type BdPriced = { components: ProviderQuoteComponent[]; chargeableGrams: number; zone: string };
const total = (c: ProviderQuoteComponent[]) => c.reduce((t, x) => t + x.amount, 0);
export const bdTotal = (p: BdPriced) => total(p.components);

/* ---------------- B2C e-com ---------------- */

const ECOM = { AIR: { city: 33, region: 39, metro: 55, india: 62, far: 69 }, SURFACE: { city: 33, region: 35, metro: 41, india: 45, far: 50 } };
type EcomZone = keyof typeof ECOM.AIR;
export const ECOM_ZONE_LABEL: Record<EcomZone, string> = { city: "Intra city", region: "Intra region", metro: "Metro to metro", india: "Rest of India", far: "North East / J&K" };
const METRO = /^(110|400|700|600|560|500)/;

/** Doubts priced at the dearer lane: "city" needs the same district and PIN area; metro pairs inside one region pay Metro. */
export function ecomZone(from: BdPlace, to: BdPlace): EcomZone | null {
  const f = bdRegion(from), t = bdRegion(to);
  if (!f || !t) return null;
  if ([f, t].some((r) => r === "NE" || r === "JK")) return "far";
  if (from.pin.slice(0, 3) === to.pin.slice(0, 3) && (from.pin === to.pin || (!!from.district && stateKey(from.district) === stateKey(to.district)))) return "city";
  if (METRO.test(from.pin) && METRO.test(to.pin)) return "metro";
  return f === t ? "region" : "india";
}

export const ECOM_COD_MAX_PAISE = 50_000_00;
export function priceEcom(service: BdService, zone: EcomZone, p: PackageInput, s: BdSurcharges, o: { codPaise: number; valuePaise: number }): BdPriced {
  const vol = boxVolGrams(p, service === "AIR" ? 5000 : s.ecomSurfaceDivisor);
  const slabs = Math.max(1, Math.ceil(Math.max(p.actualWeightGrams, vol) / 500 - 1e-9));
  const freight = raise(ECOM[service][zone], s) * slabs;
  const cod = o.codPaise > 0 ? Math.max(45_00, share(o.codPaise, 2.5)) : 0;
  return {
    zone: ECOM_ZONE_LABEL[zone], chargeableGrams: slabs * 500,
    components: [{ code: "freight", label: "Freight", amount: freight }, ...surcharges(freight, service, s), ...vchc(Math.max(o.valuePaise, o.codPaise), slabs / 2),
      ...(cod ? [{ code: "cod_fee" as const, label: "COD charge", amount: cod }] : [])],
  };
}

/* ---------------- B2B cargo ---------------- */

const B2B_RATE: Record<BdService, number[]> = { AIR: [51, 80, 88, 100, 125], SURFACE: [13, 17, 19, 20, 33] };
const B2B_ZONE: Record<string, number> = {
  "N-N": 1, "E-N": 3, "N-W": 2, "N-S": 3, "N-NE": 5, "JK-N": 2, "E-E": 1, "E-W": 3, "E-S": 4, "E-NE": 2, "E-JK": 5,
  "W-W": 1, "S-W": 2, "NE-W": 5, "JK-W": 5, "S-S": 1, "NE-S": 5, "JK-S": 5, "NE-NE": 1, "JK-NE": 5, "JK-JK": 1,
};
export const b2bZone = (f: BdRegion, t: BdRegion) => B2B_ZONE[`${f}-${t}`] ?? B2B_ZONE[`${t}-${f}`];
const RAS_STATES = ["bihar", "jharkhand", "kerala", "jammu and kashmir", "jammu kashmir", "ladakh"];

/** Extended delivery location: km from the Blue Dart centre; "unknown" distance cannot be priced. */
export type BdEdl = { edl: false } | { edl: true; km: number | null };
const EDL_ROWS: Array<{ km: number; rs: number[] }> = [{ km: 50, rs: [550, 990, 1100, 1375, 1650] }, { km: 100, rs: [825, 1210, 1375, 1650, 1925] }];
export function edlRupees(e: BdEdl, kg: number, far: boolean): number | null {
  if (!e.edl) return 0;
  if (far) return Math.max(3000, 15 * kg);
  const row = e.km === null ? null : EDL_ROWS.find((r) => e.km! <= r.km);
  const col = [100, 250, 500, 1000, 1500].findIndex((x) => kg <= x);
  return row && col >= 0 ? row.rs[col] : null;
}

export function priceB2b(service: BdService, from: BdPlace, to: BdPlace, packages: PackageInput[], s: BdSurcharges, o: { valuePaise: number; edl: BdEdl }): (BdPriced & { pending?: string }) | null {
  const f = bdRegion(from), t = bdRegion(to);
  if (!f || !t) return null;
  const divisor = service === "AIR" ? 5000 : 2700;
  const actual = packages.reduce((n, p) => n + p.actualWeightGrams * p.count, 0);
  const vol = packages.reduce((n, p) => n + boxVolGrams(p, divisor) * p.count, 0);
  const kg = Math.max(10, Math.ceil(Math.max(actual, vol) / 1000 - 1e-9));
  const zone = b2bZone(f, t);
  const freight = Math.max(Math.round(raise(B2B_RATE[service][zone - 1], s) * kg), raise(service === "AIR" ? 280 : 180, s));
  const ras = [from, to].some((p) => RAS_STATES.includes(stateKey(p.state))) ? paise(4 * kg) : 0;
  // oversize / overweight, per box
  const osow = packages.reduce((n, p) => {
    const boxKg = Math.max(p.actualWeightGrams, boxVolGrams(p, divisor)) / 1000;
    const rs = service === "AIR" ? (Math.max(p.lengthMm, p.breadthMm, p.heightMm) > 1200 || boxKg > 70 ? 1500 : 0) : boxKg > 200 ? 3500 : boxKg > 70 ? 300 : boxKg > 32 ? 100 : 0;
    return n + paise(rs) * p.count;
  }, 0);
  const edlRs = edlRupees(o.edl, kg, t === "NE" || t === "JK");
  const edl = paise(edlRs ?? 0);
  // ECC is due for Delhi and for goods passing through Delhi: every docket with an end in the North or J&K is taken to pass it
  const ecc = [f, t].some((r) => r === "N" || r === "JK") ? paise(kg <= 50 ? 80 : kg <= 100 ? 130 : 180) : 0;
  const components = ([
    { code: "freight", label: "Freight", amount: freight },
    { code: "oda", label: "Remote area surcharge", amount: ras },
    { code: "oda", label: "Extended delivery location", amount: edl },
    { code: "handling", label: "Oversize / overweight box", amount: osow },
    ...surcharges(freight + ras + edl + osow, service, s),
    { code: "docket", label: "Docket charge", amount: 170_00 },
    { code: "other", label: "Environment compensation charge", amount: ecc },
    { code: "fov", label: "Owner's risk (FOV)", amount: Math.max(110_00, share(o.valuePaise, 0.2)) },
    ...vchc(o.valuePaise, kg),
  ] satisfies ProviderQuoteComponent[]).filter((c) => c.amount > 0);
  return { components, chargeableGrams: kg * 1000, zone: `Zone ${zone} (${f}–${t})`, ...(edlRs === null ? { pending: "the extended-delivery distance of this PIN is not confirmed by Blue Dart" } : {}) };
}
