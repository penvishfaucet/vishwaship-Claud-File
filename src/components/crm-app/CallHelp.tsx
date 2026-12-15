"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useState } from "react";

/** Voice → text into a Sales360 note (only after a tap; the browser turns speech into text, no recording is kept). */
export function VoiceButton({ onText }: { onText: (t: string) => void }) {
  const [on, setOn] = useState(false);
  const [ok, setOk] = useState(false);
  useEffect(() => setOk(!!((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition)), []);
  if (!ok) return null;
  return (
    <button type="button" className={`s3-btn sm ${on ? "pri" : ""}`} style={{ marginTop: 6 }} disabled={on} onClick={() => {
      const R = (window as any).SpeechRecognition || (window as any).webkitSpeechRecognition;
      const r = new R(); r.lang = "en-IN"; r.interimResults = false;
      r.onresult = (e: any) => onText(Array.from(e.results).map((x: any) => x[0].transcript).join(" "));
      r.onend = () => setOn(false); r.onerror = () => setOn(false);
      try { r.start(); setOn(true); } catch { setOn(false); }
    }}>🎤 {on ? "Listening…" : "Speak"}</button>
  );
}

/** Optional call details; they are saved as extra lines of the call note, so they show everywhere the note shows. */
export type CallDetails = { Requirement: string; Objection: string; Promised: string; "Next action": string };
export const NO_DETAILS: CallDetails = { Requirement: "", Objection: "", Promised: "", "Next action": "" };
export const withDetails = (note: string, d: CallDetails) =>
  [note.trim(), ...Object.entries(d).filter(([, v]) => v.trim()).map(([k, v]) => `${k}: ${v.trim()}`)].filter(Boolean).join("\n").slice(0, 2000);
export function CallDetailsFields({ v, set }: { v: CallDetails; set: (d: CallDetails) => void }) {
  const hint: CallDetails = { Requirement: "e.g. 300 COD parcels/month, 0.5 kg", Objection: "e.g. current courier is cheaper", Promised: "e.g. send rates today", "Next action": "e.g. demo tomorrow" };
  return (
    <details style={{ marginTop: 8 }}><summary className="s3-muted">Requirement, objection, promise (optional)</summary>
      <div style={{ display: "grid", gap: 6, marginTop: 6 }}>
        {(Object.keys(NO_DETAILS) as Array<keyof CallDetails>).map((k) => <input key={k} className="input" aria-label={k} value={v[k]} maxLength={300} placeholder={`${k} — ${hint[k]}`} onChange={(e) => set({ ...v, [k]: e.target.value })} />)}
      </div>
    </details>
  );
}
