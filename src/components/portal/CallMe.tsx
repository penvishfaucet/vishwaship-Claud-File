"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { PhoneCall } from "lucide-react";
import { CALL_TOPICS } from "@/lib/pickup-guarantee";

const when = (iso: string) => new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** "Call me" (owner 2026-12-17): the customer asks for a phone call; our team calls within 2 working hours. */
export function CallMe({ mobile, openDueAt, orderId, topic = "other" }: { mobile: string; openDueAt: string | null; orderId?: string; topic?: string }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [num, setNum] = useState(mobile);
  const [t, setT] = useState(topic);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [due, setDue] = useState(openDueAt);

  async function send(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr(null);
    try {
      const r = await fetch("/api/portal/call-me", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ mobile: num.replace(/\D/g, "").slice(-10), topic: t, note: note || undefined, orderId }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error?.message ?? "Could not send. Please try again."); return; }
      setDue(j.dueAt); setOpen(false); router.refresh();
    } catch { setErr("No internet connection. Please try again."); }
    finally { setBusy(false); }
  }

  if (due) return (
    <p className="note small" role="status" style={{ margin: 0 }}><PhoneCall size={15} aria-hidden style={{ verticalAlign: "-2px" }} /> {new Date(due) > new Date() ? <><b>We will call you by {when(due)}.</b> Please keep your phone on.</> : <b>Your call is still pending. Our team has been reminded.</b>}</p>
  );
  if (!open) return <button type="button" className="btn btn-sm btn-navy" style={{ alignSelf: "flex-start" }} onClick={() => setOpen(true)}><PhoneCall size={15} aria-hidden /> Call me</button>;
  return (
    <form onSubmit={send} className="card col" style={{ padding: 14, gap: 10, maxWidth: 420 }} aria-label="Ask for a call">
      <b>We will call you</b>
      <span className="small muted">Within 2 working hours, Monday to Saturday, 10 AM to 7 PM.</span>
      <label className="small">Mobile number<input className="input" inputMode="numeric" autoComplete="tel-national" value={num} onChange={(e) => setNum(e.target.value)} required maxLength={14} /></label>
      <label className="small">What is it about?<select className="input" value={t} onChange={(e) => setT(e.target.value)}>{CALL_TOPICS.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select></label>
      <label className="small">Details (optional)<textarea className="input" rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></label>
      {err && <p className="err small" role="alert" style={{ margin: 0 }}>{err}</p>}
      <span className="row" style={{ gap: 8 }}>
        <button className="btn btn-sm btn-orange" disabled={busy}>{busy ? "Sending…" : "Ask for a call"}</button>
        <button type="button" className="btn btn-sm btn-outline" onClick={() => setOpen(false)}>Cancel</button>
      </span>
    </form>
  );
}
