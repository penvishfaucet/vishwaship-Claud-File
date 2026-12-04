import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { apiError } from "@/server/http";
import { MSG, PublicRatesInput, pinView, publicRates } from "@/server/quotes/public-rates";
import { getFranchiseRateSettings } from "@/server/franchise-rates/settings";
import { getRateLink, linkMargin } from "@/server/franchise-rates/links";
import { clientIp, rateLimit } from "@/server/security/rate-limit";

/**
 * Franchise Rate List calculator, same form and results as the website Rate Calculator (owner 2026-12-04): B2C and
 * B2B together, live courier cost + exactly the franchise margin (or a personal link's margin), GST once. No plans,
 * nothing saved; booking re-quotes on the client's own account.
 */
export async function POST(req: Request) {
  const rl = await rateLimit(`frrates:${clientIp(req)}`, 20, 60);
  if (!rl.ok) return apiError(429, "rate_limited", "Too many rate checks. Please wait a minute and try again.", { retryAfter: rl.retryAfter });
  let body: unknown;
  try { body = await req.json(); } catch { return apiError(400, "validation_error", "Body must be JSON"); }
  let v;
  try { v = PublicRatesInput.parse(body); }
  catch (e) {
    const fields: Record<string, string> = {};
    if (e instanceof ZodError) for (const i of e.issues) {
      const k = i.path[0] === "originPincode" ? "origin" : i.path[0] === "destinationPincode" ? "dest" : i.path[0] === "codAmountRupees" ? "cod" : i.path[0] === "paymentType" ? "pay" : i.path[0] === "declaredValueRupees" ? "value" : "packages";
      fields[k] ??= i.message;
    }
    return apiError(422, "validation_error", "Please check the highlighted fields.", { fields });
  }
  try {
    const { marginBps } = await getFranchiseRateSettings();
    // a personal link (?link=…) carries its own margin and may include Shipora X rates; the standard page never does
    const link = await getRateLink(new URL(req.url).searchParams.get("link"));
    const r = await publicRates(v, { franchise: true, markupBps: linkMargin(link, marginBps), includeRestricted: !!link?.shipora });
    const pins = { origin: pinView(r.pins.origin.result), dest: pinView(r.pins.dest.result) };
    if (!r.ok) return apiError(422, "validation_error", MSG.pinUnknown, { fields: r.fieldErrors, pins });
    // public page: services that are not set up stay an Admin matter — only the ones that answered are listed
    return NextResponse.json({ offers: r.offers, services: r.services.filter((s) => s.state === "available" || s.state === "no_service"), empty: r.empty, pins, chargeableKg: r.chargeableKg, plans: null });
  } catch (e) {
    console.error("[franchise-rates]", (e as Error).message);
    return apiError(503, "provider_error", MSG.retry);
  }
}
