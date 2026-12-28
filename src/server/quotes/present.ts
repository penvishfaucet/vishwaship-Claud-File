import { isFeaturedProvider } from "@/lib/featured";
import { isPushProvider } from "@/lib/push-courier";
import type { QuoteOffer } from "./service";

type Presented = ReturnType<typeof presentOne> & { plans?: Partial<Record<string, ReturnType<typeof presentOne>>> };

/** Customer-facing view of a priced offer: selling breakdown and who pays — never carrier cost or margin. With plans:
 *  the same service at Bronze / Silver / Gold, each with its own quote to book. */
export const presentOffer = (o: QuoteOffer): Presented => ({
  ...presentOne(o),
  ...(o.plans ? { plans: Object.fromEntries(Object.entries(o.plans).map(([k, v]) => [k, presentOne(v!)])) } : {}),
});

/** The weight shown beside a price is the one that price follows (owner 2026-12-28). Flat plans go by their own slab. */
const shownWeight = (o: QuoteOffer) => (o.flatPlan || o.allin ? o.chargeableWeightGrams : Math.max(o.chargeableWeightGrams, o.pricedWeightGrams ?? 0));

const presentOne = (o: QuoteOffer) => ({
  plan: o.plan ?? null,
  quoteId: o.quoteId, carrierCode: o.carrierCode, carrierName: o.carrierName, serviceName: o.serviceName, mode: o.mode,
  etaDays: o.etaDays, chargeableWeightGrams: shownWeight(o), isPilot: !!o.isPilot, partnerCode: o.partnerCode ?? null,
  featured: isFeaturedProvider(o.provider), // "Recommended" badge only, lists stay cheapest first (owner 2026-12-14); never names the partner
  push: isPushProvider(o.provider), // our Delhivery B2C: green "Recommended" card (owner 2026-12-26)
  recommended: !!o.recommended, // booking's "Recommended" pick: the most profitable offer (no cost or margin shown)
  lines: o.lines.map((l) => ({ code: l.code, label: l.label, sellPreTax: l.sellPreTax })),
  sellingSubtotal: o.sellingSubtotal, gst: o.gst, total: o.total, expiresAt: o.expiresAt, isDemo: o.isDemo,
  pending: o.pending ?? null, warning: o.warning ?? null, scores: o.scores ?? null, paymentMode: o.paymentMode, payer: { sender: o.payer.sender, receiver: o.payer.receiver },
});

/** Reasons a service gave no rate, safe to show to the customer (no secrets; provider text trimmed). */
export const presentNotices = (errors: string[]) => errors.map((e) => e.replace(/\s+/g, " ").slice(0, 160));
