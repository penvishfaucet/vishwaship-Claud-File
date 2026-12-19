import Link from "next/link";
import { pageActor } from "@/server/sales360/actor";
import { rate, report } from "@/server/sales360/reports";

export const dynamic = "force-dynamic";

const rs = (p: number | null) => (p == null ? "—" : `₹${Math.round(p / 100).toLocaleString("en-IN")}`);

/** Sales360 → Reports (phase 6): what happened to the leads received in a date range. */
export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const a = await pageActor();
  const sp = await searchParams;
  const r = await report(a, sp.from, sp.to);
  const t = r.total;
  const qs = `from=${r.range.from}&to=${r.range.to}`;
  const table = (title: string, by: string, rows: Array<{ label: string; leads: number; contacted: number; qualified: number; quoted: number; won: number; converted: number; lost: number; junk: number; slaMissed: number; avgFirstMin: number }>) => (
    <section className="s3-card">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}><h2 style={{ margin: 0 }}>{title}</h2><a className="s3-btn" href={`/api/admin/sales360/report-csv/?${qs}&by=${by}`}>CSV</a></div>
      <div className="s3-wrap" style={{ marginTop: 8 }}>
        <table className="s3-tbl">
          <thead><tr><th>{title.replace("By ", "")}</th><th>Leads</th><th>Contacted</th><th>Potential+</th><th>Interested+</th><th>Converted</th><th>Closed</th><th>Junk</th><th>First response missed</th><th>Avg first response</th></tr></thead>
          <tbody>{rows.map((x) => (
            <tr key={x.label}><td>{x.label}</td><td>{x.leads}</td><td>{x.contacted} <span className="s3-muted">{rate(x.contacted, x.leads)}</span></td><td>{x.qualified} <span className="s3-muted">{rate(x.qualified, x.leads)}</span></td>
              <td>{x.quoted}</td><td>{x.converted} <span className="s3-muted">{rate(x.converted, x.leads)}</span></td><td>{x.lost}</td><td>{x.junk} <span className="s3-muted">{rate(x.junk, x.leads)}</span></td><td>{x.slaMissed}</td><td>{x.avgFirstMin ? `${x.avgFirstMin} min` : "—"}</td></tr>
          ))}{!rows.length && <tr><td colSpan={10} className="s3-muted">No leads in these dates.</td></tr>}</tbody>
        </table>
      </div>
    </section>
  );
  return (
    <>
      <div className="s3-top">
        <div><h2 style={{ margin: 0 }}>Reports</h2><p className="s3-sub">Leads received {r.range.from} to {r.range.to}{a.s360 === "executive" ? " · your leads" : ""} · stage as of today</p></div>
        <form className="row wrap" style={{ gap: 6, alignItems: "flex-end" }} action="/admin/sales360/reports/">
          <label className="col small" style={{ gap: 2 }}>From<input className="input" type="date" name="from" defaultValue={r.range.from} /></label>
          <label className="col small" style={{ gap: 2 }}>To<input className="input" type="date" name="to" defaultValue={r.range.to} /></label>
          <button className="s3-btn">Show</button>
          <Link className="s3-btn" href="/admin/sales360/reports/">This month</Link>
          <Link className="s3-btn" href="/admin/sales360/reports/?from=2020-01-01">All time</Link>
        </form>
      </div>
      <div className="s3-kpis">
        <div className="s3-kpi"><b>{t.leads}</b><span>Leads</span></div>
        <div className="s3-kpi"><b>{rate(t.contacted, t.leads)}</b><span>Contacted ({t.contacted})</span></div>
        <div className="s3-kpi"><b>{rate(t.qualified, t.leads)}</b><span>Potential or further ({t.qualified})</span></div>
        <div className="s3-kpi"><b>{rate(t.converted, t.leads)}</b><span>Converted ({t.converted})</span></div>
        <div className={`s3-kpi ${t.slaMissed ? "warn" : ""}`}><b>{t.slaMissed}</b><span>First response missed</span></div>
        <div className="s3-kpi"><b>{t.avgFirstMin ? `${t.avgFirstMin} min` : "—"}</b><span>Avg first response</span></div>
        {a.s360 !== "executive" && <div className="s3-kpi"><b>{r.spendSynced ? rs(r.spendTotal) : "—"}</b><span>Meta ad spend{r.gstIncluded ? " incl. GST" : ""}</span></div>}
        {a.s360 !== "executive" && <div className="s3-kpi"><b>{r.spendSynced && t.converted ? rs(Math.round(r.spendTotal / t.converted)) : "—"}</b><span>Ad cost per converted customer (all leads)</span></div>}
      </div>
      <section className="s3-card">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}><h2 style={{ margin: 0 }}>By date</h2><a className="s3-btn" href={`/api/admin/sales360/report-csv/?${qs}&by=day`}>CSV</a></div>
        <div className="s3-wrap" style={{ marginTop: 8 }}>
          <table className="s3-tbl">
            <thead><tr><th>Date</th><th>Leads</th><th>Potential+</th><th>Converted</th><th>Junk</th><th>Came from</th></tr></thead>
            <tbody>{r.byDay.map((d) => (
              <tr key={d.day}><td style={{ whiteSpace: "nowrap" }}>{new Date(`${d.day}T00:00:00Z`).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })}</td><td><b>{d.leads}</b></td><td>{d.qualified}</td><td>{d.converted}</td><td>{d.junk}</td>
                <td>{d.campaigns.map((c) => <div key={c.name}>{c.name}: <b>{c.n}</b></div>)}</td></tr>
            ))}{!r.byDay.length && <tr><td colSpan={6} className="s3-muted">No leads in these dates.</td></tr>}</tbody>
          </table>
        </div>
      </section>
      <section className="s3-card">
        <h2>By business category</h2>
        <p className="s3-muted" style={{ marginTop: 0 }}>From the lead form answers. Recharge = all verified recharges of the converted customers.</p>
        <div className="s3-wrap">
          <table className="s3-tbl">
            <thead><tr><th>Category</th><th>Leads</th><th>Converted</th><th>Conversion</th><th>Junk %</th><th>Recharge volume</th></tr></thead>
            <tbody>{[...r.byBusiness, ...r.byChannel.map((x) => ({ ...x, label: `Sells on: ${x.label}` })), ...r.byShip.map((x) => ({ ...x, label: `Ships: ${x.label}` }))].map((x, i) => (
              <tr key={`${i}-${x.label}`}><td>{x.label}</td><td>{x.leads}</td><td>{x.converted}</td><td>{rate(x.converted, x.leads)}</td><td>{rate(x.junk, x.leads)}</td><td>{rs(Number(x.rechargePaise))}</td></tr>
            ))}{!r.byBusiness.length && <tr><td colSpan={6} className="s3-muted">No leads in these dates.</td></tr>}</tbody>
          </table>
        </div>
      </section>
      {table("By source", "source", r.bySource)}
      {a.s360 !== "finance" && a.s360 !== "executive" && table("By owner", "owner", r.byOwner)}
      <section className="s3-card">
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}><h2 style={{ margin: 0 }}>By campaign</h2><a className="s3-btn" href={`/api/admin/sales360/report-csv/?${qs}&by=campaign`}>CSV</a></div>
        <div className="s3-wrap" style={{ marginTop: 8 }}>
          <table className="s3-tbl">
            <thead><tr><th>Campaign</th><th>Leads</th><th>Qualified</th><th>Converted</th><th>Junk</th><th>Recharge</th>{a.s360 !== "executive" && <><th>Spend</th><th>Per lead</th><th>Per qualified</th><th>Per converted</th></>}</tr></thead>
            <tbody>{r.byCampaign.map((c) => (
              <tr key={c.key}><td>{c.key}</td><td>{c.leads}</td><td>{c.qualified}</td><td>{c.converted}</td><td>{c.junk}</td><td>{rs(Number(c.rechargePaise))}</td>
                {a.s360 !== "executive" && <><td>{rs(c.costPaise)}</td><td>{rs(c.perLead)}</td><td>{rs(c.perQualified)}</td><td>{rs(c.perConverted)}</td></>}</tr>
            ))}{!r.byCampaign.length && <tr><td colSpan={10} className="s3-muted">No campaign leads in these dates.</td></tr>}</tbody>
          </table>
        </div>
        <p className="s3-muted" style={{ marginTop: 8 }}>{r.spendSynced ? `Spend is read from your Meta ad account per campaign${r.gstIncluded ? ", plus 18% GST" : " (GST is your input credit, so not added)"}.` : <>Spend per campaign appears once <Link className="link" href="/admin/services/">Meta Ads spend</Link> is connected (checked every 6 hours).</>} Wallet recharges are customer deposits, not revenue, and are never used as ad return.</p>
      </section>
      <section className="s3-card">
        <h2>Why leads were closed</h2>
        {r.lost.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{r.lost.map((x) => <li key={x.label}>{x.label}: <b>{x.n}</b> ({rate(x.n, t.lost)})</li>)}</ul> : <p className="s3-muted">No closed leads in these dates.</p>}
      </section>
    </>
  );
}
