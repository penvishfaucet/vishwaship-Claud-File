import { notFound, redirect } from "next/navigation";
import { PublicShell } from "@/components/team/PublicShell";
import { Field, Flash, Sim, Status, dDate, dDateTime } from "@/components/team/ui";
import { readSession } from "@/server/auth/session";
import * as C from "@/server/team/candidate-actions";
import { applicationTimeline, candidateApplications } from "@/server/team/hiring/applications";
import { MODE_LABEL, candidateInterviews } from "@/server/team/hiring/interviews";
import { joiningReadiness, REQUIRED_POLICIES } from "@/server/team/hiring/joining";
import { kycState } from "@/server/team/hiring/kyc";
import { resolveTemplate } from "@/server/team/notifications";
import { portalSwitchOn } from "@/server/team/session";
import { deliveryMode } from "@/server/team/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Your application — Vishwaship", robots: { index: false, follow: false } };

/** What a candidate is told about each stage. Internal stages such as "on hold" are not revealed. */
const STAGE: Record<string, { label: string; tone: string; next: string }> = {
  received: { label: "Received", tone: "submitted", next: "Our HR team is reviewing your application. You do not need to do anything now." },
  screening: { label: "Under review", tone: "submitted", next: "Our HR team is reviewing your application. You do not need to do anything now." },
  on_hold: { label: "Under review", tone: "submitted", next: "Our HR team is reviewing your application. You do not need to do anything now." },
  shortlisted: { label: "Shortlisted", tone: "ok", next: "We will contact you to schedule an interview." },
  info_requested: { label: "We need something from you", tone: "needs_correction", next: "Please reply to the request below." },
  interviewing: { label: "Interview stage", tone: "ok", next: "Please attend the interview shown below. We will tell you the result." },
  selected: { label: "Selected", tone: "ok", next: "Follow the steps below: offer, signature, documents, joining." },
  rejected: { label: "Not moving forward", tone: "closed", next: "Thank you for your time and interest." },
  withdrawn: { label: "Withdrawn", tone: "closed", next: "You withdrew this application." },
};
const EVENT: Record<string, string> = { received: "Application received", shortlist: "Shortlisted", request_info: "We asked you for information", info_received: "You replied", reject: "Decision shared", withdraw: "You withdrew", select: "You were selected",
  send: "Offer sent", accept: "You accepted the offer", decline: "You declined the offer", expire: "The offer expired", signature_requested: "Signature requested", signed: "Offer signed", submit: "Document uploaded", verify: "Document verified",
  needs_correction: "Document needs correction", reopen: "Document can be uploaded again", activate: "Joining confirmed", defer: "Joining date moved", joining_deferred: "Joining date moved", cancel: "Interview cancelled", no_show: "Marked as not joined" };

export default async function CandidateHome({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  if (!(await portalSwitchOn())) notFound();
  const s = await readSession("candidate");
  if (!s) redirect("/candidate/login/");
  const apps = await candidateApplications(s.userId);
  const mock = (await deliveryMode()) === "mock";
  return (
    <PublicShell mock={mock} right={<form action={C.candidateLogoutAction}><button type="submit">Sign out</button></form>}>
      <h1>Hello {s.name.split(" ")[0]}</h1><p className="tm-muted">Your applications and what happens next.</p>
      <Flash sp={sp} />
      {!apps.length ? <div className="tm-card tm-empty"><p>You have no applications yet. Use the application link you were given to apply.</p></div> : null}
      {await Promise.all(apps.map(async (a) => {
        const stage = STAGE[a.status] ?? STAGE.received;
        const events = await applicationTimeline(a.id, true);
        const interviews = (await candidateInterviews(a.id)).filter((i) => ["scheduled", "rescheduled"].includes(i.status));
        const ask = a.status === "info_requested" ? events.find((e) => e.event === "request_info")?.note : null;
        const kyc = a.status === "selected" ? await kycState(a.id) : null;
        const ready = kyc?.started ? await joiningReadiness(a.id) : null;
        const policiesDone = ready?.checks.find((c) => c.key === "policies")?.ok;
        const policies = ready && !policiesDone ? await Promise.all(REQUIRED_POLICIES.map(async (k) => ({ key: k, t: await resolveTemplate(k, "document") }))) : [];
        const joined = ready?.employee?.status === "active";
        return (
          <section className="tm-card" key={a.id} aria-labelledby={`a-${a.id}`}>
            <div className="tm-head" style={{ marginBottom: 6 }}><div><h2 id={`a-${a.id}`} style={{ margin: 0 }}>{a.roleTitle}</h2><span className="tm-small tm-muted">{a.department} · Reference {a.referenceId} · Applied {dDate(a.appliedAt)}</span></div><Status value={stage.tone} label={joined ? "Joined" : stage.label} /></div>
            <div className="tm-next"><b>What happens next:</b> {joined ? `Welcome to the team. Your employee code is ${ready!.employee!.employeeCode}.` : ready && !joined ? (kyc!.allRequiredVerified ? (policiesDone ? "HR will confirm your joining date." : "Please read and accept the policies below.") : "Please upload your joining documents below.") : stage.next}</div>
            {a.messageFromHr ? <p style={{ whiteSpace: "pre-wrap" }}>{a.messageFromHr}</p> : null}

            {ask ? <form action={C.replyAction}><input type="hidden" name="id" value={a.id} /><p><b>HR asked:</b> {ask}</p><Field label="Your reply"><textarea name="reply" required maxLength={2000} /></Field><button className="tm-btn" type="submit">Send reply</button></form> : null}

            {interviews.length ? <><h3>Your interview</h3><ul className="tm-time">{interviews.map((i) => <li key={i.id}><b>{dDateTime(i.startsAt)}</b> (India time) · {MODE_LABEL[i.mode] ?? i.mode}{i.status === "rescheduled" ? " · new time" : ""}
              <div className="tm-small">{i.meetingLink ? <a href={i.meetingLink} target="_blank" rel="noreferrer noopener">Open the meeting link</a> : i.location ?? "We will share the details before the interview."}</div></li>)}</ul></> : null}

            {kyc?.started && !joined ? <><h3>Joining documents</h3><p className="tm-small tm-muted">Stored privately and seen only by authorised HR staff. PDF, JPG or PNG up to 5 MB each.</p>
              {kyc.items.map(({ s: sub, r }) => (
                <div key={sub.id} style={{ borderTop: "1px solid var(--tm-line)", padding: "10px 0" }}>
                  <div className="tm-row"><b>{r.name}</b>{r.required ? null : <span className="tm-small tm-muted">(optional)</span>}<Status value={sub.status} label={sub.status === "requested" ? "Please upload" : sub.status === "submitted" ? "Uploaded — being checked" : undefined} /></div>
                  {r.help ? <div className="tm-small tm-muted">{r.help}</div> : null}
                  {sub.reviewReason && ["needs_correction", "rejected"].includes(sub.status) ? <p className="tm-flash err" style={{ marginTop: 6 }}>{sub.reviewReason}</p> : null}
                  {["requested", "needs_correction", "submitted"].includes(sub.status) ? (
                    <form action={C.kycUploadAction} className="tm-row" style={{ marginTop: 6 }}><input type="hidden" name="id" value={a.id} /><input type="hidden" name="requirementId" value={r.id} />
                      <input type="file" name="file" required aria-label={`File for ${r.name}`} accept=".pdf,.jpg,.jpeg,.png" style={{ flex: "2 1 200px" }} />
                      {r.maskNumber ? <input type="text" name="last4" inputMode="numeric" maxLength={4} pattern="[0-9]{4}" placeholder="Last 4 digits" aria-label={`Last 4 digits of ${r.name} number`} style={{ flex: "1 1 110px" }} /> : null}
                      <button className="tm-btn alt auto" type="submit">{sub.status === "submitted" ? "Replace file" : sub.status === "needs_correction" ? "Upload again" : "Upload"}</button></form>) : null}
                </div>))}</> : null}

            {policies.length ? <><h3>Company policies</h3>{policies.map((p) => <details className="tm-more" key={p.key}><summary>{p.key === "policy_code_of_conduct" ? "Code of conduct" : "Confidentiality"}</summary><p className="tm-small" style={{ whiteSpace: "pre-wrap" }}>{p.t?.body ?? ""}</p></details>)}
              <form action={C.policyAcceptAction}><input type="hidden" name="id" value={a.id} /><label className="tm-check"><input type="checkbox" name="agree" required />I have read and accept these policies.</label><button className="tm-btn" type="submit">Accept policies</button></form></> : null}
            {ready?.simulated ? <p className="tm-small"><Sim /> The signature on your offer was simulated in practice mode.</p> : null}

            <details className="tm-more" style={{ marginTop: 10 }}><summary>History</summary><ul className="tm-time">{events.map((e) => <li key={e.id}>{EVENT[e.event] ?? e.event.replace(/_/g, " ")} {e.simulated ? <Sim /> : null}<div className="tm-small tm-muted">{dDateTime(e.createdAt)}</div></li>)}</ul></details>
            {a.canWithdraw && !joined ? <details className="tm-more"><summary>Withdraw this application</summary><form action={C.withdrawAction}><input type="hidden" name="id" value={a.id} /><label className="tm-check"><input type="checkbox" name="confirm" required />I want to withdraw. This cannot be undone.</label><button className="tm-btn danger" type="submit">Withdraw application</button></form></details> : null}
          </section>);
      }))}
      <p className="tm-small tm-muted">Offers are opened from the secure link we send you. Questions? Reply to our email.</p>
    </PublicShell>
  );
}
