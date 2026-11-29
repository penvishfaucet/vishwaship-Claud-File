"use client";
import { useState } from "react";
import { Megaphone } from "lucide-react";

type Cfg = { coupon: string; offerText: string };

/** Notifications → WhatsApp (Online Store accounts): the offer in the weekly WhatsApp offer message. */
export function PromoSettings({ initial, credits }: { initial: Cfg; credits: number }) {
  const [c, setC] = useState<Cfg>(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const r = await fetch("/api/portal/settings/store_promo", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(c) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: "Saved." } : { ok: false, text: j.error?.message ?? "Could not save" });
  }
  return (
    <section className="card mt16" style={{ padding: 16 }}>
      <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}><Megaphone size={16} style={{ verticalAlign: -2 }} aria-hidden /> Weekly offers</h2>
      <p className="small muted" style={{ marginTop: 0, maxWidth: 780 }}>
        A buyer who said yes to WhatsApp offers (at checkout, at login or in My Account) and came back without ordering gets one offer:
        the products in their cart, else your three best sellers, with your coupon or offer line. At most one a week per buyer, only between
        10 am and 8 pm, never after they reply STOP. Marketing message: {credits} credits each.
      </p>
      <form onSubmit={save} className="row wrap" style={{ gap: 10, alignItems: "end" }}>
        <div className="field" style={{ width: 200 }}><label htmlFor="pr-code">Coupon code (optional)</label><input id="pr-code" className="input mono" maxLength={30} placeholder="e.g. WEEKEND15" value={c.coupon} onChange={(e) => setC({ ...c, coupon: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, "") })} /></div>
        <div className="field" style={{ flex: "1 1 320px" }}><label htmlFor="pr-text">Offer line (optional — replaces the coupon line)</label><input id="pr-text" className="input" maxLength={120} placeholder="e.g. Flat 15% off this weekend!" value={c.offerText} onChange={(e) => setC({ ...c, offerText: e.target.value })} /></div>
        <button className="btn btn-orange" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      </form>
      {msg && <p className={msg.ok ? "small t-credit mt8" : "small err mt8"} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
      <p className="tiny muted mt8">Create the coupon in Online Store → Coupons first. Switch on “Weekly offers” above to start.</p>
    </section>
  );
}
