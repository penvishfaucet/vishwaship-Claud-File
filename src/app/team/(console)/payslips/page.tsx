import { Back, Empty, Field, Flash, Head, dDateTime } from "@/components/team/ui";
import { requireTeam } from "@/server/team/session";
import { payslipOpenAction, payslipUploadAction } from "@/server/team/work-actions";
import { istDay } from "@/server/team/work/core";
import { canUploadPayslips, payslipEmployees, recentPayslips } from "@/server/team/work/selfservice";

/** Finance: add each person's monthly payslip. Needs the payslip permission, the salary access grant and the second step. */
export default async function Payslips({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("payslip", "create");
  const allowed = canUploadPayslips(ctx);
  const emps = await payslipEmployees(ctx);
  const rows = await recentPayslips(ctx);
  return (
    <>
      <Head title="Payslips" sub="One file per person per month. The person sees it under My profile → Payslips." />
      <Flash sp={sp} />
      {!allowed ? <Empty>Uploading payslips needs the salary access grant. Ask the Super Admin to give it to you under Admin → People &amp; roles.</Empty> : (
        <section className="tm-card" aria-labelledby="h-u"><h2 id="h-u">Add a payslip</h2>
          <form action={payslipUploadAction}><Back value="/team/payslips/" />
            <div className="tm-row">
              <Field label="Person"><select name="employeeId" required>{emps.map((e) => <option key={e.id} value={e.id}>{e.name} ({e.code})</option>)}</select></Field>
              <Field label="Month"><input type="month" name="period" required defaultValue={istDay(new Date()).slice(0, 7)} /></Field>
              <Field label="File" hint="PDF, JPG or PNG up to 5 MB."><input type="file" name="file" accept=".pdf,.jpg,.jpeg,.png" required /></Field>
            </div>
            <p className="tm-small tm-muted">You will be asked to confirm it is you. A second file for the same month replaces the first; both actions are recorded.</p>
            <button className="tm-btn auto" type="submit">Save payslip</button>
          </form>
        </section>)}
      {rows.length ? <table className="tm-table"><thead><tr><th>Person</th><th>Month</th><th>Added</th><th></th></tr></thead><tbody>
        {rows.map(({ p, code, name }) => <tr key={p.id}><td data-l="Person">{name ?? "—"} ({code})</td><td data-l="Month">{p.period}</td><td data-l="Added">{dDateTime(p.createdAt)}</td><td><form action={payslipOpenAction}><input type="hidden" name="id" value={p.id} /><Back value="/team/payslips/" /><button className="tm-btn sm alt" type="submit">Open</button></form></td></tr>)}
      </tbody></table> : null}
    </>
  );
}
