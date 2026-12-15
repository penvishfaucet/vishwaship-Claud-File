import Link from "next/link";
import { OverviewExtras } from "@/components/crm-app/Home";
import { quickMessages } from "@/server/crm/leads";
import { pageActor } from "@/server/sales360/actor";
import { bucketText, isMgr, kpis, namesOf, teamTable, workQueue } from "@/server/sales360/core";
import { initials, links, ordersText } from "@/server/sales360/view";
import { BOARD_STAGES, qualityLabel, stageLabel } from "@/lib/sales360";

export const dynamic = "force-dynamic";

/** Sales360 → Overview. Every number is counted from the live leads; nothing is typed in. */
export default async function Overview() {
  const a = await pageActor();
  const mgr = isMgr(a);
  const [k, team, queue, msgs] = await Promise.all([kpis(a), mgr ? teamTable(a) : Promise.resolve([]), workQueue(a, 5), quickMessages()]);
  const top = queue[0];
  const names = await namesOf(queue.map((q) => q.assignedTo));
  const max = Math.max(1, ...BOARD_STAGES.map((s) => k.byStage[s] ?? 0), k.byStage.closed ?? 0);
  const intro = msgs.find((m) => m.key === "intro")?.text ?? "";
  const tile = (n: number, label: string, href: string, warn = false) => <Link className={`s3-kpi ${warn && n ? "warn" : ""}`} href={href}><b>{n.toLocaleString("en-IN")}</b><span>{label}</span></Link>;
  if (a.s360 === "finance") return <div className="s3-card"><p>Finance sees totals in <Link className="link" href="/admin/sales360/reports/">Reports</Link> and <Link className="link" href="/admin/sales360/targets/">Targets</Link>; commission payouts are in the <Link className="link" href="/admin/crm/earnings/">Commission wallet</Link>.</p></div>;
  return (
    <>
      <div className="s3-kpis">
        {tile(k.total, mgr ? "Total leads" : "My leads", "/admin/sales360/leads/")}
        {tile(k.newToday, "New today", "/admin/sales360/leads/?view=new")}
        {mgr ? tile(k.unassigned, "Unassigned", "/admin/sales360/leads/?view=unassigned", true) : tile(k.callsToday, "Calls today", "/admin/sales360/tasks/")}
        {tile(k.slaLate, "First response overdue", "/admin/sales360/leads/?view=sla", true)}
        {tile(k.dueToday, "Follow-ups due today", "/admin/sales360/leads/?view=due", true)}
        {tile(k.convertedMonth, "Converted this month", "/admin/sales360/leads/?stage=converted")}
      </div>
      <div className="s3-grid two">
        <section className="s3-card" aria-label="Next best action">
          <h2>Your next action</h2>
          {top ? (
            <div className="row wrap" style={{ gap: 10, alignItems: "center" }}>
              <span className="s3-av">{initials(top.name)}</span>
              <div style={{ flex: 1, minWidth: 160 }}>
                <b>{top.name}</b>{top.company ? ` · ${top.company}` : ""}
                <div className="s3-muted">{bucketText(top)} · {ordersText(top)} orders/mo · {qualityLabel(top.quality)}{mgr && top.assignedTo !== a.userId ? ` · ${top.assignedTo ? names.get(top.assignedTo) : "Unassigned"}` : ""}</div>
              </div>
              {links(top, intro).tel && <a className="s3-btn pri" href={links(top, intro).tel}>Call now</a>}
              <Link className="s3-btn" href={`/admin/sales360/lead/${top.id}/`}>Open</Link>
            </div>
          ) : <p className="s3-muted">Nothing due right now. New leads and follow-ups show up here.</p>}
          {queue.length > 1 && <p className="s3-muted" style={{ marginTop: 10 }}>{queue.length - 1} more in <Link className="link" href="/admin/sales360/tasks/">My tasks</Link>.</p>}
        </section>
        <section className="s3-card" aria-label="Lead funnel">
          <h2>Lead funnel (current stage)</h2>
          <div className="s3-funnel">
            {[...BOARD_STAGES, "closed" as const].map((s) => (
              <Link key={s} className="r" href={`/admin/sales360/leads/?stage=${s}`}>
                <span>{stageLabel(s)}</span><span className="t"><i style={{ width: `${Math.round(((k.byStage[s] ?? 0) / max) * 100)}%` }} /></span><b>{k.byStage[s] ?? 0}</b>
              </Link>
            ))}
          </div>
        </section>
      </div>
      <OverviewExtras me={{ id: a.userId, name: a.name, role: a.s360 }} />
      {mgr && (
        <section className="s3-card" aria-label="Team performance">
          <h2>Team performance</h2>
          <div className="s3-wrap">
            <table className="s3-tbl">
              <thead><tr><th>Executive</th><th>Open leads</th><th>Qualified (open)</th><th>Customers</th><th>Converted</th><th>Overdue follow-ups</th><th>Calls today</th></tr></thead>
              <tbody>{team.map((t) => (
                <tr key={t.id}><td><Link className="link" href={`/admin/sales360/leads/?owner=${t.id}`}>{t.name}</Link>{t.isManager ? <span className="s3-pill navy" style={{ marginLeft: 6 }}>Manager</span> : null}</td>
                  <td>{t.open}</td><td>{t.qualified}</td><td>{t.won}</td><td>{t.converted}</td><td style={t.overdue ? { color: "#b91c1c", fontWeight: 600 } : undefined}>{t.overdue}</td><td>{t.callsToday}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <p className="s3-muted" style={{ marginTop: 8 }}>Converted = first verified wallet recharge. Recharge and commission per person: <Link className="link" href="/admin/sales360/targets/">Targets</Link>.</p>
        </section>
      )}
    </>
  );
}
