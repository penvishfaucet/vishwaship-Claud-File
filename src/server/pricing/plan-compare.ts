import "server-only";
import { priceLists } from "@/server/pricing/price-lists";
import { pickedPlanPricing, type RatePlanOption } from "@/server/pricing/rate-plan-picker";
import { type PublicRatesInput, publicRates } from "@/server/quotes/public-rates";
import type { CourierAnswers } from "@/server/quotes/service";

/**
 * Public plan comparison, /rate-calculator/ (owner 2026-12-29): every courier service at Gold, Gold Plus and Smart Saver
 * side by side, priced exactly as an account on that list books. Only these three names are public: another list made in
 * Admin → Pricing (a price for one customer, say) never appears here by itself. Cost and margin never leave the server.
 */
const PUBLIC_PLANS = ["gold", "gold plus", "smart saver"];
const plain = (name: string) => name.toLowerCase().replace(/\b(plan|account|list)\b/g, " ").replace(/\s+/g, " ").trim();

/** Pure: the public plans among the live lists, in the order the page shows them. */
export function publicPlansOf<T extends { name: string; kind: string }>(lists: T[]): T[] {
  return PUBLIC_PLANS.map((n) => lists.find((l) => l.kind === "zone" && plain(l.name) === n)).filter((l): l is T => !!l);
}

export async function comparedPlans(): Promise<RatePlanOption[]> {
  return publicPlansOf(await priceLists()).map((l) => ({ id: l.id, name: l.name, kind: "zone" as const }));
}

type Rates = Extract<Awaited<ReturnType<typeof publicRates>>, { ok: true }>;
type Row = Rates["offers"][number];
/** The same courier service on every plan (the quote engine lists each one once). */
const rowKey = (o: Row) => [o.mode, o.carrierCode, o.serviceName.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim(), o.paymentMode].join("|");

/** Pure: one row per service with its price on each plan; the first plan leads (order and headline). */
export function mergePlans(runs: Array<{ plan: { id: string; name: string }; offers: Row[] }>) {
  const others = runs.map((r) => ({ plan: r.plan, by: new Map(r.offers.map((o) => [rowKey(o), o])) }));
  return (runs[0]?.offers ?? []).map((o) => ({
    ...o,
    prices: others.flatMap(({ plan, by }) => {
      const x = by.get(rowKey(o));
      return x ? [{ id: plan.id, name: plan.name, total: x.total, gst: x.gst, sellingSubtotal: x.sellingSubtotal, lines: x.lines, payer: x.payer }] : [];
    }),
  }));
}

export async function comparePlanRates(v: PublicRatesInput) {
  const plans = await comparedPlans();
  if (!plans.length) throw new Error("no public plan");
  // each courier is asked once; the three plans are priced from the same answers
  const answers: CourierAnswers = new Map();
  const runs = await Promise.all(plans.map(async (plan) => {
    const picked = await pickedPlanPricing(plan.id, v.originPincode, false);
    if (!picked.ok) throw new Error(`plan ${plan.name} not available`);
    return { plan, r: await publicRates(v, { orgId: null, linkPricing: picked.pricing, answers }) };
  }));
  const first = runs[0].r;
  if (!first.ok) return first;
  return { ...first, offers: mergePlans(runs.flatMap(({ plan, r }) => (r.ok ? [{ plan, offers: r.offers }] : []))) };
}
