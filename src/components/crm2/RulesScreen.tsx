"use client";
import Link from "next/link";
import { useState } from "react";
import { ArrowDown, ArrowUp } from "lucide-react";
import { ToastHost, useToast } from "@/components/crm-app/ui";
import { type Crm2Settings, DEFAULT_CRM2, LIVES, MESSAGE_KINDS, MESSAGE_VARS, queueLabel, resultLabel } from "@/lib/crm2";
import { flowPost } from "./api";

export function RulesScreen({ settings }: { settings: Crm2Settings }) { return <ToastHost><div className="ca c2"><Rules settings={settings} /></div></ToastHost>; }
/** Work rules (owner and managers). Keys stay the same in the database; only names, times and texts change. */
function Rules({ settings }: { settings: Crm2Settings }) {
  const toast = useToast();
  const [s, setS] = useState(settings);
  const [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const set = (p: Partial<Crm2Settings>) => setS({ ...s, ...p });
  const num = (label: string, v: number, on: (n: number) => void, hint = "") => <label className="c2-f"><span>{label}{hint && <small>{hint}</small>}</span><input type="number" inputMode="numeric" min={0} value={String(v)} onChange={(e) => on(Number(e.target.value))} /></label>;
  const time = (label: string, k: "morning" | "afternoon" | "evening") => <label className="c2-f"><span>{label}</span><input type="time" value={s[k]} onChange={(e) => set({ [k]: e.target.value })} /></label>;
  const al = (k: keyof Crm2Settings["alerts"], label: string) => num(label, s.alerts[k], (n) => set({ alerts: { ...s.alerts, [k]: n } }));
  const move = (i: number, by: number) => { const q = [...s.queue]; const [x] = q.splice(i, 1); q.splice(i + by, 0, x); set({ queue: q }); };
  const tick = (label: string, on: boolean, f: (b: boolean) => void) => <label className="c2-f"><span>{label}</span><input type="checkbox" checked={on} onChange={(e) => f(e.target.checked)} /></label>;
  return (
    <>
      <h2 className="c2-h">Work rules</h2>
      <p className="c2-mut">Working days, hours and holidays are in <Link className="c2-link" href="/admin/sales360/crm/settings/">App settings</Link>.</p>
      <section className="c2-card"><h3>First contact and remarks</h3>
        {tick("WhatsApp introduction is needed before the first call is saved", s.requireIntro, (b) => set({ requireIntro: b }))}
        {tick("A remark is needed for every call, also when nobody answered", s.remarks === "all", (b) => set({ remarks: b ? "all" : "connected" }))}</section>
      <section className="c2-card"><h3>Call again</h3><p className="c2-mut">Hours until the next try. 0 = next working morning.</p>
        {Object.keys(s.reattempt).map((k) => <div key={k}>{num(resultLabel(k), s.reattempt[k].hours, (n) => set({ reattempt: { ...s.reattempt, [k]: { hours: n } } }))}</div>)}
        {num("Not answered in a row before a manager reviews the lead", s.maxAttempts, (n) => set({ maxAttempts: n }), "The lead is never marked Not Interested by itself")}</section>
      <section className="c2-card"><h3>One-tap times</h3>{time("Morning", "morning")}{time("Afternoon", "afternoon")}{time("Evening", "evening")}</section>
      <section className="c2-card"><h3>Order of Start Work</h3><ol className="c2-order">{s.queue.map((k, i) => <li key={k}><span>{i + 1}. {queueLabel(k)}</span><button type="button" aria-label={`Move ${queueLabel(k)} up`} disabled={!i} onClick={() => move(i, -1)}><ArrowUp size={18} /></button><button type="button" aria-label={`Move ${queueLabel(k)} down`} disabled={i === s.queue.length - 1} onClick={() => move(i, 1)}><ArrowDown size={18} /></button></li>)}</ol></section>
      <section className="c2-card"><h3>Customers after the first shipment</h3>
        {tick("Add retention work to the daily list", s.retention, (b) => set({ retention: b }))}
        {num("Inactive after days without a shipment", s.inactiveDays, (n) => set({ inactiveDays: n }))}{num("First check on an active customer after days", s.activeCheckDays, (n) => set({ activeCheckDays: n }))}{num("Show as Reactivated for days", s.reactivatedDays, (n) => set({ reactivatedDays: n }))}</section>
      <section className="c2-card"><h3>Alerts in Sales control</h3>
        {al("unassignedMinutes", "Unassigned lead waits more than (minutes)")}{al("kycHours", "Registered, KYC not done for (hours)")}{al("rechargeHours", "KYC approved, no recharge for (hours)")}{al("bookingHours", "Recharged, no booking for (hours)")}{al("skipsPerDay", "One person skips more than (per day)")}{al("overduePerPerson", "One person has more overdue than")}</section>
      <section className="c2-card"><h3>WhatsApp messages</h3><p className="c2-mut">Fields: {MESSAGE_VARS.map((v) => `{${v}}`).join(" ")}</p>
        {MESSAGE_KINDS.map(({ key, label }) => <div key={key}><label className="c2-lab" htmlFor={`m-${key}`}>{label}</label><textarea id={`m-${key}`} rows={6} maxLength={1500} value={s.messages[key]} onChange={(e) => set({ messages: { ...s.messages, [key]: e.target.value } })} />
          {s.messages[key] !== DEFAULT_CRM2.messages[key] && <button type="button" className="c2-link" onClick={() => set({ messages: { ...s.messages, [key]: DEFAULT_CRM2.messages[key] } })}>Use the standard text</button>}</div>)}</section>
      <section className="c2-card"><h3>Names of the steps</h3>{LIVES.map((x) => <label key={x.key} className="c2-f"><span>{x.label}</span><input maxLength={40} placeholder={x.label} value={s.labels[x.key] ?? ""} onChange={(e) => set({ labels: { ...s.labels, [x.key]: e.target.value } })} /></label>)}</section>
      {err && <p className="c2-err" role="alert">{err}</p>}
      <button type="button" className="c2-btn o full big" disabled={busy} onClick={async () => { setBusy(true); setErr(""); try { setS(await flowPost<Crm2Settings>({ op: "rules", v: s })); toast("Work rules saved"); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); } }}>{busy ? "Saving…" : "Save rules"}</button>
    </>
  );
}
