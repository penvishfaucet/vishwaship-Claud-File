/**
 * Vishwaship pricing engine. One code path is used by the public calculator, the portal
 * calculator, booking, bulk/store imports and the /api/v1 quote endpoint.
 *
 * Shipmozo rule (owner spec, section 5):
 *   selling subtotal = markup-eligible subtotal x (1 + effective markup / 100) + pass-through fees
 *   Exactly one markup per quote. The effective markup is the customer's active override, if any,
 *   otherwise the global default (seeded at 25%). Unauthenticated quotes use the global default.
 *
 * Tax: provider quotes may arrive tax-inclusive or tax-exclusive. We normalise every component
 * to pre-tax paise first, apply markup to pre-tax eligible components only, then charge GST once
 * on the Vishwaship selling subtotal. The buyer's COD collection amount is never a pricing
 * component, so it can never be marked up. Only the carrier's COD *fee* is a component, and
 * whether that fee is markup-eligible is configured per component code.
 */
import { type Bps, type Paise, mulDivRound, pctOf } from "@/lib/money";

export type ComponentCode =
  | "freight" | "fuel" | "fov" | "oda" | "handling" | "cod_fee"
  | "rto" | "reverse" | "docket" | "other";

export interface ProviderQuoteComponent {
  code: ComponentCode;
  label: string;
  amount: Paise;
}

export interface ProviderQuote {
  provider: string;            // adapter key, e.g. "shipmozo"
  carrierCode: string;         // actual carrier, e.g. "delhivery"
  carrierName: string;
  serviceName: string;
  mode: "B2C" | "B2B";
  etaDays?: number;
  components: ProviderQuoteComponent[];
  /** True if component amounts already include GST at `taxRateBps`. */
  taxInclusive: boolean;
  taxRateBps: Bps;
  chargeableWeightGrams: number;
  /** Display only: the weight the courier's price really follows when its reply does not say it (lib/shipmozo-size-weight.ts). */
  pricedWeightGrams?: number;
  providerQuoteRef?: string;
  /** Set when a surcharge (e.g. ODA) may apply but its amount is not confirmed: shown, never bookable. */
  pending?: string;
  /** The courier's scores for this delivery PIN, only as the courier partner's rate reply states them (0–5, higher = better). */
  scores?: CourierScores;
}

/** Courier scores out of 5 from a courier partner's serviceability reply; a missing field is left out, never guessed. */
export interface CourierScores { delivery?: number; pickup?: number; rto?: number; overall?: number }

export interface ComponentRule {
  /** Receives the markup. */
  markupEligible: boolean;
}

/** Default component treatment. Admin can edit; the version is stored on every priced quote. */
export const DEFAULT_COMPONENT_RULES: Record<ComponentCode, ComponentRule> = {
  freight: { markupEligible: true },
  fuel: { markupEligible: true },
  docket: { markupEligible: true },
  rto: { markupEligible: true },
  reverse: { markupEligible: true },
  handling: { markupEligible: true },
  oda: { markupEligible: true },
  fov: { markupEligible: false },     // insurance/owner's-risk: pass-through
  cod_fee: { markupEligible: false }, // carrier COD handling fee: pass-through by default
  other: { markupEligible: false },
};

export type MarkupSource = "global" | "provider_default" | "customer_override" | "non_kyc" | "plan";

export interface MarkupRule {
  bps: Bps;
  source: MarkupSource;
  ruleId: string;
  ruleVersion: number;
  /** Set when the provider's rate is raised first (Velocity +10%): bps is then the combined %, marginBps the % typed in Admin. */
  baseUpliftBps?: Bps;
  marginBps?: Bps;
}

export interface PricedLine {
  code: ComponentCode;
  label: string;
  costPreTax: Paise;
  markupEligible: boolean;
  sellPreTax: Paise;
}

export interface PricedQuote {
  /** Copied from the provider quote: rate not confirmed (booking blocked). */
  pending?: string;
  provider: string;
  carrierCode: string;
  carrierName: string;
  serviceName: string;
  mode: "B2C" | "B2B";
  etaDays?: number;
  chargeableWeightGrams: number;
  /** Display only, see ProviderQuote. */
  pricedWeightGrams?: number;
  lines: PricedLine[];
  costPreTax: Paise;
  eligibleCostPreTax: Paise;
  passThroughPreTax: Paise;
  markup: MarkupRule;
  sellingSubtotal: Paise;
  gstBps: Bps;
  gst: Paise;
  total: Paise;
  componentRulesVersion: number;
  /** Set when the client is on the Flat plan: the all-India slab price replaced the zone price. */
  flatPlan?: { slabGrams: number; flatPaise: number };
  /** Set when the client is on the Forward + RTO plan: the RTO cover premium in this price (src/lib/rate-studio.ts). */
  rtoCover?: import("@/lib/rate-studio").RtoCoverStamp;
  /** Set when the client is on the Flat All-in plan: one all-India price with COD and RTO included (src/lib/allin.ts). */
  allin?: import("@/lib/allin").AllinStamp;
  /** Set when the B2B shipment is booked with Vishwaship Secure (carrier's risk): its fee is in this price (src/lib/secure.ts). */
  secure?: import("@/lib/secure").SecureStamp;
}

/** Remove tax from a tax-inclusive amount: amount * 10000 / (10000 + rate). */
export function stripTax(amount: Paise, rateBps: Bps): Paise {
  return mulDivRound(amount, 10_000, 10_000 + rateBps);
}

export function priceQuote(
  q: ProviderQuote,
  markup: MarkupRule,
  opts: {
    gstBps: Bps;
    componentRules?: Record<ComponentCode, ComponentRule>;
    componentRulesVersion?: number;
  },
): PricedQuote {
  if (!Number.isSafeInteger(markup.bps) || markup.bps < 0 || markup.bps > 50_000) {
    throw new Error(`Markup out of range: ${markup.bps} bps`);
  }
  const rules = opts.componentRules ?? DEFAULT_COMPONENT_RULES;

  const lines: PricedLine[] = q.components.map((c) => {
    const costPreTax = q.taxInclusive ? stripTax(c.amount, q.taxRateBps) : c.amount;
    const eligible = rules[c.code]?.markupEligible ?? false;
    return { code: c.code, label: c.label, costPreTax, markupEligible: eligible, sellPreTax: costPreTax };
  });

  const eligibleCostPreTax = lines.filter((l) => l.markupEligible).reduce((s, l) => s + l.costPreTax, 0);
  const passThroughPreTax = lines.filter((l) => !l.markupEligible).reduce((s, l) => s + l.costPreTax, 0);

  // Markup is computed once on the eligible subtotal (not per line) so rounding happens once.
  const markedUpEligible = eligibleCostPreTax + pctOf(eligibleCostPreTax, markup.bps);

  // Distribute the marked-up eligible subtotal back over lines for display; the last eligible
  // line absorbs rounding so lines always sum to the subtotal exactly.
  const eligibleLines = lines.filter((l) => l.markupEligible);
  let allocated = 0;
  eligibleLines.forEach((l, i) => {
    if (i === eligibleLines.length - 1) {
      l.sellPreTax = markedUpEligible - allocated;
    } else {
      l.sellPreTax = eligibleCostPreTax === 0 ? 0 : mulDivRound(markedUpEligible, l.costPreTax, eligibleCostPreTax);
      allocated += l.sellPreTax;
    }
  });

  const sellingSubtotal = markedUpEligible + passThroughPreTax;
  const gst = pctOf(sellingSubtotal, opts.gstBps);

  return {
    ...(q.pending ? { pending: q.pending } : {}),
    provider: q.provider,
    carrierCode: q.carrierCode,
    carrierName: q.carrierName,
    serviceName: q.serviceName,
    mode: q.mode,
    etaDays: q.etaDays,
    chargeableWeightGrams: q.chargeableWeightGrams,
    ...(q.pricedWeightGrams ? { pricedWeightGrams: q.pricedWeightGrams } : {}),
    lines,
    costPreTax: eligibleCostPreTax + passThroughPreTax,
    eligibleCostPreTax,
    passThroughPreTax,
    markup,
    sellingSubtotal,
    gstBps: opts.gstBps,
    gst,
    total: sellingSubtotal + gst,
    componentRulesVersion: opts.componentRulesVersion ?? 1,
  };
}

/**
 * Owner rule (2026-12-05): a client is never charged less than Vishwaship's own courier cost. True when a saved quote
 * would sell below its cost (pre-tax) — booking refuses it. Margins are ≥ 0, so this only catches a bad snapshot
 * (e.g. a flat price or a hand-made rate below cost).
 */
export function sellsBelowCost(p: { costPreTax?: number; sellingSubtotal?: number }): boolean {
  const cost = Number(p.costPreTax), sell = Number(p.sellingSubtotal);
  if (!Number.isFinite(cost) || !Number.isFinite(sell)) return false; // old snapshots without these fields
  return sell < cost;
}

export interface MarkupSettings {
  global: { bps: Bps; ruleId: string; version: number };
  overrides: Array<{
    orgId: string;
    bps: Bps;
    ruleId: string;
    version: number;
    effectiveFrom: Date;
    clearedAt?: Date | null;
  }>;
}

/**
 * Pick exactly one markup. orgId must come from the authenticated session or API key on the
 * server, never from request input. A null orgId (public calculator) always gets the global rule.
 */
export function resolveMarkup(settings: MarkupSettings, orgId: string | null, now = new Date()): MarkupRule {
  if (orgId) {
    const active = settings.overrides
      .filter((o) => o.orgId === orgId && o.effectiveFrom <= now && !o.clearedAt)
      .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0];
    if (active) {
      return { bps: active.bps, source: "customer_override", ruleId: active.ruleId, ruleVersion: active.version };
    }
  }
  return { bps: settings.global.bps, source: "global", ruleId: settings.global.ruleId, ruleVersion: settings.global.version };
}

/** Versioned rule rows as stored (provider key "*" = all providers; orgId null = not customer-specific). */
export interface MarkupRow { id: string; provider: string; orgId: string | null; bps: Bps; version: number; effectiveFrom: Date; clearedAt?: Date | null }

export const GLOBAL_MARKUP_KEY = "*";
/** Owner 2026-12-03: 10% on every provider unless a provider default or the client's own % says otherwise. */
export const DEFAULT_GLOBAL_BPS = 1000;
/**
 * Built-in provider defaults, used only while Admin has saved none for that provider (Admin → Pricing → provider
 * defaults; migration 0063 saves them as editable rows). Owner 2026-12-03: Velocity 15%, every other provider 10%.
 * Owner 2026-12-18: DTDC Direct 20% (migration 0124 saves it as an editable row). BlitzShipz starts like DTDC and
 * QuickPost at 20% (migration 0125). Owner 2026-12-24: Delhivery B2C Direct 20% (migration 0137).
 * Owner 2026-12-29: Fship 20% on Gold, 15% Gold Plus, 13% Smart Saver (migration 0145).
 * Blue Dart Direct starts at 20% like the other direct couriers (migration 0149).
 */
export const BUILT_IN_PROVIDER_BPS: Record<string, Bps> = { velocity: 1500, dtdc: 2000, blitzshipz: 2000, delhivery_b2c: 2000, shipmozo_plus: 2500, fship: 2000, bluedart: 2000 };
/** Provider + service default key, e.g. "shipmozo:B2C". */
export const serviceMarkupKey = (adapter: string, mode: "B2C" | "B2B") => `${adapter}:${mode}`;

/**
 * Owner 2026-12-04: the provider's rate is raised by this % first, and the margin (default or the client's own %) is
 * added on top: Velocity ₹100 → ₹110 → ₹110 × (1 + margin). Cost and P&L keep the real provider rate.
 */
// "shypfy:B2B" (owner 2026-12-04, no loss ever): the B2B rate is our copy of Shypfy's courier-wise card, not a live
// API rate, and Shypfy bills the actual courier and weight later. 10% safety buffer first, then the margin on top —
// the client's own margin (even 0%) never eats into it.
export const PROVIDER_BASE_UPLIFT_BPS: Record<string, Bps> = { velocity: 1000, "shypfy:B2B": 1000 };

/** The base uplift for a provider and service ("adapter:B2B" first, then the adapter). */
export function baseUpliftFor(adapter: string, mode?: string): Bps {
  return (mode ? PROVIDER_BASE_UPLIFT_BPS[`${adapter}:${mode}`] : undefined) ?? PROVIDER_BASE_UPLIFT_BPS[adapter] ?? 0;
}

/** The markup with the provider's base uplift folded in (one combined %, so cost stays the real provider rate). */
export function withBaseUplift(adapter: string, m: MarkupRule, mode?: string): MarkupRule {
  const u = baseUpliftFor(adapter, mode);
  if (!u) return m;
  return { ...m, bps: Math.round(((10_000 + u) * (10_000 + m.bps)) / 10_000) - 10_000, baseUpliftBps: u, marginBps: m.bps };
}

/**
 * Providers whose margin the owner sets per client (Admin → Customers → Pricing; owner 2026-12-04: every courier
 * partner, Shipmozo B2B and B2C apart). Stored as a customer rule with this key (provider "velocity" or
 * "shipmozo:B2C", org_id = the client). Provider "*" with the client = one % for all.
 */
export const CLIENT_MARGIN_PROVIDERS: Array<{ key: string; label: string; adapter: string; mode: "B2C" | "B2B" }> = [
  { key: "delhivery_b2b", label: "Delhivery B2B", adapter: "delhivery_b2b", mode: "B2B" },
  { key: "delhivery_b2c", label: "Delhivery B2C", adapter: "delhivery_b2c", mode: "B2C" },
  { key: "shiporax", label: "Shipora X", adapter: "shiporax", mode: "B2C" },
  { key: "shipmozo:B2B", label: "Shipmozo B2B", adapter: "shipmozo", mode: "B2B" },
  { key: "shipmozo:B2C", label: "Shipmozo B2C", adapter: "shipmozo", mode: "B2C" },
  { key: "shipmozo_plus:B2B", label: "Shipmozo Plus B2B", adapter: "shipmozo_plus", mode: "B2B" },
  { key: "shipmozo_plus:B2C", label: "Shipmozo Plus B2C", adapter: "shipmozo_plus", mode: "B2C" },
  { key: "velocity", label: "Velocity B2C", adapter: "velocity", mode: "B2C" },
  { key: "shypfy:B2C", label: "Shypfy B2C", adapter: "shypfy", mode: "B2C" },
  { key: "shypfy:B2B", label: "Shypfy B2B", adapter: "shypfy", mode: "B2B" },
  { key: "shiprocket", label: "Shiprocket", adapter: "shiprocket", mode: "B2C" },
  { key: "indiapost", label: "India Post", adapter: "indiapost", mode: "B2C" },
  { key: "ekart", label: "Ekart Direct", adapter: "ekart", mode: "B2C" },
  { key: "dtdc", label: "DTDC Direct", adapter: "dtdc", mode: "B2C" },
  { key: "quickpost", label: "QuickPost B2C", adapter: "quickpost", mode: "B2C" },
  { key: "quickpost_b2b", label: "QuickPost B2B", adapter: "quickpost_b2b", mode: "B2B" },
  { key: "blitzshipz", label: "BlitzShipz B2C", adapter: "blitzshipz", mode: "B2C" },
  { key: "fship", label: "Fship B2C", adapter: "fship", mode: "B2C" },
  { key: "bluedart:B2C", label: "Blue Dart Direct B2C", adapter: "bluedart", mode: "B2C" },
  { key: "bluedart:B2B", label: "Blue Dart Direct B2B", adapter: "bluedart", mode: "B2B" },
];

/**
 * Pick exactly one markup, in this priority:
 *   1. the customer's own active percentage (an explicitly saved 0% counts): first for this provider + service
 *      ("shipmozo:B2C"), then for this provider ("velocity"), then the client's one-for-all percentage ("*");
 *   1b. the customer's plan (Bronze / Silver / Gold, src/server/plans.ts): its % for this provider, else its "*";
 *   2. the provider + service default ("shipmozo:B2C"), or the provider-wide default ("delhivery_b2b"),
 *      else the built-in provider default (Velocity 15%);
 *   3. the Vishwaship global default ("*"), 10%.
 * orgId must come from the authenticated session (null for the public calculator → never a customer rule).
 */
export function pickMarkup(rows: MarkupRow[], adapter: string, mode: "B2C" | "B2B", orgId: string | null, now = new Date(), plan?: { plan: string; margins: Record<string, Bps>; version: number } | null): MarkupRule {
  const live = rows.filter((r) => !r.clearedAt && r.effectiveFrom <= now);
  const newest = (xs: MarkupRow[]) => xs.sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime() || b.version - a.version)[0];
  if (orgId) {
    for (const key of [serviceMarkupKey(adapter, mode), adapter, GLOBAL_MARKUP_KEY]) {
      const c = newest(live.filter((r) => r.orgId === orgId && r.provider === key));
      if (c) return { bps: c.bps, source: "customer_override", ruleId: c.id, ruleVersion: c.version };
    }
  }
  if (plan) {
    const bps = plan.margins[adapter] ?? plan.margins[GLOBAL_MARKUP_KEY];
    if (bps != null) return { bps, source: "plan", ruleId: `plan:${plan.plan}`, ruleVersion: plan.version };
  }
  for (const key of [serviceMarkupKey(adapter, mode), adapter]) {
    const d = newest(live.filter((r) => r.orgId === null && r.provider === key));
    if (d) return { bps: d.bps, source: "provider_default", ruleId: d.id, ruleVersion: d.version };
  }
  if (BUILT_IN_PROVIDER_BPS[adapter] != null) return { bps: BUILT_IN_PROVIDER_BPS[adapter], source: "provider_default", ruleId: `default-${adapter}`, ruleVersion: 0 };
  const g = newest(live.filter((r) => r.orgId === null && r.provider === GLOBAL_MARKUP_KEY));
  return g ? { bps: g.bps, source: "global", ruleId: g.id, ruleVersion: g.version } : { bps: DEFAULT_GLOBAL_BPS, source: "global", ruleId: "default-10", ruleVersion: 0 };
}

/** True when the client has any own percentage (one-for-all or per provider). */
export function hasClientMarkup(rows: MarkupRow[], orgId: string, now = new Date()) {
  return rows.some((r) => r.orgId === orgId && !r.clearedAt && r.effectiveFrom <= now);
}

/** Shipmozo: customer price = provider rate × (1 + markup) — the whole comparable (pre-tax) rate is marked up once. */
export const ALL_ELIGIBLE_COMPONENT_RULES: Record<ComponentCode, ComponentRule> = {
  freight: { markupEligible: true }, fuel: { markupEligible: true }, fov: { markupEligible: true }, oda: { markupEligible: true }, handling: { markupEligible: true },
  cod_fee: { markupEligible: true }, rto: { markupEligible: true }, reverse: { markupEligible: true }, docket: { markupEligible: true }, other: { markupEligible: true },
};

/**
 * Delhivery Direct B2B: "Customer B2B freight = Delhivery base freight × (1 + markup / 100)".
 * Only the base freight receives the markup; fuel, docket, ROV, ODA, COD/FOD and other carrier charges pass
 * through at cost, and GST is charged once on the Vishwaship subtotal.
 */
export const DELHIVERY_B2B_COMPONENT_RULES: Record<ComponentCode, ComponentRule> = {
  freight: { markupEligible: true },
  fuel: { markupEligible: false }, docket: { markupEligible: false }, rto: { markupEligible: false }, reverse: { markupEligible: false },
  handling: { markupEligible: false }, oda: { markupEligible: false }, fov: { markupEligible: false }, cod_fee: { markupEligible: false }, other: { markupEligible: false },
};
