"use client";
import { useActionState } from "react";
import { VEHICLES } from "@/lib/same-day";

export type Msg = { ok: boolean; message: string } | null;
type Act = (prev: Msg, fd: FormData) => Promise<Msg>;
export type SettingsView = { enabled: boolean; mode: string; liveHint: string | null; testHint: string | null; marginPct: number; minMarginRupees: number; rcmPct: number; vehicles: string[]; lastTestOk: boolean | null; lastTestMessage: string | null };

const Note = ({ m }: { m: Msg }) => (m ? <p className={`small ${m.ok ? "t-credit b" : "err"}`} role="status" style={{ margin: 0 }}>{m.message}</p> : null);

export function SameDaySettings({ v, save, test, ip, toggle }: { v: SettingsView; save: Act; test: Act; ip: Act; toggle: Act }) {
  const [sm, saveA, saving] = useActionState(save, null);
  const [tm, testA, testing] = useActionState(test, null);
  const [im, ipA, checking] = useActionState(ip, null);
  const [om, toggleA, toggling] = useActionState(toggle, null);
  return (
    <div className="col" style={{ gap: 14 }}>
      <form action={saveA} className="col" style={{ gap: 12, maxWidth: 620 }}>
        <label className="small" htmlFor="sd-mode">Mode<select id="sd-mode" name="mode" className="input" defaultValue={v.mode}><option value="live">Live (real drivers, real money)</option><option value="test">Test (Porter UAT, no money moves)</option></select></label>
        <label className="small" htmlFor="sd-live">Live API key {v.liveHint && <span className="muted">(saved: {v.liveHint})</span>}<input id="sd-live" name="liveKey" type="password" autoComplete="off" className="input" placeholder={v.liveHint ? "Leave empty to keep the saved key" : "Paste Porter's live API key"} /></label>
        <label className="small" htmlFor="sd-test">Test API key {v.testHint && <span className="muted">(saved: {v.testHint})</span>}<input id="sd-test" name="testKey" type="password" autoComplete="off" className="input" placeholder={v.testHint ? "Leave empty to keep the saved key" : "Optional: Porter's UAT key"} /></label>
        <div className="row wrap" style={{ gap: 12 }}>
          <label className="small" htmlFor="sd-m">Margin %<input id="sd-m" name="marginPct" type="number" step="0.01" min="1" max="200" className="input" style={{ width: 130 }} defaultValue={v.marginPct} required /></label>
          <label className="small" htmlFor="sd-mm">Minimum margin ₹<input id="sd-mm" name="minMarginRupees" type="number" step="0.01" min="0" max="5000" className="input" style={{ width: 130 }} defaultValue={v.minMarginRupees} required /></label>
          <label className="small" htmlFor="sd-r">GST we pay on Porter’s fare %<input id="sd-r" name="rcmPct" type="number" step="0.01" min="0" max="28" className="input" style={{ width: 130 }} defaultValue={v.rcmPct} required /></label>
        </div>
        <p className="tiny muted" style={{ margin: 0 }}>Customer price = Porter fare + the GST we pay on it + margin + GST 18%.</p>
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}><legend className="small b">Vehicles customers can choose</legend>
          <div className="row wrap" style={{ gap: 12, marginTop: 6 }}>{VEHICLES.map((x) => <label key={x.key} className="small row" style={{ gap: 6 }}><input type="checkbox" name="vehicles" value={x.key} defaultChecked={v.vehicles.includes(x.key)} />{x.label}</label>)}</div>
          <p className="tiny muted" style={{ margin: "6px 0 0" }}>A new Porter account has only 2 Wheeler. Ask Porter to switch on the others before ticking them.</p>
        </fieldset>
        <Note m={sm} />
        <button className="btn btn-sm btn-orange" style={{ alignSelf: "flex-start" }} disabled={saving}>{saving ? "Saving…" : "Save"}</button>
      </form>
      <div className="row wrap" style={{ gap: 8 }}>
        <form action={testA}><button className="btn btn-sm btn-outline" disabled={testing}>{testing ? "Testing…" : "Test connection"}</button></form>
        <form action={ipA}><button className="btn btn-sm btn-outline" disabled={checking}>{checking ? "Checking…" : "Check server IP"}</button></form>
        <form action={toggleA}><input type="hidden" name="on" value={v.enabled ? "0" : "1"} /><button className={`btn btn-sm ${v.enabled ? "btn-outline" : "btn-navy"}`} disabled={toggling}>{v.enabled ? "Stop bookings" : "Start bookings"}</button></form>
      </div>
      <Note m={tm ?? (v.lastTestMessage ? { ok: !!v.lastTestOk, message: v.lastTestMessage } : null)} /><Note m={im} /><Note m={om} />
    </div>
  );
}

export function SameDayFix({ id, checking, resolve, fare }: { id: string; checking: boolean; resolve: Act; fare: Act }) {
  const [m, act, busy] = useActionState(checking ? resolve : fare, null);
  return (
    <form action={act} className="row wrap" style={{ gap: 6, marginTop: 6 }}>
      <input type="hidden" name="id" value={id} />
      {checking ? <>
        <input className="input" name="crn" aria-label="Porter order number" placeholder="CRN number from Porter" style={{ width: 190 }} />
        <button className="btn btn-sm btn-orange" name="how" value="booked" disabled={busy}>It is booked</button>
        <button className="btn btn-sm btn-outline" name="how" value="absent" disabled={busy}>Not in Porter, release money</button>
      </> : <>
        <input className="input" name="rupees" type="number" step="0.01" min="0" required aria-label="Porter's final fare in rupees" placeholder="Final fare ₹" style={{ width: 130 }} />
        <button className="btn btn-sm btn-orange" disabled={busy}>Save final fare</button>
      </>}
      <Note m={m} />
    </form>
  );
}
