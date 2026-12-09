import Link from "next/link";
import { roleLabel } from "@/lib/team/permissions";
import { Back, Empty, Field, Flash, Head } from "@/components/team/ui";
import { requireTeam } from "@/server/team/session";
import { staffingCreateAction } from "@/server/team/work-actions";
import { members } from "@/server/team/work/core";
import { REQUESTABLE_ROLES, staffingOptions } from "@/server/team/work/staffing";

export default async function NewStaffing({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; kind?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("staffing", "create");
  const kind = sp.kind === "transfer" ? "transfer" : "new_hire";
  const o = await staffingOptions(ctx);
  const people = await members();
  const depName = (id: string | null) => o.departments.find((d) => d.id === id)?.name ?? "";
  const shared = (
    <>
      <div className="tm-row">
        <Field label="Reports to"><select name="reportingManagerId"><option value="">The department manager</option>{people.map((p) => <option key={p.userId} value={p.userId}>{p.name}</option>)}</select></Field>
        <Field label="Work location"><input type="text" name="location" maxLength={120} placeholder="e.g. Ahmedabad office" /></Field>
        <Field label="Portal access needed" hint="Other roles are given only by the Super Admin."><select name="requestedRoleKey">{REQUESTABLE_ROLES.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}</select></Field>
      </div>
      <Field label="Any other access needed" hint="Optional. Tools, shared inboxes and so on. HR will arrange it."><input type="text" name="requestedAccessNote" maxLength={500} /></Field>
      <Field label="Why is this person needed"><textarea name="reason" rows={2} required maxLength={1000} /></Field>
    </>);
  return (
    <>
      <p className="tm-small"><Link href="/team/staffing/">← Add Staff</Link></p>
      <Head title="Add staff" sub="Step 1: choose the kind. Step 2: fill the form. Step 3: HR takes it from there.">
        <Link className="tm-btn alt auto" href="/team/staffing/new/" aria-current={kind === "new_hire" ? "page" : undefined}>Invite a new person</Link>
        <Link className="tm-btn alt auto" href="/team/staffing/new/?kind=transfer" aria-current={kind === "transfer" ? "page" : undefined}>Transfer an employee</Link>
      </Head>
      <Flash sp={sp} />
      {!o.departments.length ? <Empty>You can raise Add Staff requests only for a department you manage.</Empty> : kind === "new_hire" ? (
        o.vacancies.length ? (
          <section className="tm-card" aria-labelledby="h-n"><h2 id="h-n">Invite a new person into recruitment</h2>
            <p className="tm-small tm-muted">The person becomes a candidate for the vacancy you choose. They still go through interview, offer approval, signature and document checks before joining.</p>
            <form action={staffingCreateAction}><input type="hidden" name="kind" value="new_hire" /><Back value="/team/staffing/new/" />
              <div className="tm-row">
                <Field label="Department"><select name="departmentId" required>{o.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
                <Field label="Vacancy" hint="Must belong to the department."><select name="vacancyId" required>{o.vacancies.map((v) => <option key={v.id} value={v.id}>{v.title} — {depName(v.departmentId)} ({v.openings - v.filled} open)</option>)}</select></Field>
              </div>
              <div className="tm-row">
                <Field label="Person's name"><input type="text" name="personName" required maxLength={120} /></Field>
                <Field label="Email"><input type="email" name="personEmail" maxLength={160} /></Field>
                <Field label="Mobile" hint="Email or mobile is needed."><input type="tel" name="personMobile" maxLength={15} inputMode="numeric" /></Field>
              </div>
              {shared}
              <button className="tm-btn auto" type="submit">Send to HR</button>
            </form>
          </section>
        ) : <Empty action={{ href: "/team/openings/new/", label: "New hiring request" }}>There is no open vacancy in your department. Raise a hiring request first; once it is approved and published you can invite a person here.</Empty>
      ) : (
        <section className="tm-card" aria-labelledby="h-t"><h2 id="h-t">Ask for a transfer</h2>
          <p className="tm-small tm-muted">HR reviews the request, then the Super Admin approves it. The person's department, manager and access change only after that approval.</p>
          <form action={staffingCreateAction}><input type="hidden" name="kind" value="transfer" /><Back value="/team/staffing/new/?kind=transfer" />
            <div className="tm-row">
              <Field label="Employee"><select name="employeeId" required><option value="">Choose a person</option>{[...o.employees].sort((a, b) => a.name.localeCompare(b.name)).map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select></Field>
              <Field label="Move to department"><select name="departmentId" required>{o.departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
              <Field label="Role in the new team"><input type="text" name="roleTitle" required maxLength={120} /></Field>
            </div>
            {shared}
            <button className="tm-btn auto" type="submit">Send to HR</button>
          </form>
        </section>)}
    </>
  );
}
