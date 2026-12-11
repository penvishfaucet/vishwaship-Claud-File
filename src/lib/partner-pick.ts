/**
 * Owner 2026-12-11: when the SAME courier service is offered through more than one courier partner (e.g. Xpressbees
 * Surface 0.5 kg via Velocity and via Shipmozo), customers see only the partner whose offer gives Vishwaship the most
 * profit. Prices are never changed here — this only chooses WHICH partner's rate is shown (and booked: each offer keeps
 * its own quote / provider account). Admin → Pricing → "Most profitable partner" switches it off.
 *
 * "Same service" = same courier (carrierKey), same B2C/B2B mode and payment mode, same speed (surface / air / express)
 * and the same weight plan (0.5 kg, 1 kg, 2 kg …). Anything else in the name (Prime, SDD/NDD, Flat, Heavy, MPS …) must
 * match word for word, so services we are not sure about are never merged.
 */
import { carrierKey } from "@/lib/carrier-key";
import { isFeaturedProvider } from "@/lib/featured";

export interface Pickable {
  carrierCode: string;
  carrierName?: string;
  serviceName: string;
  mode: string;
  chargeableWeightGrams: number;
  providerAccountId?: string | null;
  provider?: string | null;
  paymentMode?: string;
  sellingSubtotal: number;
  costPreTax: number;
  total: number;
  pending?: string | null;
}

/** Words that say nothing about the service (the partner's or courier's own wording). */
const FILLER = new Set(["prepaid", "service", "services", "courier", "shipping", "transportation", "ats", "b2c", "domestic", "delivery"]);
const SPEED: Record<string, string> = { surface: "surface", standard: "surface", ground: "surface", air: "air", express: "express" };
const SLAB = /(\d+(?:\.\d+)?)\s*(kgs?|gms?|grams?|g)\b(\s*\+)?/;

/** Weight plan in grams from the service name ("0.5 Kg", "500gm", "10Kg+"), or null when the name has none. */
export function nameSlab(serviceName: string): string | null {
  const m = serviceName.toLowerCase().match(SLAB);
  if (!m) return null;
  const g = Math.round(Number(m[1]) * (m[2].startsWith("k") ? 1000 : 1));
  return g > 0 ? `${g}${m[3] ? "+" : ""}` : null;
}

/** The group key: offers with the same key are the same courier service, whichever partner sells it. */
export function serviceClass(o: Pickable): string {
  const name = o.serviceName.toLowerCase();
  const slab = nameSlab(name) ?? String(o.chargeableWeightGrams);
  const carrierWords = new Set(
    `${o.carrierName ?? ""} ${o.carrierCode}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean),
  );
  // "Blue Dart" also appears as "Bluedart"
  const cn = (o.carrierName ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "");
  if (cn) carrierWords.add(cn);
  const words = name.replace(SLAB, " ").split(/[^a-z0-9]+/).filter(Boolean);
  const speeds = new Set<string>(), rest: string[] = [];
  for (const w of words) {
    if (carrierWords.has(w) || FILLER.has(w)) continue;
    if (SPEED[w]) speeds.add(SPEED[w]);
    else rest.push(w);
  }
  const speed = speeds.size ? [...speeds].sort().join("+") : "surface"; // no speed word = the courier's standard (surface) service
  return [carrierKey(o.carrierCode), o.mode, o.paymentMode ?? "", speed, slab, rest.sort().join(" ")].join("|");
}

/** Vishwaship's profit on an offer before GST: what the customer pays minus what the partner charges us. */
export const offerProfit = (o: Pickable) => o.sellingSubtotal - o.costPreTax;

/** Better offer first: bookable, then more ₹ profit, then Velocity, then cheaper for the customer. */
export function byProfit(a: Pickable, b: Pickable) {
  return Number(!!a.pending) - Number(!!b.pending)
    || offerProfit(b) - offerProfit(a)
    || Number(!isFeaturedProvider(a.provider)) - Number(!isFeaturedProvider(b.provider))
    || a.total - b.total;
}

/**
 * Keep, for every courier service offered by more than one partner account, only the account whose offer earns the
 * most. A partner's own services are never merged with each other (so booking's re-check against one account always
 * finds the chosen service). Input order is kept.
 */
export function pickMostProfitable<T extends Pickable>(offers: T[]): T[] {
  const groups = new Map<string, T[]>();
  for (const o of offers) {
    const k = serviceClass(o);
    groups.set(k, [...(groups.get(k) ?? []), o]);
  }
  const keep = new Set<T>();
  for (const g of groups.values()) {
    const accounts = new Set(g.map((o) => o.providerAccountId ?? o.provider ?? ""));
    if (accounts.size < 2) { g.forEach((o) => keep.add(o)); continue; }
    const best = [...g].sort(byProfit)[0];
    const acct = best.providerAccountId ?? best.provider ?? "";
    for (const o of g) if ((o.providerAccountId ?? o.provider ?? "") === acct) keep.add(o);
  }
  return offers.filter((o) => keep.has(o));
}

/**
 * The offer booking recommends: the most profitable per rupee the customer pays (so a bigger, dearer service is not
 * pushed on a small parcel), bookable only; ties → Velocity, then cheaper. On the default margins this is the
 * cheapest Velocity service, as the owner chose on 2026-12-11.
 */
export function mostProfitableOffer<T extends Pickable>(offers: T[]): T | null {
  const ok = offers.filter((o) => !o.pending && o.sellingSubtotal > 0);
  if (!ok.length) return null;
  const rate = (o: Pickable) => offerProfit(o) / o.sellingSubtotal;
  return [...ok].sort((a, b) => {
    const d = rate(b) - rate(a);
    if (Math.abs(d) > 0.001) return d; // under 0.1 point apart = the same margin (paise rounding)
    return Number(!isFeaturedProvider(a.provider)) - Number(!isFeaturedProvider(b.provider)) || a.total - b.total;
  })[0];
}
