import Link from "next/link";
import { Empty, Flash, Head, Status, dDateTime } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { requireTeam } from "@/server/team/session";
import { type DigestSummary, managerOverview } from "@/server/team/work/manager";

/** Manager view: the team's workload, late work, attendance exceptions and the automatic digests, on one screen. */
export default async function ManagerView({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("team", "view");
  const d = await managerOverview(ctx);
  const sum = (k: "open" | "late" | "doneToday" | "callsToDo") => d.people.reduce((n, p) => n + p[k], 0);
  return (
    <>
      <Head title="My team's day" sub="Workload, late work and attendance for the people you manage.">
        {can(ctx, "task", "assign") ? <Link className="tm-btn auto" href="/team/tasks/?new=1#new">Give a task</Link> : null}
        {can(ctx, "staffing", "create") ? <Link className="tm-btn alt auto" href="/team/staffing/new/">Add staff</Link> : null}
      </Head>
      <Flash sp={sp} />
      <div className="tm-grid" style={{ marginBottom: 14 }}>
        <Link className="tm-tile" href="/team/tasks/?view=team"><b>{sum("open")}</b><span>Open tasks</span><small>Across {d.people.length} people</small></Link>
        <Link className="tm-tile" href="/team/tasks/?view=team&status=late"><b>{sum("late")}</b><span>Overdue tasks</span><small>Past the due time or time limit</small></Link>
        <Link className="tm-tile" href="/team/tasks/?view=team&status=done"><b>{sum("doneToday")}</b><span>Done today</span><small>Tasks completed since midnight</small></Link>
        <Link className="tm-tile" href="/team/calls/?view=team&when=today"><b>{sum("callsToDo")}</b><span>Calls still to make</span><small>Scheduled for today or earlier</small></Link>
      </div>
      {d.attendanceExceptions.length ? <div className="tm-next"><b>Attendance to check:</b> {d.attendanceExceptions.slice(0, 8).map((e) => `${e.name} (${e.label.toLowerCase()})`).join("; ")}{d.attendanceExceptions.length > 8 ? ` and ${d.attendanceExceptions.length - 8} more` : ""}. <Link href="/team/attendance/">Open attendance</Link></div> : null}
      {d.pendingLeave.length ? <div className="tm-next"><b>Leave waiting:</b> {d.pendingLeave.map((l) => l.name).join(", ")}. <Link href="/team/approvals/">Open approvals</Link></div> : null}
      <section className="tm-card" aria-labelledby="h-w"><h2 id="h-w">Workload</h2>
        {d.people.length ? <table className="tm-table"><thead><tr><th>Person</th><th>Today</th><th>Open tasks</th><th>Overdue</th><th>Done today</th><th>Calls</th></tr></thead><tbody>
          {d.people.map((p) => <tr key={p.userId}>
            <td data-l="Person"><b>{p.name}</b>{p.jobTitle ? <div className="tm-small tm-muted">{p.jobTitle}</div> : null}</td>
            <td data-l="Today">{p.onLeave ? <Status value="pending" label="On leave" /> : p.checkedOut ? <Status value="draft" label="Checked out" /> : p.checkedIn ? <Status value="approved" label="Checked in" /> : <Status value="on_hold" label="Not checked in" />}</td>
            <td data-l="Open tasks">{p.open}</td>
            <td data-l="Overdue">{p.late ? <Status value="rejected" label={String(p.late)} /> : "0"}</td>
            <td data-l="Done today">{p.doneToday}</td>
            <td data-l="Calls">{p.callsDone} made · {p.callsToDo} to make</td></tr>)}
        </tbody></table> : <Empty>Nobody reports to you yet. Use Add staff to ask HR for a person.</Empty>}
      </section>
      <section className="tm-card" aria-labelledby="h-s"><h2 id="h-s">Late work (SLA breaches)</h2>
        {d.slaBreaches.length ? <table className="tm-table"><thead><tr><th>Task</th><th>Owner</th><th>Was due</th><th>Escalated</th></tr></thead><tbody>
          {d.slaBreaches.map((t) => <tr key={t.id}><td data-l="Task"><Link href={`/team/tasks/${t.id}/`}><b>{t.title}</b></Link><div className="tm-small tm-muted">{t.number}</div></td><td data-l="Owner">{t.owner}</td><td data-l="Was due">{dDateTime(t.dueAt ?? t.slaDueAt)}</td><td data-l="Escalated">{t.escalations ? `${t.escalations} time(s)` : "Not yet"}</td></tr>)}
        </tbody></table> : <p className="tm-muted">Nothing is late.</p>}
      </section>
      <section className="tm-card" aria-labelledby="h-d"><h2 id="h-d">Daily digests</h2>
        <p className="tm-small tm-muted">Created by the portal every working morning and evening, and sent to you as a message.</p>
        {d.digests.length ? <ul className="tm-time">{d.digests.map((g) => { const s = g.summary as DigestSummary; return (
          <li key={g.id}><b>{g.kind === "morning" ? "Morning digest" : "End-of-day summary"} · {g.day}</b><div>{s.headline}</div>
            <details className="tm-more"><summary>Details</summary><dl className="tm-dl"><dt>Team</dt><dd>{s.teamSize} people{s.onLeave?.length ? ` · on leave: ${s.onLeave.join(", ")}` : ""}</dd><dt>Tasks</dt><dd>{s.openTasks} open · {s.dueToday} due today · {s.doneToday} done today</dd>
              <dt>Overdue</dt><dd>{s.late?.length ? s.late.map((l) => `${l.title} (${l.owner})`).join("; ") : "None"}</dd><dt>Calls</dt><dd>{s.callsDone} made · {s.callsToDo} still to make</dd><dt>Attendance</dt><dd>{s.attendance?.length ? s.attendance.join("; ") : "Nothing to check"}</dd><dt>Approvals waiting for you</dt><dd>{s.approvalsWaiting}</dd></dl></details></li>); })}</ul> : <p className="tm-muted">Your first digest arrives on the next working morning.</p>}
      </section>
    </>
  );
}
