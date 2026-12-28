import Link from "next/link";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { audit } from "@/server/audit";
import { hasRole, joinRoles, ROLE_PERMISSIONS, rolesOf, type StaffRole } from "@/server/auth/rbac";
import { requireStaff } from "@/server/auth/session";
import { firebasePhoneConfig } from "@/server/auth/firebase-phone";
import { setStaffMfa, staffMfaOn, staffWithoutMobile } from "@/server/auth/staff-mfa";
import { StaffTermsForm } from "@/components/admin/StaffTermsForm";
import { ROLE_INFO, roleNames, STEP_TEXT } from "@/lib/staff-joining";
import { STAFF_ROLES, staffList, termsDefaults } from "@/server/staff-joining";
import { manageStaff } from "@/server/staff-manage-action";
import { addStaffAction } from "@/server/staff-joining-actions";

const ROLES = STAFF_ROLES;

/** Owner only: mobile OTP after Google / password for every staff login. */
async function otpStep(fd: FormData) {
  "use server";
  const s = await requireStaff("staff.manage");
  const on = fd.get("on") === "1";
  const r = await setStaffMfa(on, s, !!(await firebasePhoneConfig()));
  if (!r.ok) redirect(`/admin/staff/?err=otp_${r.reason}`);
  await audit({ actorUserId: s.userId, actorKind: "staff", action: on ? "staff.otp_on" : "staff.otp_off" });
  redirect("/admin/staff/?ok=1");
}

export default async function Staff({ searchParams }: { searchParams: Promise<{ err?: string; ok?: string; role?: string; add?: string; deleted?: string; files?: string; again?: string }> }) {
  const sp = await searchParams;
  const me = await requireStaff("staff.manage");
  const [otpOn, noMobile, all, d] = await Promise.all([staffMfaOn(), staffWithoutMobile(), staffList(), termsDefaults()]);
  const staff = all.filter((r) => !sp.role || hasRole(joinRoles(r.user.staffRole, r.user.extraRoles), sp.role as StaffRole));
  // after "Reset": the Add form starts with the details of the person who was just deleted
  let again: { name: string; email: string; mobile: string; role: string; extra: string[] } | null = null;
  if (sp.again) try { again = JSON.parse((await cookies()).get("vs_staff_again")?.value ?? "null"); } catch { again = null; }
  if (again && all.some((r) => r.user.email === again!.email)) again = null; // already registered again
  const addRole = ROLES.includes(sp.add as StaffRole) ? sp.add! : again && ROLES.includes(again.role as StaffRole) ? again.role : "sales";
  return (
    <>
      <div className="page-h"><h1>Staff &amp; Roles</h1></div>
      <details className="card mb12" style={{ padding: 16 }} open={!!sp.add || !!again || undefined}>
        <summary className="b" style={{ cursor: "pointer" }}>+ Add a staff member</summary>
        <p className="small muted" style={{ margin: "8px 0 12px" }}>They get an employee ID and a mail with a link to set their own password. Then they fill in the KYC form, read and sign the agreement with these pay terms, and their account opens. From then on they start and end every day with a selfie.</p>
        <StaffTermsForm action={addStaffAction} terms={d.terms} freightPct={d.freightPct} add={{ roles: ROLES, titles: d.titles, role: addRole, mobileNeeded: otpOn, person: again ?? undefined }} />
      </details>
      {sp.deleted && <p className="note small mb12" role="status">{sp.deleted} is deleted. The email and mobile can be registered again.{again ? " Fill in the form above to register the person from zero." : ""}{sp.files ? " Some stored photos could not be deleted now; they are listed in the audit log." : ""}</p>}
      {sp.ok && <p className="note small mb12" role="status">Saved.</p>}
      {sp.err && <p className="err small" role="alert">{{ role: "Choose at least one role. The owner role cannot be mixed with others.", lastday: "Choose today or an earlier day as the last working day.", self: "You can’t change your own role or deactivate yourself.", mobile: "Enter a valid 10-digit Indian mobile number (or leave it empty).", mobile_taken: "Another staff user already has this mobile number.", mobile_needed: "OTP login is ON, so every staff member needs a mobile number.", otp_owner: "Only the owner can change this.", otp_sms: "Mobile OTP (Firebase) is switched off in API Keys & Services. Turn it on first.", otp_mobiles: "Add the mobile number of every active staff member first.", otp_self: "Check the OTP on your own mobile first." }[sp.err]}</p>}
      <p className="small muted mb12">Staff sign in on the Admin login page with <b>Continue with Google</b> (a Google account with the email below), {otpOn ? <>or email + password, and then enter the <b>OTP sent to their mobile</b> below.</> : <><b>Login with Mobile OTP</b> (the mobile below), or email + password.</>} No authenticator app is needed.</p>
      <section className="card mb12" style={{ padding: 14 }} aria-label="OTP on every staff login">
        <div className="row wrap" style={{ gap: 10, alignItems: "center" }}>
          <b>OTP on every staff login</b><span className={`chip ${otpOn ? "c-active" : "c-cancelled"}`}>{otpOn ? "ON" : "OFF"}</span>
          {me.role === "owner" && !otpOn && !me.mfaPassed && <a className="btn btn-sm btn-outline" href="/admin/mfa/?next=/admin/staff/">1. Check OTP on my mobile</a>}
          {me.role === "owner" && <form action={otpStep}><input type="hidden" name="on" value={otpOn ? "0" : "1"} /><button className={`btn btn-sm ${otpOn ? "btn-outline" : "btn-green"}`} disabled={!otpOn && (noMobile.length > 0 || !me.mfaPassed)}>{otpOn ? "Turn OFF" : me.mfaPassed ? "Turn ON" : "2. Turn ON"}</button></form>}
        </div>
        <p className="small muted" style={{ margin: "6px 0 0" }}>Only for admin, CRM and team logins. Customers are not asked. When you turn it ON, staff who are signed in now are asked for the OTP once, and old passwords must be changed at the next password login.</p>
        {noMobile.length > 0 && <p className="err small" style={{ margin: "6px 0 0" }}>Mobile number missing: {noMobile.map((u) => u.name || u.email).join(", ")}</p>}
      </section>
      <div className="pills mb12"><a className={!sp.role ? "pill on" : "pill"} href="/admin/staff/">All</a>{ROLES.map((r) => <a key={r} className={sp.role === r ? "pill on" : "pill"} href={`/admin/staff/?role=${r}`}>{ROLE_INFO[r].label}</a>)}</div>
      <div className="card p0 tbl-wrap"><table className="tbl"><thead><tr><th>Employee ID</th><th>Name</th><th>Email</th><th>Joining</th><th>Role</th><th>Status</th><th>Mobile (OTP login)</th><th>Actions</th></tr></thead>
        <tbody>{staff.map(({ user: u, code, step }) => (
          <tr key={u.id}>
            <td className="mono small">{code}</td><td>{u.name}{u.id === me.userId ? " (you)" : ""}</td><td className="small">{u.email}</td>
            <td><span className={`chip ${STEP_TEXT[step].chip}`}>{STEP_TEXT[step].label}</span><br /><Link className="link small" href={`/admin/staff/${u.id}/`}>Roles, pay, KYC</Link></td>
            <td>{roleNames(rolesOf(joinRoles(u.staffRole, u.extraRoles))) || "Team portal"}<br />{u.id !== me.userId && <Link className="link small" href={`/admin/staff/${u.id}/`}>Change</Link>}</td>
            <td><span className={`chip ${u.active ? "c-active" : "c-cancelled"}`}>{u.active ? (u.mustResetPassword ? "Invited" : "Active") : "Deactivated"}</span></td>
            <td><form action={manageStaff} className="row" style={{ gap: 4 }}><input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="mobile" /><input aria-label={`Mobile for ${u.name}`} name="mobile" className="input" inputMode="numeric" maxLength={14} placeholder="10-digit mobile" defaultValue={u.mobile ?? ""} style={{ width: 150 }} /><button className="btn btn-sm btn-outline">Save</button></form></td>
            <td><div className="row" style={{ gap: 4 }}>
              <form action={manageStaff}><input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="revoke" /><button className="btn btn-sm btn-outline">Revoke sessions</button></form>
              {u.id !== me.userId && <form action={manageStaff}><input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value={u.active ? "deactivate" : "activate"} /><button className={u.active ? "btn btn-sm btn-red" : "btn btn-sm btn-green"}>{u.active ? "Deactivate" : "Activate"}</button></form>}
              {me.role === "owner" && u.id !== me.userId && <Link className="btn btn-sm btn-outline t-debit" href={`/admin/staff/${u.id}/delete/`}>Delete / Reset</Link>}
            </div></td>
          </tr>
        ))}</tbody></table></div>
      <section className="card mt16" style={{ padding: 16 }}>
        <h2 className="b small" style={{ marginTop: 0 }}>Role matrix</h2>
        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Permission</th>{ROLES.map((r) => <th key={r}>{ROLE_INFO[r].label}</th>)}</tr></thead>
          <tbody>{ROLE_PERMISSIONS.owner.map((p) => <tr key={p}><td className="mono tiny">{p}</td>{ROLES.map((r) => <td key={r}>{ROLE_PERMISSIONS[r].includes(p) ? "✓" : ""}</td>)}</tr>)}</tbody></table></div>
      </section>
    </>
  );
}
