"use client";
import { CheckCheck, Clock, FileText, Mic, Paperclip, SendHorizontal, Square, Trash2, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FILE_ACCEPT, checkFileClient, clock, fileLabel, isVoiceNote } from "@/lib/support";
import { CHAT_MAX, type ChatMessage } from "@/lib/support-chat";
import { canTranscribeWhileRecording, useDictation, useRecorder, useVoiceLang } from "./voice";

/** Shared pieces of the WhatsApp-style Support Chat (portal widget and Admin inbox). */

export type UiMessage = ChatMessage & { pending?: boolean; failed?: boolean };

export const cid = (p = "c") => `${p}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;

export const timeOf = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }).toLowerCase();
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
export function dayLabel(iso: string) {
  const k = dayKey(iso), today = dayKey(new Date().toISOString()), y = dayKey(new Date(Date.now() - 86400_000).toISOString());
  return k === today ? "Today" : k === y ? "Yesterday" : new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });
}
/** List time: today → time, yesterday → "Yesterday", else the date. */
export function listTime(iso: string) {
  const l = dayLabel(iso);
  return l === "Today" ? timeOf(iso) : l === "Yesterday" ? l : new Date(iso).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "2-digit" });
}

export function Ticks({ m }: { m: UiMessage }) {
  if (m.failed) return <span className="wa-tick fail" title="Not sent">!</span>;
  if (m.pending) return <Clock size={12} className="wa-tick" aria-label="Sending" />;
  return m.read ? <CheckCheck size={15} className="wa-tick read" aria-label="Read" /> : <CheckCheck size={15} className="wa-tick" aria-label="Delivered" />;
}

/**
 * The conversation: date chips, bubbles (mine right / green, theirs left / white), time and ✓✓ on mine.
 * `mine` says which messages belong to the person looking at it.
 */
export function Thread({ messages, mine, fileHref, children, label }: {
  messages: UiMessage[]; mine: (m: UiMessage) => boolean; fileHref?: (m: UiMessage, i: number) => string | null; children?: React.ReactNode; label?: (m: UiMessage) => string | null;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const count = messages.length;
  useLayoutEffect(() => {
    const el = ref.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [count, children]);
  let lastDay = "";
  return (
    <div className="wa-body" ref={ref} onScroll={(e) => { const el = e.currentTarget; stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80; }} role="log" aria-live="polite">
      {messages.map((m) => {
        const d = dayKey(m.at);
        const sep = d !== lastDay ? <div className="wa-day"><span>{dayLabel(m.at)}</span></div> : null;
        lastDay = d;
        const me = mine(m);
        const who = label?.(m);
        return (
          <div key={m.id}>
            {sep}
            <div className={`wa-row ${me ? "me" : "them"}`}>
              <div className={`wa-bub ${me ? "me" : "them"}${m.from === "bot" ? " bot" : ""}`}>
                {who && <div className="wa-who">{who}</div>}
                {m.attachments.map((a, i) => {
                  const href = fileHref?.(m, i) ?? null;
                  if (a.kind === "image" && href) return <a key={i} href={href} target="_blank" rel="noopener" className="wa-img"><img src={href} alt={a.name} loading="lazy" /></a>;
                  if (a.kind === "audio" && href) return <span key={i} className="wa-audio"><audio controls preload="none" src={href} aria-label={fileLabel(a)} /><small><Mic size={12} aria-hidden /> {fileLabel(a)}</small></span>;
                  return <a key={i} className="wa-file" href={href ?? undefined} target="_blank" rel="noopener"><FileText size={18} aria-hidden /> <span>{fileLabel(a)}</span></a>;
                })}
                {m.body && <span className="wa-text">{m.body}</span>}
                <span className="wa-meta">{timeOf(m.at)}{me && <Ticks m={m} />}</span>
              </div>
            </div>
          </div>
        );
      })}
      {children}
    </div>
  );
}

/** Typing box: grows with the text; Enter sends on a computer (Shift+Enter = new line); paperclip for a file; mic for a voice message; "बोलकर लिखें" for speech to text. */
export function Composer({ onSend, disabled, placeholder = "Type a message", allowFile = true, onTyping }: {
  onSend: (body: string, file: File | null) => Promise<boolean>; disabled?: boolean; placeholder?: string; allowFile?: boolean; onTyping?: (on: boolean) => void;
}) {
  const [text, setText] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fi = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 120)}px`;
  }, [text]);
  // ---- voice: a recorded message (mic) and speech to text, one at a time
  const [lang, setLang] = useVoiceLang();
  const base = useRef(""); // what was typed before speaking: the spoken words go after it
  const latest = useRef(text); latest.current = text;
  const said = (words: string) => { const t = `${base.current}${words}`.slice(0, CHAT_MAX); latest.current = t; setText(t); onTyping?.(!!t.trim()); };
  const dict = useDictation(said, setErr);
  const rec = useRecorder(setErr, () => void stopRecording(false));
  const recording = rec.state !== "idle";
  const mark = () => { base.current = latest.current.trim() ? `${latest.current.trimEnd()} ` : ""; };
  const speak = () => {
    if (dict.listening) { dict.stop(); return; }
    setErr(null); mark(); dict.start(lang);
  };
  const record = async () => {
    if (ending.current) return; // the last one is still being saved
    dict.cancel(); setErr(null); mark();
    // on a computer the words are also written in the box, so our team and the AI can read the message at once
    if (await rec.start() && canTranscribeWhileRecording()) dict.start(lang, true);
  };
  const dropRecording = () => { rec.cancel(); dict.cancel(); said(""); };
  const ending = useRef(false);
  const stopRecording = async (andSend: boolean) => {
    if (ending.current) return;
    ending.current = true;
    try {
      const withText = dict.listening;
      dict.stop();
      const f = await rec.stop();
      if (withText) await new Promise((r) => setTimeout(r, 700)); // the last words are still being written
      if (!f) return;
      setFile(f);
      if (andSend) await send(f);
    } finally { ending.current = false; }
  };
  const isVoice = !!file && isVoiceNote({ name: file.name, kind: "audio" });
  const [heard, setHeard] = useState<string | null>(null); // the recording, to listen to before sending
  useEffect(() => {
    if (!file || !isVoice) { setHeard(null); return; }
    const u = URL.createObjectURL(file);
    setHeard(u);
    return () => URL.revokeObjectURL(u);
  }, [file, isVoice]);

  const send = async (voice?: File) => {
    dict.cancel();
    const now = latest.current, att = voice ?? file;
    const body = now.trim();
    if ((!body && !att) || disabled) return;
    const keep = { text: now, file: att };
    setText(""); setFile(null); setErr(null);
    const ok = await onSend(body, keep.file);
    if (!ok) { setText(keep.text); setFile(keep.file); }
    ta.current?.focus();
  };
  const coarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;
  return (
    <div className="wa-foot">
      {(file || err) && (
        <div className="wa-attach">
          {err && <span className="red" role="alert">{err}</span>}
          {file && isVoice && heard && <><audio controls src={heard} aria-label="Your recording" /><button type="button" aria-label="Delete recording" title="Delete recording" onClick={() => setFile(null)}><Trash2 size={18} /></button></>}
          {file && !isVoice && <><Paperclip size={14} aria-hidden /> <span>{file.name}</span><button type="button" aria-label="Remove file" onClick={() => setFile(null)}><X size={14} /></button></>}
        </div>
      )}
      {!recording && (
        <div className="wa-voice">
          <button type="button" className={`wa-speak${dict.listening ? " on" : ""}`} onClick={speak} disabled={disabled} aria-pressed={dict.listening}>
            {dict.listening ? <><Square size={12} aria-hidden /> Stop</> : <><Mic size={13} aria-hidden /> बोलकर लिखें</>}
          </button>
          {dict.listening
            ? <span className="wa-listen" role="status"><i aria-hidden /> सुन रहे हैं… बोलिए</span>
            : <span className="wa-lang" role="group" aria-label="Language you speak">
              {([["hi-IN", "हिंदी"], ["en-IN", "English"]] as const).map(([k, l]) => <button key={k} type="button" aria-pressed={lang === k} onClick={() => setLang(k)}>{l}</button>)}
            </span>}
        </div>
      )}
      {recording ? (
        <div className="wa-inrow wa-rec">
          <button type="button" className="wa-clip" aria-label="Delete recording" title="Delete" onClick={dropRecording}><Trash2 size={20} /></button>
          <span className="wa-rect" role="status"><i aria-hidden /> <b>{clock(rec.seconds)}</b> <span>{rec.state === "starting" ? "Allow the microphone…" : "Recording…"}</span></span>
          <button type="button" className="wa-stop" title="Stop and listen before sending" disabled={rec.state !== "recording"} onClick={() => void stopRecording(false)}><Square size={14} aria-hidden /> Stop</button>
          <button type="button" className="wa-send" aria-label="Send voice message" disabled={rec.state !== "recording"} onClick={() => void stopRecording(true)}><SendHorizontal size={20} /></button>
        </div>
      ) : <div className="wa-inrow">
        <div className="wa-input">
          {allowFile && <>
            <button type="button" className="wa-clip" aria-label="Attach a file" onClick={() => fi.current?.click()} disabled={disabled}><Paperclip size={20} /></button>
            <input ref={fi} type="file" hidden accept={FILE_ACCEPT} onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ""; if (!f) return; const bad = checkFileClient(f); if (bad) { setErr(bad); setFile(null); } else { setErr(null); setFile(f); } }} />
          </>}
          <textarea ref={ta} rows={1} value={text} maxLength={CHAT_MAX} placeholder={placeholder} aria-label="Message" disabled={disabled}
            onChange={(e) => { dict.cancel(); setText(e.target.value); onTyping?.(!!e.target.value.trim()); }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !coarse) { e.preventDefault(); void send(); } }} />
        </div>
        {allowFile && !text.trim() && !file && !dict.listening
          ? <button type="button" className="wa-send" aria-label="Record a voice message" title="Record a voice message" onClick={() => void record()} disabled={disabled}><Mic size={20} /></button>
          : <button type="button" className="wa-send" aria-label="Send" onClick={() => void send()} disabled={disabled || (!text.trim() && !file)}><SendHorizontal size={20} /></button>}
      </div>}
    </div>
  );
}

export function Avatar({ size = 40 }: { size?: number }) {
  return <span className="wa-av" style={{ width: size, height: size }}><img src="/icon-192.png" alt="" width={size} height={size} /></span>;
}

