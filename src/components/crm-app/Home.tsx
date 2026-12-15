"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from "react";
import { PERIODS } from "@/lib/crm-app";
import { Chips, CrmLink as Link, Loading, type Me, Tile, ToastHost, isAdmin, useToast, useView } from "./ui";
import { enablePush } from "./push";

function usePeriod() {
  const [period, setPeriod] = useState("today");
  const [from, setFrom] = useState(""); const [to, setTo] = useState("");
  const params = period === "custom" ? (from && to ? { period, from, to } : { period: "today" }) : { period };
  const bar = (
    <>
      <Chips items={[...PERIODS, { key: "custom", label: "Custom" }]} value={period} onChange={setPeriod} />
      {period === "custom" && <div className="ca-row" style={{ marginTop: 6 }}><input type="date" aria-label="From" value={from} onChange={(e) => setFrom(e.target.value)} style={{ flex: 1 }} /><input type="date" aria-label="To" value={to} onChange={(e) => setTo(e.target.value)} style={{ flex: 1 }} /></div>}
    </>
  );
  return { params, bar };
}

function PushBanner() {
  const toast = useToast();
  const [show, setShow] = useState(false);
  useEffect(() => setShow(typeof Notification !== "undefined" && Notification.permission === "default"), []);
  if (!show) return null;
  return <div className="s3-note ca-row sp" style={{ marginBottom: 12 }}><span>Get a sound and message for new leads, replies and follow-ups.</span><button className="s3-btn sm pri" onClick={async () => { toast(await enablePush()); setShow(false); }}>Turn on notifications</button></div>;
}

/** Sales360 → Overview, with the existing cards: what needs attention (managers) and the work numbers for any period. */
export function OverviewExtras({ me }: { me: Me }) { return <ToastHost><div className="ca"><Extras me={me} /></div></ToastHost>; }
function Extras({ me }: { me: Me }) {
  const admin = isAdmin(me);
  const { params, bar } = usePeriod();
  const cc = useView("control", params, 120_000);
  const att = useView(admin ? "attention" : null, {}, 120_000);
  const open = att.data?.items.filter((x: any) => x.n > 0) ?? [];
  return (
    <>
      <PushBanner />
      {admin && (
        <section className="s3-card" aria-label="Needs your attention">
          <div className="ca-row sp"><h2>Needs your attention</h2><Link className="s3-btn sm" href="/crm/negligence/">All delays</Link></div>
          {!att.data ? <Loading err={att.err} reload={att.reload} /> : open.length === 0 && att.data.employeesOverdue.length === 0 ? <p className="s3-muted">Nothing needs attention right now. 🎉</p> : (
            <ul className="s3-q ca-plain">
              {open.map((x: any) => <li key={x.key}><Link href={x.href} style={{ flex: 1 }}>{x.label}</Link><span className={`s3-pill ${x.tone === "warn" || x.n > 10 ? "red" : "orange"}`}>{x.n}</span></li>)}
              {att.data.employeesOverdue.map((e: any) => <li key={e.id}><Link href={`/crm/team/${e.id}/?tab=followups`} style={{ flex: 1 }}>{e.name} — overdue follow-ups</Link><span className="s3-pill red">{e.overdue}</span></li>)}
            </ul>
          )}
        </section>
      )}
      <section className="s3-card" aria-label="Work numbers">
        <div className="ca-row sp"><h2>{admin ? "Team work" : "My work"}</h2>{admin && <Link className="s3-btn sm" href="/crm/team/">Live team</Link>}</div>
        {bar}
        {!cc.data ? <Loading err={cc.err} reload={cc.reload} /> : <div className="ca-grid" style={{ marginTop: 10 }}>{cc.data.work.map((c: any) => <Tile key={c.key} c={c} />)}</div>}
      </section>
    </>
  );
}
