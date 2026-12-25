import Link from "next/link";
import { redirect } from "next/navigation";
import { TeamControls } from "@/components/sales360/S360Client";
import { TransferLeads } from "@/components/sales360/S360Transfer";
import { AccessTable } from "@/components/sales360/S360Customer";
import { leftStaff } from "@/server/crm2/control";
import { accessTable } from "@/server/sales360/access";
import { pageActor } from "@/server/sales360/actor";
import { isMgr, s360Settings, teamTable } from "@/server/sales360/core";
import { can, hasRole, type StaffRole } from "@/server/auth/rbac";
import { LEAD_SOURCES, SOURCE_LABEL } from "@/lib/crm";
import { BUSINESS_TYPES, SHIP_TYPES } from "@/lib/sales360-class";

export const dynamic = "force-dynamic";

/** Sales360 → Sales team & assignment (manager / owner): who gets new leads, response time, sales managers (design p.4, p.19). */
export default async function Team() {
  const a = await pageActor();
  if (!isMgr(a)) redirect("/admin/sales360/");
  const [team, st, access, left] = await Promise.all([teamTable(a), s360Settings(), a.s360 === "owner" ? accessTable(a) : null, leftStaff(a)]);
  return (
    <>
      {can(a.role as StaffRole, "staff.manage") && <p style={{ margin: "0 0 12px" }}><Link className="btn btn-orange" href="/admin/staff/?add=sales">+ Add staff member</Link></p>}
      {left.length > 0 && (
        <section className="s3-card" aria-label="Leads to reassign"><h2>⚠ Login is off, leads are waiting</h2>
          {left.map((p) => <p key={p.id} className="row wrap" style={{ gap: 8, alignItems: "center" }}><b>{p.name}</b><span>{p.n} leads and customers</span><TransferLeads from={p.id} label="⇄ Transfer" /></p>)}
        </section>
      )}
      <section className="s3-card">
        <h2>Lead assignment</h2>
        <TeamControls owner={a.s360 === "owner"} settings={st}
          routeOptions={{ business: BUSINESS_TYPES.map((b) => ({ key: b.key, label: b.label })), source: LEAD_SOURCES.map((k) => ({ key: k, label: SOURCE_LABEL[k] ?? k })), ship: SHIP_TYPES.filter((x) => x.key !== "none").map((x) => ({ key: x.key, label: x.label })) }}
          people={team.map((t) => ({ id: t.id, name: t.name, autoAssign: t.autoAssign, isManager: t.isManager, canAuto: hasRole(t.role, "sales"), canMgr: hasRole(t.role, "sales") && !can(t.role as StaffRole, "crm.manage") }))} />
        <p className="s3-muted" style={{ marginTop: 8 }}>
          A salesman sees a lead in his New Leads only after it is assigned to him. Round robin gives each new lead to whoever has had the fewest today (by share), then whoever got one longest ago; smart gives it to whoever has the fewest open leads.
          A lead nobody calls or messages within the response time shows as “First response overdue” for the manager. The 5 messages + 5 calls plan is set in <Link className="link" href="/admin/sales360/automation/#plan">Automation → Contact plan</Link>.
        </p>
      </section>
      <section className="s3-card">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}><h2>Team</h2><TransferLeads /></div>
        <div className="s3-wrap">
          <table className="s3-tbl">
            <thead><tr><th>Name</th><th>Role</th><th>Open leads</th><th>Customers</th><th>Overdue follow-ups</th><th>Calls today</th><th>Leads</th></tr></thead>
            <tbody>{team.map((t) => (
              <tr key={t.id}><td>{t.name}</td><td>{t.role === "owner" ? "Owner" : t.isManager ? "Sales manager" : "Sales executive"}</td><td>{t.open}</td><td>{t.won}</td><td>{t.overdue}</td><td>{t.callsToday}</td><td><TransferLeads from={t.id} label="⇄ Transfer" /></td></tr>
            ))}</tbody>
          </table>
        </div>
        <p className="s3-muted" style={{ marginTop: 8 }}>Add staff logins in <Link className="link" href="/admin/staff/">Staff</Link>. Commission terms and payouts stay in <Link className="link" href="/admin/crm/sales/">Commission settings</Link>.</p>
      </section>
      {access && (
        <section className="s3-card" id="authority">
          <h2>Customer profile authority</h2>
          <p className="s3-muted" style={{ marginTop: -6 }}>Only you can see and change this. “Make rate links” is on for every salesman, new ones too; everything else is off until you switch it on. Each wallet entry by a salesman comes to your bell, and every change is in the audit log.</p>
          {access.length ? <AccessTable people={access} /> : <p className="s3-muted">No sales staff yet.</p>}
        </section>
      )}
    </>
  );
}
