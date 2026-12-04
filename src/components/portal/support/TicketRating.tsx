"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Star } from "lucide-react";

/** "How was our support?" — 1 to 5 stars and an optional comment, on a resolved / closed ticket. */
export function TicketRating({ ticketId, rating, feedback }: { ticketId: string; rating: number | null; feedback: string | null }) {
  const router = useRouter();
  const [stars, setStars] = useState(rating ?? 0);
  const [hover, setHover] = useState(0);
  const [text, setText] = useState(feedback ?? "");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [editing, setEditing] = useState(rating == null);
  const labels = ["", "Poor", "Fair", "Good", "Very good", "Excellent"];

  async function save() {
    if (!stars || busy) return;
    setBusy(true); setMsg(null);
    try {
      const r = await fetch(`/api/portal/support/tickets/${ticketId}/rating`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ rating: stars, feedback: text }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setMsg(j.error?.message ?? "Could not save your rating — please try again."); return; }
      setEditing(false); setMsg("Thank you for your feedback!"); router.refresh();
    } catch { setMsg("Network problem — please try again."); } finally { setBusy(false); }
  }

  if (!editing) {
    return (
      <div id="rate" className="note small" style={{ margin: "8px 0" }}>
        Your rating: <b>{"★".repeat(stars)}{"☆".repeat(5 - stars)}</b> {labels[stars]}{msg ? ` — ${msg}` : ""} <button type="button" className="link" onClick={() => setEditing(true)} style={{ background: "none", border: 0, cursor: "pointer" }}>Change</button>
      </div>
    );
  }
  return (
    <div id="rate" className="card" style={{ padding: 12, margin: "8px 0" }}>
      <p style={{ margin: "0 0 6px", fontWeight: 600 }}>How was our support on this ticket?</p>
      <div role="radiogroup" aria-label="Rating" className="row" style={{ gap: 4 }} onMouseLeave={() => setHover(0)}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={stars === n} aria-label={`${n} star${n > 1 ? "s" : ""} — ${labels[n]}`} onClick={() => setStars(n)} onMouseEnter={() => setHover(n)}
            style={{ background: "none", border: 0, padding: 2, cursor: "pointer" }}>
            <Star size={28} aria-hidden fill={(hover || stars) >= n ? "#f59e0b" : "none"} color="#f59e0b" />
          </button>
        ))}
        <span className="small muted" style={{ marginLeft: 6 }}>{labels[hover || stars]}</span>
      </div>
      <label className="sr-only" htmlFor={`fb-${ticketId}`}>Comment</label>
      <textarea id={`fb-${ticketId}`} className="input" rows={2} maxLength={500} value={text} onChange={(e) => setText(e.target.value)} placeholder="Anything we could do better? (optional)" style={{ marginTop: 8, width: "100%" }} />
      {msg && <p className="small" role="status" style={{ margin: "6px 0 0" }}>{msg}</p>}
      <button type="button" className="btn btn-sm btn-orange" style={{ marginTop: 8 }} disabled={!stars || busy} onClick={() => void save()}>{busy ? "Saving…" : "Submit feedback"}</button>
    </div>
  );
}
