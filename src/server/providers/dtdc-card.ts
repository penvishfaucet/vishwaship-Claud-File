import { guessPincode } from "@/lib/pincodes";

/**
 * DTDC contract rate card of the Vishwaship account, in rupees before GST. DTDC has no rate API, so the card was read
 * from the portal's own Rate Calculator (customer.dtdc.in, 2026-12-19). Freight was the only charge in its breakup.
 *   first = up to 500 g · half = each further 500 g up to 5 kg · kg = each further kg (part = full) above 5 kg.
 * Checked against the calculator on Haridwar → Mumbai from 0.5 to 20 kg; at 30 kg it gave no rate, so 20 kg is the limit.
 * When DTDC changes the contract, change this table.
 */
export type DtdcService = "B2C PREMIUM" | "B2C PRIORITY" | "B2C SMART EXPRESS";
export const DTDC_SERVICES: Array<{ id: DtdcService; key: string; label: string; divisor: number }> = [
  { id: "B2C SMART EXPRESS", key: "SMART", label: "DTDC Smart Express", divisor: 4750 },
  { id: "B2C PRIORITY", key: "PRIORITY", label: "DTDC Priority", divisor: 5000 },
  { id: "B2C PREMIUM", key: "PREMIUM", label: "DTDC Premium", divisor: 5000 },
];
export const DTDC_MAX_GRAMS = 20_000;

export type DtdcZone = "city" | "state" | "region" | "metro" | "restA" | "restB" | "special" | "northeast";
type Cell = [first: number, half: number, kg: number];
const card = (premium: Cell, priority: Cell, smart: Cell): Record<DtdcService, Cell> => ({ "B2C PREMIUM": premium, "B2C PRIORITY": priority, "B2C SMART EXPRESS": smart });
export const DTDC_CARD: Record<DtdcZone, Record<DtdcService, Cell>> = {
  city: card([70, 35, 59], [40, 19, 31], [33, 17, 28]),
  state: card([71, 36, 60], [42, 23, 32], [36, 20, 30]),
  region: card([78, 50, 88], [45, 27, 43], [39, 23, 32]),
  metro: card([112, 91, 168], [67, 51, 90], [48, 31, 37]),
  restA: card([125, 98, 176], [71, 54, 93], [54, 36, 45]),
  restB: card([129, 107, 188], [72, 56, 101], [57, 40, 54]),
  special: card([146, 122, 209], [84, 65, 113], [61, 45, 62]),
  northeast: card([149, 125, 215], [87, 68, 119], [61, 45, 62]),
};

/** Chargeable grams: 500 g steps up to 5 kg, whole kg above. */
export function dtdcChargeableGrams(actualGrams: number, dims: { lengthMm: number; breadthMm: number; heightMm: number }, divisor: number) {
  const vol = (dims.lengthMm * dims.breadthMm * dims.heightMm) / divisor; // mm³ ÷ 1000 = cm³; ÷ divisor = kg; × 1000 = g
  const raw = Math.max(actualGrams, vol, 1);
  const step = raw <= 5000 ? 500 : 1000;
  return Math.ceil(Number((raw / step).toFixed(6))) * step;
}

/** Freight in paise before GST. */
export function dtdcFreightPaise(service: DtdcService, zone: DtdcZone, chargeableGrams: number) {
  const [first, half, kg] = DTDC_CARD[zone][service];
  const halves = Math.ceil((Math.min(chargeableGrams, 5000) - 500) / 500);
  const kgs = Math.ceil(Math.max(0, chargeableGrams - 5000) / 1000);
  return (first + Math.max(0, halves) * half + kgs * kg) * 100;
}

type Group = "north" | "west" | "south" | "east" | "ne" | "jk" | "andaman";
const GROUPS: Array<[RegExp, Group]> = [
  [/jammu|kashmir|ladakh/, "jk"], [/andaman/, "andaman"],
  [/assam|arunachal|meghalaya|manipur|mizoram|nagaland|tripura/, "ne"],
  [/delhi|haryana|punjab|chandigarh|himachal|uttar|rajasthan/, "north"],
  [/maharashtra|gujarat|madhya|chh?att?isgarh|daman|dadra|diu/, "west"],
  [/karnataka|tamil|kerala|telangana|andhra|goa|pondicherry|puducherry|lakshadweep/, "south"],
  [/bengal|bihar|jharkhand|odisha|orissa|sikkim/, "east"],
];
const groupOf = (state: string): Group | null => GROUPS.find(([re]) => re.test(state))?.[1] ?? null;
const norm = (s: string | null | undefined) => String(s ?? "").toLowerCase().replace(/[^a-z]+/g, " ").trim();

/** City-centre PINs that were seen on the metro rate (the suburbs 4006.., 5621.., 5013.., 7111.. are on Rest B). */
const METRO_DEST = /^(110|400[01]|560[01]|600[01]|700[01]|500[01]|411[01]|3800)/;
/** Lanes seen on the cheaper Rest of India A rate, by the pickup's region. Every other long lane is priced at Rest B. */
export const REST_A_DEST: Partial<Record<Group, RegExp>> = {
  north: /^(403|440|452|462|492|520|641|682|695|751|800|834)0/, // read from Haridwar; Delhi and Jaipur gave the same on every lane tried
  west: /^(302|682|800)0/, // from Mumbai
  south: /^(440|800)0/, // from Bengaluru (Bhopal and Raipur are on Rest B from there)
  east: /^(682)0/, // from Kolkata
};

export interface DtdcPlace { pin: string; state?: string | null; district?: string | null }

/**
 * DTDC zone of a lane, from lanes read in the portal calculator. DTDC's own PIN-to-zone list is not available, so a lane
 * that was not seen takes the dearer of the possible zones: the cost shown is never below DTDC's bill.
 */
export function dtdcZone(from: DtdcPlace, to: DtdcPlace): DtdcZone {
  const so = norm(from.state ?? guessPincode(from.pin).state), sd = norm(to.state ?? guessPincode(to.pin).state);
  const a = groupOf(so), b = groupOf(sd);
  if (so && so === sd) {
    const same = norm(from.district) && norm(from.district) === norm(to.district);
    return same && from.pin.slice(0, 3) === to.pin.slice(0, 3) ? "city" : "state";
  }
  if (!a || !b) return "northeast"; // state unknown: the dearest zone
  if (b === "jk" || b === "andaman" || a === "andaman") return "special";
  if (b === "ne") return a === "east" ? (/assam/.test(sd) ? "restB" : "special") : "northeast";
  if (/sikkim/.test(sd) && a !== "east") return "special";
  if (a === b || (a === "jk" && b === "north")) return "region";
  if (METRO_DEST.test(to.pin)) return "metro";
  return REST_A_DEST[a]?.test(to.pin) ? "restA" : "restB";
}
