import Link from "next/link";
import { Back, Flash, Head, Status, dDateTime } from "@/components/team/ui";
import { can } from "@/server/team/authz";
import { requireTeam } from "@/server/team/session";
import { checkInAction, checkOutAction, taskStatusAction } from "@/server/team/work-actions";
import { myDay } from "@/server/team/work/manager";

const time = (d: Date | null | undefined) => (d ? d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }) : "");
const PRIORITY: Record<string, string> = { urgent: "Urgent", high: "High", normal: "", low: "Low" };

/** My Day: the home page of every team member. Today's tasks and calls, what is overdue, approvals waiting, announcements. One tap to act. */
export default async function MyDay({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam();
  const d = await myDay(ctx);
  const a = d.attendance;
  const taskRow = (t: (typeof d.overdue)[number], late: boolean) => (
    <li key={t.id}>
      <div className="tm-row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div style={{ flex: "1 1 220px" }}><Link href={`/team/tasks/${t.id}/`}><b>{t.title}</b></Link>
          <div className="tm-small tm-muted">{t.number}{t.dueAt ? ` · due ${dDateTime(t.dueAt)}` : t.slaDueAt ? ` · finish by ${dDateTime(t.slaDueAt)}` : " · no due date"}{PRIORITY[t.priority] ? ` · ${PRIORITY[t.priority]}` : ""} {late ? <Status value="rejected" label="Overdue" /> : null}{t.status === "blocked" ? <Status value="on_hold" label="Blocked" /> : null}</div></div>
        <form action={taskStatusAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="status" value="done" /><Back value="/team/" /><button className="tm-btn sm" type="submit" aria-label={`Mark done: ${t.title}`}>Done</button></form>
      </div>
    </li>);
  const nothing = !d.overdue.length && !d.todayTasks.length && !d.callsToday.length && !d.callsOverdue.length && !d.approvals.length;
  return (
    <>
      <Head title={`Good day, ${ctx.name.split(" ")[0]}`} sub="Your work for today, in one place.">
        {can(ctx, "task", "create") ? <Link className="tm-btn auto" href="/team/tasks/?new=1#new">New task</Link> : null}
      </Head>
      <Flash sp={sp} />
      {can(ctx, "attendance", "create") && !ctx.preview ? (
        <section className="tm-card" aria-labelledby="h-att"><h2 id="h-att">Attendance</h2>
          {a?.status === "leave" ? <p>You are on approved leave today.</p>
            : !a?.checkInAt ? <form action={checkInAction} className="tm-row"><Back value="/team/" /><p style={{ flex: "1 1 200px", margin: 0 }}>You have not checked in yet.</p><button className="tm-btn auto" type="submit">Check in</button></form>
            : !a.checkOutAt ? <form action={checkOutAction} className="tm-row"><Back value="/team/" /><p style={{ flex: "1 1 200px", margin: 0 }}>Checked in at {time(a.checkInAt)}.</p><button className="tm-btn alt auto" type="submit">Check out</button></form>
            : <p>Checked in at {time(a.checkInAt)}, checked out at {time(a.checkOutAt)}. See you tomorrow.</p>}
        </section>) : null}
      {d.policiesPending.length ? <div className="tm-next"><b>Please acknowledge:</b> {d.policiesPending.map((p) => p.name).join(", ")}. <Link href="/team/me/?tab=policies">Open policies</Link></div> : null}
      {nothing ? <div className="tm-card tm-empty"><p>You are all caught up. Nothing is due today.</p></div> : null}
      <div className="tm-two">
        <section className="tm-card" aria-labelledby="h-tasks"><h2 id="h-tasks">Tasks</h2>
          {d.overdue.length ? <><h3>Overdue ({d.overdue.length})</h3><ul className="tm-time">{d.overdue.map((t) => taskRow(t, true))}</ul></> : null}
          <h3>Due today ({d.todayTasks.length})</h3>
          {d.todayTasks.length ? <ul className="tm-time">{d.todayTasks.map((t) => taskRow(t, false))}</ul> : <p className="tm-muted">Nothing is due today.</p>}
          {d.later.length ? <details className="tm-more"><summary>Coming up ({d.laterCount})</summary><ul className="tm-time">{d.later.map((t) => taskRow(t, false))}</ul></details> : null}
          <p><Link href="/team/tasks/?view=mine">All my tasks</Link></p>
        </section>
        <section className="tm-card" aria-labelledby="h-calls"><h2 id="h-calls">Calls</h2>
          {d.callsOverdue.length ? <><h3>Missed ({d.callsOverdue.length})</h3><ul className="tm-time">{d.callsOverdue.map((c) => <li key={c.id}><Link href={`/team/calls/?when=overdue#${c.id}`}><b>{c.contactName || c.subject}</b></Link><div className="tm-small tm-muted">{c.subject} · was due {dDateTime(c.scheduledAt)} <Status value="rejected" label="Missed" /></div></li>)}</ul></> : null}
          <h3>Today ({d.callsToday.length})</h3>
          {d.callsToday.length ? <ul className="tm-time">{d.callsToday.map((c) => <li key={c.id}><Link href={`/team/calls/?when=today#${c.id}`}><b>{time(c.scheduledAt)} — {c.contactName || c.subject}</b></Link><div className="tm-small tm-muted">{c.subject}{c.scheduledAt < new Date() ? " · time has passed" : ""}</div></li>)}</ul> : <p className="tm-muted">No calls today.</p>}
          <p><Link href="/team/calls/">All my calls</Link></p>
        </section>
      </div>
      <div className="tm-two">
        <section className="tm-card" aria-labelledby="h-apr"><h2 id="h-apr">Waiting for your approval</h2>
          {d.approvals.length ? <ul className="tm-time">{d.approvals.slice(0, 6).map((x) => <li key={x.id}><Link href="/team/approvals/">{x.title}</Link><div className="tm-small tm-muted">Due {dDateTime(x.dueAt)}</div></li>)}</ul> : <p className="tm-muted">Nothing is waiting for you.</p>}
          {d.leavePending ? <p className="tm-small tm-muted">Your own leave request is waiting for approval. <Link href="/team/leave/">See it</Link></p> : null}
        </section>
        <section className="tm-card" aria-labelledby="h-ann"><h2 id="h-ann">Announcements</h2>
          {d.announcements.length ? <ul className="tm-time">{d.announcements.map((n) => <li key={n.id}><b>{n.title}</b><div className="tm-small" style={{ whiteSpace: "pre-wrap" }}>{n.body}</div><div className="tm-small tm-muted">{n.by} · {dDateTime(n.publishedAt)}</div></li>)}</ul> : <p className="tm-muted">No announcements.</p>}
        </section>
      </div>
      {d.isManager ? <p><Link className="tm-btn alt auto" href="/team/manager/">Open my team's day</Link></p> : null}
    </>
  );
}
