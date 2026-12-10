import { notFound } from "next/navigation";
import { JoinMobileOtp } from "@/components/team/JoinMobileOtp";
import { PublicShell } from "@/components/team/PublicShell";
import { JOINING_SIGNATURE } from "@/server/team/email-layout";
import { Field, Flash } from "@/components/team/ui";
import { firebasePhoneConfig } from "@/server/auth/firebase-phone";
import { joinSaveAction, joinSignAction, joinSubmitAction, joinUploadAction } from "@/server/team/join-actions";
import { fmtDate, fmtDateTime } from "@/server/team/hiring/core";
import { COMPANY_NAME } from "@/server/team/notifications";
import { portalSwitchOn } from "@/server/team/session";
import { deliveryMode } from "@/server/team/settings";
import { agreementFor, DOCS, SECTION_LABEL, SECTIONS, signupByToken, signupDocs, signupGaps, signupView } from "@/server/team/signup/service";

export const dynamic = "force-dynamic";
export const metadata = { title: "Joining form — Vishwaship", robots: { index: false, follow: false } };

const STEPS = ["mobile", ...SECTIONS, "documents", "agreement"] as const;
type Step = (typeof STEPS)[number];
const LABEL: Record<Step, string> = { mobile: "Mobile number", ...SECTION_LABEL, documents: "Documents", agreement: "Agreement and submit" };
const STATES = ["Andhra Pradesh", "Arunachal Pradesh", "Assam", "Bihar", "Chhattisgarh", "Goa", "Gujarat", "Haryana", "Himachal Pradesh", "Jharkhand", "Karnataka", "Kerala", "Madhya Pradesh", "Maharashtra", "Manipur", "Meghalaya", "Mizoram", "Nagaland", "Odisha", "Punjab", "Rajasthan", "Sikkim", "Tamil Nadu", "Telangana", "Tripura", "Uttar Pradesh", "Uttarakhand", "West Bengal", "Andaman and Nicobar Islands", "Chandigarh", "Dadra and Nagar Haveli and Daman and Diu", "Delhi", "Jammu and Kashmir", "Ladakh", "Lakshadweep", "Puducherry"];

/** Staff sign-up by link (no login). The link is personal: whoever holds it can fill in the form until it is submitted. */
export default async function Join({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ step?: string; ok?: string; err?: string }> }) {
  const [{ token }, sp] = [await params, await searchParams];
  if (!(await portalSwitchOn())) notFound();
  const r = await signupByToken(token);
  if (!r) {
    const ceo = JOINING_SIGNATURE;
    return <PublicShell mock={false}><h1>Joining form</h1><div className="tm-card" role="alert"><h2>This link does not work any more</h2>
      <p>A newer link was probably sent to you. <b>Open the newest email from Vishwaship</b> with the subject “Your joining form…” and press <b>Fill in my joining form</b> there. Anything you already filled in is kept.</p>
      <p>Cannot find it? Ask {ceo.name} ({ceo.title}) for a new link: <a href={`tel:+91${ceo.phone}`}>+91 {ceo.phone.slice(0, 5)} {ceo.phone.slice(5)}</a> · <a href={`https://wa.me/91${ceo.phone}`}>WhatsApp</a>.</p></div></PublicShell>;
  }
  // the joining emails are really sent on the live site, so the practice banner would mislead there
  const mock = process.env.NODE_ENV !== "production" && (await deliveryMode()) === "mock";

  // closed states: only a status message, never the data
  const open = ["invited", "draft", "needs_changes"].includes(r.status);
  if (!open || r.expiresAt < new Date()) {
    const msg: Record<string, [string, string]> = {
      submitted: ["Your form has been sent for approval", `Thank you, ${r.name}. Your joining form (${r.ref}) and your signed staff agreement were received on ${fmtDateTime(r.submittedAt)}. What happens next: ${COMPANY_NAME} checks your details and documents. You will get an email with your salary, working days and timing when it is approved, or a note if something needs to be corrected. Responsible: the company owner.`],
      approved: ["Your joining is approved", `Welcome, ${r.name}. Your appointment terms and the link to set your staff password were sent to your email. If you cannot find the email, ask the person who sent you this link.`],
      rejected: ["This joining form is closed", "We are not able to go ahead at this time. Your documents will not be used for anything else."],
      cancelled: ["This link is no longer in use", "Ask the person who sent it for a new link."],
    };
    const [h, p] = open ? ["This link has expired", "Ask the person who sent it for a new link. Anything you already filled in is kept."] : msg[r.status] ?? msg.cancelled;
    return <PublicShell mock={mock}><h1>Joining form</h1><div className="tm-card" role="status"><h2>{h}</h2><p>{p}</p>{r.status === "submitted" || r.status === "approved" ? <p className="tm-small tm-muted">Reference: {r.ref}</p> : null}</div></PublicShell>;
  }

  const view = signupView(r);
  const d = view.data;
  const docs = await signupDocs(r.id);
  const gaps = await signupGaps(r);
  const firstOpen: Step = !r.mobileVerifiedAt ? "mobile" : (SECTIONS.find((s) => !view.done.includes(s)) ?? (gaps.length ? "documents" : "agreement"));
  let step: Step = (STEPS as readonly string[]).includes(sp.step ?? "") ? (sp.step as Step) : firstOpen;
  if (!r.mobileVerifiedAt) step = "mobile";
  const isDone = (s: Step) => s === "mobile" ? !!r.mobileVerifiedAt : s === "documents" ? !gaps.some((g) => g.startsWith("Upload")) : s === "agreement" ? !!r.signedAt : view.done.includes(s);
  const hidden = (section: string) => <><input type="hidden" name="token" value={token} /><input type="hidden" name="section" value={section} /></>;
  const save = <button className="tm-btn" type="submit">Save and continue</button>;
  const ag = step === "agreement" ? await agreementFor(r) : null;

  return (
    <PublicShell mock={mock}>
      <h1>Joining form</h1>
      <p className="tm-muted">{COMPANY_NAME}{r.jobTitle ? ` · ${r.jobTitle}` : ""} · Reference {r.ref}. You can stop and come back with the same link until {fmtDate(r.expiresAt)}.</p>
      {r.status === "needs_changes" && r.reviewNote ? <div className="tm-flash err" role="alert"><b>Please correct this and submit again:</b> {r.reviewNote}</div> : null}
      <Flash sp={sp} />
      <nav aria-label="Parts of the form"><ol className="tm-steps">{STEPS.map((s, i) => <li key={s} className={s === step ? "on" : isDone(s) ? "done" : ""}>{r.mobileVerifiedAt ? <a href={`/join/${token}/?step=${s}`} aria-current={s === step ? "step" : undefined}>{i + 1}. {LABEL[s]}</a> : <span>{i + 1}. {LABEL[s]}</span>}</li>)}</ol></nav>

      <section className="tm-card" aria-labelledby="h-step"><h2 id="h-step">{LABEL[step]}</h2>
        {step === "mobile" ? <JoinMobileOtp token={token} config={await firebasePhoneConfig()} mobile={r.mobile ?? ""} verified={!!r.mobileVerifiedAt} /> : null}

        {step === "basic" ? <form action={joinSaveAction}>{hidden("basic")}
          <Field label="Full name" hint="Exactly as on your ID. You will type the same name to sign the agreement."><input type="text" name="fullName" defaultValue={d.basic?.fullName ?? r.name} required maxLength={120} autoComplete="name" /></Field>
          <Field label="Email address" hint="Your approval and your staff login go to this email."><input type="email" name="email" defaultValue={d.basic?.email ?? r.email ?? ""} required maxLength={160} autoComplete="email" /></Field>
          <Field label="Date of birth" hint="You must be 18 or older."><input type="date" name="dob" defaultValue={d.basic?.dob} required /></Field>
          <Field label="Gender"><select name="gender" defaultValue={d.basic?.gender ?? ""} required><option value="" disabled>Choose</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option><option value="prefer_not_to_say">Prefer not to say</option></select></Field>
          <Field label="Another mobile number (optional)"><input type="tel" name="altMobile" defaultValue={d.basic?.altMobile} maxLength={10} inputMode="numeric" /></Field>
          {save}</form> : null}

        {step === "personal" ? <form action={joinSaveAction}>{hidden("personal")}
          <Field label="Father's, mother's or spouse's name"><input type="text" name="parentName" defaultValue={d.personal?.parentName} required maxLength={120} /></Field>
          <Field label="Marital status"><select name="maritalStatus" defaultValue={d.personal?.maritalStatus ?? ""} required><option value="" disabled>Choose</option><option value="single">Single</option><option value="married">Married</option><option value="other">Other</option></select></Field>
          <Field label="Blood group (optional)"><input type="text" name="bloodGroup" defaultValue={d.personal?.bloodGroup} maxLength={5} placeholder="For example B+" /></Field>
          <Field label="Nationality"><input type="text" name="nationality" defaultValue={d.personal?.nationality ?? "Indian"} required maxLength={40} /></Field>
          <h3>Emergency contact</h3>
          <Field label="Name"><input type="text" name="emergencyName" defaultValue={d.personal?.emergencyName} required maxLength={120} /></Field>
          <Field label="Relation to you"><input type="text" name="emergencyRelation" defaultValue={d.personal?.emergencyRelation} required maxLength={40} placeholder="For example: father, wife, brother" /></Field>
          <Field label="Their mobile number"><input type="tel" name="emergencyMobile" defaultValue={d.personal?.emergencyMobile} required maxLength={10} inputMode="numeric" /></Field>
          {save}</form> : null}

        {step === "address" ? <form action={joinSaveAction}>{hidden("address")}
          <h3>Present address</h3>
          <Field label="House / flat and street"><input type="text" name="line1" defaultValue={d.address?.line1} required maxLength={160} autoComplete="address-line1" /></Field>
          <Field label="Area or landmark (optional)"><input type="text" name="line2" defaultValue={d.address?.line2} maxLength={160} autoComplete="address-line2" /></Field>
          <Field label="City or village"><input type="text" name="city" defaultValue={d.address?.city} required maxLength={60} /></Field>
          <Field label="State"><select name="state" defaultValue={d.address?.state ?? ""} required><option value="" disabled>Choose</option>{STATES.map((s) => <option key={s}>{s}</option>)}</select></Field>
          <Field label="PIN code"><input type="text" name="pincode" defaultValue={d.address?.pincode} required maxLength={6} inputMode="numeric" /></Field>
          <h3>Permanent address</h3>
          <label className="tm-check"><input type="checkbox" name="sameAsPresent" value="yes" defaultChecked={d.address ? d.address.sameAsPresent === "yes" : true} /> Same as my present address</label>
          <p className="tm-small tm-muted">If it is different, untick the box and fill in the lines below.</p>
          <Field label="House / flat and street"><input type="text" name="pLine1" defaultValue={d.address?.pLine1} maxLength={160} /></Field>
          <Field label="Area or landmark"><input type="text" name="pLine2" defaultValue={d.address?.pLine2} maxLength={160} /></Field>
          <Field label="City or village"><input type="text" name="pCity" defaultValue={d.address?.pCity} maxLength={60} /></Field>
          <Field label="State"><select name="pState" defaultValue={d.address?.pState ?? ""}><option value="">Choose</option>{STATES.map((s) => <option key={s}>{s}</option>)}</select></Field>
          <Field label="PIN code"><input type="text" name="pPincode" defaultValue={d.address?.pPincode} maxLength={6} inputMode="numeric" /></Field>
          {save}</form> : null}

        {step === "ids" ? <form action={joinSaveAction}>{hidden("ids")}
          <p className="tm-small tm-muted">These are stored encrypted and seen only by the company owner. You upload the documents themselves in the Documents step.</p>
          <Field label="PAN number" hint={d.ids?.panMasked ? `Saved: ${d.ids.panMasked}. Type it again to change or keep it.` : "10 characters, for example ABCDE1234F."}><input type="text" name="pan" required maxLength={10} autoCapitalize="characters" autoComplete="off" /></Field>
          <Field label="Aadhaar: last 4 digits only" hint="Do not type the full Aadhaar number anywhere on this form."><input type="text" name="aadhaarLast4" defaultValue={d.ids?.aadhaarLast4} required maxLength={4} inputMode="numeric" autoComplete="off" /></Field>
          <Field label="Which proof of age will you upload?"><select name="ageProofType" defaultValue={d.ids?.ageProofType ?? ""} required><option value="" disabled>Choose</option><option value="birth_certificate">Birth certificate</option><option value="school_leaving">School leaving certificate</option><option value="marksheet_10">10th marksheet</option><option value="passport">Passport</option><option value="other">Other government document</option></select></Field>
          <Field label="PF number (UAN), if you have one (optional)"><input type="text" name="uan" defaultValue={d.ids?.uan} maxLength={12} inputMode="numeric" /></Field>
          {save}</form> : null}

        {step === "education" ? <form action={joinSaveAction}>{hidden("education")}
          <Field label="Highest qualification"><input type="text" name="highest" defaultValue={d.education?.highest} required maxLength={80} placeholder="For example: 12th pass, B.Com, Diploma" /></Field>
          <Field label="School, college or board"><input type="text" name="institution" defaultValue={d.education?.institution} required maxLength={120} /></Field>
          <Field label="Year of passing"><input type="text" name="year" defaultValue={d.education?.year} required maxLength={4} inputMode="numeric" /></Field>
          <Field label="Other courses or certificates (optional)"><textarea name="other" defaultValue={d.education?.other} maxLength={400} rows={2} /></Field>
          <Field label="Skills (optional)" hint="For example: Excel, Tally, customer calls, packing."><textarea name="skills" defaultValue={d.education?.skills} maxLength={400} rows={2} /></Field>
          <Field label="Languages you speak (optional)"><input type="text" name="languages" defaultValue={d.education?.languages} maxLength={160} placeholder="For example: Gujarati, Hindi, English" /></Field>
          {save}</form> : null}

        {step === "experience" ? <form action={joinSaveAction}>{hidden("experience")}
          <label className="tm-check"><input type="checkbox" name="fresher" value="yes" defaultChecked={d.experience?.fresher === "yes"} /> This is my first job</label>
          <p className="tm-small tm-muted">If you have worked before, leave the box unticked and fill in your last job.</p>
          <Field label="Total years of work"><input type="text" name="totalYears" defaultValue={d.experience?.totalYears} maxLength={10} placeholder="For example: 2.5" /></Field>
          <Field label="Last employer"><input type="text" name="lastEmployer" defaultValue={d.experience?.lastEmployer} maxLength={120} /></Field>
          <Field label="Your role there"><input type="text" name="lastTitle" defaultValue={d.experience?.lastTitle} maxLength={80} /></Field>
          <Field label="From (month and year)"><input type="text" name="lastFrom" defaultValue={d.experience?.lastFrom} maxLength={20} placeholder="For example: Jan 2023" /></Field>
          <Field label="To (month and year)"><input type="text" name="lastTo" defaultValue={d.experience?.lastTo} maxLength={20} placeholder="For example: Oct 2026" /></Field>
          <Field label="Last monthly salary (optional)"><input type="text" name="lastSalary" defaultValue={d.experience?.lastSalary} maxLength={20} inputMode="numeric" /></Field>
          <Field label="Reason for leaving (optional)"><textarea name="reasonLeft" defaultValue={d.experience?.reasonLeft} maxLength={300} rows={2} /></Field>
          <Field label="A person there we may call (optional)"><input type="text" name="refName" defaultValue={d.experience?.refName} maxLength={120} /></Field>
          <Field label="Their mobile number (optional)"><input type="tel" name="refMobile" defaultValue={d.experience?.refMobile} maxLength={10} inputMode="numeric" /></Field>
          {save}</form> : null}

        {step === "bank" ? <form action={joinSaveAction}>{hidden("bank")}
          <p className="tm-small tm-muted">Your salary is paid to this account. It is stored encrypted.</p>
          <Field label="Name on the account"><input type="text" name="holder" defaultValue={d.bank?.holder ?? d.basic?.fullName} required maxLength={120} /></Field>
          <Field label="Account number" hint={d.bank?.accountMasked ? `Saved: ${d.bank.accountMasked}. Type it again to change or keep it.` : undefined}><input type="text" name="account" required maxLength={18} inputMode="numeric" autoComplete="off" /></Field>
          <Field label="IFSC"><input type="text" name="ifsc" defaultValue={d.bank?.ifsc} required maxLength={11} autoCapitalize="characters" /></Field>
          <Field label="Bank name"><input type="text" name="bankName" defaultValue={d.bank?.bankName} required maxLength={80} /></Field>
          {save}</form> : null}

        {step === "documents" ? <>
          <p className="tm-small tm-muted">PDF, JPG or PNG, up to 5 MB each. A clear phone photo is fine. Uploading again replaces the earlier file.</p>
          {DOCS.map((doc) => { const f = docs.find((x) => x.kind === `join_${doc.key}`); return (
            <form action={joinUploadAction} key={doc.key} className="tm-card" style={{ boxShadow: "none" }}><input type="hidden" name="token" value={token} /><input type="hidden" name="kind" value={doc.key} />
              <div className="tm-head" style={{ marginBottom: 4 }}><h3 style={{ margin: 0 }}>{doc.label}{doc.required ? "" : " (optional)"}</h3><span className={`tm-badge ${f ? "ok" : doc.required ? "warn" : ""}`}>{f ? "Uploaded" : doc.required ? "Needed" : "Optional"}</span></div>
              <p className="tm-small tm-muted" style={{ marginTop: 0 }}>{doc.hint}{f ? ` Uploaded: ${f.fileName} (${Math.max(1, Math.round(f.sizeBytes / 1024))} KB).` : ""}</p>
              <div className="tm-row"><input type="file" name="file" accept="application/pdf,image/jpeg,image/png" required aria-label={doc.label} /><button className="tm-btn alt auto" type="submit">{f ? "Replace" : "Upload"}</button></div>
            </form>); })}
          <a className="tm-btn" href={`/join/${token}/?step=agreement`}>Continue to the agreement</a>
        </> : null}

        {step === "agreement" && ag ? <>
          {gaps.length ? <div className="tm-flash err" role="alert"><b>Finish these first:</b><ul style={{ margin: "6px 0 0 18px" }}>{gaps.map((g) => <li key={g}>{g}</li>)}</ul></div> : null}
          <p>Please read the staff agreement. Your salary, working days and timing are sent to you in writing when the company approves your form, and become part of this agreement.</p>
          <div className="tm-agreement" tabIndex={0} role="document" aria-label="Staff agreement">{ag.text}</div>
          {r.signedAt ? (
            <><div className="tm-flash ok" role="status">Signed by <b>{r.signedName}</b> on {fmtDateTime(r.signedAt)}. If you change any detail, you will be asked to sign again.</div>
              <form action={joinSubmitAction}><input type="hidden" name="token" value={token} />
                <p><b>What happens next:</b> your form goes to the company owner for approval, and you get an email saying it was received.</p>
                <button className="tm-btn" type="submit">Submit for approval</button></form></>
          ) : (
            <form action={joinSignAction}><input type="hidden" name="token" value={token} />
              <label className="tm-check"><input type="checkbox" name="truth" value="yes" required /> Everything I entered and every document I uploaded is true and is mine.</label>
              <label className="tm-check"><input type="checkbox" name="agree" value="yes" required /> I have read the staff agreement above and I agree to it. I consent to the use of my personal data as described in clause 11.</label>
              <Field label="Type your full name to sign" hint={`Exactly as you entered it: ${d.basic?.fullName ?? ""}. Your mobile +91 ${r.mobile} was confirmed by OTP; the date, time and your network address are recorded with the signature.`}><input type="text" name="typedName" required maxLength={120} autoComplete="off" /></Field>
              <button className="tm-btn" type="submit" disabled={gaps.length > 0}>Sign the agreement</button>
            </form>
          )}
        </> : null}
      </section>
      <p className="tm-small tm-muted">Your details are used only for your employment with {COMPANY_NAME}: to decide on your joining, pay your salary and meet legal duties. They are stored encrypted. Keep this link to yourself.</p>
    </PublicShell>
  );
}
