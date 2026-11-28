"use client";
import { useState } from "react";
import { Star } from "lucide-react";

/** Notifications → WhatsApp: where the review request sends the buyer, and how many days after delivery it goes. */
export function ReviewSettings({ initial, hasStore }: { initial: { googleReviewUrl: string; delayDays: number }; hasStore: boolean }) {
  const [url, setUrl] = useState(initial.googleReviewUrl);
  const [days, setDays] = useState(String(initial.delayDays));
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const r = await fetch("/api/portal/settings/review_settings", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ googleReviewUrl: url.trim(), delayDays: Number(days) || 2 }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    setMsg(r.ok ? { ok: true, text: "Saved." } : { ok: false, text: j.error?.message ?? "Could not save" });
  }
  return (
    <section className="card mt16" style={{ padding: 16 }}>
      <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}><Star size={16} style={{ verticalAlign: -2 }} aria-hidden /> Review request after delivery</h2>
      <p className="small muted" style={{ marginTop: 0, maxWidth: 760 }}>
        {hasStore
          ? "Orders from your Online Store link the buyer to the product page — the review appears there at once (marked “Verified buyer”). Other orders use your Google review link below."
          : "The buyer gets a link to rate their order. Paste your Google review link (Google Business Profile → Ask for reviews → copy link). Without a link, no review request is sent."}
      </p>
      <form onSubmit={save} className="row wrap" style={{ gap: 10, alignItems: "end" }}>
        <div className="field" style={{ flex: "1 1 340px" }}><label htmlFor="rv-url">Google review link</label><input id="rv-url" className="input" inputMode="url" placeholder="https://g.page/r/…/review" value={url} onChange={(e) => setUrl(e.target.value)} /></div>
        <div className="field" style={{ width: 170 }}><label htmlFor="rv-days">Send after delivery</label>
          <select id="rv-days" className="select" value={days} onChange={(e) => setDays(e.target.value)}>{[1, 2, 3, 4, 5, 7].map((d) => <option key={d} value={d}>{d} day{d > 1 ? "s" : ""}</option>)}</select>
        </div>
        <button className="btn btn-orange" disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      </form>
      {msg && <p className={msg.ok ? "small t-credit mt8" : "small err mt8"} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
      <p className="tiny muted mt8">Switch on “Review request (after delivery)” above to start. The message goes at about 11 am on that day, once per shipment.</p>
    </section>
  );
}
