import { ceilRupee, rtoOf } from "@/lib/rate-chart";

/**
 * Flat All-in plan (owner 2026-12-18): ONE Vishwaship price per weight slab for all of India — Surface and Express —
 * with the COD charge and the RTO (return) included. The customer sees every courier that can carry the parcel at that
 * one price; behind it each courier partner's real bill is checked, and a courier is offered only when this very
 * shipment still earns at least the minimum margin after its forward cost, its COD charge and the RTO reserve
 * (so no shipment is booked at a loss). The card price is set for a 15% profit over the all-in cost of the usual
 * couriers. Pure functions here; settings, the live rate check and booking are in src/server/pricing/allin.ts.
 * All money in paise.
 */
export type AllinSpeed = "surface" | "express";
export const ALLIN_SPEEDS: AllinSpeed[] = ["surface", "express"];
export const ALLIN_SPEED_LABEL: Record<AllinSpeed, string> = { surface: "Surface (Standard)", express: "Express (Air)" };
/** Weight slabs in grams; a parcel pays the smallest slab that covers its chargeable weight. Above the last: not on the plan. */
export const ALLIN_SLABS = [500, 1000, 2000, 3000, 5000, 10000];

export interface AllinConfig {
  /** Target profit over the all-in cost of the usual couriers (1500 = 15%). */
  marginBps: number;
  /** Least profit a single shipment must keep, else that courier is not offered for it (500 = 5%). */
  minMarginBps: number;
  /** Share of shipments expected to come back (RTO); the price carries this share of the RTO cost (2000 = 20%). */
  rtoBps: number;
  /** COD amount the included COD charge covers (paise). */
  codCapPaise: number;
  /** Above the cap: this % of the extra COD amount is added, before GST (200 = 2%). */
  codExtraBps: number;
  /** COD charge inside the price (true) or a separate flat COD charge per courier (false). Owner 2026-12-18. */
  includeCod: boolean;
  /** RTO inside the price (true) or charged separately on a return at the plan's RTO price (false). */
  includeRto: boolean;
}
export const DEFAULT_ALLIN: AllinConfig = { marginBps: 1500, minMarginBps: 500, rtoBps: 2000, codCapPaise: 250_000, codExtraBps: 200, includeCod: true, includeRto: true };
/** What a plan includes, in words ("COD + RTO included", "RTO included, COD separate" …). */
export function allinIncludes(c: Pick<AllinConfig, "includeCod" | "includeRto">): string {
  if (c.includeCod && c.includeRto) return "COD + RTO included";
  if (c.includeRto) return "RTO included, COD separate";
  if (c.includeCod) return "COD included, RTO separate";
  return "COD and RTO separate";
}

export function validAllin(c: Partial<AllinConfig> | null | undefined): AllinConfig {
  const n = (v: unknown, d: number, lo: number, hi: number) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Math.round(Number(v)))) : d);
  return {
    marginBps: n(c?.marginBps, DEFAULT_ALLIN.marginBps, 0, 10_000),
    minMarginBps: n(c?.minMarginBps, DEFAULT_ALLIN.minMarginBps, 0, 5_000),
    rtoBps: n(c?.rtoBps, DEFAULT_ALLIN.rtoBps, 0, 10_000),
    codCapPaise: n(c?.codCapPaise, DEFAULT_ALLIN.codCapPaise, 0, 10_000_000),
    codExtraBps: n(c?.codExtraBps, DEFAULT_ALLIN.codExtraBps, 0, 2_000),
    includeCod: c?.includeCod === undefined || c?.includeCod === null ? true : c.includeCod !== false && String(c.includeCod) !== "false",
    includeRto: c?.includeRto === undefined || c?.includeRto === null ? true : c.includeRto !== false && String(c.includeRto) !== "false",
  };
}

export interface AllinCell {
  /** Customer price incl. GST, whole rupees. */
  pricePaise: number;
  /** Average all-in cost (forward + COD + RTO reserve, before GST) of the couriers the price was set from. */
  basisCostPaise: number;
  /** Couriers that fit this price on every sampled zone / on some zones. */
  couriers: string[];
  partial: string[];
}
/** One courier's own all-India price for one slab and speed (owner 2026-12-18: "Xpressbees flat, Amazon flat, Delhivery flat"). */
export interface AllinCourierCell {
  pricePaise: number;
  /** That courier's average all-in cost over the zone mix (cheapest partner per zone), before GST. */
  basisCostPaise: number;
  /** RTO separate: this courier's RTO price for the slab, incl. GST (average RTO cost + the plan's profit). */
  rtoPaise?: number;
}
export interface AllinCourier {
  name: string; cells: Record<string, Partial<Record<AllinSpeed, AllinCourierCell>>>;
  /** COD separate: this courier's flat COD charge per COD order (up to the included COD amount), incl. GST. */
  codPaise?: number;
}
export interface AllinCard {
  /** Named plan (owner 2026-12-18: several Flat plans, like the price lists); "allin" = the first one. */
  id?: string; name?: string;
  config: AllinConfig;
  /** slab grams → speed → cell; a missing cell = that speed is not offered at that weight. */
  cells: Record<string, Partial<Record<AllinSpeed, AllinCell>>>;
  /** Per courier its own one price for all of India (allinCourierKey → courier); a courier not listed pays the cell price. */
  byCourier?: Record<string, AllinCourier>;
  gstBps: number;
  origin: string;
  generatedAt: string | null;
  by?: string | null;
}

/** Surface or Express from the courier's service name ("Air", "Express" → express; anything else → surface). */
export function allinSpeed(serviceName: string): AllinSpeed {
  return /\b(air|express|priority|premium)\b/i.test(serviceName) && !/\bsurface\b/i.test(serviceName) ? "express" : "surface";
}

/** Key of a courier in the card: its name in lower case letters and digits only ("Blue Dart" = "bluedart"). */
export const allinCourierKey = (carrierName: string) => String(carrierName ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** The price one courier gets: its own all-India price when the card has one, else the slab price; null = not offered. */
export function allinPriceFor(card: Pick<AllinCard, "cells" | "byCourier">, carrierName: string, slab: number, speed: AllinSpeed): number | null {
  // the slab price is the switch: an empty slab box = that weight and speed are not offered on the plan
  if (!card.cells[String(slab)]?.[speed]) return null;
  const own = card.byCourier?.[allinCourierKey(carrierName)]?.cells[String(slab)]?.[speed];
  if (own) return own.pricePaise;
  return card.cells[String(slab)]?.[speed]?.pricePaise ?? null;
}

/** One courier's own price: its zone costs averaged over the zone mix (zones it serves) + the target profit, incl. GST, rupee up. */
export function courierCell(zones: Record<string, number>, mix: Record<string, number>, cfg: AllinConfig, gstBps: number): AllinCourierCell | null {
  const served = Object.entries(zones).filter(([, c]) => c > 0);
  if (!served.length) return null;
  const w = served.reduce((t, [z]) => t + (mix[z] ?? 0), 0);
  const avg = w > 0 ? served.reduce((t, [z, c]) => t + c * (mix[z] ?? 0), 0) / w : served.reduce((t, [, c]) => t + c, 0) / served.length;
  return { pricePaise: ceilRupee((avg * (10_000 + cfg.marginBps) * (10_000 + gstBps)) / 100_000_000), basisCostPaise: Math.round(avg) };
}

/** The card slab for a chargeable weight, or null when it is above the last slab. */
export function allinSlab(chargeableGrams: number): number | null {
  return ALLIN_SLABS.find((s) => s >= chargeableGrams) ?? null;
}

type Line = { code: string; label: string; costPreTax: number; sellPreTax: number; markupEligible?: boolean };
type Priced = { lines: Line[]; sellingSubtotal: number; gst: number; total: number; gstBps: number; costPreTax: number };

/** RTO cost of this shipment before GST (its RTO line, else forward freight + fuel). */
export const allinRtoCost = (lines: Line[]) => rtoOf(lines, 0).cost;
/** RTO reserve carried by one shipment before GST. */
export const allinRtoReserve = (lines: Line[], cfg: AllinConfig) => Math.ceil((allinRtoCost(lines) * cfg.rtoBps) / 10_000);
/** Vishwaship's all-in cost of one shipment before GST: the partner's bill (freight, fuel, COD charge …) + the RTO reserve
 * when the plan includes RTO (a plan with RTO separate charges the return when it happens). */
export const allinCost = (p: { lines: Line[]; costPreTax: number }, cfg: AllinConfig) => p.costPreTax + (cfg.includeRto === false ? 0 : allinRtoReserve(p.lines, cfg));
/** The partner's COD fee in a quote, before GST. */
export const allinCodFee = (lines: Line[]) => lines.filter((l) => l.code === "cod_fee").reduce((t, l) => t + l.costPreTax, 0);
/** Cost the card price must cover, before GST: the all-in cost without the COD fee when COD is charged separately. */
export const allinCardCost = (p: { lines: Line[]; costPreTax: number }, cfg: AllinConfig) => allinCost(p, cfg) - (cfg.includeCod === false ? allinCodFee(p.lines) : 0);
/** Price incl. GST from a cost before GST + a margin, rupee up. */
export const withMargin = (costPre: number, bps: number, gstBps: number) => ceilRupee((costPre * (10_000 + bps) * (10_000 + gstBps)) / 100_000_000);
/** COD amount above the cap: what is added before GST. */
export function allinCodExtra(codAmountPaise: number, cfg: AllinConfig): number {
  return Math.ceil((Math.max(0, codAmountPaise - cfg.codCapPaise) * cfg.codExtraBps) / 10_000);
}
export const preTax = (inclGst: number, gstBps: number) => Math.round((inclGst * 10_000) / (10_000 + gstBps));

/** Does this shipment keep the minimum margin at the card price (+ any COD charge / extra before GST)? */
export function allinFits(p: { lines: Line[]; costPreTax: number; gstBps: number }, pricePaise: number, codExtraPre: number, cfg: AllinConfig): boolean {
  const sell = preTax(pricePaise, p.gstBps) + codExtraPre;
  return sell * 10_000 >= allinCost(p, cfg) * (10_000 + cfg.minMarginBps);
}

export interface AllinStamp {
  slabGrams: number; speed: AllinSpeed; pricePaise: number; codExtraPrePaise: number; rtoReservePrePaise: number; rtoCostPrePaise: number;
  /** Plan id and name (named Flat plans); missing = the first plan. */
  planId?: string; planName?: string;
  /** false = RTO separate: a return is charged rtoSellPaise (incl. GST). Missing = included. */
  rtoIncluded?: boolean; rtoSellPaise?: number;
  /** COD separate: the COD charge in this booking before GST (incl. any extra above the cap). */
  codSellPrePaise?: number;
  /** A lane where no courier fits the card price (e.g. a remote area): the cheapest courier at its own all-in cost + the least profit. */
  remote?: boolean;
}

/** Price for a lane no courier fits at the card price: all-in cost + the least profit, incl. GST, whole rupees up. */
export function allinProtectedPrice(p: { lines: Line[]; costPreTax: number; gstBps: number }, codExtraPre: number, cfg: AllinConfig): number {
  const pre = Math.max(0, Math.ceil((allinCost(p, cfg) * (10_000 + cfg.minMarginBps)) / 10_000) - codExtraPre);
  return ceilRupee((pre * (10_000 + p.gstBps)) / 10_000);
}

/**
 * Price one shipment on the plan: the card price (+ the COD extra above the cap). The courier's lines keep their cost;
 * the whole price sits on the main line ("Flat All-in"), the COD line shows only the extra above the cap (else ₹0 —
 * included). GST once. The stamp tells the RTO sweep that the return is already paid for.
 */
export interface AllinExtras {
  /** COD separate: this courier's COD charge incl. GST (0 / missing on a prepaid order or when COD is included). */
  codPaise?: number;
  /** RTO separate: what a return of this booking will cost the customer, incl. GST. */
  rtoSellPaise?: number;
  planId?: string; planName?: string;
}
export function applyAllin<T extends Priced>(p: T, pricePaise: number, slabGrams: number, speed: AllinSpeed, codExtraPre: number, cfg: AllinConfig, remote = false, x: AllinExtras = {}): T & { allin: AllinStamp } {
  const flatPre = preTax(pricePaise, p.gstBps);
  const codSep = cfg.includeCod === false ? x.codPaise ?? 0 : 0;
  const codSepPre = codSep ? preTax(codSep, p.gstBps) : 0;
  const lines = p.lines.map((l) => ({ ...l, sellPreTax: 0 }));
  const main = lines.filter((l) => l.code !== "cod_fee").sort((a, b) => b.costPreTax - a.costPreTax)[0] ?? lines[0];
  const what = cfg.includeCod === false && cfg.includeRto === false ? "forward" : cfg.includeCod === false ? "forward + RTO" : cfg.includeRto === false ? "forward + COD" : "forward + COD + RTO";
  if (main) { main.sellPreTax = flatPre; main.label = remote ? `${x.planName ?? "All-in"}, remote area (${what})` : `${x.planName ?? "Flat All-in"} (${what})`; }
  const cod = lines.find((l) => l.code === "cod_fee");
  const capRs = `₹${Math.round(cfg.codCapPaise / 100).toLocaleString("en-IN")}`;
  const codPre = codSepPre + codExtraPre;
  if (codPre > 0) {
    const label = codSepPre ? (codExtraPre ? `COD charge (+ above ${capRs})` : "COD charge") : `COD charge above ${capRs}`;
    if (cod) { cod.sellPreTax = codPre; cod.label = label; }
    else lines.push({ code: "cod_fee", label, costPreTax: 0, sellPreTax: codPre, markupEligible: false });
  } else if (cod) cod.label = "COD charge (included)";
  const subtotal = flatPre + codPre;
  // the customer pays exactly the card prices (₹104, not ₹104.01): GST is what is left of them after the pre-GST parts
  const gst = codExtraPre > 0 ? Math.round((subtotal * p.gstBps) / 10_000) : pricePaise - flatPre + (codSep - codSepPre);
  const rtoIncluded = cfg.includeRto !== false;
  return {
    ...p, lines: lines as T["lines"], sellingSubtotal: subtotal, gst, total: subtotal + gst,
    allin: {
      slabGrams, speed, pricePaise, codExtraPrePaise: codExtraPre, rtoReservePrePaise: rtoIncluded ? allinRtoReserve(p.lines, cfg) : 0, rtoCostPrePaise: allinRtoCost(p.lines),
      ...(remote ? { remote: true } : {}), ...(x.planId ? { planId: x.planId, planName: x.planName } : {}),
      ...(rtoIncluded ? {} : { rtoIncluded: false, rtoSellPaise: x.rtoSellPaise ?? 0 }), ...(codSepPre ? { codSellPrePaise: codPre } : {}),
    },
  };
}

/**
 * Suggested card cell for one slab and speed from live courier costs. `couriers`: courier name → zone → all-in cost
 * (before GST, cheapest partner). Each courier's cost is averaged over the zone mix (zones it serves); the price is
 * the average of the cheapest three couriers + the target margin, incl. GST, rounded up to the rupee. Couriers whose
 * cost fits the price (with the minimum margin) on every zone / some zones are listed.
 */
export function suggestCell(couriers: Record<string, Record<string, number>>, mix: Record<string, number>, cfg: AllinConfig, gstBps: number): AllinCell | null {
  const avg = Object.entries(couriers).map(([name, z]) => {
    const served = Object.entries(z).filter(([, c]) => c > 0);
    const w = served.reduce((t, [zone]) => t + (mix[zone] ?? 0), 0);
    const a = w > 0 ? served.reduce((t, [zone, c]) => t + c * (mix[zone] ?? 0), 0) / w : served.reduce((t, [, c]) => t + c, 0) / (served.length || 1);
    return { name, avg: a, zones: z, served: served.length };
  }).filter((x) => x.served > 0 && x.avg > 0).sort((a, b) => a.avg - b.avg);
  if (!avg.length) return null;
  const base = avg.slice(0, 3);
  const basis = base.reduce((t, x) => t + x.avg, 0) / base.length;
  const pricePaise = ceilRupee((basis * (10_000 + cfg.marginBps) * (10_000 + gstBps)) / 100_000_000);
  const sell = preTax(pricePaise, gstBps);
  const fits = (c: number) => sell * 10_000 >= c * (10_000 + cfg.minMarginBps);
  const full: string[] = [], partial: string[] = [];
  for (const x of avg) {
    const ok = Object.values(x.zones).filter((c) => c > 0 && fits(c)).length;
    if (ok === x.served) full.push(x.name); else if (ok > 0) partial.push(x.name);
  }
  return { pricePaise, basisCostPaise: Math.round(basis), couriers: full, partial };
}
