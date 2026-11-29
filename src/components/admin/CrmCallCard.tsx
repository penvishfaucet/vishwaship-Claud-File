"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CALL_OUTCOMES, fillTemplate, telLink, waLink, type QuickMessage } from "@/lib/crm";

export type CallCardLead = {
  id: string; name: string; mobile: string | null; company: string | null; city: string | null; volume: string | null; interest: string | null;
  campaign: string | null; source: string; priority: number; attempts: number; spoken: boolean; lastNote: string | null;
  waiting: string; due: string | null; overdue: boolean; waUnread: number; preferredTime: string | null; owner: string | null;
};

const PRI = [["Cold", "c-draft"], ["Normal", "c-draft"], ["Warm", "c-pending"], ["Hot 🔥", "c-failed"]] as const;

/**
 * One lead on "Aaj ka kaam": call / WhatsApp in one tap, then one tap for what happened. The next call is planned by
 * itself (no answer → 3 h, next day, 2 days, 4 days; closed after 5 unanswered calls) and the card leaves the list.
 */
export function CrmCallCard({ l, messages }: { l: CallCardLead; messages: QuickMessage[] }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [called, setCalled] = useState(false);
  const firstMsg = messages.find((m) => m.key === (l.attempts > 0 || l.spoken ? "followup" : /b2b|cargo/i.test(l.campaign ?? "") ? "b2b" : "intro")) ?? messages[0];

  async function post(body: Record<string, string>) {
    setBusy(true); setMsg(null);
    const r = await fetch("/api/admin/crm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    setMsg({ ok: r.ok, text: r.ok ? j.message ?? "Saved" : j.error?.message ?? "Could not save" });
    if (r.ok) setTimeout(() => router.refresh(), 700);
  }

  return (
    <li className="card crm-call" style={{ padding: 12, listStyle: "none" }}>
      <div className="row between wrap" style={{ gap: 8 }}>
        <div style={{ minWidth: 0 }}>
          <b>{l.name}</b> <span className={`chip ${PRI[l.priority]?.[1] ?? "c-draft"}`}>{PRI[l.priority]?.[0] ?? "Normal"}</span>
          {l.waUnread > 0 && <span className="chip c-active" style={{ marginLeft: 4 }}>💬 {l.waUnread} new</span>}
          <div className="tiny muted">{[l.company, l.city, l.volume, l.interest].filter(Boolean).join(" · ")}</div>
          <div className="tiny muted">{l.campaign ?? l.source} · {l.attempts ? `${l.attempts} call${l.attempts === 1 ? "" : "s"} so far${l.spoken ? " (spoken)" : " (not reached yet)"}` : "never called"} · waiting {l.waiting}
            {l.due && <> · <b className={l.overdue ? "red" : ""}>⏰ {l.due}</b></>}{l.preferredTime && <> · best: {l.preferredTime}</>}{l.owner && <> · {l.owner}</>}</div>
          {l.lastNote && <div className="tiny" style={{ marginTop: 4, whiteSpace: "pre-wrap" }}>📝 {l.lastNote.slice(0, 200)}</div>}
        </div>
        {l.mobile && (
          <div className="row wrap" style={{ gap: 6 }}>
            <a className="btn btn-orange" href={telLink(l.mobile)} onClick={() => setCalled(true)}>📞 Call {l.attempts + 1}</a>
            <a className="btn btn-sm crm-wa" href={waLink(l.mobile, fillTemplate(firstMsg.text, l.name))} target="_blank" rel="noopener noreferrer"
              onClick={() => void post({ op: "wa_open", id: l.id, template: firstMsg.key })}>WhatsApp</a>
            <Link className="btn btn-sm btn-ghost" href={`/admin/crm/${l.id}/`}>Open</Link>
          </div>
        )}
      </div>
      <div className="mt8" style={{ borderTop: "1px solid var(--line)", paddingTop: 8 }}>
        <div className="tiny muted" style={{ marginBottom: 4 }}>{called ? "Call ho gaya? Kya hua — ek button dabaiye:" : "Call ke baad kya hua:"}</div>
        <input className="input" style={{ marginBottom: 6 }} placeholder="Kya baat hui (optional) — e.g. 150 orders/month, Delhivery use karte hain, Monday shaam call" value={note} onChange={(e) => setNote(e.target.value)} aria-label={`Note for ${l.name}`} maxLength={1000} />
        <div className="row wrap" style={{ gap: 6 }} role="group" aria-label="Call result">
          {CALL_OUTCOMES.map((o) => (
            <button key={o.key} type="button" disabled={busy} className={`btn btn-sm ${o.key === "interested" ? "btn-orange" : o.key === "not_interested" || o.key === "wrong_number" ? "btn-ghost" : "btn-outline"}`}
              onClick={() => void post({ op: "log", id: l.id, kind: "call", outcome: o.key, body: note, followUp: "" })}>{o.label}</button>
          ))}
        </div>
        {msg && <p className={`tiny ${msg.ok ? "green" : "red"}`} role={msg.ok ? "status" : "alert"} style={{ margin: "6px 0 0" }}>{msg.text}</p>}
      </div>
    </li>
  );
}
