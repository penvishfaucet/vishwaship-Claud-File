import { Back, Field, Flash, Head, Status } from "@/components/team/ui";
import { PROTECTED_FIELDS, ROLE_KEYS, roleLabel } from "@/lib/team/permissions";
import { T } from "@/lib/team/strings";
import * as A from "@/server/team/actions";
import { can } from "@/server/team/authz";
import { listDepartments, listPeople } from "@/server/team/org";
import { requireTeam } from "@/server/team/session";

export default async function People({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; q?: string }> }) {
  const sp = await searchParams;
  const ctx = await requireTeam("permission", "view");
  const [people, deps] = [await listPeople(ctx), await listDepartments()];
  const q = sp.q?.trim().toLowerCase();
  const rows = q ? people.filter((p) => `${p.name} ${p.email ?? ""}`.toLowerCase().includes(q)) : people;
  const dn = (id: string | null) => deps.find((d) => d.id === id)?.name;
  const back = "/team/admin/people/";
  const edit = can(ctx, "permission", "assign");
  const fieldName = (k: string) => PROTECTED_FIELDS.find((f) => f.key === k)?.label ?? k;
  return (
    <>
      <Head title="People & roles" sub="Who can enter the team portal and what they can do. Every change asks for a reason and is recorded." />
      <Flash sp={sp} />
      <form className="tm-card tm-row" method="get" role="search"><input type="search" name="q" defaultValue={sp.q} placeholder="Search name or email" aria-label="Search people" style={{ flex: "1 1 220px" }} /><button className="tm-btn alt auto">Search</button></form>
      {ctx.isSuperAdmin ? <details className="tm-more"><summary>Bring existing admin staff into the portal</summary>
        <p className="tm-small tm-muted">Adds an employee record and a starting role for today’s staff: Sales staff to Sales, Finance staff to Finance, the owner as Super Admin; operations, support and read-only staff get a record with no department. Safe to run again.</p>
        <form action={A.staffSyncAction}><Back value={back} /><button className="tm-btn alt auto" type="submit">Add existing staff</button></form></details> : null}
      {rows.map((p) => (
        <section className="tm-card" key={p.id}>
          <div className="tm-head" style={{ marginBottom: 6 }}><div><h2 style={{ margin: 0 }}>{p.name}</h2><span className="tm-small tm-muted">{p.email ?? "No email"}{p.employee ? ` · ${p.employee.employeeCode}` : ""}{p.staffRole ? ` · admin console: ${p.staffRole}` : ""}</span></div>
            <Status value={p.active ? "active" : "rejected"} label={p.active ? "Active" : "Suspended"} /></div>
          <div className="tm-row">{p.roles.length ? p.roles.map((r) => <span key={r.id} className="tm-badge">{roleLabel(r.key)}{dn(r.departmentId) ? ` — ${dn(r.departmentId)}` : ""}</span>) : p.staffRole === "owner" ? <span className="tm-badge">Super Admin (owner)</span> : <span className="tm-muted tm-small">No portal role yet</span>}
            {p.fields.map((f) => <span key={f.id} className="tm-badge warn">Can see: {fieldName(f.field)}</span>)}</div>
          {edit && p.id !== ctx.userId ? (
            <details className="tm-more" style={{ marginTop: 10 }}><summary>Change access</summary>
              <form action={A.roleAssignAction}><Back value={back} /><input type="hidden" name="userId" value={p.id} />
                <div className="tm-grid"><Field label="Give a role"><select name="roleKey">{ROLE_KEYS.map((r) => <option key={r} value={r}>{roleLabel(r)}</option>)}</select></Field>
                  <Field label="Department"><select name="departmentId"><option value="">Whole company</option>{deps.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</select></Field>
                  <Field label={T.reasonLabel}><input type="text" name="reason" required /></Field></div>
                <button className="tm-btn auto" type="submit">Give role</button></form>
              {p.roles.map((r) => <form action={A.roleRevokeAction} className="tm-row" key={r.id} style={{ marginTop: 8 }}><Back value={back} /><input type="hidden" name="id" value={r.id} /><input type="text" name="reason" placeholder="Reason" aria-label="Reason" required style={{ flex: "1 1 180px" }} /><button className="tm-btn danger sm" type="submit">Remove {roleLabel(r.key)}{dn(r.departmentId) ? ` (${dn(r.departmentId)})` : ""}</button></form>)}
              {ctx.isSuperAdmin ? <>
                <h3 style={{ marginTop: 14 }}>Protected information</h3><p className="tm-small tm-muted">Salary, KYC documents and bank details stay hidden unless given here. Every view is recorded.</p>
                <form action={A.fieldGrantAction}><Back value={back} /><input type="hidden" name="userId" value={p.id} />
                  <div className="tm-grid"><Field label="Allow to see"><select name="field">{PROTECTED_FIELDS.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select></Field><Field label="For how many days" hint="Leave empty for no end date."><input type="number" name="days" min={1} max={365} /></Field><Field label={T.reasonLabel}><input type="text" name="reason" required /></Field></div>
                  <button className="tm-btn alt auto" type="submit">Give access</button></form>
                {p.fields.map((f) => <form action={A.fieldRevokeAction} className="tm-row" key={f.id} style={{ marginTop: 8 }}><Back value={back} /><input type="hidden" name="id" value={f.id} /><input type="text" name="reason" placeholder="Reason" aria-label="Reason" required style={{ flex: "1 1 180px" }} /><button className="tm-btn danger sm" type="submit">Stop access to {fieldName(f.field)}</button></form>)}
              </> : null}
              <h3 style={{ marginTop: 14 }}>{p.active ? "Suspend" : "Restore"}</h3>
              <form action={A.suspendAction} className="tm-row"><Back value={back} /><input type="hidden" name="userId" value={p.id} /><input type="hidden" name="suspended" value={p.active ? "1" : "0"} /><input type="text" name="reason" placeholder="Reason" aria-label="Reason" required style={{ flex: "1 1 180px" }} />
                <button className={`tm-btn sm ${p.active ? "danger" : "alt"}`} type="submit">{p.active ? "Suspend and sign out everywhere" : "Restore access"}</button></form>
            </details>) : null}
        </section>))}
      {edit ? <details className="tm-more"><summary>Hand over approvals (leave or emergency)</summary>
        <form action={A.delegateAction}><Back value={back} />
          <div className="tm-grid"><Field label="From"><select name="fromUserId">{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field><Field label="To"><select name="toUserId">{people.filter((p) => p.active).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></Field>
            <Field label="For how many days" hint="Leave empty for until changed."><input type="number" name="days" min={1} max={365} /></Field><Field label={T.reasonLabel}><input type="text" name="reason" required /></Field></div>
          <label className="tm-check"><input type="checkbox" name="moveNow" />Move their waiting approvals now</label><button className="tm-btn auto" type="submit">Save hand-over</button></form></details> : null}
    </>
  );
}
