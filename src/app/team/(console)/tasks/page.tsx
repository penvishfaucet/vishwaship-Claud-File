import Link from "next/link";
import { Back, Empty, Field, Flash, Head, Status, dDateTime } from "@/components/team/ui";
import { can, listScope } from "@/server/team/authz";
import { requireTeam } from "@/server/team/session";
import { taskCreateAction } from "@/server/team/work-actions";
import { members } from "@/server/team/work/core";
import { listTasks, PRIORITIES } from "@/server/team/work/tasks";

const STATUS: Record<string, string> = { open: "To do", in_progress: "In progress", blocked: "Blocked", done: "Done", cancelled: "Cancelled" };
const TONE: Record<string, string> = { open: "sent", in_progress: "sent", blocked: "on_hold", done: "approved", cancelled: "cancelled" };

export default async function Tasks({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; q?: string; view?: string; status?: string; new?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("task", "view");
  const scope = listScope(ctx, "task", "assign");
  const canAssign = !scope.none;
  const view = sp.view ?? (canAssign ? "team" : "mine");
  const rows = await listTasks(ctx, { view, status: sp.status, q: sp.q });
  const people = canAssign ? (await members(scope.all ? null : scope.departmentIds)).filter((m) => m.userId !== ctx.userId) : [];
  return (
    <>
      <Head title="Tasks" sub={view === "mine" ? "Tasks you own." : "Your tasks and your team's tasks."}>
        {canAssign ? <Link className="tm-btn alt auto" href="/team/tasks/templates/">Repeating tasks</Link> : null}
      </Head>
      <Flash sp={sp} />
      <form className="tm-card tm-row" method="get" role="search">
        <input type="search" name="q" defaultValue={sp.q} placeholder="Search title or number" aria-label="Search tasks" style={{ flex: "2 1 200px" }} />
        {canAssign ? <select name="view" defaultValue={view} aria-label="Whose tasks" style={{ flex: "1 1 140px" }}><option value="team">My team and me</option><option value="mine">Only mine</option></select> : null}
        <select name="status" defaultValue={sp.status ?? ""} aria-label="Status" style={{ flex: "1 1 140px" }}><option value="">Open</option><option value="late">Overdue</option><option value="done">Done</option><option value="all">All</option></select>
        <button className="tm-btn alt auto" type="submit">Filter</button>
      </form>
      {can(ctx, "task", "create") && !ctx.preview ? (
        <details className="tm-more" id="new" open={sp.new === "1"}><summary>New task</summary>
          <form action={taskCreateAction}><Back value="/team/tasks/" />
            <Field label="What needs to be done"><input type="text" name="title" required maxLength={200} /></Field>
            <div className="tm-row">
              {canAssign ? <Field label="Who does it" hint="“Next free person” picks whoever in the team is available and has the fewest open tasks."><select name="ownerUserId"><option value="">Me</option><option value="auto">Next free person in my team</option>{people.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select></Field> : null}
              <Field label="Priority"><select name="priority" defaultValue="normal">{PRIORITIES.map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}</select></Field>
              <Field label="Due date"><input type="date" name="dueDay" /></Field>
              <Field label="Due time"><input type="time" name="dueTime" defaultValue="18:00" /></Field>
            </div>
            <details className="tm-more"><summary>More: details, checklist, time limit</summary>
              <Field label="Details"><textarea name="description" rows={3} maxLength={4000} /></Field>
              <Field label="Checklist" hint="One step per line. The task can be marked done only when every step is ticked."><textarea name="checklist" rows={4} /></Field>
              <Field label="Time limit in hours (SLA)" hint="Optional. The task counts as late when this time passes, even before the due date."><input type="number" name="slaHours" min={1} max={720} /></Field>
            </details>
            <button className="tm-btn auto" type="submit">Create task</button>
          </form>
        </details>) : null}
      {rows.length ? (
        <table className="tm-table"><thead><tr><th>Task</th><th>Owner</th><th>Status</th><th>Due</th></tr></thead><tbody>
          {rows.map((t) => (
            <tr key={t.id}>
              <td data-l="Task"><Link href={`/team/tasks/${t.id}/`}><b>{t.title}</b></Link><div className="tm-small tm-muted">{t.number}{t.priority !== "normal" ? ` · ${t.priority}` : ""}{t.source !== "manual" ? ` · ${t.source === "template" ? "repeating" : t.source}` : ""}</div></td>
              <td data-l="Owner">{t.ownerName}</td>
              <td data-l="Status"><Status value={TONE[t.status]} label={STATUS[t.status]} />{t.late ? <> <Status value="rejected" label="Overdue" /></> : null}</td>
              <td data-l="Due">{t.dueAt ? dDateTime(t.dueAt) : t.slaDueAt ? `Within limit: ${dDateTime(t.slaDueAt)}` : "—"}</td>
            </tr>))}
        </tbody></table>
      ) : <Empty>No tasks match. Change the filters, or create a task.</Empty>}
    </>
  );
}
