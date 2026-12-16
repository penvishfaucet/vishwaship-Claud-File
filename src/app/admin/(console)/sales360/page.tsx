import Link from "next/link";
import { OverviewExtras } from "@/components/crm-app/Home";
import { CrmHome } from "@/components/crm2/CrmHome";
import { ControlHome } from "@/components/crm2/ControlScreen";
import { quickMessages } from "@/server/crm/leads";
import { pageActor } from "@/server/sales360/actor";
import { bucketText, isMgr, kpis, leadTotals, namesOf, teamTable, workQueue } from "@/server/sales360/core";
import { initials, links, ordersText } from "@/server/sales360/view";
import { BOARD_STAGES, qualityLabel, stageLabel } from "@/lib/sales360";

export const dynamic = "force-dynamic";

/** Sales360 → Overview. Every number is counted from the live leads; nothing is typed in. */
export default async function Overview() {
  const a = await pageActor();
  const mgr = isMgr(a);
  const [k, team, queue, msgs, all] = await Promise.all([kpis(a), mgr ? teamTable(a) : Promise.resolve([]), workQueue(a, 5), quickMessages(), leadTotals(a)]);
  const top = queue[0];
  const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 1000) / 10}%` : "—");
  const monthName = (m: string) => new Date(`${m}-15T00:00:00Z`).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" });
  const lastDay = (m: string) => new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5, 7)), 0)).toISOString().slice(0, 10);
  const names = await namesOf(queue.map((q) => q.assignedTo));
  const max = Math.max(1, ...BOARD_STAGES.map((s) => k.byStage[s] ?? 0), k.byStage.closed ?? 0);
  const intro = msgs.find((m) => m.key === "intro")?.text ?? "";
  const tile = (n: number, label: string, href: string, warn = false) => <Link className={`s3-kpi ${warn && n ? "warn" : ""}`} href={href}><b>{n.toLocaleString("en-IN")}</b><span>{label}</span></Link>;
  if (a.s360 === "finance") return <div className="s3-card"><p>Finance sees totals in <Link className="link" href="/admin/sales360/reports/">Reports</Link> and <Link className="link" href="/admin/sales360/targets/">Targets</Link>; commission payouts are in the <Link className="link" href="/admin/crm/earnings/">Commission wallet</Link>.</p></div>;
  const rest = (
    <>
      <section className="s3-card" aria-label="All leads till today">
        <h2>{mgr ? "All leads till today" : "All my leads till today"}{all.first ? <span className="s3-muted" style={{ fontWeight: 400 }}> · since {all.first.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}</span> : null}</h2>
        <div className="s3-kpis" style={{ marginBottom: 0 }}>
          {tile(all.total, "Total leads came", "/admin/sales360/leads/?stage=all")}
          {tile(all.converted, `Converted · ${pct(all.converted, all.total)} of all`, "/admin/sales360/leads/?stage=converted")}
          {tile(all.open, "Still open", "/admin/sales360/leads/?stage=open")}
          {tile(all.closed, "Closed (not converted)", "/admin/sales360/leads/?stage=closed")}
          <div className="s3-kpi"><b>{all.contacted.toLocaleString("en-IN")}</b><span>Contacted · {pct(all.contacted, all.total)}</span></div>
          <div className="s3-kpi"><b>{all.last7.toLocaleString("en-IN")}</b><span>Last 7 days · yesterday {all.yesterday}</span></div>
        </div>
      </section>
      <div className="s3-kpis">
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
      <section className="s3-card" aria-label="Leads by month">
        <h2>Leads by month</h2>
        <div className="s3-wrap">
          <table className="s3-tbl">
            <thead><tr><th>Month received</th><th>Leads came</th><th>Contacted</th><th>Converted</th><th>Conversion</th><th>Still open</th><th>Closed</th></tr></thead>
            <tbody>
              {all.months.map((m) => (
                <tr key={m.month}><td><Link className="link" href={`/admin/sales360/reports/?from=${m.month}-01&to=${lastDay(m.month)}`}>{monthName(m.month)}</Link></td><td>{m.total}</td><td>{m.contacted}</td><td>{m.converted}</td><td>{pct(m.converted, m.total)}</td><td>{m.open}</td><td>{m.closed}</td></tr>
              ))}
              {all.months.length > 0 && <tr style={{ fontWeight: 700 }}><td>Total</td><td>{all.total}</td><td>{all.contacted}</td><td>{all.converted}</td><td>{pct(all.converted, all.total)}</td><td>{all.open}</td><td>{all.closed}</td></tr>}
              {!all.months.length && <tr><td colSpan={7} className="s3-muted">No leads yet.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="s3-muted" style={{ marginTop: 8 }}>Converted = first verified wallet recharge, counted in the month the lead came. Tap a month for its sources and campaigns.</p>
      </section>
      <OverviewExtras me={{ id: a.userId, name: a.name, role: a.s360 }} />
      {mgr && (
        <section className="s3-card" aria-label="Team performance">
          <h2>Team performance</h2>
          <div className="s3-wrap">
            <table className="s3-tbl">
              <thead><tr><th>Executive</th><th>Total leads</th><th>Open leads</th><th>Qualified (open)</th><th>Converted</th><th>Conversion</th><th>Overdue follow-ups</th><th>Calls today</th></tr></thead>
              <tbody>{team.map((t) => (
                <tr key={t.id}><td><Link className="link" href={`/admin/sales360/leads/?owner=${t.id}`}>{t.name}</Link>{t.isManager ? <span className="s3-pill navy" style={{ marginLeft: 6 }}>Manager</span> : null}</td>
                  <td>{t.total}</td><td>{t.open}</td><td>{t.qualified}</td><td>{t.converted}</td><td>{pct(t.converted, t.total)}</td><td style={t.overdue ? { color: "#b91c1c", fontWeight: 600 } : undefined}>{t.overdue}</td><td>{t.callsToday}</td></tr>
              ))}</tbody>
            </table>
          </div>
          <p className="s3-muted" style={{ marginTop: 8 }}>Converted = first verified wallet recharge. Recharge and commission per person: <Link className="link" href="/admin/sales360/targets/">Targets</Link>.</p>
        </section>
      )}
    </>
  );
  // a salesperson starts with today's work; the totals stay one tap away
  return mgr ? <><ControlHome />{rest}</> : <><CrmHome /><details className="c2-rest"><summary className="s3-btn">More numbers and reports</summary>{rest}</details></>;
}
