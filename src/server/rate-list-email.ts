import "server-only";
import { audit } from "@/server/audit";
import { senders } from "@/server/email/service";
import { deliver } from "@/server/email/transport";
import { createRateLink, validLinkMargin } from "@/server/franchise-rates/links";
import { getFranchiseRateSettings } from "@/server/franchise-rates/settings";
import { startLiveRefresh } from "@/server/franchise-rates/live-list";
import { franchiseRateChartPdf } from "@/server/rate-chart-pdf-models";
import { pdfName } from "@/lib/pdf-name";

/**
 * "Send Rate List" (owner 2026-11-30): staff type a customer's name, business and email and press Send. The customer
 * gets the branded Vishwaship email (same look as pickup / delivery emails) with a "Check Rates in Calculator" button
 * (their own rate page, business name on it), a PDF download button, and the rate list PDF attached.
 * Customer wording only — never "franchise".
 */
const appUrl = () => (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** offer = the "Special offer — your best rates" version (customer page → Send email, owner 2026-12-01). */
export function rateListEmail(a: { name: string; business: string; calcLink: string; pdfLink: string; replyTo: string; offer?: boolean }) {
  const name = esc(a.name), biz = esc(a.business), u = appUrl();
  const subject = (a.offer ? `Special Offer: Your Best Shipping Rates | ${a.business}` : `Welcome to Vishwaship - Your Rate List | ${a.business}`).replace(/[\r\n]+/g, " ").slice(0, 200);
  const eyebrow = a.offer ? "Special Offer For You" : "Your Shipping Rate List";
  const heading = a.offer ? `Our best shipping rates for ${biz}` : `Welcome to Vishwaship, ${biz}!`;
  const intro = a.offer
    ? `<p style="margin:0 0 14px">We have a <b>special offer</b> for <b>${biz}</b>! Our team has prepared <b>our best shipping rates</b> for you &mdash; low prices across top courier partners, with doorstep pickup, COD and live tracking on every parcel.</p>
<p style="margin:0 0 14px">Check the rate for any pincode and weight in your personal <b>rate calculator</b> using the button below. The complete rate list is attached to this email as a PDF.</p>`
    : `<p style="margin:0 0 14px">Thank you for choosing <b>Vishwaship</b> for your shipping. We are delighted to welcome <b>${biz}</b> as our valued customer and look forward to delivering for you.</p>
<p style="margin:0 0 14px">As discussed, here is your <b>Rate List</b>. You can check the rate for any parcel in the rate calculator using the button below, and the complete rate chart is attached to this email as a PDF.</p>`;
  const note = a.offer ? "<b>Start shipping with us today</b> and enjoy these rates on every parcel. Have a question, or need a better rate for higher volumes? Simply reply to this email and our team will get back to you." : "<b>Please review the rates.</b> If you have any questions, or anything is missing, simply reply to this email and our team will get back to you.";
  const closing = a.offer ? "We look forward to shipping for you!" : "Thank you once again &mdash; welcome to Vishwaship!";
  const html = `<!doctype html><html><body style="margin:0;background:#f4f6fa;font-family:Roboto,Arial,sans-serif;color:#051C46">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f6fa;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:16px;border:1px solid #dbe3ee">
<tr><td bgcolor="#051C46" style="padding:18px 26px;background:#051C46;border-radius:16px 16px 0 0"><img src="${u}/brand/vishwaship-logo-on-dark.png" alt="vishwaship" height="52" style="height:52px;width:auto;display:block;color:#ffffff;font-size:20px;font-weight:700"></td></tr>
<tr><td style="padding:26px 26px 8px;font-size:15px;line-height:1.6">
<p style="margin:0 0 6px;font-size:13px;letter-spacing:1px;text-transform:uppercase;color:#E5540C;font-weight:700">${eyebrow}</p>
<p style="margin:0 0 16px;font-size:22px;font-weight:700;color:#051C46">${heading}</p>
<p style="margin:0 0 14px">Dear ${name} ji,</p>
${intro}
</td></tr>
<tr><td align="center" style="padding:6px 26px 4px"><a href="${esc(a.calcLink)}" style="background:#E5540C;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;padding:14px 28px;border-radius:999px;display:inline-block">Check Rates in Calculator &rarr;</a></td></tr>
<tr><td align="center" style="padding:12px 26px 8px"><a href="${esc(a.pdfLink)}" style="background:#ffffff;color:#051C46;text-decoration:none;font-weight:700;font-size:14px;padding:11px 24px;border-radius:999px;display:inline-block;border:2px solid #051C46">Download Rate List (PDF)</a></td></tr>
<tr><td style="padding:18px 26px 8px;font-size:15px;line-height:1.6"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f6fa;border-radius:12px"><tr><td style="padding:14px 18px;font-size:14px;line-height:1.6">${note}</td></tr></table></td></tr>
<tr><td style="padding:12px 26px 24px;font-size:15px;line-height:1.6"><p style="margin:0 0 4px">${closing}</p><p style="margin:0">Warm regards,<br><b>Team Vishwaship</b><br><a href="mailto:${esc(a.replyTo)}" style="color:#0057B8">${esc(a.replyTo)}</a></p></td></tr>
<tr><td style="padding:14px 26px;border-top:1px solid #e9eef5;font-size:12px;color:#4a5a78">Vishwaship &middot; <a href="${u}" style="color:#0057B8">vishwaship.in</a></td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    `Dear ${a.name} ji,`, "",
    a.offer ? `We have a special offer for ${a.business}: our best shipping rates, prepared for you.` : `Thank you for choosing Vishwaship for your shipping. We are delighted to welcome ${a.business} as our valued customer.`, "",
    `Check your rates in the calculator: ${a.calcLink}`, `Download your rate list (PDF): ${a.pdfLink}`, "The complete rate chart is also attached as a PDF.", "",
    "Please review the rates. If you have any questions, or anything is missing, simply reply to this email.", "",
    "Warm regards,", "Team Vishwaship", a.replyTo,
  ].join("\n");
  return { subject, html, text };
}

/** marginBps null / missing = no fixed margin: each provider's default margin (Admin → Pricing). */
export type RateListSend = { name: string; business: string; email: string; marginBps?: number | null; bcc?: string | null; staffId: string; offer?: boolean; orgId?: string | null };

/** Make the customer's personal rate link (at the margin given), build its PDF and email both. */
export async function sendRateList(a: RateListSend): Promise<{ ok: true; linkId: string; message: string } | { ok: false; message: string }> {
  const name = a.name.trim(), business = a.business.trim() || name, email = a.email.trim().toLowerCase();
  const marginBps = a.marginBps ?? null;
  if (name.length < 2 || name.length > 80) return { ok: false, message: "Enter the customer's name" };
  if (business.length < 2 || business.length > 80) return { ok: false, message: "Enter the business name" };
  if (!EMAIL_RE.test(email)) return { ok: false, message: "Enter a valid email address" };
  if (marginBps != null && !validLinkMargin(marginBps)) return { ok: false, message: "Margin must be between 0% and 100%" };
  const bcc = a.bcc?.trim().toLowerCase() || null;
  if (bcc && !EMAIL_RE.test(bcc)) return { ok: false, message: "The copy-to address is not a valid email" };

  const link = await createRateLink(business, false, marginBps);
  const pageMargin = (await getFranchiseRateSettings()).marginBps;
  startLiveRefresh(false, marginBps == null || marginBps === pageMargin ? undefined : marginBps); // keeps this margin's live list fresh for the page
  const pdf = await franchiseRateChartPdf(link);
  const sender = (await senders()).find((s) => s.isDefault) ?? { email: "contact@vishwaship.in", displayName: "Vishwaship", replyTo: null };
  const replyTo = sender.replyTo || sender.email;
  const m = rateListEmail({
    name, business, replyTo, offer: a.offer,
    calcLink: `${appUrl()}/rate-list/${link.id}/`,
    pdfLink: `${appUrl()}/api/rate-list/pdf/?link=${link.id}`,
  });
  const r = await deliver({
    from: `${sender.displayName} <${sender.email}>`, replyTo, to: email, subject: m.subject, html: m.html, text: m.text,
    ...(bcc && bcc !== email ? { bcc: [bcc] } : {}),
    attachments: [{ filename: pdfName("Rate-List", business), content: Buffer.from(pdf).toString("base64") }],
  });
  const kind = a.offer ? "offer" : "rate_list";
  await audit({ actorUserId: a.staffId, actorKind: "staff", orgId: a.orgId ?? null, action: r.ok ? `${kind}.emailed` : `${kind}.email_failed`, targetType: "setting", targetId: link.id,
    details: { to: email, business, marginBps, bcc: !!bcc, ...(r.ok ? { providerId: r.providerId } : { error: r.error }) } });
  if (!r.ok) return { ok: false, message: r.error };
  return { ok: true, linkId: link.id, message: `${a.offer ? "Best-rates offer" : "Rate list"} sent to ${email}` };
}
