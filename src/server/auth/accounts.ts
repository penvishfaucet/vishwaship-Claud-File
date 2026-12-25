import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { audit } from "@/server/audit";
import { newId } from "@/server/util/ids";
import { attributeReferral } from "@/server/franchise/referral";
import type { AdSource } from "@/lib/ad-source";
import { addActivity, createLead, adVisit } from "@/server/crm/leads";
import { rememberSignupLink, signupLinkGiveLead, signupLinkSalesman } from "@/server/signup-link";

/**
 * New customer account (email-OTP signup, first Google sign-in, or mobile OTP signup). The email is verified by the caller,
 * except for mobile OTP signups (emailVerified: false), where the mobile number is the verified identity.
 * Email sign-ups also give mobile (not verified), business name and parcels per day; Google / mobile OTP sign-ups give
 * them on /welcome/. Returns null when the email (or mobile) is taken.
 */
export async function createCustomerAccount(a: {
  name: string; email: string; passwordHash?: string | null; googleSub?: string; via: "email_otp" | "google" | "phone_otp";
  referralCode?: string | null; mobile?: string; emailVerified?: boolean; mobileVerified?: boolean; businessName?: string; dailyParcels?: string; ad?: AdSource | null;
}) {
  const db = await getDb();
  const orgId = newId("org"), userId = newId("usr");
  const mobileVerified = a.mobile ? a.mobileVerified ?? true : false;
  try {
    await db.insert(schema.orgs).values({ id: orgId, name: a.name, businessName: a.businessName?.trim() || a.name, dailyParcels: a.dailyParcels ?? null });
    await db.insert(schema.users).values({ id: userId, kind: "customer", orgId, name: a.name, email: a.email, emailVerifiedAt: a.emailVerified === false ? null : new Date(), mobile: a.mobile ?? null, mobileVerifiedAt: mobileVerified ? new Date() : null, passwordHash: a.passwordHash ?? null, googleSub: a.googleSub ?? null });
  } catch (e) {
    if (/unique|duplicate/i.test((e as Error).message) || (e as { cause?: { code?: string } }).cause?.code === "23505") { await db.delete(schema.orgs).where(eq(schema.orgs.id, orgId)); return null; }
    throw e;
  }
  await db.insert(schema.wallets).values({ id: newId("wal"), orgId });
  await db.insert(schema.creditBalances).values({ orgId, credits: 0 });
  await audit({ actorUserId: userId, actorKind: "customer", orgId, action: "auth.signup", details: { via: a.via } });
  // Franchise referral link (cookie on web / code from the app). Skipped silently when unknown or not active.
  if (a.referralCode) await attributeReferral(orgId, a.referralCode);
  // Signed up from a rate plan link: remember which one, so the account goes to the salesman who sent it
  await rememberSignupLink(orgId);
  if (a.mobile && a.dailyParcels) await signupLead(orgId, { name: a.name, mobile: a.mobile, email: a.email, business: a.businessName ?? a.name, dailyParcels: a.dailyParcels, via: a.via, ad: a.ad });
  return userId;
}

/** Is a customer mobile already used by another customer account? */
export async function customerMobileTaken(mobile: string, exceptUserId?: string) {
  const db = await getDb();
  const [u] = await db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.kind, "customer"), eq(schema.users.mobile, mobile)));
  return !!u && u.id !== exceptUserId;
}

const VIA_TEXT = { email_otp: "email", google: "Google", phone_otp: "mobile OTP" } as const;

/**
 * Every new sign-up becomes a lead in Admin → CRM Leads (source Website, status New), linked to the account,
 * so the team calls back. Never blocks the sign-up.
 */
export async function signupLead(orgId: string, d: { name: string; mobile: string; email?: string | null; business: string; dailyParcels: string; via: keyof typeof VIA_TEXT; ad?: AdSource | null }) {
  try {
    const salesman = await signupLinkSalesman(orgId);
    const r = await createLead({
      ...(salesman ? { assignedTo: salesman } : {}),
      name: d.name, mobile: d.mobile, email: d.email ?? null, company: d.business, source: "website", campaign: d.ad ? d.ad.campaign ?? "Meta ad — sign-up" : "Website sign-up", adName: d.ad?.content ?? null, newAccount: true, fromAd: adVisit(d.ad),
      volume: `Per day: ${d.dailyParcels}`,
      answers: [{ q: "Business name", a: d.business }, { q: "Parcels per day", a: d.dailyParcels }, { q: "Signed up with", a: VIA_TEXT[d.via] },
        ...(d.ad?.source ? [{ q: "Came from", a: d.ad.source }] : []), ...(d.ad?.medium ? [{ q: "Placement", a: d.ad.medium }] : []),
        ...(d.ad?.term ? [{ q: "Ad set", a: d.ad.term }] : []), ...(d.ad?.content ? [{ q: "Ad", a: d.ad.content }] : [])],
    }, null);
    const db = await getDb();
    await db.update(schema.crmLeads).set({ orgId, updatedAt: new Date() }).where(eq(schema.crmLeads.id, r.id));
    if (salesman && r.existing) await signupLinkGiveLead(r.id, salesman);
    await addActivity(r.id, "form", `Signed up on vishwaship.in (${VIA_TEXT[d.via]}) — ${d.business}, ${d.dailyParcels} per day. Call back to help them start shipping.`, null, { signup: true, orgId, campaign: d.ad?.campaign, ad: d.ad?.content });
    // WhatsApp welcome: complete KYC + shipping questions (replies land on this lead). Never blocks the sign-up.
    const { sendSignupWelcome } = await import("@/server/crm/onboarding-wa");
    await sendSignupWelcome(r.id);
  } catch (e) {
    console.error("[signup-lead]", (e as Error).message);
  }
}
