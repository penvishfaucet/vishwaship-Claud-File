import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/server/http";
import { MSG, pinView, publicRates } from "@/server/quotes/public-rates";
import { getRateLink } from "@/server/franchise-rates/links";
import { getCustomerRateLink } from "@/server/customer-rate-links";
import { linkPricing } from "@/server/customer-rate-view";
import { signupPlanLink } from "@/server/signup-plan";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { FOD_RULE_TEXT, chargeableKg, fodAllowed } from "@/lib/payment";
import { DEFAULT_INVOICE_RUPEES, checkPackages, modeForKg } from "@/lib/landing-rates";

const pin = z.string().regex(/^[1-9]\d{5}$/, MSG.pinFormat);
const cm = z.number().positive("Enter the size in cm.").max(500, "Maximum 500 cm.").optional();
/** One box size, as on Create Order (owner 2026-12-12): how many, the weight of each, and L × B × H in cm. */
const Box = z.object({
  count: z.number().int("Whole boxes only.").min(1, "At least 1 box.").max(500, "Maximum 500 boxes."),
  weightKg: z.number({ invalid_type_error: "Enter the weight in kg." }).positive("Enter the weight in kg.").max(5000, "Maximum 5,000 kg."),
  lengthCm: cm, breadthCm: cm, heightCm: cm,
});
const Input = z.object({
  origin: pin,
  dest: pin,
  /** one box of this weight (older form); boxes wins when sent */
  weightKg: z.number({ invalid_type_error: "Enter the weight in kg." }).positive("Enter the weight in kg.").max(5000, "Maximum 5,000 kg.").optional(),
  boxes: z.array(Box).min(1).max(20, "Maximum 20 box sizes.").optional(),
  pay: z.enum(["prepaid", "cod", "fod"]).default("prepaid"),
  codAmount: z.number().min(0).max(5_00_000, "Maximum ₹5,00,000.").optional(),
}).refine((v) => !!v.boxes || v.weightKg != null, { message: "Enter the weight in kg.", path: ["weightKg"] })
  .refine((v) => v.pay !== "cod" || (v.codAmount ?? 0) > 0, { message: "Enter the COD amount to collect.", path: ["codAmount"] });

/**
 * Check Shipping Rates (Franchise Rate List / Meta ads landing page, owner 2026-12-05): pickup PIN, delivery PIN and
 * weight → every courier partner's live rate at the default margins of Admin → Pricing (Velocity / Shypfy B2B with their
 * 10% safety uplift) — exactly the website calculator, booking and the default Rate Chart PDF (owner 2026-12-08). GST once. Over 15 kg → B2B rates, else B2C.
 * Prepaid, COD (with the amount to collect) or FOD (over 15 kg only): the courier's own COD / FOD charges are in the cost
 * the margin is added to, exactly as at booking. Boxes as on Create Order (count, weight, L × B × H; owner 2026-12-12) or one box of the weight; invoice value ₹5,000 or the COD amount if higher. A personal link with its own margin keeps that margin. Nothing is saved.
 */
export async function POST(req: Request) {
  const rl = await rateLimit(`frcheck:${clientIp(req)}`, 20, 60);
  if (!rl.ok) return apiError(429, "rate_limited", "Too many rate checks. Please wait a minute and try again.", { retryAfter: rl.retryAfter });
  let body: unknown;
  try { body = await req.json(); } catch { return apiError(400, "validation_error", "Body must be JSON"); }
  const p = Input.safeParse(body);
  if (!p.success) {
    const fields: Record<string, string> = {};
    for (const i of p.error.issues) fields[String(i.path[0])] ??= i.message;
    return apiError(422, "validation_error", "Please check the highlighted fields.", { fields });
  }
  const { origin, dest, pay } = p.data;
  const cod = pay === "cod" ? p.data.codAmount ?? 0 : 0;
  // every box (count × size × weight), the chargeable weight = actual or volumetric (÷5000), whichever is higher
  const packages = checkPackages(p.data);
  const kg = Math.round(chargeableKg(packages) * 1000) / 1000;
  if (kg > 5000) return apiError(422, "validation_error", "Please check the highlighted fields.", { fields: { weightKg: "Maximum 5,000 kg in all." } });
  if (pay === "fod" && !fodAllowed(kg)) return apiError(422, "validation_error", "Please check the highlighted fields.", { fields: { pay: `FOD is ${FOD_RULE_TEXT.toLowerCase()}.` } });
  const mode = modeForKg(kg);
  // several boxes: B2C couriers take one box per shipment, so B2B (cargo, several boxes) is checked as well — as the
  // website calculator does — and the visitor gets a rate instead of "no courier" (owner 2026-12-12)
  const boxCount = packages.reduce((t, b) => t + b.count, 0);
  const modes: Array<"B2C" | "B2B"> = mode === "B2C" && boxCount > 1 ? ["B2C", "B2B"] : [mode];
  try {
    const qs = new URL(req.url).searchParams;
    // a customised rate list link (owner 2026-12-08): that customer account's own prices — the same as its booking
    // the sign-up page (owner 2026-12-14): the "Gold Plus" price list, as a link with no account would price it
    const custom = qs.get("plan") === "signup" ? await signupPlanLink() : await getCustomerRateLink(qs.get("custom"));
    const link = custom ? null : await getRateLink(qs.get("link"));
    const input = { originPincode: origin, destinationPincode: dest, paymentType: pay, codAmountRupees: cod, declaredValueRupees: Math.max(DEFAULT_INVOICE_RUPEES, cod), packages };
    // a link with no account (owner 2026-12-08): the default rates ± its points at its plan — the same as its page and PDF
    const r = custom?.orgId
      ? await publicRates(input, { orgId: custom.orgId, modes })
      : custom
      ? await publicRates(input, { franchise: true, modes, linkPricing: await linkPricing(custom) })
      : await publicRates(input, { franchise: true, modes, includeRestricted: !!link?.shipora, markupBps: link?.marginBps ?? null });
    const pins = { origin: pinView(r.pins.origin.result), dest: pinView(r.pins.dest.result) };
    if (!r.ok) return apiError(422, "validation_error", MSG.pinUnknown, { fields: r.fieldErrors, pins });
    const offers = r.offers.map((o) => ({
      carrierCode: o.carrierCode, carrierName: o.carrierName, serviceName: o.serviceName, mode: o.mode,
      etaDays: o.etaDays, chargeableWeightGrams: o.chargeableWeightGrams, total: o.total, sellingSubtotal: o.sellingSubtotal, gst: o.gst,
      lines: o.lines, payer: o.payer, partnerCode: o.partnerCode, push: o.push,
    }));
    const shownMode = offers.length && offers.every((o) => o.mode === "B2B") ? "B2B" : mode;
    return NextResponse.json({ mode: shownMode, pay, offers, empty: r.empty, pins, chargeableKg: kg });
  } catch (e) {
    console.error("[franchise-check]", (e as Error).message);
    return apiError(503, "provider_error", MSG.retry);
  }
}
