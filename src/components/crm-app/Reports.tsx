"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from "react";
import { CrmLink as Link } from "./ui";
import { useSearchParams } from "next/navigation";
import { PERIODS } from "@/lib/crm-app";
import { type Me, Chips, Loading, Tag, isAdmin, mins, post, rupees, useAct, useView } from "./ui";
import { Table } from "./Team";

const EXEC_REPORTS = ["activity", "calls", "whatsapp", "followups", "recharges", "commission", "attendance", "commitments", "missing_summaries", "overdue", "untouched", "meetings", "funnel", "onboarding"];

export function ReportList({ me }: { me: Me }) {
  const v = useView("reports");
  const admin = isAdmin(me);
  return (
    <>
      <div className="ca-grid">
        <Link href="/crm/daily/" className="ca-tile"><div className="v">📋</div><div className="l">Daily report</div></Link>
        <Link href="/crm/leaderboard/" className="ca-tile"><div className="v">🏆</div><div className="l">Leaderboard</div></Link>
        {admin && <Link href="/crm/attendance/" className="ca-tile"><div className="v">🕘</div><div className="l">Attendance</div></Link>}
        {admin && <Link href="/crm/timeline/" className="ca-tile"><div className="v">🧾</div><div className="l">Activity timeline</div></Link>}
      </div>
      <div className="ca-sec">Reports</div>
      {!v.data ? <Loading err={v.err} /> : (
        <div className="ca-list">
          {v.data.filter((r: any) => admin || EXEC_REPORTS.includes(r.key)).map((r: any) => <Link key={r.key} href={`/crm/reports/${r.key}/`} className="ca-item"><div className="t"><span>{r.label}</span><span>›</span></div></Link>)}
        </div>
      )}
    </>
  );
}

export function ReportView({ me, rkey }: { me: Me; rkey: string }) {
  const sp = useSearchParams();
  const [period, setPeriod] = useState(sp?.get("period") || "today");
  const [from, setFrom] = useState(sp?.get("from") || ""); const [to, setTo] = useState(sp?.get("to") || "");
  const [user, setUser] = useState(sp?.get("user") || "");
  const connected = sp?.get("connected") || "";
  const people = useView(isAdmin(me) ? "people" : null);
  const params = { key: rkey, period: period === "custom" && !(from && to) ? "today" : period, from, to, user, connected };
  const v = useView("report", params);
  const q = new URLSearchParams(Object.entries(params).filter(([, x]) => x) as Array<[string, string]>).toString();
  const max = Math.max(1, ...((v.data?.chart ?? []).map((c: any) => c.n)));
  return (
    <>
      <Chips items={[...PERIODS, { key: "custom", label: "Custom" }]} value={period} onChange={setPeriod} />
      {period === "custom" && <div className="ca-row" style={{ marginTop: 6 }}><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ flex: 1 }} /><input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ flex: 1 }} /></div>}
      {people.data && <select value={user} onChange={(e) => setUser(e.target.value)} style={{ marginTop: 6 }}><option value="">All employees</option>{people.data.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
      {!v.data ? <Loading err={v.err} reload={v.reload} /> : (
        <>
          <div className="ca-row sp" style={{ margin: "10px 0 6px" }}>
            <div><b>{v.data.title}</b><div className="ca-small">{v.data.period} · {v.data.rows.length} rows{connected ? " · connected only" : ""}</div></div>
            <div className="ca-row ca-noprint">
              <a className="ca-btn l sm" href={`/api/crm/export/?${q}&format=csv`}>CSV</a>
              <a className="ca-btn l sm" href={`/api/crm/export/?${q}&format=xlsx`}>Excel</a>
              <a className="ca-btn l sm" href={`/api/crm/export/?${q}&format=pdf`} target="_blank" rel="noreferrer">PDF</a>
            </div>
          </div>
          {v.data.note && <p className="ca-small">{v.data.note}</p>}
          {v.data.chart?.length > 0 && (
            <div className="ca-card">{v.data.chart.map((c: any) => (
              <div key={c.label} style={{ display: "grid", gridTemplateColumns: "140px 1fr 50px", gap: 8, alignItems: "center", padding: "3px 0" }}>
                <span className="ca-small" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.label}</span>
                <div className="ca-bar"><i style={{ width: `${(100 * c.n) / max}%` }} /></div><b style={{ fontSize: 13 }}>{c.n}</b>
              </div>
            ))}</div>
          )}
          <Table cols={v.data.columns} rows={v.data.rows} links={v.data.links} />
        </>
      )}
    </>
  );
}

/** Automatic daily report (§32): numbers come from records; the salesperson can only add a note. */
export function DailyReport({ me }: { me: Me }) {
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const sp = useSearchParams();
  const [day, setDay] = useState(sp?.get("day") || today);
  const [user, setUser] = useState("");
  const admin = isAdmin(me);
  const people = useView(admin ? "people" : null);
  const v = useView("daily", { day, user });
  const [note, setNote] = useState("");
  const { busy, run } = useAct();
  const t = v.data?.team;
  return (
    <>
      <div className="ca-row"><input type="date" value={day} max={today} onChange={(e) => setDay(e.target.value)} style={{ flex: 1 }} />
        {people.data && <select value={user} onChange={(e) => setUser(e.target.value)} style={{ flex: 1 }}><option value="">Whole team</option>{people.data.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}</div>
      {!v.data ? <Loading err={v.err} reload={v.reload} /> : (
        <>
          <div className="ca-row ca-noprint" style={{ margin: "8px 0" }}>
            <a className="ca-btn l sm" href={`/api/crm/export/?key=daily&day=${day}&user=${user}&format=csv`}>CSV</a>
            <a className="ca-btn l sm" href={`/api/crm/export/?key=daily&day=${day}&user=${user}&format=xlsx`}>Excel</a>
            <a className="ca-btn l sm" href={`/api/crm/export/?key=daily&day=${day}&user=${user}&format=pdf`} target="_blank" rel="noreferrer">PDF</a>
          </div>
          <div className="ca-grid">
            {[["Calls", t.calls], ["Connected", t.connected], ["WhatsApp", t.wa], ["Replies", t.replies], ["Follow-ups done", t.fuDone], ["Follow-ups missed", t.fuMissed], ["Overdue now", t.fuOverdue],
              ["Meetings", t.meetings], ["Demos", t.demos], ["Accounts", t.accounts], ["KYC", t.kyc], ["First shipments", t.ships], ["Recharges", `${t.recharges} · ${rupees(t.rechargePaise)}`], ["Conversions", t.conversions], ["Commission", rupees(t.commission)]]
              .map(([l, val]) => <div key={l as string} className="ca-tile"><div className="v" style={{ fontSize: 18 }}>{val}</div><div className="l">{l}</div></div>)}
          </div>
          <div className="ca-sec">By employee</div>
          {v.data.rows.map((r: any) => (
            <div key={r.id} className="ca-card">
              <div className="ca-row sp"><b>{r.name}</b>{admin && <Link className="ca-small" href={`/crm/team/${r.id}/`} style={{ color: "var(--ca-blue)" }}>Profile ›</Link>}</div>
              <div className="ca-small">Sign-in {r.stats.firstLogin ? new Date(r.stats.firstLogin).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }) : "—"} · last seen {r.stats.lastSeen ? new Date(r.stats.lastSeen).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit" }) : "—"} · active {mins(r.stats.activeMinutes)} · break {mins(r.breakMinutes)}</div>
              <div className="ca-small" style={{ marginTop: 4 }}>Assigned {r.stats.assigned} · contacted {r.stats.contactedNew} · untouched {r.stats.untouched} · calls {r.stats.calls} ({r.stats.connected} connected) · WhatsApp {r.stats.wa} · follow-ups {r.stats.fuDone} done / {r.stats.fuMissed} missed · meetings {r.stats.meetingsDone} · demos {r.stats.demosDone} · accounts {r.stats.accounts} · KYC {r.stats.kyc} · first shipments {r.stats.firstShipments} · recharges {r.stats.rechargeCount} ({rupees(r.stats.rechargePaise)}) · conversions {r.stats.conversions} · commission {rupees(r.stats.commissionPaise)} · tomorrow {r.tomorrow} follow-ups</div>
              {r.note && <div style={{ marginTop: 6 }}><Tag tone="blue">Note</Tag> {r.note}</div>}
              {r.id === me.id && (
                <div style={{ marginTop: 8 }}>
                  <textarea placeholder="Add context to your report (the numbers cannot be edited)" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} />
                  <button className="ca-btn sm o" style={{ marginTop: 6 }} disabled={busy || !note.trim()} onClick={() => run(async () => { await post({ op: "daily_note", day, text: note.trim() }); setNote(""); await v.reload(); }, "Note saved")}>Save note</button>
                </div>
              )}
            </div>
          ))}
        </>
      )}
    </>
  );
}

export function Leaderboard({ me }: { me: Me }) {
  const [period, setPeriod] = useState("month");
  const v = useView("leaderboard", { period });
  return (
    <>
      <Chips items={PERIODS} value={period} onChange={setPeriod} />
      <p className="ca-small">Score = configured weights (conversions, follow-ups on time, response SLA, contact, onboarding, recharge, quality, documentation). Areas without data are skipped.</p>
      {!v.data ? <Loading err={v.err} reload={v.reload} /> : (
        <div className="ca-list">
          {v.data.rows.map((r: any) => (
            <div key={r.id} className="ca-item" style={r.id === me.id ? { outline: "2px solid var(--ca-orange)" } : undefined}>
              <div className="t"><span>{r.rank <= 3 ? ["🥇", "🥈", "🥉"][r.rank - 1] : `#${r.rank}`} {r.name}</span><b style={{ color: "var(--ca-orange)" }}>{r.score ?? "—"}</b></div>
              {r.stats && <div className="s">{r.stats.conversions} conversions · {r.stats.connected} connected calls · {r.stats.accounts} accounts · {rupees(r.stats.rechargePaise)} recharges</div>}
              {r.strong?.length > 0 && <div className="ca-small">Strong: {r.strong.join(", ")}</div>}
              {r.improve?.length > 0 && <div className="ca-small">Improve: {r.improve.join(", ")}</div>}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
