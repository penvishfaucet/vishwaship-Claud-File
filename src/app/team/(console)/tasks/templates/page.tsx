import Link from "next/link";
import { roleLabel, ROLE_KEYS } from "@/lib/team/permissions";
import { Back, Empty, Field, Flash, Head, Status } from "@/components/team/ui";
import { listScope } from "@/server/team/authz";
import { listDepartments } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";
import { taskTemplateSaveAction, taskTemplateToggleAction } from "@/server/team/work-actions";
import { listTaskTemplates, PRIORITIES } from "@/server/team/work/tasks";

const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const when = (t: { recurrence: string; weekday: number | null; monthDay: number | null; dueHour: number }) =>
  `${t.recurrence === "daily" ? "Every working day" : t.recurrence === "weekly" ? `Every ${DAYS[(t.weekday ?? 1) - 1]}` : `On day ${t.monthDay} of every month`}, due by ${t.dueHour > 12 ? t.dueHour - 12 : t.dueHour} ${t.dueHour >= 12 ? "PM" : "AM"}`;

export default async function TaskTemplates({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("task", "assign");
  const scope = listScope(ctx, "task", "assign");
  const deps = (await listDepartments()).filter((d) => scope.all || scope.departmentIds.includes(d.id));
  const rows = await listTaskTemplates(ctx);
  const depName = (id: string | null) => (id ? deps.find((d) => d.id === id)?.name ?? "—" : "Everyone");
  return (
    <>
      <p className="tm-small"><Link href="/team/tasks/">← All tasks</Link></p>
      <Head title="Repeating tasks" sub="Work that comes back every day, week or month. The portal creates the tasks by itself each morning; people on approved leave are skipped." />
      <Flash sp={sp} />
      {rows.length ? (
        <table className="tm-table"><thead><tr><th>Task</th><th>For</th><th>When</th><th>Status</th><th></th></tr></thead><tbody>
          {rows.map((t) => (
            <tr key={t.id}>
              <td data-l="Task"><b>{t.title}</b>{(t.checklist as string[]).length ? <div className="tm-small tm-muted">{(t.checklist as string[]).length} checklist steps</div> : null}</td>
              <td data-l="For">{depName(t.departmentId)}{t.roleKey ? ` · ${roleLabel(t.roleKey)}` : ""}<div className="tm-small tm-muted">{t.assignMode === "round_robin" ? "One task, to the next free person" : "One task for each person"}</div></td>
              <td data-l="When">{when(t)}</td>
              <td data-l="Status"><Status value={t.active ? "active" : "paused"} label={t.active ? "On" : "Paused"} /></td>
              <td><form action={taskTemplateToggleAction}><input type="hidden" name="id" value={t.id} /><input type="hidden" name="active" value={t.active ? "0" : "1"} /><Back value="/team/tasks/templates/" /><button className="tm-btn sm alt" type="submit">{t.active ? "Pause" : "Switch on"}</button></form></td>
            </tr>))}
        </tbody></table>
      ) : <Empty>No repeating tasks yet. Add the first one below.</Empty>}
      {!ctx.preview ? (
        <section className="tm-card" aria-labelledby="h-new"><h2 id="h-new">Add a repeating task</h2>
          <form action={taskTemplateSaveAction}><Back value="/team/tasks/templates/" />
            <Field label="Task title"><input type="text" name="title" required maxLength={200} placeholder="e.g. Call back yesterday's missed leads" /></Field>
            <div className="tm-row">
              <Field label="Team"><select name="departmentId" required={!scope.all}>{scope.all ? <option value="">Everyone</option> : null}{deps.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
              <Field label="Only for role" hint="Optional."><select name="roleKey"><option value="">Everyone in the team</option>{ROLE_KEYS.filter((r) => r !== "super_admin").map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}</select></Field>
              <Field label="Who gets it"><select name="assignMode"><option value="each">Each person gets their own task</option><option value="round_robin">One task, to the next free person</option></select></Field>
            </div>
            <div className="tm-row">
              <Field label="Repeats"><select name="recurrence"><option value="daily">Every working day</option><option value="weekly">Every week</option><option value="monthly">Every month</option></select></Field>
              <Field label="Day of week" hint="For weekly."><select name="weekday">{DAYS.map((d, i) => <option key={d} value={i + 1}>{d}</option>)}</select></Field>
              <Field label="Day of month" hint="For monthly, 1 to 28."><input type="number" name="monthDay" min={1} max={28} defaultValue={1} /></Field>
              <Field label="Due by (hour)" hint="24-hour clock, India time."><input type="number" name="dueHour" min={7} max={22} defaultValue={18} /></Field>
              <Field label="Priority"><select name="priority" defaultValue="normal">{PRIORITIES.map((p) => <option key={p} value={p}>{p[0].toUpperCase() + p.slice(1)}</option>)}</select></Field>
            </div>
            <Field label="Checklist" hint="Optional. One step per line."><textarea name="checklist" rows={3} /></Field>
            <button className="tm-btn auto" type="submit">Save repeating task</button>
          </form>
        </section>) : null}
    </>
  );
}
