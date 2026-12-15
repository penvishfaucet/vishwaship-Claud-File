"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from "react";
import { CrmLink as Link } from "./ui";
import { crmHref } from "@/lib/crm-paths";
import { useRouter, useSearchParams } from "next/navigation";
import { LIVE_TONE, PERIODS, SCORE_KEYS } from "@/lib/crm-app";
import { type Me, Chips, Empty, Loading, Source, Tag, ago, fmtD, fmtT, initials, isAdmin, mins, post, rupees, useAct, useView } from "./ui";
import { KIND, RemarkSheet } from "./Lead";

const TEAM_FILTERS = [
  { key: "all", label: "All" }, { key: "online", label: "Online" }, { key: "offline", label: "Offline" }, { key: "available", label: "Available" }, { key: "on_call", label: "On call" },
  { key: "meeting", label: "Meeting / demo" }, { key: "break", label: "Break" }, { key: "leave", label: "Leave" }, { key: "inactive", label: "No CRM activity" },
] as const;
function match(r: any, f: string) {
  switch (f) {
    case "online": return r.online;
    case "offline": return !r.online;
    case "available": return r.state === "available" || r.state === "online";
    case "on_call": return r.state === "on_call";
    case "meeting": return r.state === "meeting" || r.state === "demo";
    case "break": return r.state === "break" || r.state === "away";
    case "leave": return r.state === "leave";
    case "inactive": return r.inactive;
    default: return true;
  }
}

/** Live sales team (§6): who is doing what right now — CRM-derived states are marked verified, picked statuses self-reported. */
export function LiveTeam({ me, filter }: { me: Me; filter: string }) {
  const v = useView("team", {}, 30_000);
  const router = useRouter();
  const [remark, setRemark] = useState<string | null>(null);
  const f = filter || "all";
  if (!v.data) return <Loading err={v.err} reload={v.reload} />;
  const rows = v.data.rows.filter((r: any) => match(r, f));
  return (
    <>
      <Chips items={TEAM_FILTERS.map((x) => ({ ...x, n: v.data.rows.filter((r: any) => match(r, x.key)).length }))} value={f} onChange={(k) => router.push(crmHref(`/crm/team/?f=${k}`))} />
      <p className="ca-small">Updated every 30 s. “Verified” = from CRM records (calls logged, WhatsApp sent, leads opened); others are the status the person picked. No CRM activity for {v.data.inactivityMinutes}+ min is flagged.</p>
      {rows.length === 0 ? <Empty>Nobody here.</Empty> : (
        <div className="ca-list">
          {rows.map((r: any) => (
            <div key={r.id} className="ca-item">
              <Link href={`/crm/team/${r.id}/`} className="ca-person">
                <span className="ca-av">{initials(r.name)}<i className={LIVE_TONE[r.state as keyof typeof LIVE_TONE]} /></span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div className="ca-row sp"><b>{r.name}</b><Tag tone={LIVE_TONE[r.state as keyof typeof LIVE_TONE]}>{r.stateLabel}</Tag></div>
                  <div className="ca-small">{r.designation} · {r.verified ? "verified" : "self-reported"}{r.statusNote ? ` · “${r.statusNote}”` : ""}{r.inApp ? " · in app" : ""}</div>
                </div>
              </Link>
              {r.currentLead && <div className="ca-small" style={{ marginTop: 4 }}>Working on <Link href={`/crm/lead/${r.currentLead.id}/`} style={{ color: "var(--ca-blue)" }}>#VS-{r.currentLead.no} {r.currentLead.name}</Link></div>}
              <div className="s ca-small" style={{ marginTop: 4, display: "flex", gap: 8, flexWrap: "wrap" }}>
                <span>Login {r.loginAt ? fmtT(r.loginAt) : "—"}</span><span>Last seen {ago(r.lastSeenAt)}</span><span>Active {mins(r.activeMinutes)}</span>
                <span>Idle {r.idleMinutes == null ? "—" : mins(r.idleMinutes)}</span>{r.inactive && <Tag tone="red">No CRM activity</Tag>}
              </div>
              <div className="ca-grid" style={{ marginTop: 6, gridTemplateColumns: "repeat(4, 1fr)" }}>
                <Mini v={r.callsToday} l="Calls" /><Mini v={r.connectedToday} l="Connected" /><Mini v={r.waToday} l="WhatsApp" /><Mini v={r.leadsTouchedToday} l="Leads worked" />
                <Mini v={r.assigned} l="Open leads" href={`/crm/leads/?owner=${r.id}`} /><Mini v={r.untouched} l="Untouched" warn href={`/crm/leads/?owner=${r.id}&x=untouched`} />
                <Mini v={r.overdue} l="Overdue FU" warn href={`/crm/team/${r.id}/?tab=followups`} /><Mini v={r.unanswered} l="Unanswered" warn href={`/crm/leads/?owner=${r.id}&x=unanswered`} />
              </div>
              <div className="ca-small" style={{ marginTop: 4 }}>Month: {r.conversionsMonth} conversions · recharges {rupees(r.rechargeMonthPaise)} · commission {rupees(r.commissionMonthPaise)}</div>
              <div className="ca-acts">
                <Link className="ca-btn l sm" href={`/crm/team/${r.id}/`}>Profile</Link>
                {r.mobile && <a className="ca-btn l sm" href={`tel:${r.mobile}`}>Call</a>}
                <button className="ca-btn l sm" onClick={() => setRemark(r.id)}>Instruction</button>
              </div>
            </div>
          ))}
        </div>
      )}
      {remark && <RemarkSheet userId={remark} onClose={() => setRemark(null)} onSaved={() => setRemark(null)} />}
      {void me}
    </>
  );
}
function Mini({ v, l, warn, href }: { v: number; l: string; warn?: boolean; href?: string }) {
  const body = <><div style={{ fontWeight: 800, fontSize: 16, color: warn && v ? "var(--ca-orange)" : undefined }}>{v}</div><div className="ca-small" style={{ fontSize: 11 }}>{l}</div></>;
  return href ? <Link href={href} style={{ textAlign: "center" }}>{body}</Link> : <div style={{ textAlign: "center" }}>{body}</div>;
}

const TABS = [
  { key: "overview", label: "Overview" }, { key: "live", label: "Live" }, { key: "leads", label: "Leads" }, { key: "calls", label: "Calls" }, { key: "whatsapp", label: "WhatsApp" },
  { key: "followups", label: "Follow-ups" }, { key: "meetings", label: "Meetings" }, { key: "onboarding", label: "Onboarding" }, { key: "recharges", label: "Recharges" },
  { key: "commissions", label: "Commission" }, { key: "performance", label: "Performance" }, { key: "remarks", label: "Remarks" }, { key: "audit", label: "Audit log" },
] as const;

/** Employee 360° profile (§7). */
export function Profile({ me, id }: { me: Me; id: string }) {
  const sp = useSearchParams();
  const router = useRouter();
  const tab = sp?.get("tab") || "overview";
  const [period, setPeriod] = useState("month");
  const v = useView("profile", { id, tab, period });
  const { busy, run } = useAct();
  const admin = isAdmin(me);
  const [remark, setRemark] = useState(false);
  const h = v.data?.head;
  return (
    <>
      {h && (
        <div className="ca-card">
          <div className="ca-person">
            <span className="ca-av" style={{ width: 52, height: 52, fontSize: 18 }}>{initials(h.name)}</span>
            <div style={{ flex: 1 }}>
              <h2 style={{ margin: 0 }}>{h.name} {!h.active && <Tag tone="red">Suspended</Tag>}</h2>
              <div className="ca-small">{h.designation} · {h.employeeId} · joined {fmtD(h.joined)}</div>
              <div className="ca-small">{h.email}{h.mobile ? ` · ${h.mobile}` : ""}</div>
            </div>
          </div>
          {admin && id !== me.id && (
            <div className="ca-acts">
              <button className="ca-btn l sm" onClick={() => setRemark(true)}>Instruction</button>
              <Link className="ca-btn l sm" href={`/crm/leads/?owner=${id}`}>Leads</Link>
              {me.role === "owner" && <button className="ca-btn l sm" disabled={busy} onClick={() => confirm(`Sign ${h.name} out of every device?`) && run(() => post({ op: "revoke_sessions", userId: id }), "Signed out everywhere")}>Log out</button>}
              {me.role === "owner" && <button className={`ca-btn sm ${h.active ? "r" : "g"}`} disabled={busy} onClick={() => confirm(h.active ? `Suspend ${h.name}? They are signed out at once and cannot sign in.` : `Restore access for ${h.name}?`) && run(async () => { await post({ op: "suspend", userId: id, on: h.active }); await v.reload(); }, h.active ? "Suspended" : "Access restored")}>{h.active ? "Suspend" : "Restore"}</button>}
            </div>
          )}
        </div>
      )}
      <Chips items={TABS} value={tab} onChange={(k) => router.push(crmHref(`/crm/team/${id}/?tab=${k}`))} />
      {["overview", "calls", "whatsapp", "recharges"].includes(tab) && <div style={{ marginTop: 6 }}><Chips items={PERIODS} value={period} onChange={setPeriod} /></div>}
      <div style={{ marginTop: 8 }}>{!v.data ? <Loading err={v.err} reload={v.reload} /> : <ProfileTab d={v.data} />}</div>
      {remark && <RemarkSheet userId={id} onClose={() => setRemark(false)} onSaved={() => setRemark(false)} />}
    </>
  );
}

function ProfileTab({ d }: { d: any }) {
  switch (d.tab) {
    case "live": return (
      <>
        {d.live ? <div className="ca-card"><b>{d.live.stateLabel}</b> · {d.live.verified ? "verified" : "self-reported"} · last seen {ago(d.live.lastSeenAt)} · active {mins(d.live.activeMinutes)}</div> : <div className="ca-card ca-muted">Live status is visible to managers.</div>}
        <div className="ca-card"><h2>Status time today</h2>{Object.keys(d.minutes ?? {}).length === 0 ? <span className="ca-muted">No status changes today.</span> : Object.entries(d.minutes).map(([k, m]) => <div key={k} className="ca-row sp"><span>{k}</span><b>{mins(m as number)}</b></div>)}</div>
        <Acts rows={d.acts} />
      </>
    );
    case "leads": return <div className="ca-list">{d.rows.length === 0 ? <Empty>No leads.</Empty> : d.rows.map((l: any) => <Link key={l.id} href={`/crm/lead/${l.id}/`} className="ca-item"><div className="t"><span>{l.name}</span><Tag>{l.stage}</Tag></div><div className="s">#VS-{l.no} · Msg {l.msgs}/5 · Call {l.calls}/5 {l.untouched && <Tag tone="orange">Untouched</Tag>} {l.next && `· FU ${fmtT(l.next)}`}</div></Link>)}</div>;
    case "calls": return <><p className="ca-small">{d.period}</p><Acts rows={d.acts} /></>;
    case "whatsapp": return (
      <>
        <div className="ca-card"><h2>Customer messages ({d.period})</h2>{d.incoming.length === 0 ? <span className="ca-muted">None.</span> : d.incoming.map((m: any) => <Link key={m.id} href={`/crm/whatsapp/${m.leadId}/`} className="ca-row sp" style={{ padding: "5px 0", borderBottom: "1px solid var(--ca-line)" }}><span><b>#VS-{m.no} {m.lead}</b><br /><span className="ca-small">{fmtT(m.at)} · {(m.body ?? "").slice(0, 80)}</span></span><Tag tone={m.answered ? "green" : "red"}>{m.answered ? "Answered" : "Not answered"}</Tag></Link>)}</div>
        <Acts rows={d.sent} />
      </>
    );
    case "followups": return (<>{[["Overdue", d.overdue], ["Today", d.today], ["Completed (14 days)", d.done]].map(([t, rows]: any) => <div key={t} className="ca-card"><h2>{t} · {rows.length}</h2>{rows.length === 0 ? <span className="ca-muted">None.</span> : rows.slice(0, 50).map((r: any, i: number) => <FuRow key={i} r={r} />)}</div>)}</>);
    case "meetings": return (
      <>
        <div className="ca-card"><h2>Demo status of their leads</h2>{Object.entries(d.demo).map(([k, n]) => <div key={k} className="ca-row sp"><span>{k}</span><b>{n as number}</b></div>)}</div>
        <div className="ca-list">{d.rows.length === 0 ? <Empty>No meetings.</Empty> : d.rows.map((m: any) => <div key={m.id} className="ca-item"><div className="t"><span>{m.title}</span><Tag>{m.status}</Tag></div><div className="s">{fmtT(m.startsAt)} · {m.lead ?? ""} {m.feedback && `· ${m.feedback}`}</div></div>)}</div>
      </>
    );
    case "onboarding": return <Table cols={["Customer", "Registered", "KYC", "First recharge", "First shipment", "Shipments"]} rows={d.rows.map((r: any) => [`#VS-${r.no} ${r.business_name ?? r.lead}`, fmtD(r.registered), r.kyc_status, r.first_recharge ? fmtD(r.first_recharge) : "Pending", r.first_shipment ? fmtD(r.first_shipment) : "Pending", r.shipments])} links={d.rows.map((r: any) => `/crm/lead/${r.id}/`)} />;
    case "recharges": return <><p className="ca-small">{d.period} · only credited (verified) recharges</p><Table cols={["Date", "Customer", "Amount", "First / repeat", "Method"]} rows={d.rows.map((r: any) => [fmtT(r.at), `#VS-${r.lead_no} ${r.business_name}`, rupees(r.amount_paise), r.first ? "First" : "Repeat", r.method])} links={d.rows.map((r: any) => `/crm/lead/${r.lead_id}/`)} /></>;
    case "commissions": return (
      <>
        {d.money && <div className="ca-grid"><TileS l="Earned (all time)" v={rupees(d.money.earned)} /><TileS l="This month" v={rupees(d.money.thisMonth)} /><TileS l="Paid" v={rupees(d.money.paid)} /><TileS l="Requested" v={rupees(d.money.requested)} /><TileS l="Balance" v={rupees(d.money.balance)} /></div>}
        <p className="ca-small">Existing Sales360 commission rules — unchanged.</p>
        <Table cols={["Date", "Customer", "Basis", "Amount", "Status"]} rows={(d.lines ?? []).map((x: any) => [fmtD(x.earnedAt), `${x.org}${x.awb ? ` · ${x.awb}` : ""}`, rupees(x.basis), rupees(x.amount), x.status])} />
        <div className="ca-sec">Payouts</div>
        <Table cols={["Requested", "Amount", "Status", "Paid"]} rows={(d.payouts ?? []).map((x: any) => [fmtD(x.requestedAt), rupees(x.amountPaise), x.status, x.paidAt ? fmtD(x.paidAt) : ""])} />
      </>
    );
    case "performance": {
      const max = Math.max(1, ...d.days.map((x: any) => x.calls + x.wa));
      return (
        <div className="ca-card"><h2>Last 14 days</h2>
          {d.days.map((x: any) => (
            <div key={x.day} style={{ display: "grid", gridTemplateColumns: "56px 1fr 90px", gap: 8, alignItems: "center", padding: "3px 0" }}>
              <span className="ca-small">{x.day.slice(5)}</span>
              <div className="ca-bar"><i style={{ width: `${(100 * (x.calls + x.wa)) / max}%` }} /></div>
              <span className="ca-small">{x.calls}☎ {x.connected}✓ {x.wa}💬 {x.conversions ? `${x.conversions}★` : ""}</span>
            </div>
          ))}
          <p className="ca-small">☎ calls logged · ✓ connected · 💬 WhatsApp · ★ conversions</p>
        </div>
      );
    }
    case "remarks": return (
      <>
        <div className="ca-list">{d.rows.length === 0 ? <Empty>No remarks.</Empty> : d.rows.map((r: any) => <div key={r.id} className="ca-item"><div className="t"><span>{r.instruction}</span><Tag tone={r.status === "closed" ? "grey" : r.status === "answered" ? "blue" : "orange"}>{r.status}</Tag></div><div className="s">{r.by} · {fmtT(r.createdAt)} {r.lead && `· ${r.lead}`}</div>{r.response && <div className="ca-small">Answer: {r.response}</div>}</div>)}</div>
        <div className="ca-sec">Customer promises</div>
        <div className="ca-list">{d.promises.map((p: any) => <Link key={p.id} href={`/crm/lead/${p.leadId}/`} className="ca-item"><div className="t"><span>{p.lead}: {p.details || p.kind}</span><Tag tone={p.overdue ? "red" : p.status === "done" ? "green" : "orange"}>{p.overdue ? "Overdue" : p.status}</Tag></div><div className="s">Due {fmtT(p.dueAt)}</div></Link>)}</div>
      </>
    );
    case "audit": return (
      <>
        <Table cols={["Time", "Action", "Target"]} rows={d.rows.map((r: any) => [fmtT(r.at), r.action, `${r.targetType ?? ""} ${r.targetId ?? ""}`])} />
        <div className="ca-sec">Lead ownership changes</div>
        <Table cols={["Time", "From", "To", "By", "Mode"]} rows={d.moves.map((m: any) => [fmtT(m.createdAt), m.from, m.to, m.by, m.mode])} links={d.moves.map((m: any) => `/crm/lead/${m.leadId}/`)} />
      </>
    );
    default: {
      const x = d.stats, y = d.prev;
      const cmp = (a: number, b: number) => (a === b ? "" : a > b ? ` ▲${a - b}` : ` ▼${b - a}`);
      const items: Array<[string, number | string, number | string]> = [
        ["Leads assigned", x.assigned, y.assigned], ["Leads contacted", x.contactedNew, y.contactedNew], ["Calls", x.calls, y.calls], ["Connected", x.connected, y.connected],
        ["WhatsApp", x.wa, y.wa], ["Customer replies", x.replies, y.replies], ["Follow-ups done", x.fuDone, y.fuDone], ["Follow-ups late", x.fuLate, y.fuLate],
        ["Meetings done", x.meetingsDone, y.meetingsDone], ["Demos done", x.demosDone, y.demosDone], ["Accounts", x.accounts, y.accounts], ["KYC", x.kyc, y.kyc],
        ["First shipments", x.firstShipments, y.firstShipments], ["Recharges", x.rechargeCount, y.rechargeCount], ["Conversions", x.conversions, y.conversions],
      ];
      return (
        <>
          <div className="ca-card">
            <div className="ca-row sp"><h2>Score — {d.period}</h2><span style={{ fontSize: 28, fontWeight: 800, color: "var(--ca-orange)" }}>{d.score.total ?? "—"}</span></div>
            {SCORE_KEYS.map((k: any) => (
              <div key={k.key} style={{ display: "grid", gridTemplateColumns: "130px 1fr 40px", gap: 8, alignItems: "center", padding: "3px 0" }}>
                <span className="ca-small">{k.label} ({d.weights[k.key]}%)</span>
                <div className="ca-bar"><i style={{ width: `${d.score.parts[k.key] ?? 0}%`, background: d.score.parts[k.key] == null ? "transparent" : undefined }} /></div>
                <span className="ca-small">{d.score.parts[k.key] ?? "n/a"}</span>
              </div>
            ))}
            <p className="ca-small">For coaching and review — not an automatic disciplinary decision. Areas without data are skipped.</p>
          </div>
          <div className="ca-card"><h2>This period vs previous</h2>
            {items.map(([l, a, b]) => <div key={l} className="ca-row sp" style={{ padding: "3px 0" }}><span>{l}</span><b>{a}<span className="ca-small">{cmp(Number(a), Number(b))}</span></b></div>)}
            <div className="ca-row sp"><span>Avg first response</span><b>{mins(x.avgFirstResponse)}</b></div>
            <div className="ca-row sp"><span>Recharge amount</span><b>{rupees(x.rechargePaise)}</b></div>
            <div className="ca-row sp"><span>Commission earned</span><b>{rupees(x.commissionPaise)}</b></div>
            <div className="ca-row sp"><span>Active CRM time</span><b>{mins(x.activeMinutes)}</b></div>
          </div>
          {d.target && d.progress && (
            <div className="ca-card"><h2>Monthly target</h2>
              {Object.entries(d.progress).filter(([, val]) => typeof val === "number").slice(0, 8).map(([k, val]) => <div key={k} className="ca-row sp"><span>{k}</span><b>{String(val)}{d.target[k] != null ? ` / ${d.target[k]}` : ""}</b></div>)}
            </div>
          )}
        </>
      );
    }
  }
}
function TileS({ l, v }: { l: string; v: string }) { return <div className="ca-tile"><div className="v" style={{ fontSize: 18 }}>{v}</div><div className="l">{l}</div></div>; }
function FuRow({ r }: { r: any }) {
  return <Link href={`/crm/lead/${r.leadId}/`} className="ca-row sp" style={{ padding: "5px 0", borderBottom: "1px solid var(--ca-line)" }}><span><b>#VS-{r.leadNo} {r.lead}</b><br /><span className="ca-small">Due {fmtT(r.dueAt)}{r.doneAt ? ` · done ${fmtT(r.doneAt)}` : ""}{r.reschedules ? ` · moved ${r.reschedules}×` : ""}</span></span>{r.delay && <Tag tone={r.delayMin > 0 ? "red" : "green"}>{r.delay}</Tag>}</Link>;
}
export function Acts({ rows }: { rows: any[] }) {
  if (!rows?.length) return <Empty>No activity.</Empty>;
  return (
    <div className="ca-card"><div className="ca-tl">
      {rows.map((t) => (
        <div key={t.id} className={`e ${t.source}`}>
          <div className="ca-row" style={{ gap: 6 }}><b style={{ fontSize: 13 }}>{KIND[t.kind] ?? t.kind}</b><Source s={t.source} /><span className="ca-small">{fmtT(t.at)} · {t.user}</span></div>
          <Link href={`/crm/lead/${t.leadId}/`} className="ca-small" style={{ color: "var(--ca-blue)" }}>#VS-{t.no} {t.lead}</Link>
          {t.body && <div style={{ fontSize: 13.5, whiteSpace: "pre-wrap" }}>{t.body}</div>}
        </div>
      ))}
    </div></div>
  );
}
export function Table({ cols, rows, links }: { cols: string[]; rows: Array<Array<string | number | null>>; links?: Array<string | null> }) {
  const router = useRouter();
  if (!rows.length) return <Empty>Nothing in this period.</Empty>;
  return (
    <div className="ca-card ca-scroll" style={{ padding: 0 }}>
      <table className="ca-table">
        <thead><tr>{cols.map((c) => <th key={c}>{c}</th>)}</tr></thead>
        <tbody>{rows.map((r, i) => <tr key={i} className={links?.[i] ? "lk" : ""} onClick={() => links?.[i] && router.push(crmHref(links[i]!))}>{r.map((c, j) => <td key={j}>{c ?? ""}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** Attendance & CRM engagement (§10). */
export function Attendance({ me }: { me: Me }) {
  const today = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const [from, setFrom] = useState(today.slice(0, 8) + "01");
  const [to, setTo] = useState(today);
  const [user, setUser] = useState("");
  const people = useView(isAdmin(me) ? "people" : null);
  const v = useView("report", { key: "attendance", period: "custom", from, to, user });
  return (
    <>
      <div className="ca-row"><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={{ flex: 1 }} /><input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={{ flex: 1 }} /></div>
      {people.data && <select value={user} onChange={(e) => setUser(e.target.value)} style={{ marginTop: 6 }}><option value="">Everyone</option>{people.data.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
      {!v.data ? <Loading err={v.err} reload={v.reload} /> : (<><p className="ca-small">{v.data.note}</p><Table cols={v.data.columns} rows={v.data.rows} /></>)}
    </>
  );
}

/** Activity timeline (§8): every record with who, when and how it was recorded. */
export function Timeline({ me }: { me: Me }) {
  const [kind, setKind] = useState(""); const [source, setSource] = useState(""); const [day, setDay] = useState(""); const [user, setUser] = useState("");
  const people = useView(isAdmin(me) ? "people" : null);
  const v = useView("timeline", { kind, source, day, user });
  return (
    <>
      <div className="ca-row">
        <select value={kind} onChange={(e) => setKind(e.target.value)} style={{ flex: 1 }}><option value="">All actions</option><option value="calls">Calls</option><option value="whatsapp">WhatsApp</option><option value="notes">Notes</option><option value="status">Stage</option><option value="followups">Follow-ups</option><option value="assign">Assignments</option><option value="demo">Demo</option></select>
        <select value={source} onChange={(e) => setSource(e.target.value)} style={{ flex: 1 }}><option value="">Any source</option><option value="verified">Verified</option><option value="manual">Staff reported</option><option value="system">System</option></select>
      </div>
      <div className="ca-row" style={{ marginTop: 6 }}>
        <input type="date" value={day} onChange={(e) => setDay(e.target.value)} style={{ flex: 1 }} />
        {people.data && <select value={user} onChange={(e) => setUser(e.target.value)} style={{ flex: 1 }}><option value="">Everyone</option>{people.data.map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>}
      </div>
      <p className="ca-small">Records cannot be edited or deleted from the app. Corrections are added as new notes.</p>
      {!v.data ? <Loading err={v.err} reload={v.reload} /> : <Acts rows={v.data} />}
    </>
  );
}
