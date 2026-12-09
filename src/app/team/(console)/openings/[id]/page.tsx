import { ChoiceButton } from "@/components/team/ChoiceButton";
import Link from "next/link";
import { notFound } from "next/navigation";
import { RequisitionForm } from "@/components/team/RequisitionForm";
import { Back, Field, Flash, Head, Next, Status, dDate, dDateTime, dINR } from "@/components/team/ui";
import { T } from "@/lib/team/strings";
import { reqCloseAction, reqPublishAction, reqSubmitAction, vacChangeAction } from "@/server/team/actions";
import { approvalHistory } from "@/server/team/approvals";
import { can, Forbidden } from "@/server/team/authz";
import { appUrl } from "@/server/team/hiring/core";
import { EMPLOYMENT_LABEL, getOpening } from "@/server/team/hiring/requisitions";
import { listDepartments, staffDirectory } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";
import { redirect } from "next/navigation";

const NEXT: Record<string, [string, string]> = {
  draft: ["Send it for headcount approval", "The person who raised it"], submitted: ["Approve, ask for changes, or reject the headcount", "Super Admin"],
  changes_requested: ["Edit the request and send it again", "The person who raised it"], approved: ["Publish the vacancy and share the application link", "HR"],
  rejected: ["Nothing more. Raise a new request if the need returns", "—"], closed: ["Nothing more", "—"],
};

export default async function Opening({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; err?: string }> }) {
  const [{ id }, sp] = [await params, await searchParams];
  const ctx = await requireTeam("requisition", "view");
  const row = await getOpening(ctx, id).catch((e) => { if (e instanceof Forbidden) redirect("/team/denied/"); throw e; });
  if (!row) notFound();
  const { r, v, d } = row;
  const facts = { departmentId: r.departmentId, assignedUserIds: [r.requestedBy] };
  const back = `/team/openings/${r.id}/`;
  const history = await approvalHistory("requisition", r.id);
  const people = await staffDirectory();
  const name = (uid: string | null) => people.find((p) => p.id === uid)?.name ?? "—";
  const canEdit = can(ctx, "requisition", "edit", facts);
  const editable = canEdit && ["draft", "changes_requested", "submitted"].includes(r.status);
  const link = v ? `${appUrl()}/apply/${v.publicToken}/` : null;
  const next = v ? (v.status === "open" ? ["Candidates apply through the link; HR reviews them", "HR"] : v.status === "paused" ? ["Resume or close the vacancy", "HR"] : ["Nothing more", "—"]) : NEXT[r.status] ?? ["—", "—"];
  return (
    <>
      <p className="tm-small"><Link href="/team/openings/">← All openings</Link></p>
      <Head title={r.title} sub={`${r.number} · ${d.name} · ${EMPLOYMENT_LABEL[r.employmentType]}`}><Status value={r.status} />{v ? <Status value={v.status} label={`Vacancy: ${v.status}`} /> : null}</Head>
      <Flash sp={sp} />
      <Next next={next[0]} owner={next[1]} />
      <div className="tm-two">
        <div>
          <section className="tm-card"><h2>Request</h2>
            <dl className="tm-dl">
              <dt>Positions</dt><dd>{r.headcount}{v ? ` (${v.filled} filled)` : ""}</dd>
              <dt>Location</dt><dd>{r.location || "—"}</dd>
              <dt>Reports to</dt><dd>{name(r.reportingManagerId)}</dd>
              <dt>Raised by</dt><dd>{name(r.requestedBy)} on {dDate(r.createdAt)}</dd>
              <dt>Urgency</dt><dd>{r.urgency}</dd><dt>Target date</dt><dd>{dDate(r.targetDate)}</dd>
              {canEdit || can(ctx, "requisition", "approve", facts) ? <><dt>Pay band (per year)</dt><dd>{r.bandMinPaise != null || r.bandMaxPaise != null ? `${dINR(r.bandMinPaise)} to ${dINR(r.bandMaxPaise)}` : "Not set"}</dd></> : null}
            </dl>
            {r.jobDescription ? <><h3 style={{ marginTop: 12 }}>Job description</h3><p style={{ whiteSpace: "pre-wrap" }}>{r.jobDescription}</p></> : null}
          </section>
          {editable ? <details className="tm-more"><summary>Edit this request</summary>{r.status === "submitted" ? <p className="tm-small tm-muted">Editing a request that is waiting for approval sends the new version for approval again.</p> : null}
            <RequisitionForm r={r} departments={(await listDepartments()).filter((x) => x.active)} managers={people} showBand /></details> : null}
        </div>
        <div>
          <section className="tm-card"><h2>Actions</h2>
            {canEdit && ["draft", "changes_requested"].includes(r.status) ? <form action={reqSubmitAction}><Back value={back} /><input type="hidden" name="id" value={r.id} /><button className="tm-btn" type="submit">Send for approval</button></form> : null}
            {r.status === "submitted" ? <p>Waiting for the Super Admin. <Link href="/team/approvals/">Open approvals</Link></p> : null}
            {r.status === "approved" && !v && can(ctx, "requisition", "share", facts) ? <form action={reqPublishAction}><Back value={back} /><input type="hidden" name="id" value={r.id} /><button className="tm-btn" type="submit">Publish vacancy</button><p className="tm-small tm-muted">Creates the application link. The link is unlisted: only people you share it with can apply.</p></form> : null}
            {v && link ? <>
              <Field label="Application link (share this)" hint={v.status === "open" ? "Open: candidates can apply." : "Not accepting applications right now."}><input type="text" readOnly value={link} /></Field>
              <p><Link href={`/team/candidates/?vacancyId=${v.id}`}>See candidates for this opening</Link></p>
              {can(ctx, "requisition", "share", facts) ? <div className="tm-row">
                {v.status === "open" ? <form action={vacChangeAction}><Back value={back} /><input type="hidden" name="id" value={v.id} /><ChoiceButton className="tm-btn alt sm" name="event" value="pause">Pause applications</ChoiceButton></form> : null}
                {v.status === "paused" ? <form action={vacChangeAction}><Back value={back} /><input type="hidden" name="id" value={v.id} /><ChoiceButton className="tm-btn alt sm" name="event" value="resume">Resume applications</ChoiceButton></form> : null}
                {["open", "paused"].includes(v.status) ? <form action={vacChangeAction}><Back value={back} /><input type="hidden" name="id" value={v.id} /><ChoiceButton className="tm-btn danger sm" name="event" value="close">Close vacancy</ChoiceButton></form> : null}
              </div> : null}
            </> : null}
            {canEdit && !v && !["closed", "rejected"].includes(r.status) ? <details className="tm-more" style={{ marginTop: 10 }}><summary>Close this request</summary><form action={reqCloseAction}><Back value={back} /><input type="hidden" name="id" value={r.id} /><Field label={T.reasonLabel}><input type="text" name="reason" required /></Field><button className="tm-btn danger" type="submit">Close request</button></form></details> : null}
          </section>
          <section className="tm-card"><h2>Approval history</h2>
            {history.length ? <ul className="tm-time">{history.flatMap((h) => h.events.map((e) => <li key={e.id}><b>{e.action.replace(/_/g, " ")}</b> by {name(e.actorUserId)}<div className="tm-small tm-muted">{dDateTime(e.createdAt)} · version {h.recordVersion}{e.note ? ` · ${e.note}` : ""}</div></li>))}</ul> : <p className="tm-muted">Not sent for approval yet.</p>}
          </section>
        </div>
      </div>
    </>
  );
}
