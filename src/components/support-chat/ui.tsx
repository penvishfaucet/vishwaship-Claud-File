"use client";
import { CheckCheck, Clock, FileText, Paperclip, SendHorizontal, X } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { FILE_ACCEPT, checkFileClient } from "@/lib/support";
import { CHAT_MAX, type ChatMessage } from "@/lib/support-chat";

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
                  return <a key={i} className="wa-file" href={href ?? undefined} target="_blank" rel="noopener"><FileText size={18} aria-hidden /> <span>{a.name}</span></a>;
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

/** Typing box: grows with the text; Enter sends on a computer (Shift+Enter = new line); paperclip for a file. */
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
  const send = async () => {
    const body = text.trim();
    if ((!body && !file) || disabled) return;
    const keep = { text, file };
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
          {err ? <span className="red">{err}</span> : <><Paperclip size={14} aria-hidden /> <span>{file!.name}</span><button type="button" aria-label="Remove file" onClick={() => setFile(null)}><X size={14} /></button></>}
        </div>
      )}
      <div className="wa-inrow">
        <div className="wa-input">
          {allowFile && <>
            <button type="button" className="wa-clip" aria-label="Attach a file" onClick={() => fi.current?.click()} disabled={disabled}><Paperclip size={20} /></button>
            <input ref={fi} type="file" hidden accept={FILE_ACCEPT} onChange={(e) => { const f = e.target.files?.[0] ?? null; e.target.value = ""; if (!f) return; const bad = checkFileClient(f); if (bad) { setErr(bad); setFile(null); } else { setErr(null); setFile(f); } }} />
          </>}
          <textarea ref={ta} rows={1} value={text} maxLength={CHAT_MAX} placeholder={placeholder} aria-label="Message" disabled={disabled}
            onChange={(e) => { setText(e.target.value); onTyping?.(!!e.target.value.trim()); }}
            onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !coarse) { e.preventDefault(); void send(); } }} />
        </div>
        <button type="button" className="wa-send" aria-label="Send" onClick={() => void send()} disabled={disabled || (!text.trim() && !file)}><SendHorizontal size={20} /></button>
      </div>
    </div>
  );
}

export function Avatar({ size = 40 }: { size?: number }) {
  return <span className="wa-av" style={{ width: size, height: size }}><img src="/icon-192.png" alt="" width={size} height={size} /></span>;
}

