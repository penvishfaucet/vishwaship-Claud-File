import { AuthShell } from "@/components/auth/AuthShell";
import { SignupForm } from "@/components/auth/Forms";
import { RememberAdSource } from "@/components/auth/AdSourceField";
import { SignupChat } from "@/components/auth/SignupChat";
import { SignupExtras } from "@/components/auth/SignupExtras";
import { firebaseGoogleFrom, googleAvailable } from "@/server/auth/google";
import { firebasePhoneConfig } from "@/server/auth/firebase-phone";
import { activeFranchiseByCode, referralFromCookie } from "@/server/franchise/referral";
import { CookieConsent } from "@/components/site/CookieConsent";
import { activeService } from "@/server/integrations/services";
import { pageMeta } from "@/lib/seo";

export const dynamic = "force-dynamic";

export const metadata = pageMeta("/signup/", "Create Your Free Account — Vishwaship", "Sign up free with Vishwaship to compare courier rates, book parcels and cargo and track every shipment across India.");

export default async function SignupPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  const [g, ref, phone, pixel] = await Promise.all([googleAvailable(), referralFromCookie().then(activeFranchiseByCode), firebasePhoneConfig(), activeService("meta_pixel").catch(() => null)]);
  return (
    <>
      <div id="top" />
      <RememberAdSource />
      <AuthShell>
        {ref && <p className="note small" style={{ margin: "0 0 12px" }}>Invited by <b>{ref.businessName}</b>, Vishwaship franchise partner. They will help you with your shipping account.</p>}
        <SignupForm next={next} googleEnabled={g.enabled} googleFirebase={firebaseGoogleFrom(g, phone)} phone={phone} />
        <SignupChat />
        <p className="small muted" style={{ margin: "16px 0 0", textAlign: "center" }}><a className="link" href="#calculator">Check your rates (Gold Plus plan) ↓</a></p>
      </AuthShell>
      {/* rate calculator at the Gold Plus plan + features (owner 2026-12-14) */}
      <SignupExtras />
      {/* ads open this page directly (owner 2026-12-19): ask here, so the Meta Pixel can count the sign-up */}
      <CookieConsent gaId={null} pixelId={pixel?.pixelId ?? null} />
    </>
  );
}
