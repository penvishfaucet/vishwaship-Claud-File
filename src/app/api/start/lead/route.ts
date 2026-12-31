import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/server/http";
import { addActivity, createLead } from "@/server/crm/leads";
import { normMobile } from "@/lib/crm";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { sendCapiLead } from "@/server/marketing/meta-capi";
import { START_BUSINESS, START_CHANNEL, START_VOLUME, START_WEIGHT, startKeys, startLabel } from "@/lib/lead-start";

const opt = (n: number) => z.string().trim().max(n).optional().nullable();
const Input = z.object({
  name: z.string().trim().min(2, "Please enter your name.").max(80),
  mobile: z.string().refine((m) => /^[6-9]\d{9}$/.test(normMobile(m)), "Enter a valid 10-digit WhatsApp number."),
  business: z.enum(startKeys(START_BUSINESS)).optional(),
  weight: z.enum(startKeys(START_WEIGHT)).optional(),
  channel: z.enum(startKeys(START_CHANNEL)).optional(),
  volume: z.enum(startKeys(START_VOLUME)).optional(),
  utmSource: opt(80), utmMedium: opt(80), utmCampaign: opt(160), utmContent: opt(160), utmTerm: opt(160), fbclid: opt(300),
  eventId: z.string().trim().regex(/^[\w-]{8,64}$/).optional().nullable(), fbp: opt(120), fbc: opt(400), pageUrl: opt(600),
});

/**
 * The short ad form (/start/): saves the visitor as a CRM lead (source "website") with the ad they came
 * from, before WhatsApp opens (owner 2026-12-31). The four answers are optional: phones still showing the older page send them. The same open mobile again → a timeline entry, never a second lead.
 */
export async function POST(req: Request) {
  // phones on one mobile network share an address, so the limit is loose
  const rl = await rateLimit(`startlead:${clientIp(req)}`, 30, 600);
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
  const business = v.business && startLabel(START_BUSINESS, v.business), weight = v.weight && startLabel(START_WEIGHT, v.weight);
  const channel = v.channel && startLabel(START_CHANNEL, v.channel), volume = v.volume && `${startLabel(START_VOLUME, v.volume)} shipments / month`;
  const given = [business, weight, channel, volume].filter(Boolean).join(", ");
  const fromAd = !!(v.fbclid || v.utmSource);
  const answers = [
    ...(given ? [] : [{ q: "Contact on", a: "WhatsApp 99974 04427" }]),
    ...(business ? [{ q: "Business type", a: business }] : []),
    ...(weight ? [{ q: "Parcel weight", a: weight }] : []),
    ...(channel ? [{ q: "Sells through", a: channel }] : []),
    ...(volume ? [{ q: "Monthly shipments", a: volume }] : []),
    ...(v.utmSource ? [{ q: "Came from", a: v.utmSource }] : []),
    ...(v.utmMedium ? [{ q: "Placement", a: v.utmMedium }] : []),
    ...(v.utmTerm ? [{ q: "Ad set", a: v.utmTerm }] : []),
    ...(v.utmContent ? [{ q: "Ad", a: v.utmContent }] : []),
  ];
  try {
    const r = await createLead({
      name: v.name, mobile: v.mobile, source: "website", fromAd: true, // only our ads open this page
      campaign: v.utmCampaign || (fromAd ? "Meta ad — lead form" : "Lead form (/start)"),
      adName: v.utmContent || null, businessType: v.business, sellChannel: v.channel, segment: v.weight && (v.weight === "over10" ? "b2b" : "b2c"),
      interest: v.business === "courier" ? "Courier business (franchise)" : v.weight === "over10" ? "B2B cargo (10 kg+)" : v.weight ? "B2C parcels" : "Shipping rates", volume, answers,
    }, null);
    await addActivity(r.id, "form", given ? `Filled the short form: ${given}` : "Tapped Chat on WhatsApp on the ad page: WhatsApp opened on 99974 04427", null,
      { page: "start", repeat: r.existing, business: v.business, weight: v.weight, channel: v.channel, volume: v.volume, ad: v.utmContent ?? undefined, fbclid: v.fbclid ?? undefined });
    // tell Meta from the server too (same event id as the browser pixel → counted once); never blocks or fails the save
    if (v.eventId && !r.existing) {
      const ok = (u: string | null | undefined) => { try { return !!u && new URL(u).pathname.startsWith("/start"); } catch { return false; } };
      const url = ok(v.pageUrl) ? v.pageUrl!.split("#")[0] : `${(process.env.APP_URL ?? "https://vishwaship.in").replace(/\/$/, "")}/start/`;
      const ip = clientIp(req);
      await Promise.race([
        sendCapiLead({ eventId: v.eventId, mobile: v.mobile, name: v.name, url, ip: ip && ip !== "local" && !ip.includes("/") ? ip : null, ua: req.headers.get("user-agent"), fbp: v.fbp, fbc: v.fbc, fbclid: v.fbclid, custom: { ...(v.business ? { content_category: v.business } : {}), ...(v.volume ? { shipments: v.volume } : {}) } }),
        new Promise((res) => setTimeout(res, 4000)),
      ]);
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[start-lead]", (e as Error).message);
    return apiError(503, "internal_error", "Could not save right now.");
  }
}
