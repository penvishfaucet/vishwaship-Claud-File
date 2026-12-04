import type { ProviderQuoteComponent } from "@/server/pricing/engine";
import type { PackageInput } from "./types";

/**
 * Shypfy B2B contract rate card, courier-wise ("Shypfy B2B Rate Card Courier Wise", from 1 Nov; file from the owner
 * 2026-12-04). Rupees per kg, origin zone → destination zone, plus each courier's per-docket charges. GST extra (18%).
 * The matrices below are generated from the sheet (no hand-typed figures); the rules are transcribed from its notes.
 *
 * Zones: N1 Delhi NCR · N2 Haryana, Punjab, Rajasthan, UP · N3 HP, Uttarakhand · N4 Jammu, Srinagar · C1 Indore, Bhopal ·
 * C2 rest of MP, Chhattisgarh · W1 Mumbai, Ahmedabad, Pune · W2 rest of Maharashtra, Goa, Gujarat, DNH, Daman & Diu ·
 * S1 Hyderabad, Bengaluru, Chennai · S2 Telangana, AP, Karnataka · S3 rest of Tamil Nadu · S4 Kerala · E1 Kolkata, Ranchi ·
 * E2 Bihar, Jharkhand, Odisha, West Bengal · NE1 Guwahati · NE2 North East, Leh, Ladakh, rest of J&K.
 *
 * Profit guard: a PIN whose district may fall in two zones (e.g. Thane: Mumbai or rest of Maharashtra), or whose district
 * is unknown, is priced at the dearer zone. A PIN in no zone (Andaman, Lakshadweep, unknown state) gets no rate.
 */
export const ZONES = ["N1", "N2", "N3", "N4", "C1", "C2", "W1", "W2", "S1", "S2", "S3", "S4", "E1", "E2", "NE1", "NE2"] as const;
export type Zone = (typeof ZONES)[number];
export type CourierKey = "delhivery" | "xpressbees" | "movin";

const MATRIX: Record<CourierKey, Record<Zone, number[]>> = {
  delhivery: {
    N1: [8, 8, 8, 8, 11, 11, 11.6, 11.6, 11.6, 11.6, 11.6, 11.6, 13.1, 13.1, 21.8, 21.8],
    N2: [8, 8, 8, 8, 11, 11, 11.6, 11.6, 11.6, 11.6, 11.6, 11.6, 13.1, 13.1, 21.8, 21.8],
    N3: [8, 8, 8, 8, 11, 11, 11.6, 11.6, 11.6, 11.6, 11.6, 11.6, 13.1, 13.1, 21.8, 21.8],
    N4: [8, 8, 8, 8, 11, 11, 11.6, 11.6, 11.6, 11.6, 11.6, 11.6, 13.1, 13.1, 21.8, 21.8],
    C1: [9.9, 9.9, 9.9, 9.9, 8, 8, 12.8, 12.8, 10.2, 10.2, 10.2, 10.2, 13.1, 13.1, 19.2, 19.2],
    C2: [9.9, 9.9, 9.9, 9.9, 8, 8, 12.8, 12.8, 10.2, 10.2, 10.2, 10.2, 13.1, 13.1, 19.2, 19.2],
    W1: [10.5, 10.5, 10.5, 10.5, 11.6, 11.6, 8.7, 8.7, 10.8, 10.8, 10.8, 10.8, 13.9, 13.9, 20.5, 20.5],
    W2: [10.5, 10.5, 10.5, 10.5, 11.6, 11.6, 8.7, 8.7, 10.8, 10.8, 10.8, 10.8, 13.9, 13.9, 20.5, 20.5],
    S1: [11.5, 11.5, 11.5, 11.5, 14.8, 14.8, 12.3, 12.3, 7.5, 7.5, 7.5, 7.5, 14.5, 14.5, 21.1, 21.1],
    S2: [11.5, 11.5, 11.5, 11.5, 14.8, 14.8, 12.3, 12.3, 7.5, 7.5, 7.5, 7.5, 14.5, 14.5, 21.1, 21.1],
    S3: [11.5, 11.5, 11.5, 11.5, 14.8, 14.8, 12.3, 12.3, 7.5, 7.5, 7.5, 7.5, 14.5, 14.5, 21.1, 21.1],
    S4: [11.5, 11.5, 11.5, 11.5, 14.8, 14.8, 12.3, 12.3, 7.5, 7.5, 7.5, 7.5, 14.5, 14.5, 21.1, 21.1],
    E1: [13.1, 13.1, 13.1, 13.1, 16.8, 16.8, 14.8, 14.8, 13, 13, 13, 13, 8, 8, 16.1, 16.1],
    E2: [13.1, 13.1, 13.1, 13.1, 16.8, 16.8, 14.8, 14.8, 13, 13, 13, 13, 8, 8, 16.1, 16.1],
    NE1: [21, 21, 21, 21, 19.7, 19.7, 20.4, 20.4, 21.1, 21.1, 21.1, 21.1, 15.5, 15.5, 14.3, 14.3],
    NE2: [21, 21, 21, 21, 19.7, 19.7, 20.4, 20.4, 21.1, 21.1, 21.1, 21.1, 15.5, 15.5, 14.3, 14.3],
  },
  xpressbees: {
    N1: [6.49, 6.49, 7.33, 7.89, 7.89, 8.46, 7.89, 8.46, 10.16, 10.73, 10.73, 11.29, 10.16, 11.29, 15.8, 24.82],
    N2: [7.89, 7.33, 9.03, 9.03, 10.16, 11.29, 10.16, 11.29, 12.41, 13.54, 13.54, 15.74, 13.54, 14.67, 19.18, 27.08],
    N3: [7.89, 7.89, 9.03, 9.6, 11.29, 12.41, 11.29, 12.41, 13.54, 14.11, 14.11, 16.36, 14.67, 17.49, 19.18, 28.21],
    N4: [8.46, 9.03, 9.03, 7.89, 12.41, 13.54, 12.41, 13.54, 14.11, 15.24, 15.24, 17.49, 15.24, 16.25, 20.31, 28.21],
    C1: [9.03, 9.03, 10.16, 12.41, 6.77, 7.33, 7.33, 7.33, 9.03, 9.03, 9.03, 11.29, 10.16, 10.16, 14.67, 18.05],
    C2: [11.29, 12.41, 12.98, 12.98, 7.89, 7.33, 7.89, 7.89, 10.66, 11.85, 11.85, 14.11, 13.54, 15.24, 18.05, 27.65],
    W1: [9.03, 9.03, 10.16, 12.41, 7.33, 9.03, 6.49, 7.33, 9.03, 10.16, 10.16, 11.29, 11.29, 11.29, 15.8, 20.31],
    W2: [11.29, 12.41, 12.98, 12.98, 9.03, 10.16, 7.89, 7.89, 10.66, 11.85, 11.85, 14.67, 14.11, 15.24, 18.05, 27.65],
    S1: [9.03, 9.03, 10.16, 11.29, 9.03, 10.16, 7.89, 9.03, 6.49, 6.77, 6.77, 7.89, 10.16, 10.16, 14.67, 18.05],
    S2: [12.41, 12.98, 13.54, 13.54, 10.16, 12.41, 10.16, 11.29, 7.89, 7.33, 7.33, 9.03, 14.11, 15.24, 19.18, 27.65],
    S3: [12.41, 12.98, 13.54, 13.54, 10.16, 12.41, 10.16, 11.29, 7.89, 7.33, 7.33, 9.03, 14.11, 15.24, 19.18, 27.65],
    S4: [12.41, 13.54, 14.11, 15.24, 10.66, 12.98, 10.73, 11.85, 7.33, 7.89, 7.89, 7.33, 14.11, 16.36, 19.18, 28.21],
    E1: [9.03, 9.03, 9.03, 12.41, 9.03, 10.16, 9.03, 10.16, 9.03, 9.03, 9.03, 10.16, 6.77, 7.89, 11.29, 14.67],
    E2: [10.16, 10.16, 10.16, 13.54, 9.03, 10.16, 9.03, 10.16, 10.16, 10.16, 10.16, 11.29, 7.89, 7.89, 11.29, 14.67],
    NE1: [14.67, 18.05, 19.18, 20.31, 14.67, 16.36, 14.67, 16.36, 15.24, 18.05, 18.05, 19.18, 14.11, 18.05, 14.11, 20.31],
    NE2: [26.51, 28.21, 29.34, 30.46, 27.08, 28.21, 27.08, 28.21, 26.51, 28.21, 28.21, 29.34, 18.05, 20.31, 18.05, 24.82],
  },
  movin: {
    C1: [9.22, 9.22, 9.79, 9.79, 8.27, 8.51, 9.22, 9.22, 9.79, 9.79, 11.83, 11.83, 9.79, 9.46, 21.29, 26.02],
    C2: [9.46, 9.46, 10.64, 10.64, 8.51, 8.51, 9.46, 9.22, 9.46, 9.79, 10.64, 10.64, 9.46, 9.22, 26.02, 26.02],
    E1: [10.64, 10.64, 14.96, 14.96, 9.79, 9.46, 11.83, 11.83, 10.64, 10.64, 14.96, 14.96, 8.27, 8.51, 9.46, 9.79],
    E2: [9.79, 9.79, 11.83, 11.83, 9.46, 9.22, 10.64, 10.64, 9.79, 10.64, 14.96, 14.96, 8.51, 8.51, 9.79, 10.64],
    N1: [8.27, 8.51, 9.22, 9.22, 9.22, 9.46, 9.79, 10.64, 11.83, 11.83, 21.29, 21.29, 10.64, 9.79, 21.29, 26.02],
    N2: [8.51, 8.51, 9.46, 9.46, 9.22, 9.46, 9.79, 10.64, 11.83, 11.83, 21.29, 21.29, 10.64, 9.79, 26.02, 26.02],
    N3: [9.22, 9.46, 9.22, 9.22, 9.79, 10.64, 11.83, 11.83, 21.29, 21.29, 26.02, 26.02, 14.96, 11.83, 26.02, 26.02],
    N4: [9.22, 9.46, 9.22, 9.22, 9.79, 10.64, 11.83, 11.83, 21.29, 21.29, 26.02, 26.02, 14.96, 11.83, 26.02, 26.02],
    NE1: [21.29, 26.02, 26.02, 26.02, 21.29, 26.02, 21.29, 26.02, 21.29, 26.02, 26.02, 26.02, 9.46, 9.79, 9.22, 9.46],
    NE2: [26.02, 26.02, 26.02, 26.02, 26.02, 26.02, 26.02, 26.02, 26.02, 26.02, 26.02, 26.02, 9.79, 10.64, 9.46, 9.46],
    S1: [11.83, 11.83, 21.29, 21.29, 9.79, 9.46, 9.46, 9.46, 8.51, 8.51, 9.22, 9.22, 10.64, 9.79, 21.29, 26.02],
    S2: [11.83, 11.83, 21.29, 21.29, 9.79, 9.79, 9.46, 9.46, 8.51, 9.22, 9.22, 9.22, 10.64, 10.64, 26.02, 26.02],
    S3: [21.29, 21.29, 26.02, 26.02, 11.83, 10.64, 9.79, 9.79, 9.22, 9.22, 8.27, 8.27, 14.96, 14.96, 26.02, 26.02],
    S4: [21.29, 21.29, 26.02, 26.02, 11.83, 10.64, 9.79, 9.79, 9.22, 9.22, 8.27, 8.27, 14.96, 14.96, 26.02, 26.02],
    W1: [9.79, 9.79, 11.83, 11.83, 9.22, 9.46, 8.27, 8.51, 9.46, 9.46, 9.79, 9.79, 11.83, 10.64, 21.29, 26.02],
    W2: [10.64, 10.64, 11.83, 11.83, 9.22, 9.22, 8.51, 8.51, 9.46, 9.46, 9.79, 9.79, 11.83, 10.64, 26.02, 26.02],
  },
};

/** ₹/kg for one courier and lane. */
export const ratePerKg = (c: CourierKey, from: Zone, to: Zone) => MATRIX[c][from][ZONES.indexOf(to)];

type Courier = {
  key: CourierKey; name: string; carrierCode: string; group: string;
  minKg: number; minFreightRs: number; fscPct: number; docketRs: number;
  fov: { minRs: number; pct: number }; oda: { minRs: number; perKg: number };
  greenTax?: { minRs: number; perKg: number; delhiOnly: boolean };
  perPackageRs?: number; maxBoxKg?: number; maxDocketKg?: number;
};

/** Per-docket rules from each sheet's notes. Volumetric divisor 4500 for all three (Xpressbees: 1 CFT = 6 kg = ÷ 4500). */
export const COURIERS: Courier[] = [
  // Delhivery: min 15 kg, FSC 15%, docket ₹65, FOV higher of ₹50 / 0.3%, ODA higher of ₹800 / ₹3.2 per kg, green tax ₹75 per
  // docket, handling for a single box over 100 kg ₹1.15/kg (min ₹200), Prepaid only.
  { key: "delhivery", name: "Delhivery", carrierCode: "delhivery", group: "Delhivery B2B", minKg: 15, minFreightRs: 0, fscPct: 15, docketRs: 65, fov: { minRs: 50, pct: 0.3 }, oda: { minRs: 800, perKg: 3.2 }, greenTax: { minRs: 75, perKg: 0, delhiOnly: false } },
  // Xpressbees: min 20 kg and ₹300 freight, FSC 15%, docket ₹75, FOV higher of ₹150 / 0.2%, ODA higher of ₹750 / ₹2.5 per kg,
  // green tax (Delhi deliveries) higher of ₹75 / ₹1 per kg, box 50–100 kg ₹5/kg on the whole waybill's actual weight,
  // box over 100 kg at actuals (not offered), up to 3,000 kg per waybill.
  { key: "xpressbees", name: "Xpressbees", carrierCode: "xpressbees", group: "Xpressbees B2B", minKg: 20, minFreightRs: 300, fscPct: 15, docketRs: 75, fov: { minRs: 150, pct: 0.2 }, oda: { minRs: 750, perKg: 2.5 }, greenTax: { minRs: 75, perKg: 1, delhiOnly: true }, maxBoxKg: 100, maxDocketKg: 3000 },
  // Movin (Standard Premium): min 15 kg and ₹250, FSC 15%, docket ₹75, additional handling ₹50 per package, owner's risk 0.1%
  // (min ₹150), ODA higher of ₹700 / ₹4 per kg.
  { key: "movin", name: "Movin", carrierCode: "movin", group: "Movin", minKg: 15, minFreightRs: 250, fscPct: 15, docketRs: 75, fov: { minRs: 150, pct: 0.1 }, oda: { minRs: 700, perKg: 4 }, perPackageRs: 50 },
];

const paise = (rs: number) => Math.round(rs * 100);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * Zones a PIN can be in, from India Post's state and district. Two zones when the district is on a metro's edge or
 * unknown (priced at the dearer one); none when the state is outside the card.
 */
export function zoneCandidates(stateRaw: string, districtRaw: string): Zone[] {
  const st = norm(stateRaw), d = norm(districtRaw);
  const has = (re: RegExp) => re.test(d);
  const pick = (metro: RegExp, metroZone: Zone, restZone: Zone, edge?: RegExp): Zone[] =>
    !d ? [metroZone, restZone] : has(metro) ? [metroZone] : edge && has(edge) ? [metroZone, restZone] : [restZone];
  if (/^(nct of )?delhi$|^new delhi$/.test(st)) return ["N1"];
  if (st === "haryana") return pick(/gurgaon|gurugram|faridabad/, "N1", "N2", /sonipat|sonepat|jhajjar|palwal|rewari|mewat|nuh/);
  if (st === "uttar pradesh") return pick(/gautam buddha|gautam budh|noida|ghaziabad/, "N1", "N2", /baghpat|meerut|bulandshahr|hapur/);
  if (["punjab", "rajasthan", "chandigarh"].includes(st)) return ["N2"];
  if (["himachal pradesh", "uttarakhand", "uttaranchal"].includes(st)) return ["N3"];
  if (st === "jammu and kashmir" || st === "jammu kashmir") return pick(/^jammu$|^srinagar$/, "N4", "NE2");
  if (st === "ladakh") return ["NE2"];
  if (st === "assam") return pick(/kamrup metro/, "NE1", "NE2", /kamrup/);
  if (["arunachal pradesh", "manipur", "meghalaya", "mizoram", "nagaland", "tripura", "sikkim"].includes(st)) return ["NE2"];
  if (st === "madhya pradesh") return pick(/^indore$|^bhopal$/, "C1", "C2");
  if (st === "chhattisgarh") return ["C2"];
  if (st === "maharashtra") return pick(/^mumbai|^pune$/, "W1", "W2", /thane|palghar|raigad/);
  if (st === "gujarat") return pick(/^ahmedabad$/, "W1", "W2", /gandhinagar/);
  if (st === "goa" || /\bdadra\b|\bdaman\b|\bdiu\b/.test(st)) return ["W2"];
  if (st === "telangana") return pick(/^hyderabad$/, "S1", "S2", /rangareddy|ranga reddy|medchal/);
  if (st === "karnataka") return pick(/^(bangalore|bengaluru)( urban)?$/, "S1", "S2", /bangalore|bengaluru/);
  if (st === "andhra pradesh") return ["S2"];
  if (st === "tamil nadu") return pick(/^chennai$/, "S1", "S3", /kanchipuram|kancheepuram|chengalpattu|tiruvallur|thiruvallur/);
  if (st === "puducherry" || st === "pondicherry") return ["S3"];
  if (st === "kerala") return ["S4"];
  if (st === "west bengal") return pick(/^kolkata$/, "E1", "E2", /howrah|24 parganas/);
  if (st === "jharkhand") return pick(/^ranchi$/, "E1", "E2");
  if (st === "bihar" || st === "odisha" || st === "orissa") return ["E2"];
  return [];
}

export type B2bLane = { from: Zone[]; to: Zone[]; destDelhi: boolean; oda: boolean | null };
export type B2bPrice = { courier: Courier; components: ProviderQuoteComponent[]; prePaise: number; chargeableGrams: number; from: Zone; to: Zone };

/**
 * Price one docket for one courier: chargeable kg (actual vs L×B×H ÷ 4500 per box, rounded up to the kg, minimum kg),
 * base freight (minimum freight), FSC on base, docket, FOV on the invoice value, green tax, handling, ODA. ODA unknown
 * (null) = charged, so a remote PIN never costs us money. Null = this courier does not take the shipment.
 */
export function priceB2bDocket(c: Courier, lane: B2bLane, packages: PackageInput[], invoicePaise: number): B2bPrice | null {
  if (!lane.from.length || !lane.to.length) return null;
  const actualKg = packages.reduce((t, p) => t + (p.actualWeightGrams * p.count) / 1000, 0);
  const volKg = packages.reduce((t, p) => t + (((p.lengthMm / 10) * (p.breadthMm / 10) * (p.heightMm / 10)) / 4500) * p.count, 0);
  const maxBoxKg = Math.max(...packages.map((p) => p.actualWeightGrams / 1000));
  const boxes = packages.reduce((t, p) => t + p.count, 0);
  if (c.maxBoxKg && maxBoxKg > c.maxBoxKg) return null;
  const kg = Math.max(c.minKg, Math.ceil(Math.max(actualKg, volKg) - 1e-9));
  if (c.maxDocketKg && kg > c.maxDocketKg) return null;
  // dearest possible lane when a PIN may sit in two zones
  let from = lane.from[0], to = lane.to[0], rate = -1;
  for (const f of lane.from) for (const t of lane.to) { const r = ratePerKg(c.key, f, t); if (r > rate) { rate = r; from = f; to = t; } }
  const base = Math.max(paise(rate * kg), paise(c.minFreightRs));
  const comps: ProviderQuoteComponent[] = [{ code: "freight", label: `Base freight (${kg} kg × ₹${rate}/kg)`, amount: base }];
  comps.push({ code: "fuel", label: `Fuel surcharge ${c.fscPct}%`, amount: Math.round((base * c.fscPct) / 100) });
  comps.push({ code: "docket", label: "Docket charge", amount: paise(c.docketRs) });
  comps.push({ code: "fov", label: "Freight on value", amount: Math.max(paise(c.fov.minRs), Math.round((invoicePaise * c.fov.pct) / 100)) });
  if (c.greenTax && (!c.greenTax.delhiOnly || lane.destDelhi)) comps.push({ code: "other", label: "Green tax", amount: Math.max(paise(c.greenTax.minRs), paise(c.greenTax.perKg * kg)) });
  if (c.perPackageRs) comps.push({ code: "handling", label: `Handling ₹${c.perPackageRs} × ${boxes} box${boxes === 1 ? "" : "es"}`, amount: paise(c.perPackageRs * boxes) });
  if (c.key === "delhivery" && maxBoxKg > 100) comps.push({ code: "handling", label: "Heavy box handling", amount: Math.max(paise(200), paise(1.15 * kg)) });
  if (c.key === "xpressbees" && maxBoxKg > 50) comps.push({ code: "handling", label: "Heavy box handling (₹5/kg)", amount: paise(5 * Math.ceil(actualKg)) });
  if (lane.oda !== false) comps.push({ code: "oda", label: lane.oda ? "ODA (remote area) charge" : "ODA charge (remote-area check unavailable)", amount: Math.max(paise(c.oda.minRs), paise(c.oda.perKg * kg)) });
  return { courier: c, components: comps, prePaise: comps.reduce((t, x) => t + x.amount, 0), chargeableGrams: kg * 1000, from, to };
}
