import Link from "next/link";
import { notFound } from "next/navigation";
import { Back, Field, Flash, Head, Status, dDate, dDateTime, dINR } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { listDepartments, staffDirectory } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";
import { signupApproveAction, signupCancelAction, signupChangesAction, signupDocOpenAction, signupEmailAction, signupLinkRenewAction, signupRejectAction } from "@/server/team/signup-actions";
import { currentLink, DOCS, signupDetail, signupEmails, WEEKLY_OFF } from "@/server/team/signup/service";
import { SIGNUP_STATUS } from "@/lib/team/signup-status";

const Row = ({ k, v }: { k: string; v?: string | null }) => (v ? <div className="tm-kv"><span>{k}</span><b>{v}</b></div> : null);
const title = (s: string) => s.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase());

export default async function Joiner({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; err?: string; link?: string }> }) {
  const [{ id }, sp] = [await params, await searchParams];
  const ctx = await requireTeam("staff_signup", "view");
  const x = await signupDetail(ctx, id);
  if (!x) notFound();
  const { row: r, data: d } = x;
  const st = SIGNUP_STATUS[r.status] ?? SIGNUP_STATUS.draft;
  const back = `/team/joiners/${id}/`;
  const open = ["invited", "draft", "needs_changes"].includes(r.status);
  const [deps, staff] = r.status === "submitted" ? [await listDepartments(), await staffDirectory()] : [[], []];
  const a = d.address;
  const mails = await signupEmails(ctx, id);
  const MAIL: Record<string, string> = { sent: "Sent", simulated: "Practice (not sent)", queued: "Sending", failed: "Failed" };
  const fromUrl = sp.link && /^https?:\/\/[^\s"<>]+\/(join|admin\/setup-password)\//.test(sp.link) ? sp.link : null;
  // an open form always shows its current link, so it can be copied again at any time
  const kept = open && can(ctx, "staff_signup", "create") ? currentLink(r) : null;
  const shownLink = fromUrl ?? kept;
  return (
    <>
      <Head title={r.name} sub={`${r.ref}${r.jobTitle ? ` · ${r.jobTitle}` : ""}${x.department ? ` · ${x.department}` : ""}`}><Link className="tm-btn alt auto" href="/team/joiners/">All sign-up links</Link></Head>
      <Flash sp={sp} />
      {shownLink ? <div className="tm-card" role="status"><b>Link to send to the person</b><p className="tm-small tm-muted" style={{ margin: "4px 0" }}>{fromUrl && !kept ? "Copy it now. For safety it is shown only this once; you can always make a new one." : "Copy it and send it on WhatsApp, or use “Send email” below. The person can use it until " + dDate(r.expiresAt) + "."}</p><input type="text" readOnly value={shownLink} aria-label="Link to copy" style={{ width: "100%" }} /></div> : null}

      <section className="tm-card"><div className="tm-head" style={{ marginBottom: 4 }}><h2 style={{ margin: 0 }}>Status</h2><Status value={st.tone} label={st.label} /></div>
        <p><b>What happens next:</b> {st.next}</p>
        {r.reviewNote ? <p className="tm-small">Note: {r.reviewNote}</p> : null}
        <p className="tm-small tm-muted">Mobile {r.mobile ? `+91 ${r.mobile}` : "not entered"} {r.mobileVerifiedAt ? `confirmed by OTP on ${dDateTime(r.mobileVerifiedAt)}` : "not confirmed yet"} · {r.submittedAt ? `submitted ${dDateTime(r.submittedAt)}` : `link valid until ${dDate(r.expiresAt)}`}{x.employeeCode ? ` · employee code ${x.employeeCode}` : ""}</p>
        {open && x.gaps.length ? <p className="tm-small">Still missing: {x.gaps.join("; ")}.</p> : null}
        {open && can(ctx, "staff_signup", "create") ? <form action={signupEmailAction} className="tm-card" style={{ boxShadow: "none", background: "var(--tm-soft)" }}><Back value={back} /><input type="hidden" name="id" value={id} />
          <h3 style={{ marginTop: 0 }}>Send the sign-up link by email</h3>
          <Field label="Person's email" hint="A Vishwaship joining email with a button to the form goes to this address. Sending it again sends the same link, so earlier emails keep working."><input type="email" name="email" required maxLength={160} defaultValue={r.email ?? ""} autoComplete="off" /></Field>
          <button className="tm-btn auto" type="submit">{mails.some((m) => m.subject?.startsWith("Your joining form")) ? "Send the email again" : "Send email"}</button>
        </form> : null}
        {open && can(ctx, "staff_signup", "create") ? <div className="tm-row">
          <form action={signupLinkRenewAction}><Back value={back} /><input type="hidden" name="id" value={id} /><button className="tm-btn alt auto" type="submit" title="Use this only if the link reached the wrong person">Make a new link (the old one stops)</button></form>
          <details><summary className="tm-link">Cancel this link</summary><form action={signupCancelAction}><Back value={back} /><input type="hidden" name="id" value={id} /><Field label="Reason"><input type="text" name="reason" required minLength={5} maxLength={300} /></Field><button className="tm-btn alt auto" type="submit">Cancel the link</button></form></details>
        </div> : null}
      </section>

      <section className="tm-card"><h2>Emails to this person</h2>
        {mails.length ? <table className="tm-table"><thead><tr><th>Email</th><th>To</th><th>Status</th><th>When</th></tr></thead><tbody>
          {mails.map((m) => <tr key={m.id}><td data-l="Email">{m.subject}</td><td data-l="To">{m.to}</td><td data-l="Status"><Status value={m.status === "sent" ? "approved" : m.status === "failed" ? "rejected" : "pending"} label={MAIL[m.status] ?? m.status} />{m.error ? <div className="tm-small tm-muted">{m.error}</div> : null}</td><td data-l="When">{dDateTime(m.at)}</td></tr>)}
        </tbody></table> : <p className="tm-muted">No email sent yet.{open ? " Use “Send email” above, or copy the link and send it on WhatsApp." : ""}</p>}
      </section>

      {d.basic ? <section className="tm-card"><h2>Details the person entered</h2>
        <h3>Basic and personal</h3>
        <Row k="Full name" v={d.basic.fullName} /><Row k="Email" v={d.basic.email} /><Row k="Date of birth" v={d.basic.dob} /><Row k="Gender" v={title(d.basic.gender)} /><Row k="Other mobile" v={d.basic.altMobile} />
        <Row k="Father / mother / spouse" v={d.personal?.parentName} /><Row k="Marital status" v={d.personal ? title(d.personal.maritalStatus) : null} /><Row k="Blood group" v={d.personal?.bloodGroup} /><Row k="Nationality" v={d.personal?.nationality} />
        <Row k="Emergency contact" v={d.personal ? `${d.personal.emergencyName} (${d.personal.emergencyRelation}) · ${d.personal.emergencyMobile}` : null} />
        {a ? <><h3>Address</h3><Row k="Present" v={[a.line1, a.line2, a.city, a.state, a.pincode].filter(Boolean).join(", ")} /><Row k="Permanent" v={a.sameAsPresent === "yes" ? "Same as present" : [a.pLine1, a.pLine2, a.pCity, a.pState, a.pPincode].filter(Boolean).join(", ")} /></> : null}
        {d.ids ? <><h3>Identity (KYC)</h3><Row k="PAN" v={d.ids.pan} /><Row k="Aadhaar (last 4 digits)" v={`•••• •••• ${d.ids.aadhaarLast4}`} /><Row k="Proof of age" v={title(d.ids.ageProofType)} /><Row k="PF number (UAN)" v={d.ids.uan} /></> : null}
        {d.education ? <><h3>Qualification</h3><Row k="Highest" v={`${d.education.highest}, ${d.education.institution}, ${d.education.year}`} /><Row k="Other courses" v={d.education.other} /><Row k="Skills" v={d.education.skills} /><Row k="Languages" v={d.education.languages} /></> : null}
        {d.experience ? <><h3>Experience</h3>{d.experience.fresher === "yes" ? <Row k="Experience" v="First job" /> : <><Row k="Total years" v={d.experience.totalYears} /><Row k="Last job" v={`${d.experience.lastTitle} at ${d.experience.lastEmployer}${d.experience.lastFrom ? `, ${d.experience.lastFrom} to ${d.experience.lastTo || "now"}` : ""}`} /><Row k="Last monthly salary" v={d.experience.lastSalary} /><Row k="Reason for leaving" v={d.experience.reasonLeft} /><Row k="Reference" v={d.experience.refName ? `${d.experience.refName} ${d.experience.refMobile}` : null} /></>}</> : null}
        {d.bank ? <><h3>Bank account</h3><Row k="Name on account" v={d.bank.holder} /><Row k="Account number" v={d.bank.account} /><Row k="IFSC and bank" v={`${d.bank.ifsc} · ${d.bank.bankName}`} /></> : null}
        {!ctx.isSuperAdmin ? <p className="tm-small tm-muted">PAN and bank account numbers are shown in full only to the Super Admin.</p> : null}
      </section> : <section className="tm-card"><h2>Details</h2><p className="tm-muted">The person has not filled in anything yet.</p></section>}

      <section className="tm-card"><h2>Documents</h2>
        {DOCS.map((doc) => { const f = x.docs.find((y) => y.kind === doc.key); return (
          <div className="tm-kv" key={doc.key}><span>{doc.label}{doc.required ? "" : " (optional)"}</span>
            {f ? (ctx.isSuperAdmin ? <form action={signupDocOpenAction}><Back value={back} /><input type="hidden" name="id" value={id} /><input type="hidden" name="fileId" value={f.id} /><button className="tm-link" type="submit">Open ({Math.max(1, Math.round(f.sizeBytes / 1024))} KB)</button></form> : <b>Uploaded</b>) : <b className="tm-muted">{doc.required ? "Missing" : "Not given"}</b>}
          </div>); })}
        {(() => { const f = x.docs.find((y) => y.kind === "signed_agreement"); return f && ctx.isSuperAdmin ? <div className="tm-kv"><span>Signed staff agreement (PDF)</span><form action={signupDocOpenAction}><Back value={back} /><input type="hidden" name="id" value={id} /><input type="hidden" name="fileId" value={f.id} /><button className="tm-link" type="submit">Open</button></form></div> : null; })()}
        <p className="tm-small tm-muted">Opening a document asks you to confirm it is you, and each opening is recorded. Links work for 5 minutes.</p>
      </section>

      <section className="tm-card"><h2>Staff agreement</h2>
        {r.signedAt && x.agreement ? <><p>Signed electronically by <b>{r.signedName}</b> on {dDateTime(r.signedAt)} (version {r.agreementVersion}).</p>
          <p className="tm-small tm-muted">Mobile +91 {r.mobile} confirmed by OTP · network address {r.signedIp} · text fingerprint {r.agreementSha256?.slice(0, 16)}… {x.agreement.sha256 === r.agreementSha256 ? "(matches the text below)" : "(the details were changed after signing)"}</p>
          <details><summary className="tm-link">Read the signed text</summary><div className="tm-agreement">{x.agreement.text}</div></details></> : <p className="tm-muted">Not signed yet.</p>}
      </section>

      {x.terms ? <section className="tm-card"><h2>Approved terms</h2>
        <Row k="Role" v={x.terms.jobTitle} /><Row k="Monthly salary" v={dINR(x.terms.monthlyRupees * 100)} /><Row k="Start date" v={x.terms.startDay} /><Row k="Working days in a month" v={String(x.terms.daysPerMonth)} /><Row k="Weekly off" v={x.terms.weeklyOff} /><Row k="Timing" v={`${x.terms.timeFrom} to ${x.terms.timeTo}`} /><Row k="Note" v={x.terms.note} />
      </section> : null}

      {r.status === "submitted" && ctx.isSuperAdmin ? <>
        <section className="tm-card" aria-labelledby="h-ap"><h2 id="h-ap">Approve</h2>
          <form action={signupApproveAction}><Back value={back} /><input type="hidden" name="id" value={id} />
            <Field label="Role (job title)"><input type="text" name="jobTitle" defaultValue={r.jobTitle} required maxLength={80} /></Field>
            <Field label="Department"><select name="departmentId" defaultValue={r.departmentId ?? ""} required><option value="" disabled>Choose</option>{deps.map((x2) => <option key={x2.id} value={x2.id}>{x2.name}</option>)}</select></Field>
            <Field label="Reports to (optional)"><select name="managerUserId" defaultValue=""><option value="">Decide later</option>{staff.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></Field>
            <Field label="Monthly salary (₹)" hint="Before the deductions the law requires. Stored encrypted; never shown in the audit log."><input type="text" name="monthlyRupees" required inputMode="numeric" maxLength={10} placeholder="For example 18000" /></Field>
            <Field label="Start date"><input type="date" name="startDay" required /></Field>
            <Field label="Working days in a month"><input type="number" name="daysPerMonth" required min={1} max={31} defaultValue={26} /></Field>
            <Field label="Weekly off"><select name="weeklyOff" defaultValue="Sunday">{WEEKLY_OFF.map((w) => <option key={w}>{w}</option>)}</select></Field>
            <Field label="Daily timing: from"><input type="time" name="timeFrom" required defaultValue="10:00" /></Field>
            <Field label="Daily timing: to"><input type="time" name="timeTo" required defaultValue="19:00" /></Field>
            <Field label="Note for the person (optional)" hint="Shown in their approval email."><textarea name="note" maxLength={500} rows={2} /></Field>
            <p className="tm-small tm-muted"><b>What happens next:</b> you confirm it is you; then the staff login, the employee record and the salary on record are created, and the person gets an email with these terms and a link to set their password.</p>
            <button className="tm-btn auto" type="submit">Approve and add as staff</button>
          </form>
        </section>
        <section className="tm-card"><h2>Or</h2>
          <details><summary className="tm-link">Send back for correction</summary><form action={signupChangesAction}><Back value={back} /><input type="hidden" name="id" value={id} /><Field label="What should they correct?" hint="The person reads this. They will sign the agreement again after correcting."><textarea name="note" required minLength={10} maxLength={1000} rows={3} /></Field><button className="tm-btn alt auto" type="submit">Send back</button></form></details>
          <details><summary className="tm-link">Decline</summary><form action={signupRejectAction}><Back value={back} /><input type="hidden" name="id" value={id} /><Field label="Reason" hint="Kept on record. The person is told only that we cannot go ahead."><textarea name="note" required minLength={10} maxLength={1000} rows={3} /></Field><button className="tm-btn alt auto" type="submit">Decline this form</button></form></details>
        </section></> : null}
      {r.status === "submitted" && !ctx.isSuperAdmin ? <p className="tm-card">Only the Super Admin can approve, send back or decline this form.</p> : null}
    </>
  );
}
