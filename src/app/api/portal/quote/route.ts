import { presentNotices, presentOffer } from "@/server/quotes/present";
import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { QuoteInput, toQuoteRequest } from "@/server/quotes/input";
import { bookingQuotes } from "@/server/quotes/booking-quotes";
import { getQuotes } from "@/server/quotes/service";
import { rateLimit } from "@/server/security/rate-limit";
import { isPlanKey } from "@/lib/plans";

/** Customer quotes: markup chosen on the server from the session's org (override or global). */
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const rl = await rateLimit(`quote:${s.orgId}`, 120, 60);
  if (!rl.ok) return apiError(429, "rate_limited", "Too many rate checks", { retryAfter: rl.retryAfter });
  const p = await parseJson(req, QuoteInput);
  if (!p.ok) return p.res;
  // every service at Bronze / Silver / Gold (each bookable), with this account's countdown per plan;
  // ?plan=gold: only that plan's prices (Rate Chart style comparison)
  const plan = new URL(req.url).searchParams.get("plan");
  // ?withB2b=1 (booking screen): a light B2C parcel also gets the B2B (LTL) services, as in the Rate Calculator (owner 2026-12-24)
  const quote = new URL(req.url).searchParams.get("withB2b") === "1" ? bookingQuotes : getQuotes;
  const { offers, errors } = await quote(toQuoteRequest(p.data), s.orgId, isPlanKey(plan) ? { plan } : { withPlans: true });
  const { planBook, planInfo } = await import("@/server/plans");
  const book = await planBook(s.orgId);
  // Phase 3: which offer to suggest, by the client's own rule (cheapest unless they chose otherwise). Prices are unchanged.
  let recommended: { quoteId: string; rule: string; reason: string } | null = null;
  try {
    const { clientDailyWorkOn, dailyWorkSettings, carrierDeliveryRates } = await import("@/server/portal/daily");
    if (offers.length && (await clientDailyWorkOn())) {
      const { recommendOffer } = await import("@/lib/client-daily");
      const rule = (await dailyWorkSettings(s.orgId)).recommend;
      const pick = recommendOffer(offers, rule, rule === "best_delivery" ? await carrierDeliveryRates(s.orgId) : []);
      if (pick) recommended = { quoteId: pick.offer.quoteId, rule, reason: pick.reason };
    }
    // without Daily work: still mark the best Velocity service Recommended (owner 2026-12-11); prices unchanged
    if (!recommended) {
      const { recommendOffer } = await import("@/lib/client-daily");
      const pick = recommendOffer(offers, "cheapest");
      if (pick && pick.reason.startsWith("Recommended")) recommended = { quoteId: pick.offer.quoteId, rule: "cheapest", reason: pick.reason };
    }
  } catch (e) { console.error("[quote recommend]", (e as Error).message); }
  return NextResponse.json({
    recommended,
    plans: book.offered ? await planInfo(s.orgId, book) : null,
    defaultPlan: book.offered ? book.defaultPlan : null,
    offers: offers.map(presentOffer),
    unavailable: errors.length,
    notices: presentNotices(errors),
  });
}
