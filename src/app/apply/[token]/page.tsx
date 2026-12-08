import { notFound } from "next/navigation";
import { PublicShell } from "@/components/team/PublicShell";
import { Field, Flash, Sim } from "@/components/team/ui";
import { applyAction, candidateCodeAction } from "@/server/team/candidate-actions";
import { vacancyByToken } from "@/server/team/hiring/applications";
import { EMPLOYMENT_LABEL } from "@/server/team/hiring/requisitions";
import { portalSwitchOn } from "@/server/team/session";
import { deliveryMode } from "@/server/team/settings";
import { readPendingContact } from "@/server/team/candidate-pending";

export const dynamic = "force-dynamic";
export const metadata = { title: "Apply — Vishwaship", robots: { index: false, follow: false } };

/** Public application form (unlisted link). Two steps: confirm your contact with a code, then the short form. Only a CV is asked for here. */
export default async function Apply({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<{ ok?: string; err?: string; sent?: string }> }) {
  const [{ token }, sp] = [await params, await searchParams];
  if (!(await portalSwitchOn())) notFound();
  const row = await vacancyByToken(token);
  if (!row) notFound();
  const mock = (await deliveryMode()) === "mock";
  const back = `/apply/${token}/`;
  const open = row.v.status === "open";
  const pend = sp.sent ? await readPendingContact() : null;
  const step = pend?.target ? 2 : 1;
  const isEmail = pend?.target?.includes("@");
  return (
    <PublicShell mock={mock}>
      <h1>{row.v.title}</h1>
      <p className="tm-muted">{row.d.name} · {EMPLOYMENT_LABEL[row.r.employmentType]}{row.r.location ? ` · ${row.r.location}` : ""}</p>
      <Flash sp={sp} />
      {row.r.jobDescription ? <section className="tm-card"><h2>About the role</h2><p style={{ whiteSpace: "pre-wrap" }}>{row.r.jobDescription}</p></section> : null}
      {!open ? <div className="tm-card" role="status"><h2>This opening is not accepting applications right now</h2><p>Thank you for your interest. Please check with the person who shared this link.</p></div> : (
        <section className="tm-card">
          <ol className="tm-steps" aria-label="Steps"><li className={step === 1 ? "on" : "done"}>1. Confirm your contact</li><li className={step === 2 ? "on" : ""}>2. Your details</li><li>3. Done</li></ol>
          {step === 1 ? (
            <form action={candidateCodeAction}><input type="hidden" name="back" value={back} />
              <Field label="Your email address or mobile number" hint="We send a 6-digit code to confirm it is yours. You will use the same contact to check your status later."><input type="text" name="target" defaultValue={pend?.target} autoComplete="email" required /></Field>
              <button className="tm-btn" type="submit">Send me a code</button>
            </form>
          ) : (
            <form action={applyAction}><input type="hidden" name="token" value={token} /><input type="hidden" name="verifyTarget" value={pend?.target} />
              {pend?.sim ? <p className="tm-flash ok"><Sim /> Nothing was sent. Your practice code is <b>{pend?.sim}</b>.</p> : <p className="tm-flash ok">We sent a code to {pend?.target}. It is valid for 10 minutes.</p>}
              <Field label="6-digit code"><input type="text" name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required /></Field>
              <Field label="Full name"><input type="text" name="name" autoComplete="name" required maxLength={100} /></Field>
              <div className="tm-grid">
                <Field label="Email"><input type="email" name="email" autoComplete="email" defaultValue={isEmail ? pend?.target : ""} readOnly={!!isEmail} required={!!isEmail} /></Field>
                <Field label="Mobile number"><input type="tel" name="mobile" inputMode="numeric" autoComplete="tel" defaultValue={isEmail ? "" : pend?.target} readOnly={!isEmail} required={!isEmail} /></Field>
                <Field label="City"><input type="text" name="city" autoComplete="address-level2" maxLength={80} /></Field>
                <Field label="Current job (if any)"><input type="text" name="currentJob" maxLength={160} /></Field>
                <Field label="Notice period in days"><input type="number" name="noticePeriodDays" min={0} max={365} /></Field>
                <Field label="Expected pay, ₹ per year (optional)"><input type="text" name="expectedPay" inputMode="numeric" /></Field>
              </div>
              <Field label="Your CV" hint="PDF, JPG or PNG, up to 5 MB. Please do not upload any identity document here."><input type="file" name="cv" accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png" /></Field>
              <Field label="Anything you would like us to know (optional)"><textarea name="coverNote" maxLength={2000} /></Field>
              <label className="tm-check"><input type="checkbox" name="privacyAck" required /><span>I understand that Vishwaship will use these details only to consider my application, that they are seen only by the hiring team, and that I can withdraw at any time from my status page.</span></label>
              <button className="tm-btn" type="submit">Submit application</button>
              <p className="tm-small tm-muted">Wrong contact? <a href={back}>Start again</a>. Identity and bank documents are asked for only after a signed offer.</p>
            </form>
          )}
        </section>)}
    </PublicShell>
  );
}
