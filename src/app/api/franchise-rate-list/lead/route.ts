import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/server/http";
import { addActivity, adVisit, createLead } from "@/server/crm/leads";
import { normMobile } from "@/lib/crm";
import { clientIp, rateLimit } from "@/server/security/rate-limit";

const opt = (n: number) => z.string().trim().max(n).optional().nullable();
const Input = z.object({
  name: z.string().trim().min(2, "Enter your name.").max(80),
  mobile: z.string().refine((m) => /^[6-9]\d{9}$/.test(normMobile(m)), "Enter a valid 10-digit mobile number."),
  origin: opt(6), dest: opt(6), weightKg: z.number().positive().max(5000).optional().nullable(),
  pay: z.enum(["prepaid", "cod", "fod"]).optional().nullable(), codAmount: z.number().min(0).max(5_00_000).optional().nullable(),
  cheapest: opt(80),
  utmSource: opt(80), utmCampaign: opt(160), utmContent: opt(160), fbclid: opt(300),
});

/**
 * Check Shipping Rates page: the floating WhatsApp button saves the visitor as a CRM lead (source "website"), then the
 * page opens WhatsApp. The same open mobile again → a timeline entry on the existing lead, never a second lead.
 */
export async function POST(req: Request) {
  const rl = await rateLimit(`frlead:${clientIp(req)}`, 6, 600);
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
  const payText = v.pay ? `, ${v.pay.toUpperCase()}${v.pay === "cod" && v.codAmount ? ` ₹${v.codAmount}` : ""}` : "";
  const route = v.origin && v.dest ? `${v.origin} → ${v.dest}${v.weightKg ? `, ${v.weightKg} kg` : ""}${payText}` : null;
  const answers = [
    ...(route ? [{ q: "Rate checked", a: route }] : []),
    ...(v.cheapest ? [{ q: "Cheapest rate shown", a: v.cheapest }] : []),
    ...(v.utmSource ? [{ q: "UTM source", a: v.utmSource }] : []),
    ...(v.utmContent ? [{ q: "Ad", a: v.utmContent }] : []),
  ];
  const body2 = `WhatsApp chat from the Check Shipping Rates page${route ? ` — checked ${route}` : ""}${v.cheapest ? ` (cheapest ${v.cheapest})` : ""}`;
  try {
    const r = await createLead({
      name: v.name, mobile: v.mobile, source: "website", fromAd: adVisit({ source: v.utmSource, campaign: v.utmCampaign, fbclid: v.fbclid }),
      campaign: v.utmCampaign || (v.fbclid || v.utmSource ? "Meta ad — Check Shipping Rates" : "Check Shipping Rates page"),
      adName: v.utmContent || null, interest: route ? "Shipping rates" : null, answers,
    }, null);
    await addActivity(r.id, "form", body2, null, { page: "franchise-rate-list", repeat: r.existing, fbclid: v.fbclid ?? undefined });
    return NextResponse.json({ ok: true });
  } catch (e) {
    console.error("[franchise-lead]", (e as Error).message);
    return apiError(503, "internal_error", "Could not save right now.");
  }
}
