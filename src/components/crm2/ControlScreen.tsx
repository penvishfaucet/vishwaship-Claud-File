"use client";
import Link from "next/link";
import { useState } from "react";
import { ToastHost, fmtTime, mins, rupees, useToast } from "@/components/crm-app/ui";
import { pad2 } from "@/lib/crm2";
import type { ControlData, FunnelData } from "@/server/crm2/control";
import type { DaySummary } from "@/server/crm2/work";
import { flowPost, useFlow } from "./api";

const WORK: Record<string, [string, string]> = { active: ["Working", "green"], paused: ["Paused", "orange"], ended: ["Finished", "grey"], not_started: ["Not started", "grey"] };
/** What needs attention. Every line opens the leads it was counted from. */
export function Attention({ d }: { d: ControlData }) {
  return (
    <section className="c2-card" aria-label="Attention required"><h3>Attention required</h3>
      {d.alerts.length ? <div className="c2-list">{d.alerts.map((a) => <Link key={a.key} className={`c2-line ${a.tone}`} href={a.href}><span><b>{a.label}</b><small>{a.hint}</small></span><b>{a.n} ›</b></Link>)}</div> : <p className="c2-mut">Nothing needs your attention now.</p>}
    </section>
  );
}
export function ControlHome() {
  const { data: d, err } = useFlow<ControlData>("control", {}, 60_000);
  if (!d) return <div className="ca c2"><p className="c2-mut">{err ?? "Loading…"}</p></div>;
  return <div className="ca c2"><Cards d={d} /><Attention d={d} /><p><Link className="c2-btn c2-open" href="/admin/sales360/control/">Open Sales control ›</Link></p></div>;
}
function Cards({ d }: { d: ControlData }) { return <div className="c2-grid cards">{d.cards.map((c) => <Link key={c.key} className="c2-kpi" href={c.href}><b>{c.n.toLocaleString("en-IN")}</b><span>{c.label}</span></Link>)}</div>; }

export function ControlScreen() { return <ToastHost><div className="ca c2"><Control /></div></ToastHost>; }
function Control() {
  const { data: d, err, reload } = useFlow<ControlData>("control", {}, 60_000);
  const toast = useToast();
  if (!d) return <p className="c2-mut">{err ?? "Loading…"}</p>;
  const team = async (id: string, old: string, v: string) => { if (v.trim() === old) return; try { await flowPost({ op: "team", userId: id, team: v }); toast("Team saved"); void reload(); } catch (e) { toast((e as Error).message); } };
  return (
    <>
      <div className="c2-row sp"><h2 className="c2-h">Sales control</h2><span className="c2-mut">{d.syncAt ? `Customer status updated ${fmtTime(d.syncAt)}` : ""}</span></div>
      <Cards d={d} />
      <Attention d={d} />
      <h3 className="c2-h">Team today</h3>
      <div className="c2-team">
        {d.rows.map((r) => { const [w, tone] = WORK[r.work] ?? WORK.not_started; return (
          <details key={r.id} className="c2-card"><summary><div className="c2-row sp"><b className="c2-name">{r.name}</b><span className={`c2-pill ${tone}`}>{w}</span></div>
            <div className="c2-stats">{[["Assigned", r.assigned], ["Processed", r.processed], ["Connected", r.connected], ["Overdue", r.overdue], ["Recharged", r.recharged], ["Booked", r.booked]].map(([t, n]) => <span key={t} className={t === "Overdue" && Number(n) ? "c2-red" : ""}><b>{n}</b>{t}</span>)}</div></summary>
            <dl className="c2-dl">
              {([["New leads", r.fresh], ["Calls logged today", r.calls], ["WhatsApp today", r.whatsapp], ["Skipped today", r.skips], ["Converted today", r.convertedToday], ["First booking pending", r.firstBooking], ["First sign-in", r.login ? fmtTime(r.login) : "Not today"], ["Last seen", r.seen ? fmtTime(r.seen) : "—"], ["Active in CRM", mins(r.activeMin)]] as Array<[string, string | number]>).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
            </dl>
            <label className="c2-lab" htmlFor={`tm-${r.id}`}>Team name (for reports)</label><input id={`tm-${r.id}`} defaultValue={r.team} maxLength={40} onBlur={(e) => void team(r.id, r.team, e.target.value)} />
            <div className="c2-three"><Link className="c2-btn" href={`/admin/sales360/leads/?stage=open&owner=${r.id}`}>Leads</Link><Link className="c2-btn" href={`/admin/sales360/day/?user=${r.id}`}>Day summary</Link><Link className="c2-btn" href={`/admin/sales360/crm/team/${r.id}/`}>Full profile</Link></div>
          </details>); })}
        {!d.rows.length && <p className="c2-empty">No salesperson has leads yet.</p>}
      </div>
      <p className="c2-mut">Calls are the ones salespeople saved. Phone call length and recordings are not available. Recharged and Booked come from the wallet and shipments.</p>
      <Funnel />
    </>
  );
}

const PERIODS = [["today", "Today"], ["7d", "Last 7 days"], ["month", "This month"], ["last_month", "Last month"], ["custom", "Dates"]] as const;
export function Funnel() {
  const [by, setBy] = useState("all"), [period, setPeriod] = useState("month"), [from, setFrom] = useState(""), [to, setTo] = useState("");
  const ready = period !== "custom" || (from && to);
  const { data: d, err } = useFlow<FunnelData>(ready ? "funnel" : null, { by, period, from: period === "custom" ? from : "", to: period === "custom" ? to : "" });
  const csv = () => {
    if (!d) return;
    const q = (x: string | number) => { const t = String(x); return `"${(/^[=+\-@]/.test(t) ? `'${t}` : t).replace(/"/g, '""')}"`; };
    const a = document.createElement("a");
    a.href = URL.createObjectURL(new Blob(["﻿" + [["", ...d.steps], ...d.rows.map((r) => [r.label, ...r.v])].map((r) => r.map(q).join(",")).join("\r\n")], { type: "text/csv" }));
    a.download = `sales-funnel-${by}.csv`; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  const max = d && d.rows.length === 1 ? Math.max(1, d.rows[0].v[0]) : 1;
  return (
    <section className="c2-card" aria-label="Conversion funnel">
      <div className="c2-row sp"><h3>Conversion funnel</h3><button type="button" className="c2-btn sm" disabled={!d?.rows.length} onClick={csv}>Export CSV</button></div>
      <div className="c2-two"><select aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value)}>{PERIODS.map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select>
        <select aria-label="Show by" value={by} onChange={(e) => setBy(e.target.value)}>{[["all", "Total"], ["person", "By salesperson"], ["team", "By team"], ["source", "By source"], ["campaign", "By campaign"], ["business", "By business type"]].map(([k, t]) => <option key={k} value={k}>{t}</option>)}</select></div>
      {period === "custom" && <div className="c2-two"><input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} /><input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} /></div>}
      {!ready ? <p className="c2-mut">Pick both dates.</p> : !d ? <p className="c2-mut">{err ?? "Loading…"}</p> : !d.rows.length ? <p className="c2-empty">No leads in this period.</p> : d.by === "all" ? (
        <div className="c2-fun">{d.steps.map((s, i) => <div key={s}><span>{s}</span><i><em style={{ width: `${Math.round((d.rows[0].v[i] / max) * 100)}%` }} /></i><b>{d.rows[0].v[i]}</b></div>)}</div>
      ) : (
        <div className="c2-scroll"><table className="s3-tbl"><thead><tr><th />{d.steps.map((s) => <th key={s}>{s}</th>)}</tr></thead><tbody>{d.rows.map((r) => <tr key={r.label}><td><b>{r.label}</b></td>{r.v.map((x, i) => <td key={i}>{x}</td>)}</tr>)}</tbody></table></div>
      )}
      <p className="c2-mut">Leads that came in this period and how far they have reached until today.</p>
    </section>
  );
}

/** End of the day: what the salesperson reported and what the system verified are shown apart. */
export function DayScreen({ user, today }: { user: string; today: string }) {
  const [day, setDay] = useState(today);
  const { data: d, err } = useFlow<DaySummary>("day", { user, day });
  return (
    <div className="ca c2">
      <div className="c2-row sp"><h2 className="c2-h">Day summary</h2><input type="date" aria-label="Day" value={day} max={today} style={{ width: "auto" }} onChange={(e) => e.target.value && setDay(e.target.value)} /></div>
      {!d ? <p className="c2-mut">{err ?? "Loading…"}</p> : (
        <>
          <section className="c2-card"><h3>{d.name}: reported by the salesperson</h3><Nums v={[["Leads assigned", d.reported.assigned], ["Customers worked on", d.reported.processed], ["Calls", d.reported.calls], ["Connected", d.reported.connected], ["WhatsApp sent", d.reported.whatsapp], ["Interested", d.reported.interested], ["Follow-ups done", d.reported.followupsDone], ["Follow-ups set", d.reported.followupsSet], ["Skipped", d.reported.skipped]]} /></section>
          <section className="c2-card ok"><h3>Verified by the system</h3><Nums v={[["WhatsApp by business number", d.verified.whatsapp], ["Accounts created", d.verified.accounts], ["KYC done", d.verified.kyc], ["Converted", d.verified.converted], ["First shipments", d.verified.firstShipments], ["Recharges", rupees(d.verified.rechargePaise)]]} /></section>
          {d.results.length > 0 && <section className="c2-card"><h3>Call outcomes</h3><div className="c2-list">{d.results.map((r) => <div key={r.label} className="c2-line"><span>{r.label}</span><b>{r.n}</b></div>)}</div></section>}
          {day === today && <p className={`c2-note ${d.overdue ? "red" : ""}`}>{d.pending ? `${d.pending} customer${d.pending === 1 ? " is" : "s are"} still pending today${d.overdue ? `, ${d.overdue} of them overdue` : ""}. They stay in the list tomorrow.` : "Nothing is pending today. 🎉"}</p>}
        </>
      )}
    </div>
  );
}
const Nums = ({ v }: { v: Array<[string, number | string]> }) => <dl className="c2-dl">{v.map(([k, n]) => <div key={k}><dt>{k}</dt><dd>{n}</dd></div>)}</dl>;
