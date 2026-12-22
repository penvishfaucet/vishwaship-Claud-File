"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { s3post } from "./S360Client";

/** What the server passes for the latest AI suggestion of a lead (no secrets). */
export type AiDraftView = {
  id: string; at: string; reply: string; language: string; status: string;
  stageLabel: string; closeReason: string; quality: string; handToOwner: boolean; summaryHi: string; followUpHours: number;
  details: string;
  /** The AI would not send this by itself: a buyer / customer question, another business's automatic message, unclear … */
  forPerson?: boolean;
};

/**
 * Sales360 → AI salesman suggestion (training mode): the reply Claude wrote for this lead, editable, with Send
 * (on WhatsApp, only inside the 24-hour window), Apply (step / tag / details / follow-up) and Dismiss.
 */
export function SalesAiCard({ leadId, draft, windowOpen, canWork, mode }: { leadId: string; draft: AiDraftView | null; windowOpen: boolean; canWork: boolean; mode: string }) {
  const [text, setText] = useState(draft?.reply ?? "");
  const [busy, setBusy] = useState(false);
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  const run = async (body: Record<string, unknown>) => {
    setBusy(true); setM(null);
    const r = await s3post(body);
    setBusy(false); setM({ ok: r.ok, text: r.message });
    if (r.ok) router.refresh();
  };
  const pending = draft?.status === "pending";
  return (
    <section className="s3-card" aria-label="AI salesman suggestion" style={{ borderColor: pending ? "#f59e0b" : undefined }}>
      <div className="row wrap" style={{ gap: 8, alignItems: "center", justifyContent: "space-between" }}>
        <h2 style={{ margin: 0 }}>🤖 AI सुझाव</h2>
        {canWork && <button className="s3-btn" disabled={busy} onClick={() => run({ op: "ai_suggest", id: leadId })}>{busy ? "…" : draft ? "नया सुझाव" : "AI से जवाब लिखवाएं"}</button>}
      </div>
      {mode === "off" && <p className="s3-muted" style={{ margin: "6px 0 0" }}>AI salesman बंद है (Sales360 → Automation में चालू करें)। बटन से फिर भी सुझाव ले सकते हैं।</p>}
      {!draft ? <p className="s3-muted" style={{ marginBottom: 0 }}>ग्राहक का WhatsApp आते ही AI यहां जवाब लिख देगा।</p> : (
        <>
          <p className="s3-muted" style={{ margin: "6px 0" }}>
            {new Date(draft.at).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })} · भाषा: {draft.language || "—"}
            {draft.status !== "pending" ? ` · ${draft.status === "sent" ? "✅ भेजा गया" : draft.status === "applied" ? "✅ लागू किया" : "हटाया गया"}` : ""}
          </p>
          {draft.handToOwner && <p className="s3-note" style={{ color: "#b45309", margin: "0 0 8px" }}>🔥 मालिक को अब खुद बात करनी चाहिए</p>}
          {draft.forPerson && <p className="s3-note" style={{ margin: "0 0 8px" }}>🙋 AI इसे खुद नहीं भेजेगा: आप देखकर जवाब दें</p>}
          {draft.summaryHi && <p style={{ margin: "0 0 8px", whiteSpace: "pre-wrap" }}><b>समरी:</b> {draft.summaryHi}</p>}
          <textarea className="input" aria-label="AI reply" rows={Math.min(10, Math.max(3, text.split("\n").length + 1))} value={text} onChange={(e) => setText(e.target.value)} disabled={!canWork || busy} style={{ width: "100%" }} />
          <p className="s3-muted" style={{ margin: "6px 0" }}>
            सुझाव: स्टेप <b>{draft.stageLabel}</b>{draft.closeReason ? ` (${draft.closeReason})` : ""} · टैग <b>{draft.quality}</b>{draft.details ? ` · ${draft.details}` : ""}{draft.followUpHours ? ` · फॉलो-अप ${draft.followUpHours} घंटे में` : ""}
          </p>
          {canWork && (
            <div className="row wrap" style={{ gap: 6 }}>
              <button className="s3-btn wa" disabled={busy || !text.trim() || !windowOpen} title={windowOpen ? "" : "24 घंटे की विंडो बंद है — टेम्पलेट भेजें"}
                onClick={() => run({ op: "ai_send", id: leadId, draftId: draft.id, text })}>WhatsApp पर भेजें</button>
              <button className="s3-btn" disabled={busy || draft.status === "applied"} onClick={() => run({ op: "ai_apply", id: leadId, draftId: draft.id })}>CRM में लागू करें</button>
              {pending && <button className="s3-btn" disabled={busy} onClick={() => run({ op: "ai_dismiss", id: leadId, draftId: draft.id })}>हटाएं</button>}
            </div>
          )}
          {!windowOpen && <p className="s3-muted" style={{ margin: "6px 0 0" }}>ग्राहक का आखिरी मैसेज 24 घंटे से पुराना है, इसलिए सिर्फ़ अप्रूव्ड टेम्पलेट जा सकता है।</p>}
        </>
      )}
      {m && <p className={`s3-msg ${m.ok ? "ok" : "err"}`} role="status">{m.text}</p>}
    </section>
  );
}

/** Sales360 → Automation: switch the AI salesman, its name and the facts it may use. */
export function SalesAiSettingsForm({ v, modes, usage }: { v: { mode: string; persona: string; knowledge: string }; modes: Array<{ key: string; label: string }>; usage: string }) {
  const [mode, setMode] = useState(v.mode);
  const [persona, setPersona] = useState(v.persona);
  const [knowledge, setKnowledge] = useState(v.knowledge);
  const [busy, setBusy] = useState(false);
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  return (
    <form onSubmit={async (e) => {
      e.preventDefault(); setBusy(true); setM(null);
      const r = await s3post({ op: "ai_settings", mode, persona, knowledge });
      setBusy(false); setM({ ok: r.ok, text: r.message }); if (r.ok) router.refresh();
    }}>
      <label className="s3-muted" htmlFor="ai-mode">Mode</label>
      <select id="ai-mode" className="input" value={mode} onChange={(e) => setMode(e.target.value)}>{modes.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select>
      <label className="s3-muted" htmlFor="ai-persona" style={{ display: "block", marginTop: 8 }}>Salesman name the AI uses</label>
      <input id="ai-persona" className="input" value={persona} maxLength={30} onChange={(e) => setPersona(e.target.value)} />
      <label className="s3-muted" htmlFor="ai-know" style={{ display: "block", marginTop: 8 }}>Facts, prices and offers the AI may tell customers (it never invents others)</label>
      <textarea id="ai-know" className="input" rows={10} value={knowledge} maxLength={8000} onChange={(e) => setKnowledge(e.target.value)} style={{ width: "100%" }} />
      <p className="s3-muted">{usage}</p>
      <button className="s3-btn pri" disabled={busy}>{busy ? "Saving…" : "Save AI salesman"}</button>
      {m && <p className={`s3-msg ${m.ok ? "ok" : "err"}`} role="status">{m.text}</p>}
    </form>
  );
}
