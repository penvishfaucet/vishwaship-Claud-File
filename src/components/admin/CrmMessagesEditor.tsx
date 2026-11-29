"use client";
import { useState } from "react";
import type { QuickMessage } from "@/lib/crm";

/** Admin → CRM → Messages: edit, add, remove and reorder the ready WhatsApp messages everyone uses. {name} = the lead's first name. */
export function CrmMessagesEditor({ initial, canEdit }: { initial: QuickMessage[]; canEdit: boolean }) {
  const [list, setList] = useState<QuickMessage[]>(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const set = (i: number, patch: Partial<QuickMessage>) => setList((l) => l.map((m, j) => (j === i ? { ...m, ...patch } : m)));
  const move = (i: number, d: -1 | 1) => setList((l) => { const n = [...l]; const j = i + d; if (j < 0 || j >= n.length) return l; [n[i], n[j]] = [n[j], n[i]]; return n; });
  async function save() {
    setBusy(true); setMsg(null);
    const r = await fetch("/api/admin/crm", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ op: "messages_save", messages: list }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    setMsg({ ok: r.ok, text: r.ok ? j.message : j.error?.message ?? "Could not save" });
  }
  return (
    <div className="col" style={{ gap: 12 }}>
      {list.map((m, i) => (
        <div key={i} className="card" style={{ padding: 12 }}>
          <div className="row wrap" style={{ gap: 8, alignItems: "end" }}>
            <div className="field" style={{ flex: "1 1 220px" }}><label htmlFor={`ml-${i}`}>Button name</label><input id={`ml-${i}`} className="input" maxLength={60} value={m.label} disabled={!canEdit} onChange={(e) => set(i, { label: e.target.value })} /></div>
            {canEdit && <div className="row" style={{ gap: 4 }}>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => move(i, -1)} aria-label={`Move ${m.label} up`}>↑</button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => move(i, 1)} aria-label={`Move ${m.label} down`}>↓</button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => setList((l) => l.filter((_, j) => j !== i))}>Remove</button>
            </div>}
          </div>
          <div className="field mt8"><label htmlFor={`mt-${i}`}>Message</label>
            <textarea id={`mt-${i}`} className="input" rows={5} maxLength={1000} value={m.text} disabled={!canEdit} onChange={(e) => set(i, { text: e.target.value })} /></div>
          <div className="tiny muted">Key: {m.key} · {m.text.length}/1000 characters</div>
        </div>
      ))}
      {canEdit && (
        <div className="row wrap" style={{ gap: 8 }}>
          <button type="button" className="btn btn-outline" disabled={list.length >= 20} onClick={() => setList((l) => [...l, { key: `m${Date.now().toString(36)}`, label: "New message", text: "Namaste {name} ji 🙏\n" }])}>+ Add message</button>
          <button type="button" className="btn btn-orange" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : "Save messages"}</button>
        </div>
      )}
      {msg && <p className={`small ${msg.ok ? "green" : "red"}`} role={msg.ok ? "status" : "alert"}>{msg.text}</p>}
    </div>
  );
}
