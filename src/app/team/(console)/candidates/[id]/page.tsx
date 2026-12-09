import { ChoiceButton } from "@/components/team/ChoiceButton";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { Back, Field, Flash, Head, Next, Sim, Status, Tabs, dDate, dDateTime, dINR, dLocalInput } from "@/components/team/ui";
import { T } from "@/lib/team/strings";
import { APPLICATION_NEXT, STATUS_LABEL } from "@/lib/team/transitions";
import * as A from "@/server/team/actions";
import { can, canSeeField, Forbidden, StepUpRequired } from "@/server/team/authz";
import { applicationTimeline, getApplication, listNotes } from "@/server/team/hiring/applications";
import { MODE_LABEL, INTERVIEW_MODES, RECOMMENDATIONS, RECOMMENDATION_LABEL, interviewsForApplication, scorecardTemplateFor } from "@/server/team/hiring/interviews";
import { employeeForApplication, joiningReadiness } from "@/server/team/hiring/joining";
import { kycForApplication } from "@/server/team/hiring/kyc";
import { offersForApplication, perkOptions, revealPay } from "@/server/team/hiring/offers";
import { EMPLOYMENT_LABEL, EMPLOYMENT_TYPES } from "@/server/team/hiring/requisitions";
import { notificationsFor } from "@/server/team/notifications";
import { hiringOwners, staffDirectory } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";

const EVENT_LABEL: Record<string, string> = { received: "Application received", assigned: "Owner changed", offer_drafted: "Offer drafted", offer_amended: "Offer amended (new version)", offer_resent: "Offer link sent again", signature_requested: "Signature requested", scorecard_submitted: "Scorecard submitted", joining_deferred: "Joining date moved" };
const evLabel = (e: { event: string; recordType: string; toStatus: string | null }) => EVENT_LABEL[e.event] ?? `${e.recordType[0].toUpperCase()}${e.recordType.slice(1)}: ${e.toStatus ? STATUS_LABEL[e.toStatus] ?? e.toStatus : e.event.replace(/_/g, " ")}`;
const hid = (n: string, v: string) => <input type="hidden" name={n} value={v} />;
const istDay = (d: Date | null | undefined) => (d ? new Date(+d + 5.5 * 3600_000).toISOString().slice(0, 10) : "");

export default async function Candidate({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; err?: string; tab?: string; pay?: string }> }) {
  const [{ id }, sp] = [await params, await searchParams];
  const ctx = await requireTeam("application", "view");
  const row = await getApplication(ctx, id).catch((e) => { if (e instanceof Forbidden) redirect("/team/denied/"); throw e; });
  if (!row) notFound();
  const { app, cand, vac, dep, req, facts } = row;
  const [notes, interviews, offers, kyc] = [await listNotes(ctx, app), await interviewsForApplication(ctx, app), await offersForApplication(ctx, app), await kycForApplication(ctx, app)];
  const tabs = [{ key: "overview", label: "Overview" }, ...(interviews ? [{ key: "interviews", label: `Interviews${interviews.length ? ` (${interviews.length})` : ""}` }] : []), ...(offers ? [{ key: "offer", label: "Offer" }] : []),
    ...(kyc ? [{ key: "documents", label: "Documents & joining" }] : []), { key: "timeline", label: "Timeline & messages" }];
  const tab = tabs.some((t) => t.key === sp.tab) ? sp.tab! : "overview";
  const base = `/team/candidates/${app.id}/`, back = `${base}?tab=${tab}`;
  const people = await staffDirectory();
  const owners = await hiringOwners();
  const joined = await employeeForApplication(app.id);
  const name = (uid: string | null | undefined) => people.find((p) => p.id === uid)?.name ?? "—";
  const may = (r: Parameters<typeof can>[1], a: Parameters<typeof can>[2]) => can(ctx, r, a, facts);
  const st = app.status;
  const latestOffer = offers?.[0] ?? null;
  const offerNext: Record<string, string[]> = {
    draft: ["Send the offer for approval", "HR Manager"], pending_approval: ["Approve the offer", "Super Admin"], approved: ["Send the offer to the candidate", "HR"], sent: ["The candidate accepts or declines from their link", "Candidate"],
    accepted: [kyc?.allRequiredVerified ? "Confirm joining and activate the employee" : "Candidate uploads joining documents; HR verifies them", kyc?.allRequiredVerified ? "HR Manager" : "Candidate, then HR"],
    declined: ["Draft a new offer or decline the candidate", "HR Manager"], expired: ["Draft a new offer or decline the candidate", "HR Manager"], revoked: ["Draft a new offer if needed", "HR Manager"],
  };
  const nx = (joined?.emp.status === "active" ? ["Nothing more to do here. This person has joined as an employee", "Nobody"] : null) ?? (st === "selected" && latestOffer ? offerNext[latestOffer.status] : null) ?? [APPLICATION_NEXT[st]?.next ?? "—", APPLICATION_NEXT[st]?.owner ?? "—"];

  return (
    <>
      <p className="tm-small"><Link href="/team/candidates/">← All candidates</Link></p>
      <Head title={cand.name} sub={<>{vac.title} · {dep.name} · {app.referenceId}</>}><Status value={st} />{app.duplicateOf ? <Link href={`/team/candidates/${app.duplicateOf}/`}><Status value="pending" label="Possible duplicate — compare" /></Link> : null}</Head>
      <Flash sp={sp} />
      <Next next={nx[0]} owner={nx[1]} />
      <Tabs base={base} tabs={tabs} current={tab} />

      {tab === "overview" ? (
        <div className="tm-two">
          <div>
            <section className="tm-card"><h2>Profile</h2>
              <dl className="tm-dl">
                {/* Contact details are for the people who write to the candidate (HR), not for interviewers or other viewers. */}
                {can(ctx, "application", "edit") ? <>
                <dt>Email</dt><dd>{cand.email ?? "—"} {cand.email ? <Status value={cand.emailVerifiedAt ? "verified" : "pending"} label={cand.emailVerifiedAt ? "Verified" : "Not verified"} /> : null}</dd>
                <dt>Mobile</dt><dd>{cand.mobile ?? "—"} {cand.mobile ? <Status value={cand.mobileVerifiedAt ? "verified" : "pending"} label={cand.mobileVerifiedAt ? "Verified" : "Not verified"} /> : null}</dd>
                </> : <><dt>Contact</dt><dd className="tm-muted">Kept with HR</dd></>}
                <dt>City</dt><dd>{cand.city ?? "—"}</dd>
                <dt>Current job</dt><dd>{app.currentJob ?? "—"}</dd>
                <dt>Notice period</dt><dd>{app.noticePeriodDays != null ? `${app.noticePeriodDays} days` : "—"}</dd>
                {canSeeField(ctx, "salary") ? <><dt>Expected pay (per year)</dt><dd>{dINR(app.expectedPayPaise)}</dd></> : null}
                <dt>Applied</dt><dd>{dDateTime(app.createdAt)} · {app.source === "added_by_hr" ? "Added by HR" : "Application link"}</dd>
                <dt>Owner</dt><dd>{name(app.assignedTo)}</dd>
              </dl>
              {app.coverNote ? <><h3 style={{ marginTop: 12 }}>Note from the candidate</h3><p style={{ whiteSpace: "pre-wrap" }}>{app.coverNote}</p></> : null}
              {app.cvFileId ? <form action={A.cvOpenAction}>{hid("id", app.id)}<Back value={back} /><button className="tm-btn alt auto" type="submit">Open CV</button> <span className="tm-small tm-muted">Opens with a link that expires in 5 minutes. Each opening is recorded.</span></form> : <p className="tm-muted">No CV uploaded.</p>}
              {st === "rejected" && may("application", "reject") ? <p className="tm-small" style={{ marginTop: 10 }}><b>Internal reason (never shown to the candidate):</b> {app.rejectReasonInternal}<br /><b>Message the candidate received:</b> {app.rejectMessageCandidate}</p> : null}
            </section>
            {notes ? (
              <section className="tm-card"><h2>Internal notes</h2><p className="tm-small tm-muted">Only the hiring team sees notes. Candidates never do.</p>
                {may("notes", "create") ? <form action={A.noteAddAction}>{hid("id", app.id)}<Back value={back} /><Field label="Add a note"><textarea name="body" required maxLength={4000} /></Field><button className="tm-btn alt" type="submit">Add note</button></form> : null}
                {notes.length ? <ul className="tm-time" style={{ marginTop: 10 }}>{notes.map((n) => <li key={n.n.id}><div style={{ whiteSpace: "pre-wrap" }}>{n.n.body}</div><div className="tm-small tm-muted">{n.author ?? "—"} · {dDateTime(n.n.createdAt)}</div></li>)}</ul> : <p className="tm-muted">No notes yet.</p>}
              </section>) : null}
          </div>
          <div>
            <section className="tm-card"><h2>Actions</h2>
              {ctx.preview ? <p className="tm-muted">Preview mode is read-only.</p> : null}
              {may("application", "edit") ? <div className="tm-row" style={{ marginBottom: 10 }}>
                {st === "received" ? <form action={A.appActionAction}>{hid("id", app.id)}<Back value={back} /><ChoiceButton className="tm-btn" name="event" value="start_screening">Start screening</ChoiceButton></form> : null}
                {["received", "screening"].includes(st) ? <form action={A.appActionAction}>{hid("id", app.id)}<Back value={back} /><ChoiceButton className="tm-btn" name="event" value="shortlist">Shortlist</ChoiceButton></form> : null}
                {st === "on_hold" ? <form action={A.appActionAction}>{hid("id", app.id)}<Back value={back} /><ChoiceButton className="tm-btn" name="event" value="resume">Resume</ChoiceButton></form> : null}
                {st === "info_requested" ? <form action={A.appActionAction}>{hid("id", app.id)}<Back value={back} /><ChoiceButton className="tm-btn alt" name="event" value="info_received">Mark information received</ChoiceButton></form> : null}
                {["shortlisted", "screening", "interviewing"].includes(st) && interviews && may("interview", "create") ? <Link className="tm-btn" href={`${base}?tab=interviews#schedule`}>Schedule interview</Link> : null}
                {st === "selected" && offers && !latestOffer ? <Link className="tm-btn" href={`${base}?tab=offer`}>Draft the offer</Link> : null}
              </div> : null}
              {may("application", "send") && ["received", "screening", "shortlisted"].includes(st) ? <details className="tm-more"><summary>Ask the candidate for information</summary><form action={A.appActionAction}>{hid("id", app.id)}{hid("event", "request_info")}<Back value={back} /><Field label="What do you need?" hint="The candidate sees this message and replies from their portal."><textarea name="message" required maxLength={1000} /></Field><button className="tm-btn" type="submit">Send request</button></form></details> : null}
              {may("application", "edit") && ["received", "screening", "shortlisted", "interviewing"].includes(st) ? <details className="tm-more"><summary>Put on hold</summary><form action={A.appActionAction}>{hid("id", app.id)}{hid("event", "hold")}<Back value={back} /><Field label={T.reasonLabel}><input type="text" name="reason" required /></Field><button className="tm-btn alt" type="submit">Put on hold</button></form></details> : null}
              {may("application", "reject") && !["rejected", "withdrawn"].includes(st) ? <details className="tm-more"><summary>Decline this candidate</summary><form action={A.appActionAction}>{hid("id", app.id)}{hid("event", "reject")}<Back value={back} />
                <Field label="Internal reason" hint="For the team only. Never shown to the candidate."><input type="text" name="reason" required /></Field>
                <Field label="Message to the candidate" hint="Leave empty to send the standard polite message."><textarea name="message" maxLength={1000} /></Field>
                <button className="tm-btn danger" type="submit">Decline and tell the candidate</button></form></details> : null}
              {may("application", "assign") ? <form action={A.appAssignAction} className="tm-row">{hid("id", app.id)}<Back value={back} /><select name="userId" defaultValue={app.assignedTo ?? ""} aria-label="Owner" style={{ flex: "1 1 160px" }}><option value="">No owner</option>{owners.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select><button className="tm-btn alt auto" type="submit">Set owner</button></form> : null}
            </section>
            <section className="tm-card"><h2>Opening</h2><p><Link href={`/team/openings/${req.id}/`}>{req.title}</Link> · {EMPLOYMENT_LABEL[req.employmentType]}</p><p className="tm-small tm-muted">{vac.filled} of {vac.openings} filled · reports to {name(req.reportingManagerId)}</p></section>
          </div>
        </div>) : null}

      {tab === "interviews" && interviews ? await interviewsTab() : null}
      {tab === "offer" && offers ? await offerTab() : null}
      {tab === "documents" && kyc ? await documentsTab() : null}
      {tab === "timeline" ? await timelineTab() : null}
    </>
  );

  async function interviewsTab() {
    const tpl = await scorecardTemplateFor(app.departmentId);
    const criteria = (tpl?.criteria ?? []) as Array<{ key: string; label: string; help?: string }>;
    const soon = new Date(Date.now() + 26 * 3600_000); soon.setMinutes(0, 0, 0);
    return (
      <>
        {!interviews!.length ? <p className="tm-card tm-muted">No interview yet.</p> : interviews!.map((i) => {
          const mine = i.scorecards.find((c) => c.interviewerUserId === ctx.userId && !c.hidden);
          const live = ["scheduled", "rescheduled"].includes(i.status);
          return (
            <section className="tm-card" key={i.id}>
              <div className="tm-head" style={{ marginBottom: 8 }}><h2>Round {i.round}: {i.title}</h2><Status value={i.status} /></div>
              <dl className="tm-dl"><dt>When</dt><dd>{dDateTime(i.startsAt)} to {dDateTime(i.endsAt).split(", ")[1]} (India time)</dd><dt>How</dt><dd>{MODE_LABEL[i.mode]}{i.meetingLink ? <> · <a href={i.meetingLink} rel="noreferrer noopener" target="_blank">Join link</a></> : null}{i.location ? ` · ${i.location}` : ""}</dd>
                <dt>Panel</dt><dd>{i.panel.map((p) => p.name).join(", ")}</dd>{i.rescheduleCount ? <><dt>Moved</dt><dd>{i.rescheduleCount} time(s). Last reason: {i.rescheduleReason}</dd></> : null}</dl>
              <h3 style={{ marginTop: 12 }}>Scorecards</h3>
              <ul className="tm-time">{i.scorecards.map((c) => <li key={c.id}><b>{name(c.interviewerUserId)}</b> <Status value={c.status === "submitted" ? "completed" : "pending"} label={c.status === "submitted" ? "Submitted" : "Pending"} />
                {c.hidden ? <div className="tm-small tm-muted">You can see only your own scorecard.</div> : c.status === "submitted" ? <div className="tm-small">Recommendation: <b>{RECOMMENDATION_LABEL[c.recommendation ?? ""] ?? "—"}</b> · {(c.ratings as Array<{ key: string; score: number }>).map((r) => `${criteria.find((x) => x.key === r.key)?.label ?? r.key} ${r.score}/5`).join(" · ")}{c.comments ? <div style={{ whiteSpace: "pre-wrap" }}>{c.comments}</div> : null}</div> : null}</li>)}</ul>
              {mine && mine.status !== "submitted" && i.status !== "cancelled" ? (
                <details className="tm-more" open><summary>Fill your scorecard</summary>
                  <form action={A.scorecardAction}>{hid("id", i.id)}<Back value={back} />
                    {criteria.map((c) => <div className="tm-grid" key={c.key}><Field label={`${c.label} (1 low to 5 high)`} hint={c.help}><select name={`score:${c.key}`} required defaultValue=""><option value="" disabled>Choose</option>{[1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}</select></Field><Field label="Why (optional)"><input type="text" name={`note:${c.key}`} maxLength={300} /></Field></div>)}
                    <Field label="Your recommendation"><select name="recommendation" required defaultValue=""><option value="" disabled>Choose</option>{RECOMMENDATIONS.map((r) => <option key={r} value={r}>{RECOMMENDATION_LABEL[r]}</option>)}</select></Field>
                    <Field label="Comments"><textarea name="comments" maxLength={4000} /></Field>
                    <button className="tm-btn" type="submit">Submit scorecard</button><p className="tm-small tm-muted">A submitted scorecard cannot be changed.</p>
                  </form></details>) : null}
              {live && may("interview", "edit") ? <>
                <div className="tm-row">
                  <form action={A.intOutcomeAction}>{hid("id", i.id)}<Back value={back} /><ChoiceButton className="tm-btn alt sm" name="event" value="complete">Mark completed</ChoiceButton></form>
                  <form action={A.intOutcomeAction}>{hid("id", i.id)}<Back value={back} /><ChoiceButton className="tm-btn alt sm" name="event" value="no_show">Candidate did not attend</ChoiceButton></form>
                </div>
                <details className="tm-more" style={{ marginTop: 10 }}><summary>Move to another time</summary><form action={A.intRescheduleAction}>{hid("id", i.id)}<Back value={back} />
                  <div className="tm-grid"><Field label="New date and time (India time)"><input type="datetime-local" name="startsAt" defaultValue={dLocalInput(i.startsAt)} required /></Field><Field label="Minutes"><input type="number" name="durationMinutes" defaultValue={Math.round((+i.endsAt - +i.startsAt) / 60000)} min={10} max={480} /></Field></div>
                  <Field label="Reason" hint="The candidate and panel are told the new time; reminders follow the new time."><input type="text" name="reason" required /></Field><button className="tm-btn" type="submit">Move interview</button></form></details>
                <details className="tm-more"><summary>Cancel this interview</summary><form action={A.intOutcomeAction}>{hid("id", i.id)}{hid("event", "cancel")}<Back value={back} /><Field label={T.reasonLabel}><input type="text" name="reason" required /></Field><button className="tm-btn danger" type="submit">Cancel interview</button></form></details>
              </> : null}
            </section>);
        })}
        {may("interview", "create") && ["shortlisted", "screening", "interviewing"].includes(st) ? (
          <section className="tm-card" id="schedule"><h2>Schedule an interview</h2>
            <form action={A.intScheduleAction}>{hid("id", app.id)}<Back value={back} />
              <div className="tm-grid">
                <Field label="Title"><input type="text" name="title" defaultValue={`Round ${interviews!.length + 1}`} maxLength={80} /></Field>
                <Field label="Date and time (India time)"><input type="datetime-local" name="startsAt" defaultValue={dLocalInput(soon)} required /></Field>
                <Field label="Minutes"><input type="number" name="durationMinutes" defaultValue={45} min={10} max={480} /></Field>
                <Field label="How"><select name="mode">{INTERVIEW_MODES.map((m) => <option key={m} value={m}>{MODE_LABEL[m]}</option>)}</select></Field>
                <Field label="Meeting link"><input type="text" name="meetingLink" placeholder="https://…" /></Field>
                <Field label="Place (if in person)"><input type="text" name="location" /></Field>
              </div>
              <fieldset style={{ border: 0, padding: 0, margin: "0 0 12px" }}><legend style={{ fontWeight: 600, fontSize: 13 }}>Interview panel (at least one)</legend>
                <div className="tm-grid">{people.map((p) => <label className="tm-check" key={p.id}><input type="checkbox" name="panel" value={p.id} />{p.name}</label>)}</div></fieldset>
              <button className="tm-btn" type="submit">Schedule and tell everyone</button>
            </form></section>) : null}
        {may("decision", "create") && st === "interviewing" ? (
          <section className="tm-card"><h2>Final HR decision</h2><p className="tm-small tm-muted">A named person decides. Needs at least one completed interview. To decline, use “Decline this candidate” on the Overview tab.</p>
            <form action={A.decisionAction}>{hid("id", app.id)}<Back value={back} /><Field label="Summary of the decision"><textarea name="summary" required minLength={10} maxLength={2000} /></Field>
              <div className="tm-row"><ChoiceButton className="tm-btn" name="decision" value="recommend">Select this candidate</ChoiceButton><ChoiceButton className="tm-btn alt" name="decision" value="hold">Put on hold</ChoiceButton></div></form></section>) : null}
      </>);
  }

  async function offerTab() {
    const perks = await perkOptions();
    const o = latestOffer;
    let pay: Awaited<ReturnType<typeof revealPay>> | null = null, payNote: React.ReactNode = null;
    if (o && sp.pay === "1") {
      try { pay = await revealPay(ctx, o.id); }
      catch (e) {
        if (e instanceof StepUpRequired) redirect(`/team/confirm/?next=${encodeURIComponent(`${base}?tab=offer&pay=1`)}`);
        if (e instanceof Forbidden) payNote = <p className="tm-flash err">{e.message}</p>; else throw e;
      }
    }
    const canDraft = canSeeField(ctx, "salary") && (may("offer", "create") || may("offer", "edit")) && st === "selected" && (!o || o.status !== "accepted");
    const amend = !!o && ["pending_approval", "approved", "sent"].includes(o.status);
    return (
      <>
        {!o ? <p className="tm-card tm-muted">{st === "selected" ? "No offer yet. Draft one below." : "An offer can be drafted after the final HR decision selects this candidate."}</p> : (
          <section className="tm-card">
            <div className="tm-head" style={{ marginBottom: 8 }}><h2>Offer version {o.version}: {o.jobTitle}</h2><Status value={o.status} /></div>
            <dl className="tm-dl"><dt>Type</dt><dd>{EMPLOYMENT_LABEL[o.templateType]}</dd><dt>Start date</dt><dd>{dDate(o.startDate)}</dd><dt>Probation</dt><dd>{o.probationMonths != null ? `${o.probationMonths} months` : "—"}</dd><dt>Notice period</dt><dd>{o.noticePeriodDays != null ? `${o.noticePeriodDays} days` : "—"}</dd>
              <dt>Perks</dt><dd>{(o.perks as string[]).map((k) => perks.find((p) => p.key === k)?.name ?? k).join(", ") || "None"}</dd>
              {o.outOfBand ? <><dt>Outside pay band</dt><dd><Status value="pending" label="Yes" /> Reason: {o.outOfBandReason ?? "—"}</dd></> : null}
              {o.expiresAt ? <><dt>Valid until</dt><dd>{dDate(o.expiresAt)}</dd></> : null}
              <dt>Pay</dt><dd>{pay ? <><b>{dINR(pay.annualCtcPaise)} per year</b><br />{pay.pay.map((p) => `${p.label}: ${dINR(p.monthlyPaise)} per month`).join(" · ")}<div className="tm-small tm-muted">This view was recorded.</div></> : canSeeField(ctx, "salary") ? <Link href={`${base}?tab=offer&pay=1`}>Show pay (asks you to confirm it is you; the view is recorded)</Link> : <span className="tm-muted">Hidden. You do not have the salary permission.</span>}</dd>
              {o.signature ? <><dt>Signature</dt><dd><Status value={o.signature.status} /> {o.signature.simulated ? <Sim /> : null} {o.signature.signedAt ? dDateTime(o.signature.signedAt) : ""}</dd></> : null}
            </dl>{payNote}
            {o.status === "sent" && !o.signature ? <p className="tm-small tm-muted">The candidate has a secure link. It works only for this version.</p> : null}
            <div className="tm-row" style={{ marginTop: 10 }}>
              {o.status === "draft" && may("offer", "edit") ? <form action={A.offerSubmitAction}>{hid("id", o.id)}<Back value={back} /><button className="tm-btn" type="submit">Send for approval</button></form> : null}
              {o.status === "pending_approval" ? <Link className="tm-btn alt" href="/team/approvals/">Waiting for approval — open approvals</Link> : null}
              {o.status === "approved" && may("offer", "send") ? <form action={A.offerSendAction}>{hid("id", o.id)}<Back value={back} /><button className="tm-btn" type="submit">Send offer to the candidate</button></form> : null}
              {o.status === "sent" && may("offer", "send") ? <form action={A.offerSendAction}>{hid("id", o.id)}<Back value={back} /><button className="tm-btn alt" type="submit">Send the link again</button></form> : null}
            </div>
            {["draft", "pending_approval", "approved", "sent"].includes(o.status) && may("offer", "revoke") ? <details className="tm-more" style={{ marginTop: 10 }}><summary>Withdraw this offer</summary><form action={A.offerRevokeAction}>{hid("id", o.id)}<Back value={back} /><Field label={T.reasonLabel}><input type="text" name="reason" required /></Field><button className="tm-btn danger" type="submit">Withdraw offer</button></form></details> : null}
          </section>)}
        {canDraft ? (
          <details className="tm-more" open={!o || o.status === "draft"}><summary>{!o ? "Draft the offer" : o.status === "draft" ? "Edit the draft" : amend ? "Change the terms (creates a new version)" : "Draft a new offer"}</summary>
            {amend ? <p className="tm-flash err" role="note">Changing an offer that is submitted, approved or sent cancels that version, its approval and its link. The new version needs approval again.</p> : null}
            <form action={A.offerSaveAction}>{hid("id", app.id)}<Back value={back} />
              <div className="tm-grid">
                <Field label="Job title"><input type="text" name="jobTitle" defaultValue={o?.jobTitle ?? vac.title} required /></Field>
                <Field label="Letter type"><select name="templateType" defaultValue={o?.templateType ?? req.employmentType}>{EMPLOYMENT_TYPES.map((t) => <option key={t} value={t}>{EMPLOYMENT_LABEL[t]}</option>)}</select></Field>
                <Field label="Start date"><input type="date" name="startDate" defaultValue={istDay(o?.startDate)} /></Field>
                <Field label="Probation (months)"><input type="number" name="probationMonths" min={0} max={24} defaultValue={o?.probationMonths ?? 3} /></Field>
                <Field label="Notice period (days)"><input type="number" name="noticePeriodDays" min={0} max={365} defaultValue={o?.noticePeriodDays ?? 30} /></Field>
              </div>
              <h3>Pay, in rupees per month</h3><p className="tm-small tm-muted">Enter the amounts again each time you save: saved pay is never pre-filled on screen. Pay band for this role: {dINR(req.bandMinPaise)} to {dINR(req.bandMaxPaise)} per year.</p>
              {["Basic", "House rent allowance", "Special allowance", ""].map((l, i) => <div className="tm-grid" key={i}><Field label={`Pay line ${i + 1}`}><input type="text" name="payLabel" defaultValue={l} maxLength={60} /></Field><Field label="Rupees per month"><input type="text" name="payMonthly" inputMode="numeric" /></Field></div>)}
              <fieldset style={{ border: 0, padding: 0, margin: "0 0 12px" }}><legend style={{ fontWeight: 600, fontSize: 13 }}>Perks (approved list only)</legend>{perks.map((p) => <label className="tm-check" key={p.key}><input type="checkbox" name="perks" value={p.key} defaultChecked={(o?.perks as string[] | undefined)?.includes(p.key)} /><span><b>{p.name}</b> <span className="tm-muted">{p.description}</span></span></label>)}</fieldset>
              <Field label="Reason, if the pay is outside the band" hint="Needed only when the yearly total is below or above the pay band. The founder sees it when approving."><input type="text" name="outOfBandReason" defaultValue={o?.outOfBandReason ?? ""} maxLength={500} /></Field>
              <div className="tm-row"><ChoiceButton className="tm-btn" name="then" value="submit">Save and send for approval</ChoiceButton><ChoiceButton className="tm-btn alt" name="then" value="draft">Save draft</ChoiceButton></div>
            </form></details>) : st === "selected" && !canSeeField(ctx, "salary") ? <p className="tm-card tm-muted">Drafting an offer needs the salary permission. Ask the Super Admin.</p> : null}
        {offers!.length > 1 ? <section className="tm-card"><h2>Earlier versions</h2><ul className="tm-time">{offers!.slice(1).map((x) => <li key={x.id}>Version {x.version} <Status value={x.status} /><div className="tm-small tm-muted">{dDateTime(x.createdAt)}</div></li>)}</ul></section> : null}
      </>);
  }

  async function documentsTab() {
    const ready = await joiningReadiness(app.id);
    const emp = await employeeForApplication(app.id);
    return (
      <div className="tm-two">
        <div>
          <section className="tm-card"><h2>Joining documents</h2>
            {!kyc!.started ? <p className="tm-muted">Documents are requested automatically after the offer is signed. No identity document is collected before that.</p> : (
              <table className="tm-table"><thead><tr><th>Document</th><th>Status</th><th>Check</th></tr></thead><tbody>
                {kyc!.items.map(({ s, r, history }) => (
                  <tr key={s.id}>
                    <td data-l="Document"><b>{r.name}</b>{r.required ? "" : " (optional)"}<div className="tm-small tm-muted">Attempt {s.attempt}{s.maskedNumber ? ` · number ${s.maskedNumber}` : ""}{s.submittedAt ? ` · uploaded ${dDateTime(s.submittedAt)}` : ""}</div>
                      {s.reviewReason ? <div className="tm-small">Note to candidate: {s.reviewReason}</div> : null}{history.length ? <div className="tm-small tm-muted">{history.length} earlier attempt(s) kept</div> : null}</td>
                    <td data-l="Status"><Status value={s.status} /></td>
                    <td data-l="Check">
                      {s.fileId && kyc!.canOpenFiles ? <form action={A.kycOpenAction}>{hid("id", s.id)}<Back value={back} /><button className="tm-btn alt sm" type="submit">Open file</button></form> : s.fileId ? <span className="tm-small tm-muted">You cannot open KYC files.</span> : null}
                      {s.status === "submitted" && kyc!.canOpenFiles && may("kyc", "approve") ? <>
                        <form action={A.kycReviewAction} style={{ marginTop: 6 }}>{hid("id", s.id)}<Back value={back} /><ChoiceButton className="tm-btn sm" name="event" value="verify">Verify</ChoiceButton></form>
                        <details className="tm-more" style={{ marginTop: 6 }}><summary>Ask for a correction / reject</summary><form action={A.kycReviewAction}>{hid("id", s.id)}<Back value={back} /><Field label="Reason the candidate will read"><input type="text" name="reason" required /></Field>
                          <div className="tm-row"><ChoiceButton className="tm-btn alt sm" name="event" value="needs_correction">Ask to upload again</ChoiceButton><ChoiceButton className="tm-btn danger sm" name="event" value="reject">Reject</ChoiceButton></div></form></details></> : null}
                      {s.status === "rejected" && kyc!.canOpenFiles && may("kyc", "approve") ? <form action={A.kycReviewAction}>{hid("id", s.id)}{hid("reason", "Reopened for a new upload")}<Back value={back} /><ChoiceButton className="tm-btn alt sm" name="event" value="reopen">Allow a new upload</ChoiceButton></form> : null}
                    </td>
                  </tr>))}
              </tbody></table>)}
            <p className="tm-small tm-muted" style={{ marginTop: 8 }}>Opening a file needs the KYC permission and the second sign-in step. Every opening is recorded.</p>
          </section>
        </div>
        <div>
          <section className="tm-card"><h2>Joining</h2>
            {emp?.emp.status === "active" ? <><p><Status value="active" /> <b>{emp.emp.employeeCode}</b> joined on {dDate(emp.emp.joinedAt)}</p><dl className="tm-dl"><dt>Manager</dt><dd>{emp.managerName ?? "—"}</dd><dt>Activated by</dt><dd>{emp.activatedByName ?? "—"}</dd><dt>First-week checklist</dt><dd>{emp.checklist ? `${(emp.checklist.items as unknown[]).length} items created` : "Being created"}</dd></dl></> : <>
              {emp ? <p><Status value={emp.emp.status} />{emp.emp.deferredTo ? ` New date: ${dDate(emp.emp.deferredTo)}` : ""}{emp.emp.statusReason ? ` · ${emp.emp.statusReason}` : ""}</p> : null}
              <ul className="tm-time">{ready.checks.map((c) => <li key={c.key}><Status value={c.ok ? "ok" : "pending"} label={c.ok ? "Done" : "Waiting"} /> {c.label}{!c.ok ? <div className="tm-small tm-muted">{c.fix}</div> : null}</li>)}</ul>
              {ready.simulated ? <p className="tm-small"><Sim /> The signature on this offer was simulated.</p> : null}
              {may("employee", "create") && emp?.emp.status !== "no_show" ? <form action={A.joinActivateAction} style={{ marginTop: 10 }}>{hid("id", app.id)}<Back value={back} />
                <Field label="Start date"><input type="date" name="startDate" defaultValue={istDay(emp?.emp.deferredTo ?? ready.offer?.startDate)} /></Field>
                <Field label="Manager"><select name="managerUserId" defaultValue={req.reportingManagerId ?? ""}><option value="">Use the opening’s manager</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
                <label className="tm-check"><input type="checkbox" name="confirm" required />I confirm this person has joined. This creates their employee record and sign-in.</label>
                <button className="tm-btn" type="submit" disabled={!ready.ready}>Confirm joining and activate</button>
                <p className="tm-small tm-muted">{ready.ready ? "Safe to press once: pressing it again never creates a second employee." : "The button unlocks when every item above is done."}</p></form> : null}
              {may("employee", "edit") && ready.offer && emp?.emp.status !== "no_show" ? <details className="tm-more" style={{ marginTop: 10 }}><summary>Joining date moved, or the person did not join</summary><form action={A.joinExceptionAction}>{hid("id", app.id)}<Back value={back} />
                <Field label="New joining date (if moved)"><input type="date" name="newDate" /></Field><Field label={T.reasonLabel}><input type="text" name="reason" required /></Field>
                <div className="tm-row"><ChoiceButton className="tm-btn alt" name="event" value="defer">Move joining date</ChoiceButton><ChoiceButton className="tm-btn danger" name="event" value="no_show">Did not join</ChoiceButton></div></form></details> : null}
            </>}
          </section>
        </div>
      </div>);
  }

  async function timelineTab() {
    const events = await applicationTimeline(app.id);
    const msgs = may("application", "send") || may("application", "edit") ? await notificationsFor("application", app.id) : [];
    return (
      <div className="tm-two">
        <section className="tm-card"><h2>Timeline</h2>
          <ul className="tm-time">{events.map((e) => <li key={e.id}><b>{evLabel(e)}</b> {e.simulated ? <Sim /> : null}{e.note && (e.candidateVisible || may("notes", "view")) ? <div style={{ whiteSpace: "pre-wrap" }}>{e.note}</div> : null}
            <div className="tm-small tm-muted">{dDateTime(e.createdAt)} · {e.actorKind === "staff" ? name(e.actorUserId) : e.actorKind === "candidate" ? "Candidate" : e.actorKind === "provider" ? "E-sign provider" : "System"}{e.candidateVisible ? " · candidate can see this" : ""}</div></li>)}</ul>
        </section>
        <section className="tm-card"><h2>Messages to the candidate</h2>
          {msgs.length ? <ul className="tm-time">{msgs.map((m) => <li key={m.id}><b>{m.subject ?? m.templateKey.replace(/_/g, " ")}</b> <Status value={m.status} /> {m.mode === "mock" ? <Sim /> : null}
            <div className="tm-small tm-muted">{m.channel === "whatsapp" ? "WhatsApp" : m.channel === "email" ? "Email" : "In the portal"} to {m.recipientMasked} · {dDateTime(m.createdAt)}{m.lastError ? ` · ${m.lastError}` : ""}</div></li>)}</ul> : <p className="tm-muted">{T.empty.notifications}</p>}
        </section>
      </div>);
  }
}
