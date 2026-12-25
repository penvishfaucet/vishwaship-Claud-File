import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { apiError } from "@/server/http";
import { pickedPlanPricing } from "@/server/pricing/rate-plan-picker";
import { MSG, PublicRatesInput, pinView, publicRates } from "@/server/quotes/public-rates";
import { apiActor } from "@/server/sales360/actor";
import { salesPlans } from "@/server/sales360/plans";
import { rateLimit } from "@/server/security/rate-limit";

const FIELD: Record<string, string> = { originPincode: "origin", destinationPincode: "dest", codAmountRupees: "cod", paymentType: "pay", declaredValueRupees: "value" };

/** Sales360 → Rate calculator: the chosen plan's customer prices. Nothing is saved; courier cost and margin are never sent. */
export async function POST(req: Request) {
  const a = await apiActor();
  if (!a || a.s360 === "finance") return apiError(403, "forbidden", "You don't have access to the Sales360 calculator");
  const rl = await rateLimit(`s360rates:${a.userId}`, 30, 60);
  if (!rl.ok) return apiError(429, "rate_limited", "Too many rate checks. Please wait a minute and try again.", { retryAfter: rl.retryAfter });
  let body: unknown;
  try { body = await req.json(); } catch { return apiError(400, "validation_error", "Body must be JSON"); }
  let v;
  try { v = PublicRatesInput.parse(body); }
  catch (e) {
    const fields: Record<string, string> = {};
    if (e instanceof ZodError) for (const i of e.issues) fields[FIELD[String(i.path[0])] ?? "packages"] ??= i.message;
    return apiError(422, "validation_error", "Please check the highlighted fields.", { fields });
  }
  try {
    const wanted = (body as { ratePlanId?: unknown }).ratePlanId;
    const plan = (await salesPlans()).find((p) => p.id === wanted);
    const picked = plan ? await pickedPlanPricing(plan.id, v.originPincode, false) : null;
    if (!picked?.ok) return apiError(422, "validation_error", "This plan no longer exists. Reload the page and choose again.");
    const r = await publicRates(v, { orgId: null, linkPricing: picked.pricing });
    const pins = { origin: pinView(r.pins.origin.result), dest: pinView(r.pins.dest.result) };
    if (!r.ok) return apiError(422, "validation_error", MSG.pinUnknown, { fields: r.fieldErrors, pins });
    return NextResponse.json({ offers: r.offers, services: r.services.filter((x) => x.state === "available" || x.state === "no_service"), empty: r.empty, pins, chargeableKg: r.chargeableKg, ratePlan: picked.plan });
  } catch (e) {
    console.error("[sales360-rates]", (e as Error).message);
    return apiError(503, "provider_error", MSG.retry);
  }
}
