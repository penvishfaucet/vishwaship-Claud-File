"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from "react";
import Link from "next/link";
import { PERIODS } from "@/lib/crm-app";
import { type Me, Chips, Empty, Loading, Tag, Tile, ago, useToast, useView } from "./ui";
import { LeadWorkspace } from "./Lead";
import { enablePush } from "./CrmApp";

function PeriodBar({ period, setPeriod, from, to, setRange }: { period: string; setPeriod: (p: string) => void; from: string; to: string; setRange: (f: string, t: string) => void }) {
  return (
    <>
      <Chips items={[...PERIODS, { key: "custom", label: "Custom" }]} value={period} onChange={setPeriod} />
      {period === "custom" && (
        <div className="ca-row" style={{ marginTop: 6 }}>
          <input type="date" value={from} onChange={(e) => setRange(e.target.value, to)} style={{ flex: 1 }} />
          <input type="date" value={to} onChange={(e) => setRange(from, e.target.value)} style={{ flex: 1 }} />
        </div>
      )}
    </>
  );
}
export function usePeriod(initial = "today") {
  const [period, setPeriod] = useState(initial);
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const params = period === "custom" ? (from && to ? { period, from, to } : { period: "today" }) : { period };
  const bar = <PeriodBar period={period} setPeriod={setPeriod} from={from} to={to} setRange={(f, t) => { setFrom(f); setTo(t); }} />;
  return { params, bar };
}

function PushBanner() {
  const toast = useToast();
  const [hide, setHide] = useState(typeof Notification === "undefined" || Notification.permission !== "default");
  if (hide) return null;
  return (
    <div className="ca-card ca-row sp">
      <span className="ca-muted">Turn on notifications for new leads, follow-ups and replies.</span>
      <button className="ca-btn o sm" onClick={async () => { toast(await enablePush()); setHide(true); }}>Turn on</button>
    </div>
  );
}

/** Sales Control Centre 360° (admin home): attention first, then live team, leads and work cards — every card opens its list. */
export function AdminHome({ me }: { me: Me }) {
  const { params, bar } = usePeriod("today");
  const cc = useView("control", params, 60_000);
  const att = useView("attention", {}, 120_000);
  return (
    <>
      <PushBanner />
      <div className="ca-hero">
        <div className="ca-small" style={{ color: "#cdd6ea" }}>Sales Control Centre 360°</div>
        <div className="big">Hello, {me.name.split(" ")[0]}</div>
        <div style={{ color: "#cdd6ea", fontSize: 13 }}>Track Every Lead. Manage Every Action. Maximize Every Conversion.</div>
        <div className="ca-row" style={{ marginTop: 10 }}>
          <Link className="ca-btn sm" href="/crm/leads/?view=unassigned">Assign leads</Link>
          <Link className="ca-btn sm" href="/crm/team/">Live team</Link>
          <Link className="ca-btn sm" href="/crm/negligence/">Delays</Link>
        </div>
      </div>
      <div className="ca-sec">Needs your attention</div>
      {!att.data ? <Loading err={att.err} reload={att.reload} /> : (
        <div className="ca-list">
          {att.data.items.filter((x: any) => x.n > 0).map((x: any) => (
            <Link key={x.key} href={x.href} className="ca-item"><div className="t"><span>{x.label}</span><Tag tone={x.tone === "warn" || x.n > 10 ? "red" : "orange"}>{x.n}</Tag></div></Link>
          ))}
          {att.data.items.every((x: any) => !x.n) && <Empty>Nothing needs attention right now. 🎉</Empty>}
          {att.data.employeesOverdue.length > 0 && (
            <div className="ca-card"><h2>Employees with overdue follow-ups</h2>
              {att.data.employeesOverdue.map((e: any) => <Link key={e.id} href={`/crm/team/${e.id}/?tab=followups`} className="ca-row sp" style={{ padding: "6px 0" }}><span>{e.name}</span><Tag tone="red">{e.overdue}</Tag></Link>)}
            </div>
          )}
        </div>
      )}
      <div className="ca-sec">Period</div>
      {bar}
      {!cc.data ? <Loading err={cc.err} reload={cc.reload} /> : (
        <>
          <div className="ca-sec">Live team <Link href="/crm/team/" className="ca-small">Open ›</Link></div>
          <div className="ca-grid">{cc.data.team.map((c: any) => <Tile key={c.key} c={c} />)}</div>
          <div className="ca-sec">Leads (now)</div>
          <div className="ca-grid">{cc.data.leads.map((c: any) => <Tile key={c.key} c={c} />)}</div>
          <div className="ca-sec">Work — {cc.data.period.label}</div>
          <div className="ca-grid">{cc.data.work.map((c: any) => <Tile key={c.key} c={c} />)}</div>
        </>
      )}
    </>
  );
}

/** Sales executive home: what to do now, my numbers today, quick links. */
export function ExecHome({ me, info }: { me: Me; info: any }) {
  const w = useView("work", {}, 60_000);
  const { params, bar } = usePeriod("today");
  const cc = useView("control", params, 120_000);
  const c = w.data?.counts ?? {};
  return (
    <>
      <PushBanner />
      <div className="ca-hero">
        <div className="ca-small" style={{ color: "#cdd6ea" }}>Good to see you, {me.name.split(" ")[0]}</div>
        <div className="big">{w.data ? `${c.total ?? 0} tasks waiting` : "…"}</div>
        <div style={{ color: "#cdd6ea", fontSize: 13 }}>{info?.today ? `Active in the CRM today: ${info.today.activeMinutes ?? 0} min` : "Replies, overdue follow-ups, new leads — in the right order."}</div>
        <Link href="/crm/work/" className="ca-btn full" style={{ marginTop: 12, fontSize: 17 }}>▶ Start My Work</Link>
      </div>
      {w.data && (
        <div className="ca-grid">
          <Tile c={{ label: "Customer replies", value: String(c.replies ?? 0), href: "/crm/leads/?x=unanswered", tone: c.replies ? "warn" : undefined }} />
          <Tile c={{ label: "Overdue follow-ups", value: String(c.overdue ?? 0), href: "/crm/followups/?tab=overdue", tone: c.overdue ? "warn" : undefined }} />
          <Tile c={{ label: "Callbacks due", value: String(c.callbacks ?? 0), href: "/crm/followups/?tab=today" }} />
          <Tile c={{ label: "Hot leads", value: String(c.hot ?? 0), href: "/crm/leads/?x=hot" }} />
          <Tile c={{ label: "New — first contact", value: String(c.fresh ?? 0), href: "/crm/leads/?x=untouched", tone: c.fresh ? "info" : undefined }} />
          <Tile c={{ label: "Promises / plan steps due", value: String(c.promises ?? 0), href: "/crm/commitments/" }} />
          <Tile c={{ label: "Onboarding help", value: String(c.onboarding ?? 0), href: "/crm/leads/?x=kyc_pending" }} />
        </div>
      )}
      <div className="ca-sec">My numbers</div>
      {bar}
      {!cc.data ? <Loading err={cc.err} reload={cc.reload} /> : (
        <>
          <div className="ca-grid" style={{ marginTop: 8 }}>{cc.data.work.map((x: any) => <Tile key={x.key} c={x} />)}</div>
          <div className="ca-sec">My leads</div>
          <div className="ca-grid">{cc.data.leads.map((x: any) => <Tile key={x.key} c={x} />)}</div>
        </>
      )}
      <div className="ca-sec">Quick links</div>
      <div className="ca-grid">
        <Tile c={{ label: "My daily report", value: "📋", href: "/crm/daily/" }} />
        <Tile c={{ label: "Leaderboard", value: "🏆", href: "/crm/leaderboard/" }} />
        <Tile c={{ label: "Meetings & demos", value: "📅", href: "/crm/meetings/" }} />
        <Tile c={{ label: "Admin instructions", value: "📌", href: "/crm/remarks/" }} />
      </div>
    </>
  );
}

/** Start My Work (§35): one lead at a time in priority order; Next opens the following one. Skipped leads come back next session. */
export function WorkMode({ me }: { me: Me }) {
  const [skip, setSkip] = useState<string[]>([]);
  const [n, setN] = useState(0);
  const w = useView("work", { skip: skip.join(","), n });
  if (!w.data) return <Loading err={w.err} reload={w.reload} />;
  if (!w.data.leadId) return (
    <div className="ca-card" style={{ textAlign: "center" }}>
      <div style={{ fontSize: 40 }}>✅</div>
      <h2 style={{ justifyContent: "center" }}>All caught up</h2>
      <p className="ca-muted">No replies, due follow-ups or untouched leads right now{skip.length ? ` (${skip.length} skipped this session)` : ""}.</p>
      <div className="ca-row" style={{ justifyContent: "center" }}>
        {skip.length > 0 && <button className="ca-btn l" onClick={() => setSkip([])}>Show skipped</button>}
        <Link className="ca-btn" href="/crm/leads/">All leads</Link>
      </div>
    </div>
  );
  return (
    <>
      <div className="ca-card ca-row sp" style={{ background: "#051c46", color: "#fff" }}>
        <div><div className="ca-small" style={{ color: "#cdd6ea" }}>Next task · {w.data.counts.total} waiting</div><b>{w.data.reason}</b></div>
        <div className="ca-row">
          <button className="ca-btn l sm" onClick={() => setSkip([...skip, w.data.leadId])}>Skip</button>
          <button className="ca-btn o sm" onClick={() => { setSkip([...skip, w.data.leadId]); setN(n + 1); }}>Next ›</button>
        </div>
      </div>
      <LeadWorkspace me={me} id={w.data.leadId} key={w.data.leadId + n} onDone={() => setN(n + 1)} />
    </>
  );
}
void ago;
