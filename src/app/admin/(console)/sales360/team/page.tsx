import Link from "next/link";
import { redirect } from "next/navigation";
import { TeamControls } from "@/components/sales360/S360Client";
import { pageActor } from "@/server/sales360/actor";
import { isMgr, s360Settings, teamTable } from "@/server/sales360/core";
import { can, type StaffRole } from "@/server/auth/rbac";

export const dynamic = "force-dynamic";

/** Sales360 → Sales team & assignment (manager / owner): who gets new leads, response time, sales managers (design p.4, p.19). */
export default async function Team() {
  const a = await pageActor();
  if (!isMgr(a)) redirect("/admin/sales360/");
  const [team, st] = await Promise.all([teamTable(a), s360Settings()]);
  return (
    <>
      <section className="s3-card">
        <h2>Lead assignment</h2>
        <TeamControls owner={a.s360 === "owner"} settings={st}
          people={team.map((t) => ({ id: t.id, name: t.name, autoAssign: t.autoAssign, isManager: t.isManager, canAuto: t.role === "sales", canMgr: t.role === "sales" && !can(t.role as StaffRole, "crm.manage") }))} />
        <p className="s3-muted" style={{ marginTop: 8 }}>
          {st.saved ? "" : "Until you save here, the old CRM switch (Sales Team → auto-assign) decides. "}
          Round robin gives each new lead to whoever got one longest ago; smart gives it to whoever has the fewest open leads. Only people with “Gets new leads automatically” are in the pool.
          A lead nobody calls or messages within the response time shows as “First response overdue” for the manager.
        </p>
      </section>
      <section className="s3-card">
        <h2>Team</h2>
        <div className="s3-wrap">
          <table className="s3-tbl">
            <thead><tr><th>Name</th><th>Role</th><th>Open leads</th><th>Customers</th><th>Overdue follow-ups</th><th>Calls today</th></tr></thead>
            <tbody>{team.map((t) => (
              <tr key={t.id}><td>{t.name}</td><td>{t.role === "owner" ? "Owner" : t.isManager ? "Sales manager" : "Sales executive"}</td><td>{t.open}</td><td>{t.won}</td><td>{t.overdue}</td><td>{t.callsToday}</td></tr>
            ))}</tbody>
          </table>
        </div>
        <p className="s3-muted" style={{ marginTop: 8 }}>Add staff logins in <Link className="link" href="/admin/staff/">Staff</Link>. Commission terms and payouts stay in <Link className="link" href="/admin/crm/sales/">Commission settings</Link> until phase 5.</p>
      </section>
    </>
  );
}
