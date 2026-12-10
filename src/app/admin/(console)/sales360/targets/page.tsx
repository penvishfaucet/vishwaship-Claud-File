import Link from "next/link";
import { TargetsForm } from "@/components/sales360/S360Phase5";
import { pageActor } from "@/server/sales360/actor";
import { isMgr } from "@/server/sales360/core";
import { board } from "@/server/sales360/targets";
import { monthOf, nextMonth, pct, prevMonth } from "@/lib/sales360-targets";

export const dynamic = "force-dynamic";

const rs = (paise: number) => `₹${Math.round(paise / 100).toLocaleString("en-IN")}`;
const monthName = (m: string) => new Date(`${m}-15T00:00:00+05:30`).toLocaleDateString("en-IN", { month: "long", year: "numeric", timeZone: "Asia/Kolkata" });

/** Sales360 → Targets (design p.13): my verified progress, the leaderboard and (managers) the targets. */
export default async function Targets({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const a = await pageActor();
  const sp = await searchParams;
  const month = monthOf(sp.m ?? new Date());
  const current = month === monthOf(new Date());
  const mgr = isMgr(a);
  const b = await board(a, month);
  const me = b.me;
  const card = (label: string, done: number, target: number, fmt: (n: number) => string, unit: string) => {
    const p = pct(done, target);
    return (
      <div className="s3-kpi">
        <span>{label}</span>
        <b>{fmt(done)}{target ? <small style={{ fontWeight: 400 }}> / {fmt(target)}</small> : null}</b>
        {p !== null ? <><div className="s3-prog" role="progressbar" aria-valuenow={p} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${p}%` }} /></div><span>{done >= target ? "Target reached 🎉" : `${fmt(target - done)} ${unit} remaining · ${p}%`}</span></> : <span>No target set</span>}
      </div>
    );
  };
  return (
    <>
      <div className="s3-top">
        <div><h2 style={{ margin: 0 }}>{me ? "My sales performance" : "Sales targets"}</h2><p className="s3-sub">{me ? `${me.name} · ` : ""}{monthName(month)}</p></div>
        <div className="row wrap" style={{ gap: 6 }}>
          <Link className="s3-btn" href={`/admin/sales360/targets/?m=${prevMonth(month)}`}>‹ {monthName(prevMonth(month))}</Link>
          {!current && <Link className="s3-btn" href="/admin/sales360/targets/">This month</Link>}
          {month > monthOf(new Date()) ? null : <Link className="s3-btn" href={`/admin/sales360/targets/?m=${nextMonth(month)}`}>{monthName(nextMonth(month))} ›</Link>}
        </div>
      </div>
      {me && (
        <div className="s3-kpis">
          {current && card("Calls today", me.callsToday, me.targets.callsPerDay, String, "calls")}
          {card("Qualified leads", me.qualified, me.targets.qualified, String, "leads")}
          {card("Conversions", me.conversions, me.targets.conversions, String, "conversions")}
          {card("Recharge from my customers", me.rechargePaise, me.targets.rechargePaise, rs, "")}
          <div className="s3-kpi"><span>Commission earned this month</span><b>{rs(me.earnedThisMonth)}</b><span><Link className="link" href="/admin/crm/earnings/">Commission wallet →</Link></span></div>
        </div>
      )}
      <section className="s3-card" aria-label="Leaderboard">
        <h2>Team leaderboard</h2>
        <div className="s3-wrap">
          <table className="s3-tbl">
            <thead><tr><th>#</th><th>Executive</th><th>Calls ({current ? "today" : "month"})</th><th>Qualified</th><th>Conversions</th>{mgr && <th>Recharge</th>}{mgr && <th>Commission</th>}<th>Target progress</th></tr></thead>
            <tbody>{b.rows.map((r, i) => (
              <tr key={r.userId} style={r.userId === a.userId ? { background: "#fff7ef" } : undefined}>
                <td>{String(i + 1).padStart(2, "0")}</td><td>{r.name}{r.isManager ? <span className="s3-muted"> · manager</span> : null}</td>
                <td>{current ? r.callsToday : r.callsMonth}{current && r.targets.callsPerDay ? <span className="s3-muted"> / {r.targets.callsPerDay}</span> : null}</td>
                <td>{r.qualified}{r.targets.qualified ? <span className="s3-muted"> / {r.targets.qualified}</span> : null}</td>
                <td>{r.conversions}{r.targets.conversions ? <span className="s3-muted"> / {r.targets.conversions}</span> : null}</td>
                {mgr && <td>{rs(r.rechargePaise)}{r.targets.rechargePaise ? <span className="s3-muted"> / {rs(r.targets.rechargePaise)}</span> : null}</td>}
                {mgr && <td>{rs(r.earnedThisMonth)}</td>}
                <td>{r.progress === null ? <span className="s3-muted">no target</span> : `${r.progress}%`}</td>
              </tr>
            ))}{!b.rows.length && <tr><td colSpan={8} className="s3-muted">No sales staff yet.</td></tr>}</tbody>
          </table>
        </div>
        <p className="s3-muted" style={{ marginTop: 8 }}>Counted from records only: calls logged in Sales360, leads moved to Qualified or later, customers whose first recharge was verified, and credited wallet recharges of each person&apos;s own customers. Commission is the profit-share wallet — it is paid only from Vishwaship&apos;s real profit on delivered shipments.</p>
      </section>
      {mgr && (month >= monthOf(new Date())) && (
        <section className="s3-card" aria-label="Manage targets">
          <h2>Manage targets — {monthName(month)}</h2>
          <TargetsForm month={month} people={b.rows.map((r) => ({ key: r.userId, label: r.name }))}
            current={Object.fromEntries([["", b.team], ...b.rows.map((r) => [r.userId, r.targets])])} />
        </section>
      )}
    </>
  );
}
