"use client";
import "@/styles/support-chat.css";
import Link from "next/link";
import { ArrowLeft, MessageCircleMore, Plus, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { bubbleDelay, chatBubbles, CHAT_GREETING, CHAT_GREETING_AWB, CHAT_TOPICS, type ChatSummary, type ChatTopic } from "@/lib/support-chat";
import { STATE_LABEL, kindFromName } from "@/lib/support";
import { SUPPORT_BOXES, supportBox } from "@/lib/support-boxes";
import { TypingDots } from "./TypingDots";
import { Avatar, Composer, Thread, type UiMessage, cid, listTime } from "./ui";

/**
 * Support Chat in the customer portal (owner 2026-12-06): a WhatsApp-like window opened from the Support icon or from
 * "Need help" on any AWB. The bot greets with quick replies; the customer's problem goes to our team (Admin → Support
 * Chat); our reply arrives here as a popup + unread badge (polling: every 15 s in the background, 4 s while open).
 */

type OpenReq = { shipmentId?: string | null; awb?: string | null; orderNumber?: string | null; ticketId?: string | null };
const EVT = "vs:support-chat";
/** Open the chat from anywhere in the portal (an AWB's "Need help" button, the header icon …). */
export const openSupportChat = (r: OpenReq = {}) => window.dispatchEvent(new CustomEvent<OpenReq>(EVT, { detail: r }));

// ---------- unread count shared with the header icon
let unreadNow = 0;
const subs = new Set<() => void>();
const setUnread = (n: number) => { if (n !== unreadNow) { unreadNow = n; subs.forEach((f) => f()); } };
const useUnread = () => useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f); }; }, () => unreadNow, () => 0);

/** Header icon: opens the chat list, with the unread badge. */
export function SupportChatIcon({ className }: { className?: string }) {
  const n = useUnread();
  return (
    <button type="button" className={className} onClick={() => openSupportChat()} aria-label={`Support Chat${n ? `, ${n} unread` : ""}`} title="Support Chat">
      <MessageCircleMore size={19} aria-hidden />{n > 0 && <i>{n > 9 ? "9+" : n}</i>}
    </button>
  );
}

/** "Need help" on an AWB / order: opens the chat about that shipment. */
export function NeedHelpButton({ shipmentId, awb, orderNumber, className = "btn btn-sm btn-navy", label = "Need help" }: { shipmentId: string; awb?: string | null; orderNumber?: string | null; className?: string; label?: string }) {
  return <button type="button" className={className} onClick={() => openSupportChat({ shipmentId, awb, orderNumber })}><MessageCircleMore size={15} aria-hidden /> {label}</button>;
}

type Latest = { id: string; ticketId: string; awb: string | null; body: string; at: string } | null;
type View = { kind: "list" } | { kind: "chat"; ticketId: string | null; shipmentId: string | null; awb: string | null; orderNumber: string | null; n: number };
let nonce = 0;
const chatView = (v: Omit<Extract<View, { kind: "chat" }>, "kind" | "n">): View => ({ kind: "chat", ...v, n: ++nonce });
const TOASTED = "vs-chat-toasted";

const fileHref = (ticketId: string | null) => (m: UiMessage, i: number) => ticketId && !m.pending ? `/api/portal/support/tickets/${ticketId}/files/?m=${m.id}&i=${i}` : null;

async function getJson<T>(url: string): Promise<T | null> {
  try { const r = await fetch(url, { cache: "no-store" }); return r.ok ? (await r.json()) as T : null; } catch { return null; }
}

export function SupportChatHost() {
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>({ kind: "list" });
  const [chats, setChats] = useState<ChatSummary[] | null>(null);
  const [online, setOnline] = useState(false);
  const [toast, setToast] = useState<Latest>(null);
  const viewRef = useRef(view); viewRef.current = view;
  const openRef = useRef(open); openRef.current = open;

  // background poll: badge + popup for a new reply
  const polling = useRef(false);
  const poll = useCallback(async () => {
    if (polling.current) return; // a slow answer never stacks requests
    polling.current = true;
    const r = await getJson<{ unread: number; latest: Latest }>("/api/portal/support/chat/inbox/?lite=1").finally(() => { polling.current = false; });
    if (!r) return;
    setUnread(r.unread);
    const l = r.latest;
    if (!l) return;
    const v = viewRef.current;
    const looking = openRef.current && v.kind === "chat" && v.ticketId === l.ticketId && document.visibilityState === "visible";
    let seen: string | null = null;
    try { seen = localStorage.getItem(TOASTED); } catch { /* private mode */ }
    if (!looking && seen !== l.id) {
      setToast(l);
      try { localStorage.setItem(TOASTED, l.id); } catch { /* ignore */ }
    }
  }, []);
  useEffect(() => {
    void poll();
    const t = setInterval(() => { if (document.visibilityState === "visible") void poll(); }, 15_000);
    const vis = () => { if (document.visibilityState === "visible") void poll(); };
    document.addEventListener("visibilitychange", vis);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", vis); };
  }, [poll]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 9000); return () => clearTimeout(t); }, [toast]);

  const loadList = useCallback(async (shipmentId?: string | null) => {
    const r = await getJson<{ chats: ChatSummary[]; online: boolean; unread: number; forShipment: null | { ticketId: string | null; awb: string | null; orderNumber: string | null; shipmentId: string } }>(
      `/api/portal/support/chat/inbox/${shipmentId ? `?shipment=${encodeURIComponent(shipmentId)}` : ""}`);
    if (!r) return null;
    setChats(r.chats); setOnline(r.online); setUnread(r.unread);
    return r;
  }, []);

  // open requests from buttons
  useEffect(() => {
    const h = async (e: Event) => {
      const req = (e as CustomEvent<OpenReq>).detail ?? {};
      setOpen(true); setToast(null);
      if (req.ticketId) { setView(chatView({ ticketId: req.ticketId, shipmentId: req.shipmentId ?? null, awb: req.awb ?? null, orderNumber: req.orderNumber ?? null })); void loadList(); return; }
      if (req.shipmentId) {
        setView(chatView({ ticketId: null, shipmentId: req.shipmentId, awb: req.awb ?? null, orderNumber: req.orderNumber ?? null }));
        const r = await loadList(req.shipmentId);
        if (r?.forShipment?.ticketId) setView(chatView({ ticketId: r.forShipment.ticketId, shipmentId: r.forShipment.shipmentId, awb: r.forShipment.awb, orderNumber: r.forShipment.orderNumber }));
        else if (r?.forShipment) { const f = r.forShipment; setView((v) => (v.kind === "chat" && !v.ticketId ? { ...v, awb: f.awb, orderNumber: f.orderNumber } : v)); }
        return;
      }
      const r = await loadList();
      setView(r && r.chats.length === 0 ? chatView({ ticketId: null, shipmentId: null, awb: null, orderNumber: null }) : { kind: "list" });
    };
    window.addEventListener(EVT, h);
    // ?chat=<id> on any portal page opens that chat (links in emails / alerts)
    const q = new URLSearchParams(window.location.search).get("chat");
    if (q) openSupportChat({ ticketId: q });
    return () => window.removeEventListener(EVT, h);
  }, [loadList]);

  // Escape closes; the page behind does not scroll on a phone
  useEffect(() => {
    if (!open) return;
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", k);
    const small = window.matchMedia("(max-width: 640px)").matches;
    const prev = document.body.style.overflow;
    if (small) document.body.style.overflow = "hidden";
    return () => { document.removeEventListener("keydown", k); document.body.style.overflow = prev; };
  }, [open]);

  const close = () => { setOpen(false); void poll(); };

  return (
    <>
      {toast && !open && (
        <button type="button" className="wa-toast" onClick={() => { setToast(null); openSupportChat({ ticketId: toast.ticketId, awb: toast.awb }); }} aria-live="polite">
          <Avatar size={36} />
          <span className="wa-toast-t"><b>Vishwaship Support{toast.awb ? ` · AWB ${toast.awb}` : ""}</b><span>{toast.body || "New reply"}</span></span>
          <span className="wa-toast-x" role="button" aria-label="Dismiss" onClick={(e) => { e.stopPropagation(); setToast(null); }}><X size={16} /></span>
        </button>
      )}
      {open && (
        <div className="wa-wrap" role="dialog" aria-modal="false" aria-label="Vishwaship Support chat">
          {view.kind === "list"
            ? <ChatList chats={chats} online={online} onClose={close} onPick={(c) => setView(chatView({ ticketId: c.id, shipmentId: c.shipmentId, awb: c.awb, orderNumber: c.orderNumber }))}
                onNew={() => setView(chatView({ ticketId: null, shipmentId: null, awb: null, orderNumber: null }))} />
            : <ChatWindow key={view.n} v={view} online={online} onClose={close}
                onBack={() => { setView({ kind: "list" }); void loadList(); }}
                onStarted={(ticketId) => setView({ ...view, ticketId })}
                onNewChat={(shipmentId) => setView({ ...view, ticketId: null, shipmentId, n: view.n + 1 })}
                onRead={poll} />}
        </div>
      )}
    </>
  );
}

function Header({ online, typing, onClose, onBack, sub }: { online: boolean; typing?: boolean; onClose: () => void; onBack?: () => void; sub?: React.ReactNode }) {
  return (
    <>
      <header className="wa-head">
        {onBack && <button type="button" className="wa-hbtn" aria-label="Back to chats" onClick={onBack}><ArrowLeft size={20} /></button>}
        <Avatar size={38} />
        <div className="wa-ht">
          <b>Vishwaship Support</b>
          <span>{typing ? "typing…" : online ? <><i className="wa-dot" aria-hidden /> online</> : "usually replies within an hour"}</span>
        </div>
        <button type="button" className="wa-hbtn" aria-label="Close chat" onClick={onClose}><X size={20} /></button>
      </header>
      {sub}
    </>
  );
}

function ChatList({ chats, online, onClose, onPick, onNew }: { chats: ChatSummary[] | null; online: boolean; onClose: () => void; onPick: (c: ChatSummary) => void; onNew: () => void }) {
  // small category filter (owner 2026-12-31), only when there are chats of more than one kind
  const [cat, setCat] = useState<string | null>(null);
  const cats = SUPPORT_BOXES.filter((b) => chats?.some((c) => c.box === b.key));
  const shown = cat && cats.some((b) => b.key === cat) ? chats?.filter((c) => c.box === cat) : chats;
  return (
    <section className="wa-panel">
      <Header online={online} onClose={onClose} />
      {cats.length > 1 && <div className="wa-cats" role="group" aria-label="Category">
        <button type="button" className={shown === chats ? "on" : ""} aria-pressed={shown === chats} onClick={() => setCat(null)}>All</button>
        {cats.map((b) => <button key={b.key} type="button" className={shown !== chats && cat === b.key ? "on" : ""} aria-pressed={shown !== chats && cat === b.key} onClick={() => setCat(b.key)}>{b.customer}</button>)}
      </div>}
      <div className="wa-list">
        {chats === null && <p className="wa-empty">Loading…</p>}
        {chats?.length === 0 && <p className="wa-empty">No chats yet.</p>}
        {shown?.map((c) => (
          <button key={c.id} type="button" className="wa-li" onClick={() => onPick(c)}>
            <Avatar size={44} />
            <span className="wa-li-m">
              <span className="wa-li-r"><b>{c.awb ? `AWB ${c.awb}` : c.topic ?? supportBox(c.box).customer}</b><small className={c.unread ? "un" : ""}>{c.last ? listTime(c.last.at) : ""}</small></span>
              <span className="wa-li-r"><span className="wa-li-p">{c.last ? `${c.last.from === "customer" ? "You: " : ""}${c.last.body}` : c.topic ?? ""}</span>
                <small className={`wa-closed tks-${c.state}`}>{STATE_LABEL[c.state]}</small>{c.unread > 0 && <i className="wa-un">{c.unread}</i>}</span>
            </span>
          </button>
        ))}
      </div>
      <div className="wa-list-f">
        <Link href="/portal/support/" className="tiny">All tickets →</Link>
        <button type="button" className="wa-new" onClick={onNew}><Plus size={16} aria-hidden /> New chat</button>
      </div>
    </section>
  );
}

/** One saved reply of ours → its bubbles (files stay with the first one, which keeps the message's id). */
const bubbles = (m: UiMessage): UiMessage[] => m.from !== "support" ? [m]
  : chatBubbles(m.body).map((body, i) => (i ? { ...m, id: `${m.id}#${i}`, body, attachments: [] } : { ...m, body }));

type Dup = { id: string; number: string };
type Thread = { chat: ChatSummary; messages: UiMessage[]; typing?: boolean; duplicate?: Dup | null };

function ChatWindow({ v, online, onClose, onBack, onStarted, onNewChat, onRead }: {
  v: Extract<View, { kind: "chat" }>; online: boolean; onClose: () => void; onBack: () => void; onStarted: (ticketId: string) => void; onNewChat: (shipmentId: string | null) => void; onRead: () => void;
}) {
  const [thread, setThread] = useState<Thread | null>(null);
  const [local, setLocal] = useState<UiMessage[]>([]);
  const [topic, setTopic] = useState<ChatTopic | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [refused, setRefused] = useState<Dup | null>(null); // this complaint already has a running ticket: nothing was sent
  const tid = v.ticketId;

  const loading = useRef(false);
  const seen = useRef(-1);
  // a reply that comes in while the chat is open shows bubble by bubble; what was there before shows at once
  const known = useRef<Set<string> | null>(null);
  const [held, setHeld] = useState<Array<{ id: string; body: string }>>([]);
  const load = useCallback(async () => {
    if (!tid || loading.current) return;
    loading.current = true;
    const r = await getJson<Thread>(`/api/portal/support/chat/${tid}/?read=${document.visibilityState === "visible" ? 1 : 0}`).finally(() => { loading.current = false; });
    if (!r) { setThread((t) => (t?.typing ? { ...t, typing: false } : t)); return; } // no news: never a "typing…" that stays
    const was = known.current;
    const fresh = was ? r.messages.filter((m) => m.from === "support" && !was.has(m.id)).flatMap(bubbles) : [];
    known.current = new Set(r.messages.map((m) => m.id));
    if (fresh.length) setHeld((h) => [...h, ...(h.length ? fresh : fresh.slice(1)).map((b) => ({ id: b.id, body: b.body }))]);
    setThread(r);
    // a new message was read here: refresh the badge
    if (r.messages.length !== seen.current) { seen.current = r.messages.length; onRead(); }
  }, [tid, onRead]);
  useEffect(() => { if (tid) void load(); }, [tid, load]);
  // our reply is being written ("typing…"): look more often, so it shows as soon as it is sent
  const typing = !!thread?.typing && thread.chat.status !== "closed";
  useEffect(() => {
    if (!tid) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") void load(); }, typing ? 2000 : 4000);
    return () => clearInterval(t);
  }, [tid, load, typing]);

  const next = held[0];
  useEffect(() => {
    if (!next) return;
    const t = setTimeout(() => setHeld((h) => h.slice(1)), bubbleDelay(next.body));
    return () => clearTimeout(t);
  }, [next]);

  const awb = v.awb ?? thread?.chat.awb ?? null;
  const orderNumber = v.orderNumber ?? thread?.chat.orderNumber ?? null;
  const now = () => new Date().toISOString();
  // a new chat: the bot's greeting and quick replies are shown here; they are saved with the first message
  const intro: UiMessage[] = tid ? [] : [{ id: "greet", from: "bot", body: awb ? CHAT_GREETING_AWB(awb) : CHAT_GREETING, at: now(), read: true, attachments: [] }];
  const picked = topic ? CHAT_TOPICS.find((t) => t.key === topic)! : null;
  const pickedMsgs: UiMessage[] = !tid && picked ? [
    { id: "topic", from: "customer", body: picked.label, at: now(), read: false, attachments: [] },
    { id: "bot", from: "bot", body: picked.reply, at: now(), read: true, attachments: [] },
  ] : [];
  const messages = [...(thread?.messages ?? []), ...intro, ...pickedMsgs, ...local.filter((m) => !thread?.messages.some((x) => x.id === m.id))].flatMap(bubbles).filter((m) => !held.some((h) => h.id === m.id));
  const closed = thread?.chat.status === "closed";
  const dup = refused ?? thread?.duplicate ?? null;

  const send = async (body: string, file: File | null) => {
    setErr(null); setRefused(null);
    const key = cid();
    const temp: UiMessage = { id: key, from: "customer", body, at: now(), read: false, pending: true, attachments: file ? [{ name: file.name, kind: kindFromName(file.name, file.type) ?? "document" }] : [] };
    setLocal((l) => [...l, temp]);
    const fd = new FormData();
    fd.set("cid", key); fd.set("body", body);
    if (tid) fd.set("ticketId", tid);
    else { if (v.shipmentId) fd.set("shipmentId", v.shipmentId); if (topic) fd.set("topic", topic); }
    if (file) fd.set("file", file);
    try {
      const r = await fetch("/api/portal/support/chat/send/", { method: "POST", body: fd });
      const j = await r.json().catch(() => ({}));
      if (j?.duplicate?.id) setRefused(j.duplicate);
      if (!r.ok) throw new Error(j?.error?.message ?? j?.message ?? "Message not sent. Try again.");
      setLocal((l) => l.map((m) => (m.id === key ? { ...m, id: j.messageId ?? key, pending: false } : m)));
      if (!tid && j.ticketId) onStarted(j.ticketId);
      else void load();
      return true;
    } catch (e) {
      setLocal((l) => l.filter((m) => m.id !== key));
      setErr((e as Error).message);
      return false;
    }
  };

  return (
    <section className="wa-panel">
      <Header online={online} typing={typing || !!next} onClose={onClose} onBack={onBack}
        sub={(awb || orderNumber) && <div className="wa-ref">📦 {awb ? <>AWB <b className="mono">{awb}</b></> : null}{awb && orderNumber ? " · " : ""}{orderNumber ? <>Order <b>{orderNumber}</b></> : null}{thread ? <span className="muted"> · {thread.chat.number}</span> : null}</div>} />
      <Thread messages={messages} mine={(m) => m.from === "customer"} fileHref={fileHref(tid)}>
        {!tid && !topic && (
          <div className="wa-chips" role="group" aria-label="Choose your problem">
            {CHAT_TOPICS.map((t) => <button key={t.key} type="button" onClick={() => setTopic(t.key)}>{t.label}</button>)}
          </div>
        )}
        {tid && !thread && <p className="wa-empty">Loading…</p>}
        {(typing || !!next) && <div className="wa-row them"><div className="wa-bub them"><TypingDots /></div></div>}
      </Thread>
      {err && <div className="wa-err" role="alert">{err}</div>}
      {dup && <Link className="wa-dup" href={`/portal/support/${dup.id}/`} onClick={onClose}>Open ticket #{dup.number} and reply there →</Link>}
      {closed
        ? <div className="wa-closedbar"><span>This chat is closed.</span><button type="button" className="wa-new" onClick={() => onNewChat(v.shipmentId ?? thread?.chat.shipmentId ?? null)}><Plus size={16} aria-hidden /> Start a new chat</button></div>
        : <Composer onSend={send} placeholder={!tid && !topic ? "Ya seedha apni problem likhein…" : "Type a message"} />}
    </section>
  );
}
