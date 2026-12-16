"use client";
import Link from "next/link";
import { Play } from "lucide-react";
import { queueLabel, isWorkCategory } from "@/lib/crm2";
import type { HomeData } from "@/server/crm2/work";
import { useFlow } from "./api";

const list = (k: string) => `/admin/sales360/leads/?list=${k}`;
/** Salesperson's home: greeting, today's plan, the counters and one big Start button. */
export function CrmHome() {
  const { data: h, err, reload } = useFlow<HomeData>("home", {}, 60_000);
  if (!h) return <div className="ca c2"><div className="c2-card">{err ? <><p className="c2-err">{err}</p><button className="c2-btn" onClick={() => void reload()}>Try again</button></> : <p className="c2-mut">Loading your work…</p>}</div></div>;
  const c = h.counts, p = h.plan;
  const overdue = c.overdue ?? 0;
  const onboarding = (c.account_pending ?? 0) + (c.kyc_pending ?? 0) + (c.kyc_review ?? 0) + (c.recharge_pending ?? 0) + (c.first_booking ?? 0);
  const big = [
    { t: "New leads", n: c.new, cls: "blue", cat: "new", l: "new" }, { t: "Re-attempt", n: c.reattempt, cls: "orange", cat: "reattempt", l: "reattempt" },
    { t: "Today's follow-ups", n: c.today, cls: "red", cat: "followups", l: "today" }, { t: "Onboarding", n: onboarding, cls: "green", cat: "", l: "" },
  ];
  const rows = [["overdue", "Overdue"], ["potential", "Potential customers"], ["account_pending", "Account creation pending"], ["kyc_pending", "KYC pending"], ["recharge_pending", "Recharge pending"], ["first_booking", "Recharged – booking pending"], ["converted", "Converted"], ["active", "Active customers"]];
  const going = h.session && isWorkCategory(h.session.category);
  return (
    <div className="ca c2">
      <div className="c2-hello"><h2>{h.greeting}, {h.name}!</h2><p>Here is your work for today. <Link className="c2-link" href="/admin/sales360/leads/?stage=all">{h.assigned} assigned leads</Link></p></div>
      <section className="c2-today" aria-label="Today's work">
        <small>TODAY&apos;S WORK</small>
        <b>{p.left ? `${p.left} pending` : "Nothing pending"}</b>
        <span>{p.done} of {p.total} tasks completed{overdue ? <em> · {overdue} overdue</em> : null}{p.later ? ` · ${p.later} later today` : ""}</span>
        <div className="c2-bar" role="progressbar" aria-valuenow={p.pct} aria-valuemin={0} aria-valuemax={100} aria-label="Progress"><i style={{ width: `${p.pct}%` }} /></div>
        {p.buckets.length > 0 && <details><summary>Today&apos;s plan</summary><ul>{p.buckets.map((b) => <li key={b.key}><span>{queueLabel(b.key)}</span><b>{b.n}</b></li>)}</ul></details>}
      </section>
      <Link className="c2-btn o full big c2-start" href="/admin/sales360/work/?cat=all"><Play size={20} aria-hidden fill="currentColor" /> {going ? "CONTINUE TODAY'S WORK" : "START TODAY'S WORK"}</Link>
      <div className="c2-grid">
        {big.map((b) => <Link key={b.t} className={`c2-big ${b.cls}`} href={b.l ? list(b.l) : "/admin/sales360/activation/"}><b>{b.n ?? 0}</b><span>{b.t}</span></Link>)}
      </div>
      <section className="c2-card" aria-label="My customers"><h3>My customers</h3>
        <div className="c2-list">{rows.map(([k, t]) => <Link key={k} className={`c2-line ${k === "overdue" && c[k] ? "red" : k === "first_booking" && c[k] ? "orange" : ""}`} href={k === "overdue" ? "/admin/sales360/crm/followups/?tab=overdue" : list(k)}><span>{t}</span><b>{c[k] ?? 0} ›</b></Link>)}</div>
      </section>
      <p><Link className="c2-link" href="/admin/sales360/day/">Today&apos;s summary</Link></p>
    </div>
  );
}

const STEPS = [["account_pending", "Account creation pending", "Registration link sent, account not created yet", "account"], ["kyc_pending", "KYC pending", "Help the customer submit KYC", "kyc"], ["kyc_review", "KYC approval pending", "Vishwaship is checking. Nothing to ask", ""],
  ["recharge_pending", "Recharge pending", "KYC approved, first recharge not done", "recharge"], ["first_booking", "Recharged – first booking pending", "Very important: help book the first shipment", "booking"], ["active", "Active customers", "Shipping with Vishwaship", "retention"], ["inactive", "Inactive customers", "No shipment for some time", "retention"]] as const;
/** From registration to the first shipment: how many customers stand at each step, from their real accounts. */
export function Activation({ counts, work }: { counts: Record<string, number>; work: boolean }) {
  return (
    <div className="ca c2"><div className="c2-hello"><h2>Customer activation</h2><p>From registration to the first shipment. These steps come from the customer&apos;s account.</p></div>
      {STEPS.map(([k, t, why, cat], i) => (
        <div key={k} className={`c2-stepcard s${i}`}><Link href={list(k)}><b>{t}</b><span>{why}</span></Link><strong>{counts[k] ?? 0}</strong>
          {work && cat && (counts[k] ?? 0) > 0 && <Link className="c2-btn sm" href={`/admin/sales360/work/?cat=${cat}`}>Start</Link>}</div>
      ))}
    </div>
  );
}
