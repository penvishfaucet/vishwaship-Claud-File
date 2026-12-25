import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { StaffLoginForm } from "@/components/auth/Forms";
import { firebasePhoneConfig } from "@/server/auth/firebase-phone";
import { googleAvailable } from "@/server/auth/google";
import { pendingStaffStep, readSession } from "@/server/auth/session";
import { safeStaffNext, staffMfaOn } from "@/server/auth/staff-mfa";

export const metadata = { title: "Admin login — Vishwaship", description: "Vishwaship staff and franchise login." };
export const dynamic = "force-dynamic";

/** Staff sign in with Google, mobile OTP (Firebase) or email + password. With staff OTP ON: Google or password, then the OTP. */
export default async function AdminLoginPage({ searchParams }: { searchParams: Promise<{ err?: string; next?: string }> }) {
  const sp = await searchParams;
  const signedIn = await readSession("staff").catch(() => null);
  // Internal portal employees have no /admin role: send them to the team portal (never back to this page in a loop).
  if (signedIn) redirect(signedIn.role ? "/admin/" : "/team/");
  const step = await pendingStaffStep().catch(() => null);
  if (step) { const n = safeStaffNext(sp.next); redirect(`${step}${n && step === "/admin/mfa/" ? `?next=${encodeURIComponent(n)}` : ""}`); }
  const [g, phone, otpStep] = await Promise.all([googleAvailable(), firebasePhoneConfig(), staffMfaOn()]);
  // Google for staff: the site's own Google sign-in when it has keys, else Google through Firebase whenever Firebase is ON.
  return <AuthShell variant="staff"><StaffLoginForm googleEnabled={g.enabled} googleFirebase={g.enabled ? null : phone} phone={otpStep ? null : phone} otpStep={otpStep} err={sp.err} /></AuthShell>;
}
