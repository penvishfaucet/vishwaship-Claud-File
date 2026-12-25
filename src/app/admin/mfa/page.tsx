import { eq } from "drizzle-orm";
import { redirect } from "next/navigation";
import { AuthShell } from "@/components/auth/AuthShell";
import { StaffOtpStep } from "@/components/auth/StaffOtpStep";
import { staffLogout } from "@/server/auth/actions";
import { firebasePhoneConfig } from "@/server/auth/firebase-phone";
import { pendingStaffStep, readPendingStaff } from "@/server/auth/session";
import { safeStaffNext } from "@/server/auth/staff-mfa";
import { getDb, schema } from "@/server/db/client";

export const metadata = { title: "Enter OTP — Vishwaship" };
export const dynamic = "force-dynamic";

/** Second step of the staff login: OTP to the mobile saved in Admin → Staff. */
export default async function StaffOtpPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeStaffNext((await searchParams).next);
  const s = await readPendingStaff();
  if (!s) redirect("/admin/login/");
  if ((await pendingStaffStep()) === "/admin/joining/") redirect("/admin/joining/");
  if (s.mfaPassed) redirect(next || (s.role ? "/admin/" : "/team/"));
  const db = await getDb();
  const [[u], phone] = await Promise.all([db.select({ mobile: schema.users.mobile }).from(schema.users).where(eq(schema.users.id, s.userId)), firebasePhoneConfig()]);
  const problem = !u?.mobile ? "Your mobile number is not saved yet. Ask your owner to add it in Admin → Staff."
    : !phone ? "Mobile OTP is switched off right now. Please contact your owner." : null;
  return (
    <AuthShell variant="staff">
      <h1 style={{ fontSize: 22 }}>Confirm it is you</h1>
      {problem ? <p className="err small" role="alert">{problem}</p> : <StaffOtpStep config={phone!} last2={u.mobile!.slice(-2)} next={next} />}
      <form action={staffLogout} className="center mt16"><button className="link small">Sign in with another account</button></form>
    </AuthShell>
  );
}
