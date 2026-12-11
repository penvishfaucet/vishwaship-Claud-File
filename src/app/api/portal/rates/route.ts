import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { MSG, PublicRatesInput, pinView, publicRates } from "@/server/quotes/public-rates";
import { rateLimit } from "@/server/security/rate-limit";

/**
 * Customer Portal Rate Calculator, same form and results as the website one (owner 2026-12-04): B2C and B2B together
 * at this account's prices — its own price, and Bronze / Silver / Gold with its countdown when the plans are offered.
 */
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const rl = await rateLimit(`rates:${s.orgId}`, 30, 60);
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
    // courier cost only when staff opened this account in Admin view (impersonation), never for the customer
    const adminView = !!s.impersonatorId && s.impersonatorKind === "staff";
    const r = await publicRates(v, { orgId: s.orgId, withCost: adminView });
    const pins = { origin: pinView(r.pins.origin.result), dest: pinView(r.pins.dest.result) };
    if (!r.ok) return apiError(422, "validation_error", MSG.pinUnknown, { fields: r.fieldErrors, pins });
    const { planBook, planInfo } = await import("@/server/plans");
    const book = await planBook(s.orgId);
    return NextResponse.json({ offers: r.offers, services: r.services.filter((x) => x.state === "available" || x.state === "no_service"), empty: r.empty, pins, chargeableKg: r.chargeableKg, adminView, plans: book.offered ? await planInfo(s.orgId, book) : null });
  } catch (e) {
    console.error("[portal-rates]", (e as Error).message);
    return apiError(503, "provider_error", MSG.retry);
  }
}
