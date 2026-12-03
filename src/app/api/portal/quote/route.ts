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
  // Calculator: every service at Bronze / Silver / Gold, with this account's countdown per plan.
  // ?plan=gold: only that plan's prices (Rate Chart style comparison).
  // ?booking=1 (booking screen, owner 2026-12-03): ONE price per courier — the account's own price (own %, else its
  // best active plan, else Bronze); with &plan= the plan picked in the Rate Calculator, if this account may book on it.
  const url = new URL(req.url);
  const plan = url.searchParams.get("plan");
  const booking = url.searchParams.get("booking") === "1";
  const { planBook, planInfo } = await import("@/server/plans");
  const book = await planBook(s.orgId);
  const bookPlan = booking && isPlanKey(plan) && book.offered && book.plans[plan].canBook ? plan : null;
  const { offers, errors } = await getQuotes(toQuoteRequest(p.data), s.orgId, booking ? (bookPlan ? { plan: bookPlan } : {}) : isPlanKey(plan) ? { plan } : { withPlans: true });
  if (booking) return NextResponse.json({ plan: bookPlan, offers: offers.map(presentOffer), unavailable: errors.length, notices: presentNotices(errors) });
  return NextResponse.json({
    plans: book.offered ? await planInfo(s.orgId, book) : null,
    defaultPlan: book.offered ? book.defaultPlan : null,
    offers: offers.map(presentOffer),
    unavailable: errors.length,
    notices: presentNotices(errors),
  });
}
