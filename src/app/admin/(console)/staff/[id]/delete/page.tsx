import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { HrForm } from "@/components/admin/HrForm";
import { formatINR } from "@/lib/money";
import { requireStaff } from "@/server/auth/session";
import { deletePreview } from "@/server/staff-delete";
import { deleteStaffAction } from "@/server/staff-delete-action";

export const dynamic = "force-dynamic";
export const metadata = { title: "Delete staff — Vishwaship Admin", referrer: "no-referrer" as const };

/** Owner only: what will be deleted, who gets the leads, and the confirmation. */
export default async function DeleteStaffPage({ params }: { params: Promise<{ id: string }> }) {
  const me = await requireStaff("staff.manage");
  const { id } = await params;
  if (me.role !== "owner" || id === me.userId) redirect("/admin/staff/?err=self");
  const p = await deletePreview(id);
  if (!p) notFound();
  const hand = p.leads + p.customers > 0;
  return (
    <div className="col" style={{ gap: 16, maxWidth: 760 }}>
      <p className="small" style={{ margin: 0 }}><Link className="link" href={`/admin/staff/${id}/`}>← {p.user.name}</Link></p>
      <h1 style={{ margin: 0 }}>Delete {p.user.name} <span className="chip c-normal">{p.code}</span></h1>
      <p className="err small" style={{ margin: 0 }}>This cannot be undone. If the person is only on a break, use <b>Deactivate</b> on the staff page instead.</p>
      <section className="card" style={{ padding: 16 }}>
        <h2 style={{ fontSize: 17, margin: "0 0 8px" }}>Deleted for good</h2>
        <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>
          <li>Login, password and all open sessions</li>
          <li>KYC form and photos{p.hasKyc ? "" : " (none sent)"}, bank details</li>
          <li>Attendance and selfies: {p.days} day(s), leave, salary months and pay terms</li>
          <li>Signed agreements: {p.signed.length}{p.signed.length > 0 && <> (download first if you need a copy: {p.signed.map((a) => <a key={a.id} className="link" href={`/api/admin/joining/${a.id}/?download=1`} download>{a.number} </a>)})</>}</li>
          <li>Sales targets, commission rule, work timer and notifications</li>
        </ul>
        <h2 style={{ fontSize: 17, margin: "14px 0 8px" }}>Stays in the company records</h2>
        <p className="small muted" style={{ margin: 0 }}>Money already paid (salary, commission), call and message history on leads, and the audit log. They show “Deleted staff {p.code}” instead of the name.</p>
      </section>
      {p.dues.length > 0 && <section className="card" style={{ padding: 16 }}>
        <h2 style={{ fontSize: 17, margin: "0 0 8px" }}>Money still open</h2>
        <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{p.dues.map((d) => <li key={d.label}>{d.label}: <b>{formatINR(d.paise)}</b></li>)}</ul>
        <p className="small muted" style={{ margin: "8px 0 0" }}>Pay it and mark it as paid first (Salary, Sales Team), so that it is counted in Profit &amp; Loss.</p>
      </section>}
      <section className="card" style={{ padding: 16 }}>
        <HrForm action={deleteStaffAction} className="col">
          <input type="hidden" name="userId" value={id} />
          {hand && <div className="field"><label htmlFor="sd-heir">Who gets the {p.leads} lead(s) and {p.customers} customer(s)?</label>
            <select id="sd-heir" name="heir" className="select" required defaultValue=""><option value="" disabled>Choose…</option>{p.heirs.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}<option value="none">Nobody now (they wait as Unassigned)</option></select></div>}
          {p.work > 0 && <p className="small muted" style={{ margin: 0 }}>{p.work} open task(s), calls and promises go to the same person, or to you if you choose nobody.</p>}
          {p.dues.length > 0 && <label className="small row" style={{ gap: 8, alignItems: "flex-start" }}><input type="checkbox" name="settled" value="1" required /><span>The money above is settled, or nothing is owed.</span></label>}
          <div className="field"><label htmlFor="sd-code">Type the employee ID <b>{p.code}</b> to confirm</label><input id="sd-code" name="code" className="input" required autoComplete="off" maxLength={20} style={{ maxWidth: 220 }} /></div>
          <div className="row wrap" style={{ gap: 8 }}>
            <button className="btn btn-red" name="then" value="again">Reset: delete and register again</button>
            <button className="btn btn-red" name="then" value="delete">Delete only</button>
            <Link className="btn btn-outline" href={`/admin/staff/${id}/`}>Cancel</Link>
          </div>
          <p className="tiny muted" style={{ margin: 0 }}>“Register again” opens the Add form with the same name, email and mobile. The person gets a new employee ID and starts from zero.</p>
        </HrForm>
      </section>
    </div>
  );
}
