"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Mic, Paperclip, SendHorizontal, Sparkles, Square, X } from "lucide-react";
import { FILE_ACCEPT, FILE_HINT, MESSAGE_MAX, checkFileClient } from "@/lib/support";

const newKey = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^A-Za-z0-9_-]/g, "");

/**
 * Message box at the bottom of a ticket thread (customer or admin). A failed send keeps the draft and the
 * same message key, so pressing Send again never creates a second copy. Admin can also set the status.
 * Admin (formalEndpoint): speak the reply into the mic (browser voice typing, Hindi or English) and let the AI turn the
 * quick note into a formal reply in the customer's language — to check first, or to send in one click.
 */
type Rec = { lang: string; continuous: boolean; interimResults: boolean; start(): void; stop(): void;
  onresult: ((e: { results: ArrayLike<{ isFinal: boolean; 0: { transcript: string } }> }) => void) | null; onerror: ((e: { error: string }) => void) | null; onend: (() => void) | null };
export function TicketComposer({ ticketId, endpoint, withStatus, currentStatus, formalEndpoint }: { ticketId: string; endpoint?: string; withStatus?: boolean; currentStatus?: string; formalEndpoint?: string }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [status, setStatus] = useState(currentStatus === "resolved" || currentStatus === "closed" ? currentStatus : "open");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const cid = useRef(newKey());
  const inFlight = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [lang, setLang] = useState("hi-IN");
  const [listening, setListening] = useState(false);
  const [formalBusy, setFormalBusy] = useState(false);
  const [info, setInfo] = useState<string | null>(null);
  const rec = useRef<Rec | null>(null);
  const spokenBase = useRef("");
  const url = endpoint ?? `/api/portal/support/tickets/${ticketId}/messages`;
  const statusChanged = withStatus && status !== (currentStatus === "resolved" || currentStatus === "closed" ? currentStatus : "open");
  const canSend = !busy && (text.trim().length > 0 || !!file || statusChanged);

  function toggleMic() {
    if (listening) { rec.current?.stop(); return; }
    const W = window as unknown as { SpeechRecognition?: new () => Rec; webkitSpeechRecognition?: new () => Rec };
    const SR = W.SpeechRecognition ?? W.webkitSpeechRecognition;
    if (!SR) { setErr("Voice typing works in Google Chrome or Microsoft Edge. Please type the reply here."); return; }
    const r = new SR();
    r.lang = lang; r.continuous = true; r.interimResults = true;
    spokenBase.current = text.trim() ? `${text.trimEnd()} ` : "";
    r.onresult = (e) => {
      let said = "";
      for (let i = 0; i < e.results.length; i++) said += e.results[i][0].transcript;
      setText((spokenBase.current + said).slice(0, MESSAGE_MAX));
    };
    r.onerror = (e) => setErr(e.error === "not-allowed" || e.error === "service-not-allowed" ? "Allow the microphone for vishwaship.in (address bar → microphone) and tap the mic again." : e.error === "no-speech" ? "No voice heard — tap the mic and speak again." : "Voice typing stopped — tap the mic again.");
    r.onend = () => setListening(false);
    rec.current = r;
    try { r.start(); setListening(true); setErr(null); setInfo(null); } catch { setErr("Could not start the microphone — tap again."); }
  }

  /** The AI turns the note into the formal reply; with andSend it goes out at once. */
  async function makeFormal(andSend: boolean) {
    if (!formalEndpoint || formalBusy || busy) return;
    rec.current?.stop();
    const note = text.trim();
    if (note.length < 2) { setErr("Type or speak the reply first."); return; }
    setFormalBusy(true); setErr(null); setInfo(null);
    try {
      const r = await fetch(formalEndpoint, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: note }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok || typeof j.text !== "string") { setErr(j.error?.message ?? "Could not make the reply formal — try again or send it as written."); return; }
      setText(j.text.slice(0, MESSAGE_MAX));
      setInfo(j.note ?? (andSend ? null : "Formal reply ready — check it and press Send."));
      if (andSend) await deliver(j.text.slice(0, MESSAGE_MAX));
    } catch { setErr("Network problem — try again."); }
    finally { setFormalBusy(false); }
  }

  async function send(e: React.FormEvent) {
    e.preventDefault();
    await deliver(text);
  }

  async function deliver(bodyText: string) {
    const statusChanged2 = withStatus && status !== (currentStatus === "resolved" || currentStatus === "closed" ? currentStatus : "open");
    if (busy || inFlight.current || !(bodyText.trim() || file || statusChanged2)) return;
    rec.current?.stop();
    if (file) { const m = checkFileClient(file); if (m) { setErr(m); return; } }
    inFlight.current = true; setBusy(true); setErr(null);
    const fd = new FormData();
    fd.set("cid", cid.current); fd.set("body", bodyText.trim());
    if (file) fd.set("file", file);
    if (withStatus) fd.set("status", status);
    try {
      const r = await fetch(url, { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error?.message ?? "Could not send. Your message is kept — tap send to retry."); return; }
      setText(""); setInfo(null); setFile(null); if (fileInput.current) fileInput.current.value = "";
      cid.current = newKey();
      router.refresh();
    } catch {
      setErr("Network problem. Your message is kept — tap send to retry.");
    } finally { setBusy(false); inFlight.current = false; }
  }

  return (
    <form className="tk-composer" onSubmit={send}>
      {file && <p className="tk-chip"><Paperclip size={14} aria-hidden /> {file.name}<button type="button" aria-label="Remove attachment" onClick={() => { setFile(null); if (fileInput.current) fileInput.current.value = ""; }}><X size={14} /></button></p>}
      {err && <p className="rt-err" role="alert">{err}</p>}
      {info && <p className="small muted" role="status" style={{ margin: "0 0 6px" }}>{info}</p>}
      {formalEndpoint && (
        <div className="row wrap" style={{ gap: 6, marginBottom: 6, alignItems: "center" }}>
          <label className="sr-only" htmlFor={`vl-${ticketId}`}>Voice language</label>
          <select id={`vl-${ticketId}`} className="input" style={{ width: "auto", padding: "4px 8px" }} value={lang} onChange={(e) => setLang(e.target.value)} disabled={listening}>
            <option value="hi-IN">हिंदी</option><option value="en-IN">English</option>
          </select>
          <button type="button" className={`btn btn-sm ${listening ? "btn-orange" : "btn-outline"}`} onClick={toggleMic} aria-pressed={listening}>
            {listening ? <><Square size={14} aria-hidden /> Stop</> : <><Mic size={14} aria-hidden /> बोलकर लिखें</>}
          </button>
          <button type="button" className="btn btn-sm btn-outline" onClick={() => void makeFormal(false)} disabled={formalBusy || busy || text.trim().length < 2} title="AI rewrites your note as a formal reply in the customer's language — you check it, then Send">
            <Sparkles size={14} aria-hidden /> {formalBusy ? "Writing…" : "Formal बनाएं"}
          </button>
          <button type="button" className="btn btn-sm btn-navy" onClick={() => void makeFormal(true)} disabled={formalBusy || busy || text.trim().length < 2} title="AI makes it formal and sends it to the customer (ticket + email)">
            <Sparkles size={14} aria-hidden /> Formal बनाकर भेजें
          </button>
          {listening && <span className="tiny" role="status" style={{ color: "var(--red, #c62828)" }}>● सुन रहा है… बोलिए, फिर Stop दबाएँ</span>}
        </div>
      )}
      {withStatus && (
        <label className="tk-status small">Status
          <select value={status} onChange={(e) => setStatus(e.target.value)}><option value="open">Open (not solved yet)</option><option value="resolved">Solved</option><option value="closed">Closed</option></select>
        </label>
      )}
      <div className="tk-row">
        <div className="tk-box">
          <label className="sr-only" htmlFor={`m-${ticketId}`}>Message</label>
          <textarea id={`m-${ticketId}`} rows={1} value={text} onChange={(e) => setText(e.target.value.slice(0, MESSAGE_MAX))} placeholder="Enter your message" maxLength={MESSAGE_MAX}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && window.matchMedia("(pointer: fine)").matches) { e.preventDefault(); void send(e); } }} />
          <button type="submit" className="tk-send" aria-label={busy ? "Sending" : "Send"} disabled={!canSend}><SendHorizontal size={20} aria-hidden /></button>
        </div>
        <button type="button" className="tk-attach" aria-label="Attach file" title={FILE_HINT} onClick={() => fileInput.current?.click()}><Paperclip size={20} aria-hidden /></button>
        <input ref={fileInput} type="file" accept={FILE_ACCEPT} hidden aria-label="Attach file" onChange={(e) => { const f = e.target.files?.[0] ?? null; setErr(f ? checkFileClient(f) : null); setFile(f && !checkFileClient(f) ? f : null); }} />
      </div>
    </form>
  );
}
