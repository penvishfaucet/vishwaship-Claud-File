import Link from "next/link";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import { HrForm } from "@/components/admin/HrForm";
import { StaffRoleForm, StaffTermsForm } from "@/components/admin/StaffTermsForm";
import { CopyLink } from "@/components/admin/CopyLink";
import { dayText, roleNames, STEP_TEXT, termRows } from "@/lib/staff-joining";
import { KYC_FILES, KYC_STATUS, type KycFile, kycRows } from "@/lib/staff-kyc";
import { istDate } from "@/lib/staff-pay";
import { rolesOf } from "@/server/auth/rbac";
import { kycAction } from "@/server/staff-hr-actions";
import { manageStaff } from "@/server/staff-manage-action";
import { requireStaff } from "@/server/auth/session";
import { kycData, STAFF_ROLES, staffCard, termsDefaults } from "@/server/staff-joining";
import { saveTermsAction, sendMailAction, waiveAction } from "@/server/staff-joining-actions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Joining & pay — Vishwaship Admin", referrer: "no-referrer" as const };
const when = (d: Date | null) => (d ? d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : null);

/** One staff member: employee ID, how far the joining is, the mail, the pay terms and the signed copies. */
export default async function StaffJoiningPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ added?: string; saved?: string }> }) {
  const me = await requireStaff("staff.manage");
  const { id } = await params, sp = await searchParams;
  const [c, d] = await Promise.all([staffCard(id), termsDefaults(id)]);
  if (!c) notFound();
  const { user: u, joining: j, step } = c;
  let mail: { userId: string; ok: boolean; message: string; link?: string } | null = null;
  try { mail = JSON.parse((await cookies()).get("vs_staff_mail")?.value ?? "null"); } catch { mail = null; }
  if (mail?.userId !== id) mail = null;
  const terms = c.terms ?? { ...d.terms, jobTitle: d.titles[u.staffRole ?? ""] ?? "", rep: rolesOf(c.role).includes("sales") ? d.terms.rep : null, startDay: (c.employee.startDate ?? u.createdAt).toISOString().slice(0, 10), probationMonths: 0 };
  const roles = rolesOf(c.role), sales = roles.includes("sales"), kyc = kycData(c.kyc), kst = KYC_STATUS[c.kyc?.status ?? "none"];
  // someone who becomes a salesman later: the form opens with the commission fields
  const formTerms = { ...terms, rep: terms.rep ?? (sales ? d.terms.rep : null) };
  const canFixEmail = !!j && u.mustResetPassword && !j.signedAt;
  const steps: Array<[string, string | null, string?]> = j ? [
    ["Mail sent", j.mailStatus === "sent" ? when(j.mailedAt) : null, j.mailStatus === "failed" ? `Failed: ${j.mailError}` : undefined],
    ["Link opened", when(j.openedAt)], ["Password set", u.mustResetPassword ? null : when(u.passwordChangedAt) ?? "Yes"], ...(j.kycRequired ? [["KYC form sent", when(c.kyc?.submittedAt ?? null)] as [string, string | null]] : []), ["Agreement signed", when(j.signedAt)],
    ["Selfie attendance starts", j.attendanceFrom ? dayText(j.attendanceFrom) : null],
  ] : [];
  return (
    <div className="col" style={{ gap: 16 }}>
      <p className="small" style={{ margin: 0 }}><Link className="link" href="/admin/staff/">← Staff &amp; Roles</Link></p>
      <div className="row wrap" style={{ gap: 10, alignItems: "center" }}><h1 style={{ margin: 0 }}>{u.name}</h1><span className="chip c-normal">{c.employee.employeeCode}</span><span className={`chip ${STEP_TEXT[step].chip}`}>{STEP_TEXT[step].label}</span>{!u.active && <span className="chip c-cancelled">Deactivated</span>}</div>
      <p className="small muted" style={{ margin: 0 }}>{roleNames(roles) || "Team portal"} · {u.email ?? "no email"} · {u.mobile ? `+91 ${u.mobile}` : "no mobile"}</p>
      {sp.added && <p className="note small" role="status" style={{ margin: 0 }}>{u.name} was added with employee ID {c.employee.employeeCode}.</p>}
      {sp.saved && <p className="note small" role="status" style={{ margin: 0 }}>Terms saved.</p>}
      {mail && <div className={`note small${mail.ok ? "" : " t-debit"}`} role="status" style={{ margin: 0 }}>{mail.message}{mail.link && <><br />You can also send this link yourself (works once, not shown again): <CopyLink path={mail.link.replace(/^https?:\/\/[^/]+/, "")} /></>}</div>}
      {j && (
        <section className="card" style={{ padding: 16 }}>
          <h2 style={{ fontSize: 17, margin: "0 0 10px" }}>Joining</h2>
          <ol className="col" style={{ gap: 6, margin: 0, padding: 0, listStyle: "none" }}>{steps.map(([l, at, bad]) => <li key={l} className="small"><b>{at ? "✓" : "○"} {l}</b> <span className={bad ? "t-debit" : "muted"}>{at ?? bad ?? "Not yet"}</span></li>)}</ol>
          {j.linkExpiresAt && u.mustResetPassword && !j.signedAt && <p className="tiny muted">{j.linkExpiresAt < new Date() ? "The password link has expired. Press Send again." : `The password link works until ${when(j.linkExpiresAt)}.`}</p>}
          {j.mustSign && !j.signedAt && <p className="tiny muted">Admin, CRM and team pages open for {u.name} only after signing.</p>}
          <div className="row wrap" style={{ gap: 8, marginTop: 12, alignItems: "end" }}>
            <form action={sendMailAction} className="row wrap" style={{ gap: 8, alignItems: "end" }}>
              <input type="hidden" name="userId" value={u.id} />
              {canFixEmail && <div className="field"><label htmlFor="sj-mail">Send to</label><input id="sj-mail" name="email" type="email" className="input" required defaultValue={u.email ?? ""} /></div>}
              <button className="btn btn-orange">{j.signedAt ? "Send signed copy again" : j.mailCount ? "Send again" : "Send mail"}</button>
            </form>
            {!j.signedAt && <a className="btn btn-outline" href={`/api/admin/joining/draft/?user=${u.id}`} target="_blank" rel="noreferrer">See the agreement (PDF)</a>}
            {j.mustSign && !j.signedAt && <form action={waiveAction}><input type="hidden" name="userId" value={u.id} /><button className="btn btn-outline">Let them work before signing</button></form>}
          </div>
        </section>
      )}
      {u.id !== me.userId && <section className="card" style={{ padding: 16 }}><StaffRoleForm key={c.role} action={manageStaff} userId={u.id} roles={STAFF_ROLES} current={roles} /></section>}
      {(j || c.kyc) && <section className="card" style={{ padding: 16 }}>
        <div className="row between wrap" style={{ gap: 8, marginBottom: 8 }}><h2 style={{ fontSize: 17, margin: 0 }}>KYC</h2><span className={`chip ${kst.chip}`}>{kst.label}</span></div>
        {!kyc ? <p className="small muted" style={{ margin: 0 }}>{u.name} fills it in on their own page after setting the password: identity, address, emergency contact, bank account and photos.</p> : <>
          <dl className="kv-list" style={{ fontSize: 14, margin: "0 0 12px" }}>{kycRows(kyc).map(([k, v]) => <div key={k} style={{ display: "contents" }}><dt>{k}</dt><dd style={{ overflowWrap: "anywhere" }}>{v}</dd></div>)}</dl>
          <p className="row wrap" style={{ gap: 6, margin: "0 0 12px" }}>{(Object.keys(KYC_FILES) as KycFile[]).filter((k) => c.kyc!.files[k]).map((k) => <a key={k} className="btn btn-sm btn-outline" href={`/api/admin/staff-kyc/?user=${u.id}&kind=${k}`} target="_blank" rel="noreferrer">{KYC_FILES[k].label}</a>)}</p>
          {c.kyc!.note && <p className="small">Sent back: {c.kyc!.note}</p>}
          {["submitted", "approved"].includes(c.kyc!.status) && <HrForm action={kycAction}><input type="hidden" name="userId" value={u.id} />
            {c.kyc!.status === "submitted" && <button className="btn btn-navy" name="op" value="approve">Approve KYC</button>}
            <div className="field"><label htmlFor="kyc-note">What to correct</label><input id="kyc-note" name="note" className="input" maxLength={500} /></div><button className="btn btn-outline" name="op" value="return">Send back</button></HrForm>}
        </>}
      </section>}
      {j && !u.active && <section className="card" style={{ padding: 16 }}><h2 style={{ fontSize: 17, margin: "0 0 10px" }}>Last working day</h2>
        <form action={manageStaff} className="hr-form"><input type="hidden" name="id" value={u.id} /><input type="hidden" name="op" value="lastday" /><input type="hidden" name="back" value="card" /><div className="field"><label htmlFor="ld">The salary is counted up to this day</label><input id="ld" name="day" type="date" className="input" required max={istDate(new Date())} defaultValue={j.lastDay ?? ""} /></div><button className="btn btn-outline">Save</button></form></section>}
      {c.signed.length > 0 && (
        <section className="card" style={{ padding: 16 }}><h2 style={{ fontSize: 17, margin: "0 0 10px" }}>Signed agreements</h2>
          <ul className="col" style={{ gap: 8, margin: 0, padding: 0, listStyle: "none" }}>{c.signed.map((a) => (
            <li key={a.id} className="row between wrap" style={{ gap: 8 }}><span className="small"><b>{a.number}</b> · signed by {a.signedName} on {when(a.signedAt)}{a.id === j?.agreementId ? "" : " · earlier terms"}</span>
              <span className="row" style={{ gap: 6 }}><a className="btn btn-sm btn-outline" href={`/api/admin/joining/${a.id}/`} target="_blank" rel="noreferrer">Open</a><a className="btn btn-sm btn-outline" href={`/api/admin/joining/${a.id}/?download=1`} download>Download PDF</a></span></li>
          ))}</ul></section>
      )}
      <section className="card" style={{ padding: 16 }}>
        <h2 style={{ fontSize: 17, margin: "0 0 4px" }}>{c.terms ? "Pay and work terms" : "Add pay and work terms"}</h2>
        {j?.signedAt && c.terms ? <>
          <dl className="kv-list" style={{ fontSize: 14, margin: "8px 0 12px" }}>{termRows(c.terms).map(([k, v]) => <div key={k} style={{ display: "contents" }}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
          <details><summary className="small b" style={{ cursor: "pointer" }}>Offer new terms (salary change, new role …)</summary><p className="small muted">The signed copy stays. {u.name} gets a mail to sign the new terms and can keep working meanwhile.</p>
            <StaffTermsForm action={saveTermsAction} terms={formTerms} freightPct={d.freightPct} sales={sales} userId={u.id} signed /></details>
        </> : <>
          {!c.terms && <p className="small muted">{u.name} already works here and is never locked out. After you save, a mail asks them to read and sign.</p>}
          <StaffTermsForm action={saveTermsAction} terms={formTerms} freightPct={d.freightPct} sales={sales} userId={u.id} />
        </>}
      </section>
      {me.role === "owner" && u.id !== me.userId && <section className="card" style={{ padding: 16 }}>
        <h2 style={{ fontSize: 17, margin: "0 0 4px" }}>Delete or reset</h2>
        <p className="small muted">Removes the login and all data of {u.name}, so that the person can be registered again from zero. You see everything before you confirm.</p>
        <Link className="btn btn-red" href={`/admin/staff/${u.id}/delete/`}>Delete / Reset…</Link>
      </section>}
    </div>
  );
}
