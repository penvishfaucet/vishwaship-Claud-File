import { presentNotices, presentOffer } from "@/server/quotes/present";
import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { QuoteInput, toQuoteRequest } from "@/server/quotes/input";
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
  const { offers, errors } = await getQuotes(toQuoteRequest(p.data), s.orgId, isPlanKey(plan) ? { plan } : { withPlans: true });
  const { planBook, planInfo } = await import("@/server/plans");
  const book = await planBook(s.orgId);
  return NextResponse.json({
    plans: book.offered ? await planInfo(s.orgId, book) : null,
    defaultPlan: book.offered ? book.defaultPlan : null,
    offers: offers.map(presentOffer),
    unavailable: errors.length,
    notices: presentNotices(errors),
  });
}
