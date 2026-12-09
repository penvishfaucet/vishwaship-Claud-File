import Link from "next/link";
import { notFound } from "next/navigation";
import { roleLabel } from "@/lib/team/permissions";
import { Back, Field, Flash, Head, Next, Status, dDateTime } from "@/components/team/ui";
import { Forbidden } from "@/server/team/authz";
import { requireTeam } from "@/server/team/session";
import { staffingAcceptAction, staffingCloseAction } from "@/server/team/work-actions";
import { WorkError } from "@/server/team/work/core";
import { getStaffingRequest, STAFFING_STATUS } from "@/server/team/work/staffing";

const TONE: Record<string, string> = { submitted: "pending", hr_accepted: "on_hold", completed: "approved", rejected: "rejected", cancelled: "cancelled" };

export default async function StaffingRequest({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ ok?: string; err?: string }> }) {
  const [{ id }, sp] = [await params, await searchParams];
  const ctx = await requireTeam();
  const d = await getStaffingRequest(ctx, id).catch((e) => { if (e instanceof WorkError || e instanceof Forbidden) return null; throw e; });
  if (!d) notFound();
  const r = d.request, back = `/team/staffing/${r.id}/`;
  const name = (u: string | null) => (u ? d.names.get(u) ?? "—" : "—");
  const next = r.status === "submitted" ? { next: r.kind === "new_hire" ? "HR accepts the request and adds the person as a candidate" : "HR reviews the transfer and sends it for approval", owner: "HR" }
    : r.status === "hr_accepted" ? { next: "The Super Admin approves or rejects the transfer", owner: "Super Admin" }
    : r.status === "completed" && r.kind === "new_hire" ? { next: "HR takes the candidate through interview, offer, documents and joining", owner: name(r.hrUserId) }
    : { next: STAFFING_STATUS[r.status]?.next.replace(/\.$/, "") ?? "Nothing more", owner: name(r.requestedBy) };
  return (
    <>
      <p className="tm-small"><Link href="/team/staffing/">← Add Staff</Link></p>
      <Head title={`${r.kind === "transfer" ? "Transfer" : "New hire"}: ${r.personName}`} sub={`${r.number} · raised by ${name(r.requestedBy)} on ${dDateTime(r.createdAt)}`}><Status value={TONE[r.status]} label={STAFFING_STATUS[r.status]?.label ?? r.status} /></Head>
      <Flash sp={sp} />
      <Next next={next.next} owner={next.owner} />
      <section className="tm-card" aria-labelledby="h-d"><h2 id="h-d">Request</h2>
        <dl className="tm-dl">
          <dt>Role</dt><dd>{r.roleTitle}</dd><dt>Department</dt><dd>{d.fromDepartment && r.status !== "completed" ? `${d.fromDepartment} → ${d.department}` : d.department}</dd>
          {d.vacancy ? <><dt>Vacancy</dt><dd>{d.vacancy.title}</dd></> : null}
          {d.employee ? <><dt>Employee</dt><dd>{r.personName} ({d.employee.employeeCode})</dd></> : null}
          {r.kind === "new_hire" ? <><dt>Contact</dt><dd>{d.contact ? [d.contact.email, d.contact.mobile].filter(Boolean).join(" · ") : "Kept with HR"}</dd></> : null}
          <dt>Reports to</dt><dd>{name(r.reportingManagerId)}</dd><dt>Location</dt><dd>{r.location || "—"}</dd>
          <dt>Access asked for</dt><dd>{roleLabel(r.requestedRoleKey)}{r.requestedAccessNote ? ` · ${r.requestedAccessNote}` : ""}</dd>
          <dt>Reason</dt><dd style={{ whiteSpace: "pre-wrap" }}>{r.reason}</dd>
          {r.hrNote ? <><dt>HR note</dt><dd style={{ whiteSpace: "pre-wrap" }}>{r.hrNote}</dd></> : null}
        </dl>
        {r.applicationId ? <p><Link className="tm-btn alt auto" href={`/team/candidates/${r.applicationId}/`}>Open the candidate</Link></p> : null}
      </section>
      {r.status === "submitted" && d.canHandle && !ctx.preview ? (
        <section className="tm-card" aria-labelledby="h-hr"><h2 id="h-hr">HR decision</h2>
          <form action={staffingAcceptAction}><input type="hidden" name="id" value={r.id} /><Back value={back} />
            <Field label="Note" hint="Optional."><input type="text" name="note" maxLength={500} /></Field>
            <button className="tm-btn auto" type="submit">{r.kind === "new_hire" ? "Accept and add as candidate" : "Accept and send for approval"}</button>
          </form>
          <form action={staffingCloseAction} style={{ marginTop: 12 }}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="do" value="reject" /><Back value={back} />
            <Field label="Reason for turning it down"><input type="text" name="reason" required maxLength={500} /></Field><button className="tm-btn danger auto" type="submit">Turn down</button></form>
        </section>) : null}
      {r.status === "submitted" && r.requestedBy === ctx.userId && !ctx.preview ? (
        <details className="tm-more"><summary>Withdraw this request</summary>
          <form action={staffingCloseAction}><input type="hidden" name="id" value={r.id} /><input type="hidden" name="do" value="cancel" /><Back value={back} /><Field label="Reason"><input type="text" name="reason" required maxLength={300} /></Field><button className="tm-btn danger auto" type="submit">Withdraw</button></form>
        </details>) : null}
    </>
  );
}
