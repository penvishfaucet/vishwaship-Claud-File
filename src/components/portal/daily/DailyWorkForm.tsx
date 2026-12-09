"use client";
import { useState } from "react";
import { RECOMMEND_RULES, type DailyWorkSettings } from "@/lib/client-daily";

/** Client's own daily-work choices. Saved through the existing account-settings API; nothing here charges money. */
export function DailyWorkForm({ initial }: { initial: DailyWorkSettings }) {
  const [recommend, setRecommend] = useState(initial.recommend);
  const [alertOn, setAlertOn] = useState(initial.lowWalletPaise > 0);
  const [rupees, setRupees] = useState(initial.lowWalletPaise > 0 ? String(initial.lowWalletPaise / 100) : "500");
  const [reminders, setReminders] = useState(initial.reminders);
  const [state, setState] = useState<{ kind: "idle" | "saving" | "saved" | "error"; msg?: string }>({ kind: "idle" });

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const amount = Math.round(Number(rupees));
    if (alertOn && (!Number.isFinite(amount) || amount < 100 || amount > 100000)) { setState({ kind: "error", msg: "Enter an alert amount between ₹100 and ₹1,00,000." }); return; }
    setState({ kind: "saving" });
    try {
      const r = await fetch("/api/portal/settings/daily_work", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ recommend, lowWalletPaise: alertOn ? amount * 100 : 0, reminders }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error?.message ?? "Could not save. Please try again.");
      setState({ kind: "saved", msg: "Saved." });
    } catch (err) { setState({ kind: "error", msg: (err as Error).message }); }
  }

  return (
    <form onSubmit={save} className="card" style={{ padding: 18, display: "grid", gap: 18, maxWidth: 720 }}>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="b" style={{ fontSize: 15, marginBottom: 6 }}>Which courier should we recommend?</legend>
        <p className="small muted" style={{ margin: "0 0 8px" }}>This only decides which courier is marked “Recommended” and chosen first when you create a shipment. You can always pick another. Prices do not change.</p>
        <div style={{ display: "grid", gap: 8 }}>
          {RECOMMEND_RULES.map((r) => (
            <label key={r.key} className="row" style={{ gap: 10, alignItems: "flex-start", cursor: "pointer" }}>
              <input type="radio" name="recommend" value={r.key} checked={recommend === r.key} onChange={() => setRecommend(r.key)} style={{ marginTop: 3 }} />
              <span><b className="small">{r.label}</b><span className="small muted" style={{ display: "block" }}>{r.hint}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="b" style={{ fontSize: 15, marginBottom: 6 }}>Low wallet alert</legend>
        <label className="row" style={{ gap: 10, cursor: "pointer" }}><input type="checkbox" checked={alertOn} onChange={(e) => setAlertOn(e.target.checked)} /><span className="small">Tell me when my wallet balance falls below</span></label>
        {alertOn && (
          <label className="small" style={{ display: "block", marginTop: 8 }}>Alert amount (₹)
            <input className="input" type="number" inputMode="numeric" min={100} max={100000} step={50} value={rupees} onChange={(e) => setRupees(e.target.value)} style={{ display: "block", marginTop: 4, maxWidth: 200 }} aria-describedby="lw-hint" />
          </label>
        )}
        <p id="lw-hint" className="small muted" style={{ margin: "8px 0 0" }}>You get a reminder on your home page and in Alerts, at most once a day. We never recharge or charge anything automatically; you recharge yourself.</p>
      </fieldset>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="b" style={{ fontSize: 15, marginBottom: 6 }}>Reminders</legend>
        <label className="row" style={{ gap: 10, cursor: "pointer" }}><input type="checkbox" checked={reminders} onChange={(e) => setReminders(e.target.checked)} /><span className="small">Remind me in Alerts about a low wallet and about failed deliveries that are close to their time limit</span></label>
      </fieldset>
      <div className="row" style={{ gap: 12, alignItems: "center" }}>
        <button className="btn btn-orange" disabled={state.kind === "saving"}>{state.kind === "saving" ? "Saving…" : "Save"}</button>
        <span role="status" aria-live="polite" className={`small ${state.kind === "error" ? "t-debit" : "muted"}`}>{state.msg ?? ""}</span>
      </div>
    </form>
  );
}
