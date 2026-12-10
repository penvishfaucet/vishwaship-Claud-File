import Link from "next/link";
import { redirect } from "next/navigation";
import { MappingForm, MetaActions } from "@/components/sales360/S360Client";
import { pageActor } from "@/server/sales360/actor";
import { isMgr } from "@/server/sales360/core";
import { CRM_FIELD_OPTIONS, mappingRows, metaBreakdown, metaCounts, metaStatus, recentEvents } from "@/server/sales360/meta";
import { capiStatus } from "@/server/sales360/capi";
import { istShort } from "@/lib/crm";

export const dynamic = "force-dynamic";

const STATUS: Record<string, { label: string; tone: string }> = {
  queued: { label: "Queued", tone: "blue" }, created: { label: "New lead", tone: "green" }, merged: { label: "Added to existing lead", tone: "orange" },
  duplicate: { label: "Already in CRM", tone: "grey" }, failed: { label: "Failed — retrying", tone: "red" }, dead: { label: "Failed", tone: "red" },
};

/** Sales360 → Meta ads (design p.14, p.17): connection, results by campaign / form, ingestion log, field mapping. */
export default async function MetaAds() {
  const a = await pageActor();
  if (!isMgr(a)) redirect("/admin/sales360/");
  const [st, c, camps, forms, events, mapping, capi] = await Promise.all([metaStatus(), metaCounts(), metaBreakdown("campaign"), metaBreakdown("form"), recentEvents(), mappingRows(), capiStatus()]);
  const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : "—");
  const table = (rows: typeof camps, title: string) => (
    <div className="s3-wrap">
      <table className="s3-tbl">
        <thead><tr><th>{title}</th><th>Leads</th><th>Qualified</th><th>Customers</th><th>Converted</th><th>Junk</th><th>Avg score</th></tr></thead>
        <tbody>{rows.map((r) => (
          <tr key={`${r.name}-${r.id}`}><td>{r.name}{r.id ? <div className="s3-muted">ID {r.id}</div> : null}</td><td>{r.leads}</td><td>{r.qualified} <span className="s3-muted">({pct(r.qualified, r.leads)})</span></td><td>{r.won}</td><td>{r.converted} <span className="s3-muted">({pct(r.converted, r.leads)})</span></td><td>{r.junk}</td><td>{r.avgScore}</td></tr>
        ))}{!rows.length && <tr><td colSpan={7} className="s3-muted">No Meta leads in the last 90 days.</td></tr>}</tbody>
      </table>
    </div>
  );
  return (
    <>
      <div className="s3-top">
        <div><h2 style={{ margin: 0 }}>Meta Ads integration</h2><p className="s3-sub">Facebook &amp; Instagram Instant Forms → Sales360 leads</p></div>
        <Link className="s3-btn" href="/admin/services/">Connection settings</Link>
      </div>
      <section className="s3-card" aria-label="Connection">
        <h2>Lead sync</h2>
        <p className="row wrap" style={{ gap: 6, margin: "0 0 10px" }}>
          <span className={`s3-pill ${st.on ? "green" : "red"}`}>{st.on ? "Connected" : st.configured ? "Saved but OFF" : "Not connected"}</span>
          <span className={`s3-pill ${st.webhook ? "green" : "orange"}`}>{st.webhook ? "Instant webhook ready" : "No webhook — 5-minute check only"}</span>
          {st.lastPoll && <span className="s3-pill grey">Last check {istShort(st.lastPoll)}</span>}
        </p>
        {!st.on && <p className="s3-note">Leads cannot come in automatically yet. In <Link className="link" href="/admin/services/">API Keys &amp; Services → Meta Lead Ads</Link> enter the Facebook Page ID and a system-user token (leads_retrieval), add the App secret and a verify token for the instant webhook, then Test connection and turn it ON. Nothing on this page is made up while it is off.</p>}
        <MetaActions on={st.on} failed={c.failed} />
      </section>
      <div className="s3-kpis">
        <div className="s3-kpi"><b>{c.received}</b><span>Lead IDs received this month</span></div>
        <div className="s3-kpi"><b>{c.created}</b><span>New leads created</span></div>
        <div className="s3-kpi"><b>{c.merged}</b><span>Same person / already in CRM</span></div>
        <div className={`s3-kpi ${c.failed ? "warn" : ""}`}><b>{c.failed}</b><span>Failed</span></div>
        <div className="s3-kpi"><b>{c.qualified}</b><span>Qualified (this month&apos;s Meta leads)</span></div>
        <div className="s3-kpi"><b>{c.converted}</b><span>Converted (first verified recharge)</span></div>
      </div>
      <section className="s3-card"><h2>Campaign performance (last 90 days)</h2>{table(camps, "Campaign")}
        <p className="s3-muted" style={{ marginTop: 8 }}>Counted from the leads in the CRM. Spend and cost per lead / qualified / customer per campaign: <Link className="link" href="/admin/sales360/reports/">Reports</Link>. Wallet deposits are never counted as ad revenue.</p></section>
      <section className="s3-card"><h2>By lead form</h2>{table(forms, "Form")}</section>
      <section className="s3-card" aria-label="Field mapping">
        <h2>Lead form field mapping</h2>
        <p className="s3-muted" style={{ marginTop: -4 }}>Which form question fills which CRM field. Every answer is also kept on the lead exactly as asked. Recommended short form: full name, business name, mobile, monthly orders, selling channels, B2B / B2C, main challenge.</p>
        <MappingForm rows={mapping.rows} fields={CRM_FIELD_OPTIONS} />
      </section>
      <section className="s3-card" aria-label="Ingestion log">
        <h2>Ingestion log</h2>
        <div className="s3-wrap">
          <table className="s3-tbl">
            <thead><tr><th>Received</th><th>Meta lead ID</th><th>Via</th><th>Result</th><th>Tries</th><th>Lead</th></tr></thead>
            <tbody>{events.map((e) => (
              <tr key={e.id}><td>{istShort(e.receivedAt)}{e.seenCount > 1 ? <div className="s3-muted">seen {e.seenCount}×</div> : null}</td><td><code>{e.metaLeadId}</code></td><td>{e.via}</td>
                <td><span className={`s3-pill ${STATUS[e.status]?.tone ?? "grey"}`}>{STATUS[e.status]?.label ?? e.status}</span>{e.error ? <div className="s3-muted" style={{ color: "#b91c1c" }}>{e.error}</div> : null}</td>
                <td>{e.attempts}</td><td>{e.leadId ? <Link className="link" href={`/admin/sales360/lead/${e.leadId}/`}>Open</Link> : "—"}</td></tr>
            ))}{!events.length && <tr><td colSpan={6} className="s3-muted">Nothing received yet.</td></tr>}</tbody>
          </table>
        </div>
      </section>
      <section className="s3-card" aria-label="Conversions API"><h2>CRM feedback to Meta (Conversions API)</h2>
        <p className="row wrap" style={{ gap: 6, margin: "0 0 8px" }}><span className={`s3-pill ${capi.on ? "green" : "grey"}`}>{capi.on ? "ON" : capi.configured ? "Saved but OFF" : "Not connected"}</span>
          {capi.counts.map((x) => <span key={`${x.event}-${x.status}`} className={`s3-pill ${x.status === "sent" ? "blue" : "red"}`}>{x.event === "qualified" ? "Qualified" : "Converted"} {x.status}: {x.n}</span>)}</p>
        {capi.lastError && <p className="s3-muted" style={{ color: "#b91c1c" }}>Last error: {capi.lastError.error}</p>}
        <p className="s3-muted">When an Instant Form lead becomes Qualified, and when it becomes a Converted customer, Meta is told — only Meta&apos;s lead ID and the event, never names, phones, KYC or money. {capi.on ? "" : <>Connect it in <Link className="link" href="/admin/services/">API Keys &amp; Services → Meta Conversions API (CRM)</Link>.</>}</p></section>
    </>
  );
}
