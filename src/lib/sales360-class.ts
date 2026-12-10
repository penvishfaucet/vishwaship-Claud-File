/**
 * Automatic lead classification (owner 2026-12-11): two filter layers that work across every sales step.
 * Source of truth = the ad form at /start/ (START_BUSINESS / START_CHANNEL / START_WEIGHT keys); Meta Instant Form
 * and other free-text answers are matched to the same keys. Unknown answers → "other"; missing → not specified.
 * One lead record; a lead shows in its business type AND its selling channel AND its shipping type.
 */
import { START_BUSINESS, START_CHANNEL } from "@/lib/lead-start";

export const BUSINESS_TYPES = [...START_BUSINESS.map((b) => ({ key: b.k as string, label: ({ manufacturer: "Manufacturer", d2c: "D2C seller", trader: "Reseller / trader", courier: "Courier service provider" } as Record<string, string>)[b.k] ?? b.label })), { key: "other", label: "Other business" }];
export const SELL_CHANNELS = [...START_CHANNEL.map((c) => ({ key: c.k as string, label: ({ shopify: "Shopify / WooCommerce", website: "Custom website", social: "Instagram / Facebook", manual: "Manual shipping" } as Record<string, string>)[c.k] ?? c.label })), { key: "other", label: "Other channel" }];
export const SHIP_TYPES = [
  { key: "b2b", label: "B2B cargo" }, { key: "b2c", label: "D2C / B2C" }, { key: "both", label: "Both B2B & B2C" }, { key: "other", label: "Other requirement" }, { key: "none", label: "Not specified" },
] as const;

export const businessLabel = (k: string | null | undefined) => BUSINESS_TYPES.find((b) => b.key === k)?.label ?? "";
export const channelLabel = (k: string | null | undefined) => SELL_CHANNELS.find((c) => c.key === k)?.label ?? "";
export const shipLabel = (k: string | null | undefined) => SHIP_TYPES.find((s) => s.key === (k || "none"))?.label ?? "";
export const isBusiness = (k: unknown) => BUSINESS_TYPES.some((b) => b.key === k);
export const isChannel = (k: unknown) => SELL_CHANNELS.some((c) => c.key === k);

const norm = (s: unknown) => String(s ?? "").toLowerCase().replace(/[_-]+/g, " ").trim();
/** Free text ("Manufacturer", "manufacturer_/_factory", "D2C Brand") → business key; "" when empty. */
export function businessFrom(v: unknown): string {
  const t = norm(v); if (!t) return "";
  if (isBusiness(t)) return t;
  if (/manufactur|factory|maker|producer/.test(t)) return "manufacturer";
  if (/courier|logistic|franchise|delivery partner|cargo agent/.test(t)) return "courier";
  if (/d2c|brand|online seller|e ?commerce|ecom|seller/.test(t)) return "d2c";
  if (/trad|resell|wholesal|distribut|dealer|retail/.test(t)) return "trader";
  return "other";
}
/** Free text → selling-channel key; "" when empty. */
export function channelFrom(v: unknown): string {
  const t = norm(v); if (!t) return "";
  if (isChannel(t)) return t;
  if (/shopify|woo|wix|dukaan|bigcommerce|magento/.test(t)) return "shopify";
  if (/insta|facebook|whats ?app|social|meta/.test(t)) return "social";
  if (/website|own site|web/.test(t)) return "website";
  if (/manual|offline|shop|store|no website/.test(t)) return "manual";
  return "other";
}
/** Free text ("B2B", "both", "more than 10 kg") → shipping key; "" when empty. */
export function shipFrom(v: unknown): string {
  const t = norm(v); if (!t) return "";
  if (/both|b2b.*b2c|b2c.*b2b/.test(t)) return "both";
  if (/b2b|cargo|bulk|over10|more than 10|10 ?kg\+|heavy|ltl|ptl/.test(t)) return "b2b";
  if (/b2c|d2c|parcel|under10|under 10|less than 10|ecom/.test(t)) return "b2c";
  return "other";
}

/** Filter values: business filter "b:manufacturer" / "c:shopify" (one dropdown, two groups); shipping "b2b" … "none". */
export function parseBizFilter(v: string | null | undefined): { business?: string; channel?: string } {
  const [k, x] = String(v ?? "").split(":");
  if (k === "b" && isBusiness(x)) return { business: x };
  if (k === "c" && isChannel(x)) return { channel: x };
  return {};
}
export const isShipFilter = (v: unknown) => SHIP_TYPES.some((s) => s.key === v);
/** "Manufacturer | Shopify | B2B" tags for a card. */
export function classTags(l: { businessType?: string | null; sellChannel?: string | null; segment?: string | null }) {
  return [businessLabel(l.businessType), channelLabel(l.sellChannel), l.segment ? shipLabel(l.segment) : ""].filter(Boolean);
}

type Answer = { q?: unknown; a?: unknown };
/**
 * Classify one lead from what it already holds: the form answers (any question wording), the Meta-mapped
 * sales channel / segment and the "interest" line. Existing values win (a manual correction is never overwritten).
 */
export function classify(l: { answers?: unknown; interest?: string | null; salesChannel?: string | null; segment?: string | null; businessType?: string | null; sellChannel?: string | null }) {
  const answers: Answer[] = Array.isArray(l.answers) ? (l.answers as Answer[]) : [];
  const find = (re: RegExp) => answers.find((x) => re.test(String(x?.q ?? "").toLowerCase()))?.a;
  const business = l.businessType || businessFrom(find(/business|company type|what do you do|kaun|aap kya/));
  const channel = l.sellChannel || channelFrom(find(/sell|channel|platform|website|store|kahan/)) || channelFrom(l.salesChannel);
  let ship = l.segment || shipFrom(find(/weight|shipping|ship type|requirement|b2b|cargo|parcel/));
  if (!ship && l.interest) ship = shipFrom(l.interest);
  return { businessType: business || null, sellChannel: channel || null, segment: ship || null };
}
