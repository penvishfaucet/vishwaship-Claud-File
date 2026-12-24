import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/server/http";
import { addActivity, createLead } from "@/server/crm/leads";
import { normMobile } from "@/lib/crm";
import { B2B_PATH } from "@/lib/b2b-whatsapp";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { sendCapiLead } from "@/server/marketing/meta-capi";

const opt = (n: number) => z.string().trim().max(n).optional().nullable();
const Input = z.object({
  name: z.string().trim().min(2, "Please enter your name.").max(80),
  mobile: z.string().refine((m) => /^[6-9]\d{9}$/.test(normMobile(m)), "Enter a valid 10-digit WhatsApp number."),
  utmSource: opt(80), utmMedium: opt(80), utmCampaign: opt(160), utmContent: opt(160), utmTerm: opt(160), fbclid: opt(300),
  eventId: z.string().trim().regex(/^[\w-]{8,64}$/).optional().nullable(), fbp: opt(120), fbc: opt(400),
});

/** The B2B ad's page: saves the visitor as a CRM lead with the ad it came from, before WhatsApp opens. Same mobile again → a timeline entry, not a second lead. */
export async function POST(req: Request) {
  // phones on one mobile network share an address, so the limit is loose
  const rl = await rateLimit(`b2bwa:${clientIp(req)}`, 30, 600);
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
  const campaign = v.utmCampaign || (v.fbclid || v.utmSource ? "Meta ad — B2B WhatsApp" : "B2B WhatsApp page");
  try {
    const r = await createLead({
      name: v.name, mobile: v.mobile, source: "website", fromAd: true, campaign, adName: v.utmContent || null, segment: "b2b", interest: "B2B cargo (10 kg+)",
      answers: [
        { q: "Contact on", a: "WhatsApp 99974 04427" },
        ...(v.utmSource ? [{ q: "Came from", a: v.utmSource }] : []),
        ...(v.utmMedium ? [{ q: "Placement", a: v.utmMedium }] : []),
        ...(v.utmTerm ? [{ q: "Ad set", a: v.utmTerm }] : []),
        ...(v.utmContent ? [{ q: "Ad", a: v.utmContent }] : []),
      ],
    }, null);
    await addActivity(r.id, "form", "Tapped Chat on WhatsApp on the B2B page: WhatsApp opened on 99974 04427", null,
      { page: "b2b-whatsapp", repeat: r.existing, campaign, ad: v.utmContent ?? undefined, fbclid: v.fbclid ?? undefined });
    // the ad set's goal is "Complete registration" (Meta locks it once published), so that is the event this page sends;
    // same event id as the browser pixel → counted once; never blocks or fails the save
    if (v.eventId && !r.existing) {
      const ip = clientIp(req);
      await Promise.race([
        sendCapiLead({ event: "CompleteRegistration", eventId: v.eventId, mobile: v.mobile, name: v.name, url: `${(process.env.APP_URL ?? "https://vishwaship.in").replace(/\/$/, "")}${B2B_PATH}`,
          ip: ip && ip !== "local" && !ip.includes("/") ? ip : null, ua: req.headers.get("user-agent"), fbp: v.fbp, fbc: v.fbc, fbclid: v.fbclid, custom: { content_name: "B2B WhatsApp", content_category: "b2b_cargo" } }),
        new Promise((res) => setTimeout(res, 2500)),
      ]);
    }
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[b2b-whatsapp]", (e as Error).message);
    return apiError(503, "internal_error", "Could not save right now.");
  }
}
