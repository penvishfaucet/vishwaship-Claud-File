import "server-only";
import { and, asc, eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { senders } from "@/server/email/service";
import { deliver } from "@/server/email/transport";
import { newId } from "@/server/util/ids";
import { EMAIL_RE } from "@/server/rate-list-email";

/**
 * KYC approved (owner 2026-12-01):
 * - every customer whose KYC becomes approved (documents reviewed, or approved manually by staff) gets the branded
 *   English "KYC approved — your best rates are active" email, plus the WhatsApp message when that is switched on;
 * - staff can approve a customer's KYC manually, without documents;
 * - staff can also send the same email to any address from Send Rate List & Messages.
 */
const appUrl = () => (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

export function kycApprovedEmail(a: { name: string; business: string; replyTo: string }) {
  const name = esc(a.name), biz = esc(a.business), u = appUrl();
  const subject = `Your KYC is approved - your best rates are now active | ${a.business}`.replace(/[\r\n]+/g, " ").slice(0, 200);
  const login = `${u}/login/`, rates = `${u}/portal/rates/`;
  const step = (n: string, t: string) => `<tr><td width="34" valign="top" style="padding:6px 0"><span style="display:inline-block;width:24px;height:24px;line-height:24px;border-radius:50%;background:#E5540C;color:#ffffff;font-size:13px;font-weight:700;text-align:center">${n}</span></td><td style="padding:6px 0;font-size:14px;line-height:1.5">${t}</td></tr>`;
  const html = `<!doctype html><html><body style="margin:0;background:#f4f6fa;font-family:Roboto,Arial,sans-serif;color:#051C46">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f6fa;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:16px;border:1px solid #dbe3ee">
<tr><td bgcolor="#051C46" style="padding:18px 26px;background:#051C46;border-radius:16px 16px 0 0"><img src="${u}/brand/vishwaship-logo-on-dark.png" alt="vishwaship" height="52" style="height:52px;width:auto;display:block;color:#ffffff;font-size:20px;font-weight:700"></td></tr>
<tr><td align="center" style="padding:28px 26px 4px"><table role="presentation" cellspacing="0" cellpadding="0"><tr><td align="center" style="width:64px;height:64px;border-radius:50%;background:#e7f6ee;color:#12804a;font-size:34px;font-weight:700;line-height:64px">&#10003;</td></tr></table></td></tr>
<tr><td style="padding:14px 26px 8px;font-size:15px;line-height:1.6">
<p style="margin:0 0 6px;font-size:13px;letter-spacing:1px;text-transform:uppercase;color:#12804a;font-weight:700;text-align:center">KYC Approved</p>
<p style="margin:0 0 18px;font-size:22px;font-weight:700;color:#051C46;text-align:center">Congratulations, ${biz}!</p>
<p style="margin:0 0 14px">Dear ${name} ji,</p>
<p style="margin:0 0 14px">We are happy to let you know that your <b>KYC has been verified and approved</b>. Your Vishwaship account is now fully active.</p>
<p style="margin:0 0 14px">Our team has <b>customised your shipping rates to give you our best prices</b>. Your new rates are already live in your account &mdash; just log in and start booking your shipments.</p>
</td></tr>
<tr><td align="center" style="padding:6px 26px 4px"><a href="${login}" style="background:#E5540C;color:#ffffff;text-decoration:none;font-weight:700;font-size:16px;padding:14px 30px;border-radius:999px;display:inline-block">Start Shipping &rarr;</a></td></tr>
<tr><td align="center" style="padding:12px 26px 8px"><a href="${rates}" style="background:#ffffff;color:#051C46;text-decoration:none;font-weight:700;font-size:14px;padding:11px 24px;border-radius:999px;display:inline-block;border:2px solid #051C46">See Your Rates</a></td></tr>
<tr><td style="padding:18px 26px 6px"><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f6fa;border-radius:12px"><tr><td style="padding:14px 18px">
<p style="margin:0 0 6px;font-size:14px;font-weight:700">What you can do now</p>
<table role="presentation" cellspacing="0" cellpadding="0">${step("1", "Recharge your wallet and book shipments with the best courier for every pincode.")}${step("2", "Schedule pickups and track every parcel in one place.")}${step("3", "Get COD remittances and shipping updates straight to your account.")}</table>
</td></tr></table></td></tr>
<tr><td style="padding:14px 26px 8px;font-size:15px;line-height:1.6"><p style="margin:0 0 14px">We look forward to handling your shipments and helping <b>${biz}</b> grow. If you need anything at all, simply reply to this email and our team will be glad to help.</p></td></tr>
<tr><td style="padding:0 26px 24px;font-size:15px;line-height:1.6"><p style="margin:0 0 4px">Happy shipping!</p><p style="margin:0">Warm regards,<br><b>Team Vishwaship</b><br><a href="mailto:${esc(a.replyTo)}" style="color:#0057B8">${esc(a.replyTo)}</a></p></td></tr>
<tr><td style="padding:14px 26px;border-top:1px solid #e9eef5;font-size:12px;color:#4a5a78">Vishwaship &middot; <a href="${u}" style="color:#0057B8">vishwaship.in</a></td></tr>
</table></td></tr></table></body></html>`;
  const text = [
    `Dear ${a.name} ji,`, "",
    `Congratulations! Your KYC has been verified and approved, and your Vishwaship account for ${a.business} is now fully active.`, "",
    "Our team has customised your shipping rates to give you our best prices. Your new rates are already live in your account.", "",
    `Start shipping: ${login}`, `See your rates: ${rates}`, "",
    `We look forward to handling your shipments and helping ${a.business} grow. If you need anything, simply reply to this email.`, "",
    "Happy shipping!", "Team Vishwaship", a.replyTo,
  ].join("\n");
  return { subject, html, text };
}

type Result = { ok: true; message: string } | { ok: false; message: string };

/** Send the KYC-approved email to one address. staffId null = automatic send. */
export async function sendKycApprovedEmail(a: { name: string; business: string; email: string; bcc?: string | null; staffId: string | null; orgId?: string | null }): Promise<Result> {
  const name = a.name.trim(), business = a.business.trim() || name, email = a.email.trim().toLowerCase();
  if (name.length < 2 || name.length > 80) return { ok: false, message: "Enter the customer's name" };
  if (business.length < 2 || business.length > 80) return { ok: false, message: "Enter the business name" };
  if (!EMAIL_RE.test(email)) return { ok: false, message: "Enter a valid email address" };
  const bcc = a.bcc?.trim().toLowerCase() || null;
  if (bcc && !EMAIL_RE.test(bcc)) return { ok: false, message: "The copy-to address is not a valid email" };
  const sender = (await senders()).find((s) => s.isDefault) ?? { email: "contact@vishwaship.in", displayName: "Vishwaship", replyTo: null };
  const replyTo = sender.replyTo || sender.email;
  const m = kycApprovedEmail({ name, business, replyTo });
  const r = await deliver({ from: `${sender.displayName} <${sender.email}>`, replyTo, to: email, subject: m.subject, html: m.html, text: m.text, ...(bcc && bcc !== email ? { bcc: [bcc] } : {}) });
  await audit({ actorUserId: a.staffId, actorKind: a.staffId ? "staff" : "system", orgId: a.orgId ?? null, action: r.ok ? "kyc_email.sent" : "kyc_email.failed",
    details: { to: email, business, auto: !a.staffId, ...(r.ok ? { providerId: r.providerId } : { error: r.error }) } });
  return r.ok ? { ok: true, message: `KYC approved email sent to ${email}` } : { ok: false, message: r.error };
}

/** Everything that happens once when a customer's KYC turns approved: WhatsApp (if on) + email. Never throws. */
export async function onKycApproved(orgId: string): Promise<{ email: Result | null }> {
  try {
    const { sendKycApproved } = await import("@/server/crm/onboarding-wa");
    await sendKycApproved(orgId);
  } catch (e) { console.error("[kyc-approval] whatsapp", (e as Error).message); }
  try {
    const db = await getDb();
    const [org] = await db.select({ businessName: schema.orgs.businessName, name: schema.orgs.name }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
    const [u] = await db.select({ name: schema.users.name, email: schema.users.email }).from(schema.users)
      .where(and(eq(schema.users.orgId, orgId), eq(schema.users.kind, "customer"))).orderBy(asc(schema.users.createdAt)).limit(1);
    if (!org || !u?.email) return { email: { ok: false, message: "The customer has no email address" } };
    return { email: await sendKycApprovedEmail({ name: u.name || org.name, business: org.businessName || org.name, email: u.email, staffId: null, orgId }) };
  } catch (e) {
    console.error("[kyc-approval] email", (e as Error).message);
    return { email: { ok: false, message: (e as Error).message } };
  }
}

/** Staff approves a customer's KYC without documents. */
export async function approveKycManually(orgId: string, staffId: string, note: string): Promise<Result> {
  const db = await getDb();
  const [org] = await db.select({ kycStatus: schema.orgs.kycStatus }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  if (!org) return { ok: false, message: "Customer not found" };
  if (org.kycStatus === "approved") return { ok: false, message: "KYC is already approved" };
  await db.update(schema.orgs).set({ kycStatus: "approved" }).where(eq(schema.orgs.id, orgId));
  await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId, kind: "kyc", title: "KYC approved — your best rates are now active", href: "/portal/kyc/" });
  await audit({ actorUserId: staffId, actorKind: "staff", orgId, action: "kyc.manual_approved", targetType: "org", targetId: orgId, details: { note: note.slice(0, 300), before: org.kycStatus } });
  const r = await onKycApproved(orgId);
  return { ok: true, message: r.email?.ok ? `KYC approved. ${r.email.message}.` : `KYC approved. Email not sent: ${r.email?.message ?? "unknown error"}` };
}
