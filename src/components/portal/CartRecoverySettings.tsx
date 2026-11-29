"use client";
import { useState } from "react";
import { ShoppingCart } from "lucide-react";

type Cfg = { coupon: string; offerText: string; firstAfterMinutes: number; secondReminder: boolean };

/** Notifications → WhatsApp (Online Store accounts): the offer in the abandoned-cart reminder and when it goes. */
export function CartRecoverySettings({ initial, credits }: { initial: Cfg; credits: number }) {
  const [c, setC] = useState<Cfg>(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const r = await fetch("/api/portal/settings/cart_recovery", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(c) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: "Saved." } : { ok: false, text: j.error?.message ?? "Could not save" });
  }
  return (
    <section className="card mt16" style={{ padding: 16 }}>
      <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}><ShoppingCart size={16} style={{ verticalAlign: -2 }} aria-hidden /> Abandoned cart recovery</h2>
      <p className="small muted" style={{ marginTop: 0, maxWidth: 780 }}>
        A buyer who ticks “WhatsApp updates & offers” at checkout and leaves without ordering gets a reminder with a link that puts their cart back.
        Only buyers who said yes, never after they order or reply STOP. Marketing message: {credits} credits each.
      </p>
      <form onSubmit={save} className="col" style={{ gap: 10 }}>
        <div className="row wrap" style={{ gap: 10 }}>
          <div className="field" style={{ width: 200 }}><label htmlFor="cr-code">Coupon code (optional)</label><input id="cr-code" className="input mono" maxLength={30} placeholder="e.g. COMEBACK10" value={c.coupon} onChange={(e) => setC({ ...c, coupon: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, "") })} /></div>
          <div className="field" style={{ flex: "1 1 320px" }}><label htmlFor="cr-text">Offer line (optional — replaces the coupon line)</label><input id="cr-text" className="input" maxLength={120} placeholder="e.g. Free delivery if you order today!" value={c.offerText} onChange={(e) => setC({ ...c, offerText: e.target.value })} /></div>
        </div>
        <div className="row wrap" style={{ gap: 10, alignItems: "end" }}>
          <div className="field" style={{ width: 200 }}><label htmlFor="cr-first">First reminder after</label>
            <select id="cr-first" className="select" value={c.firstAfterMinutes} onChange={(e) => setC({ ...c, firstAfterMinutes: Number(e.target.value) })}>
              {[30, 60, 120, 180, 360].map((m) => <option key={m} value={m}>{m < 60 ? `${m} minutes` : `${m / 60} hour${m > 60 ? "s" : ""}`}</option>)}
            </select>
          </div>
          <label className="check small" style={{ paddingBottom: 8 }}><input type="checkbox" checked={c.secondReminder} onChange={(e) => setC({ ...c, secondReminder: e.target.checked })} /> Second reminder one day later</label>
          <button className="btn btn-orange" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
        </div>
      </form>
      {msg && <p className={msg.ok ? "small t-credit mt8" : "small err mt8"} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
      <p className="tiny muted mt8">Create the coupon in Online Store → Coupons first. Switch on “Abandoned cart recovery” above to start.</p>
    </section>
  );
}
