"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { CALL_OUTCOMES, CONNECTION_LABEL, TEMPS, TEMP_LABEL, fillTemplate, telLink, waLink, type Connection, type QuickMessage, type Temp } from "@/lib/crm";

export type CallCardLead = {
  id: string; name: string; mobile: string | null; company: string | null; city: string | null; volume: string | null; interest: string | null;
  campaign: string | null; source: string; priority: number; attempts: number; spoken: boolean; lastNote: string | null;
  waiting: string; due: string | null; overdue: boolean; waUnread: number; preferredTime: string | null; owner: string | null;
  temp: Temp; connection: Connection; messagedAt: string | null; messageKey: string;
};

const TEMP_CHIP: Record<Temp, string> = { hot: "c-failed", potential: "c-pending", cold: "c-draft" };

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
  const [messaged, setMessaged] = useState(l.messagedAt);
  const firstMsg = messages.find((m) => m.key === (messaged ? "followup" : l.messageKey)) ?? messages[0];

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
          <b>{l.name}</b> <span className={`chip ${TEMP_CHIP[l.temp]}`}>{TEMP_LABEL[l.temp]}</span>
          <span className={`chip ${l.connection === "connected" ? "c-active" : "c-draft"}`} style={{ marginLeft: 4 }}>{CONNECTION_LABEL[l.connection]}</span>
          {messaged && <span className="tiny green" style={{ marginLeft: 6 }}>✓ Message bhej diya {messaged}</span>}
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
              onClick={() => { setMessaged("abhi"); void post({ op: "wa_open", id: l.id, template: firstMsg.key }); }}>{messaged ? "WhatsApp (follow-up)" : "WhatsApp (pehla message)"}</a>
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
        <div className="row wrap" style={{ gap: 6, marginTop: 8, alignItems: "center" }}>
          <span className="tiny muted">Lead kaisa hai:</span>
          {TEMPS.map((t) => <button key={t} type="button" disabled={busy} aria-pressed={l.temp === t} className={`btn btn-sm ${l.temp === t ? "btn-navy" : "btn-ghost"}`} onClick={() => void post({ op: "temp", id: l.id, temperature: t })}>{TEMP_LABEL[t]}</button>)}
          {l.connection !== "connected" && <button type="button" disabled={busy} className="btn btn-sm btn-outline" onClick={() => void post({ op: "connected", id: l.id, note })}>💬 WhatsApp pe reply aaya</button>}
        </div>
        {msg && <p className={`tiny ${msg.ok ? "green" : "red"}`} role={msg.ok ? "status" : "alert"} style={{ margin: "6px 0 0" }}>{msg.text}</p>}
      </div>
    </li>
  );
}
