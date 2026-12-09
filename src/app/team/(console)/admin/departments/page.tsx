import { Back, Field, Flash, Head } from "@/components/team/ui";
import { T } from "@/lib/team/strings";
import { managerAppointAction } from "@/server/team/actions";
import { can } from "@/server/team/authz";
import { listDepartments, staffDirectory } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";

export default async function Departments({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("department", "view");
  const [deps, people] = [await listDepartments(), await staffDirectory()];
  const edit = can(ctx, "department", "assign");
  return (
    <>
      <Head title="Departments" sub="The four fixed departments and their managers." />
      <Flash sp={sp} />
      <div className="tm-grid">{deps.map((d) => (
        <section className="tm-card" key={d.id}><h2>{d.name}</h2><p>Manager: <b>{people.find((p) => p.id === d.managerUserId)?.name ?? "Not appointed"}</b></p>
          {edit ? <details className="tm-more"><summary>{d.managerUserId ? "Replace the manager" : "Appoint a manager"}</summary>
            <form action={managerAppointAction}><Back value="/team/admin/departments/" /><input type="hidden" name="departmentId" value={d.id} />
              <Field label="New manager"><select name="userId" required defaultValue=""><option value="" disabled>Choose a person</option>{people.filter((p) => p.id !== d.managerUserId).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
              <Field label={T.reasonLabel}><input type="text" name="reason" required /></Field>
              <button className="tm-btn" type="submit">{d.managerUserId ? "Replace manager" : "Appoint manager"}</button>
              {d.managerUserId ? <p className="tm-small tm-muted">In one step: the previous manager’s manager rights end, and their waiting approvals and team move to the new manager.</p> : null}
            </form></details> : null}
        </section>))}</div>
    </>
  );
}
