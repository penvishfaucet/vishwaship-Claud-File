import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/server/http";
import { addActivity, createLead } from "@/server/crm/leads";
import { normMobile } from "@/lib/crm";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { sendCapiLead } from "@/server/marketing/meta-capi";
import { B2B_PATH } from "@/lib/b2b-whatsapp";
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
  /** Which page the form is on: /start/ opens sign-up, /b2b-whatsapp/ opens the owner's WhatsApp. */ page: z.enum(["start", "b2b-whatsapp"]).default("start"),
  eventId: z.string().trim().regex(/^[\w-]{8,64}$/).optional().nullable(), fbp: opt(120), fbc: opt(400), pageUrl: opt(600),
});

/**
 * The short ad form (/start/): saves the visitor as a CRM lead (source "website") with the four answers and the ad
 * they came from, before the page opens sign-up (owner 2026-12-14; before: WhatsApp). The same open mobile again → a timeline entry, never a second lead.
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
  const wa = v.page === "b2b-whatsapp", path = wa ? B2B_PATH : "/start/";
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
      campaign: v.utmCampaign || (wa ? (fromAd ? "Meta ad — B2B WhatsApp" : "B2B WhatsApp page") : fromAd ? "Meta ad — lead form" : "Lead form (/start)"),
      adName: v.utmContent || null, businessType: v.business, sellChannel: v.channel, segment: v.weight === "over10" ? "b2b" : "b2c", interest: v.business === "courier" ? "Courier business (franchise)" : v.weight === "over10" ? "B2B cargo (10 kg+)" : "B2C parcels", volume, answers,
    }, null);
    await addActivity(r.id, "form", `Filled the short form: ${business}, ${weight}, ${channel}, ${volume}${wa ? " — WhatsApp opened on 99974 04427" : ""}`, null,
      { page: v.page, repeat: r.existing, business: v.business, weight: v.weight, channel: v.channel, volume: v.volume, ad: v.utmContent ?? undefined, fbclid: v.fbclid ?? undefined });
    // tell Meta from the server too (same event id as the browser pixel → counted once); never blocks or fails the save
    if (v.eventId && !r.existing) {
      const ok = (u: string | null | undefined) => { try { return !!u && new URL(u).pathname.startsWith(path.slice(0, -1)); } catch { return false; } };
      const url = ok(v.pageUrl) ? v.pageUrl!.split("#")[0] : `${(process.env.APP_URL ?? "https://vishwaship.in").replace(/\/$/, "")}${path}`;
      const ip = clientIp(req);
      await Promise.race([
        // the B2B ad set's goal is "Complete registration" (Meta locks it once published), so that page sends that event
        sendCapiLead({ event: wa ? "CompleteRegistration" : "Lead", eventId: v.eventId, mobile: v.mobile, name: v.name, url, ip: ip && ip !== "local" && !ip.includes("/") ? ip : null, ua: req.headers.get("user-agent"), fbp: v.fbp, fbc: v.fbc, fbclid: v.fbclid, custom: { ...(wa ? { content_name: "B2B WhatsApp" } : {}), content_category: v.business, shipments: v.volume } }),
        new Promise((res) => setTimeout(res, 4000)),
      ]);
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[start-lead]", (e as Error).message);
    return apiError(503, "internal_error", "Could not save right now.");
  }
}
