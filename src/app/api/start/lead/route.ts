import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/server/http";
import { addActivity, createLead } from "@/server/crm/leads";
import { normMobile } from "@/lib/crm";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { START_BUSINESS, START_CHANNEL, START_VOLUME, START_WEIGHT, startKeys, startLabel } from "@/lib/lead-start";

const opt = (n: number) => z.string().trim().max(n).optional().nullable();
const Input = z.object({
  name: z.string().trim().min(2, "Please enter your name.").max(80),
  mobile: z.string().refine((m) => /^[6-9]\d{9}$/.test(normMobile(m)), "Enter a valid 10-digit WhatsApp number."),
  business: z.enum(startKeys(START_BUSINESS)),
  weight: z.enum(startKeys(START_WEIGHT)),
  channel: z.enum(startKeys(START_CHANNEL)),
  volume: z.enum(startKeys(START_VOLUME)),
  utmSource: opt(80), utmMedium: opt(80), utmCampaign: opt(160), utmContent: opt(160), utmTerm: opt(160), fbclid: opt(300),
});

/**
 * The short ad form (/start/): saves the visitor as a CRM lead (source "website") with the four answers and the ad
 * they came from, before the page opens WhatsApp. The same open mobile again → a timeline entry, never a second lead.
 */
export async function POST(req: Request) {
  const rl = await rateLimit(`startlead:${clientIp(req)}`, 6, 600);
  if (!rl.ok) return apiError(429, "rate_limited", "Please wait a few minutes and try again.", { retryAfter: rl.retryAfter });
  let body: unknown;
  try { body = await req.json(); } catch { return apiError(400, "validation_error", "Body must be JSON"); }
  const p = Input.safeParse(body);
  if (!p.success) {
    const fields: Record<string, string> = {};
    for (const i of p.error.issues) fields[String(i.path[0])] ??= i.message;
    return apiError(422, "validation_error", "Please check the highlighted fields.", { fields });
  }
  const v = p.data;
  const business = startLabel(START_BUSINESS, v.business), weight = startLabel(START_WEIGHT, v.weight);
  const channel = startLabel(START_CHANNEL, v.channel), volume = `${startLabel(START_VOLUME, v.volume)} shipments / month`;
  const fromAd = !!(v.fbclid || v.utmSource);
  const answers = [
    { q: "Business type", a: business },
    { q: "Parcel weight", a: weight },
    { q: "Sells through", a: channel },
    { q: "Monthly shipments", a: volume },
    ...(v.utmSource ? [{ q: "Came from", a: v.utmSource }] : []),
    ...(v.utmMedium ? [{ q: "Placement", a: v.utmMedium }] : []),
    ...(v.utmTerm ? [{ q: "Ad set", a: v.utmTerm }] : []),
    ...(v.utmContent ? [{ q: "Ad", a: v.utmContent }] : []),
  ];
  try {
    const r = await createLead({
      name: v.name, mobile: v.mobile, source: "website",
      campaign: v.utmCampaign || (fromAd ? "Meta ad — lead form" : "Lead form (/start)"),
      adName: v.utmContent || null, interest: v.business === "courier" ? "Courier business (franchise)" : v.weight === "over10" ? "B2B cargo (10 kg+)" : "B2C parcels", volume, answers,
    }, null);
    await addActivity(r.id, "form", `Filled the short form: ${business}, ${weight}, ${channel}, ${volume}`, null,
      { page: "start", repeat: r.existing, business: v.business, weight: v.weight, channel: v.channel, volume: v.volume, ad: v.utmContent ?? undefined, fbclid: v.fbclid ?? undefined });
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[start-lead]", (e as Error).message);
    return apiError(503, "internal_error", "Could not save right now.");
  }
}
