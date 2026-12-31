"use client";
import "@/styles/simple-crm.css";
import "@/styles/support-chat.css";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ArrowLeft, Info, Lock, MessageCircle, PhoneCall, RotateCcw, Send, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { STATE_LABEL } from "@/lib/support";
import { CALL_BOX, isSupportBox, SOLVED_BOX, supportBox } from "@/lib/support-boxes";
import type { ChatSummary } from "@/lib/support-chat";
import { PlaceTicket, SupportBoxes } from "./SupportBoxes";
import { SupportShare } from "./SupportShare";
import { Composer, Thread, type UiMessage, cid, listTime, timeOf } from "./ui";
import { SwipeToast } from "./SwipeToast";
import { ringCall, unlockSound } from "./call-ring";

/**
 * Admin → Support Chat (owner 2026-12-06): WhatsApp-Web-like inbox. Chats on the left (unread first-class), the
 * conversation in the middle, the customer and the AWB on the right. Polls every 5 s (list) / 4 s (open chat).
 * First the boxes (owner 2026-12-31), then ?b=<box | mine | all> = the tickets of that box.
 */

type Row = ChatSummary & { business: string; orgId: string; subject: string; person: string | null };
type Detail = {
  chat: ChatSummary & { business: string; orgId: string; createdAt: string; subject: string; category: string; assignedTo: string | null };
  /** The customer waits for a call of our team since then. */ callSince: string | null;
  limited: boolean; staff: Array<{ id: string; name: string }>;
  customer: { business: string; kyc: string; name: string | null; email: string | null; mobile: string | null; walletPaise: number | null };
  shipment: null | { id: string; awb: string | null; carrier: string; service: string | null; status: string; orderNumber: string | null; orderId: string; payment: string; codPaise: number; consignee: string; city: string; pincode: string; bookedAt: string };
  messages: UiMessage[];
};

const inr = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const nice = (s: string) => s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
const CANNED = [
  "Namaste 🙏 Hum aapka AWB check kar rahe hain, 10 minute mein update dete hain.",
  "Courier se baat ho gayi hai, kal tak deliver ho jayega.",
  "Reattempt request courier ko bhej di hai.",
  "Weight dispute ke liye packed parcel ki photo (weight scale ke saath) bhejein.",
  "Aapka COD next payout (Wednesday / Saturday) mein aa jayega.",
  "Problem solve ho gayi hai. Aur kuch help chahiye to yahin message karein 🙏",
];

async function getJson<T>(url: string): Promise<T | null> {
  try { const r = await fetch(url, { cache: "no-store" }); return r.ok ? (await r.json()) as T : null; } catch { return null; }
}
/** Polls never stack: while one request for `key` is running, the next tick is skipped. */
const running = new Set<string>();
async function once<T>(key: string, f: () => Promise<T | null>): Promise<T | null> {
  if (running.has(key)) return null;
  running.add(key);
  try { return await f(); } finally { running.delete(key); }
}

export function AdminInbox({ canWrite }: { canWrite: boolean }) {
  const router = useRouter();
  const sp = useSearchParams();
  // a link to one chat (popup, mail) opens it at once; otherwise the boxes come first
  if (!sp.get("b") && !sp.get("c")) return <SupportBoxes onSearch={(q) => router.push(`/admin/support-chat/?b=all&q=${encodeURIComponent(q)}`)} />;
  return <Inbox key={sp.get("b") ?? "all"} canWrite={canWrite} />;
}

function Inbox({ canWrite }: { canWrite: boolean }) {
  const router = useRouter();
  const sp = useSearchParams();
  const selected = sp.get("c");
  const b = sp.get("b"), box = b === "mine" || b === "call" || b === "solved" || isSupportBox(b) ? b : null;
  const title = box === "mine" ? "Given to me" : box === "call" ? CALL_BOX.label : box === "solved" ? SOLVED_BOX.label : box ? supportBox(box).label : "All tickets";
  const [filter, setFilter] = useState<"open" | "closed" | "all">(sp.get("q") ? "all" : "open");
  const [q, setQ] = useState(sp.get("q") ?? "");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [info, setInfo] = useState(false);
  const [share, setShare] = useState(false);
  const closeShare = useCallback(() => setShare(false), []);
  const qRef = useRef(q); qRef.current = q;

  const selRef = useRef(selected); selRef.current = selected;
  const loadList = useCallback(async () => {
    const r = await once("list", () => getJson<{ chats: Row[] }>(`/api/admin/support-chat/?filter=${filter}${box ? `&box=${box}` : ""}&q=${encodeURIComponent(qRef.current)}`));
    if (r) setRows(r.chats);
  }, [filter, box]);
  useEffect(() => {
    void loadList();
    const t = setInterval(() => { if (document.visibilityState === "visible") void loadList(); }, 5000);
    return () => clearInterval(t);
  }, [loadList]);
  useEffect(() => { const t = setTimeout(() => void loadList(), 300); return () => clearTimeout(t); }, [q, loadList]);

  const loadChat = useCallback(async () => {
    if (!selected) { setDetail(null); return; }
    const r = await once(`chat:${selected}`, () => getJson<Detail>(`/api/admin/support-chat/${selected}/?read=${document.visibilityState === "visible" ? 1 : 0}`));
    if (r && r.chat.id === selRef.current) setDetail(r);
  }, [selected]);
  useEffect(() => {
    setDetail(null);
    void loadChat();
    const t = setInterval(() => { if (document.visibilityState === "visible") void loadChat(); }, 4000);
    return () => clearInterval(t);
  }, [loadChat]);

  const pick = (id: string | null) => {
    const p = new URLSearchParams(sp.toString());
    if (id) p.set("c", id); else p.delete("c");
    router.replace(`/admin/support-chat/${p.toString() ? `?${p}` : ""}`, { scroll: false });
    if (id) setRows((rs) => rs?.map((r) => (r.id === id ? { ...r, unread: 0 } : r)) ?? rs);
  };

  return (
    <>
    {share && <SupportShare box={isSupportBox(box) ? box : "all"} onClose={closeShare} />}
    <div className={`wai${selected ? " chat" : ""}${info ? " info" : ""}`}>
      <aside className="wai-side" aria-label="Chats">
        <div className="wai-sh">
          <Link className="sb-back-row" href="/admin/support-chat/"><ArrowLeft size={18} aria-hidden /> {title}</Link>
          {(!box || isSupportBox(box)) && <button type="button" className="wai-btn sh-open" onClick={() => setShare(true)}><Send size={15} aria-hidden /> Send AWBs to partner</button>}
          <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search AWB, order, chat ID or customer" aria-label="Search chats" />
          {box !== "call" && box !== "solved" && <div className="wai-tabs" role="tablist">
            {(["open", "closed", "all"] as const).map((f) => <button key={f} type="button" role="tab" aria-selected={filter === f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>{f === "open" ? "Open" : f === "closed" ? "Closed" : "All"}</button>)}
          </div>}
        </div>
        <div className="wa-list">
          {rows === null && <p className="wa-empty">Loading…</p>}
          {rows?.length === 0 && <p className="wa-empty">{box === "call" && !q ? "Nobody is waiting for a call." : <>No {filter === "all" ? "" : filter} tickets here{q ? ` for “${q}”` : ""}.</>}</p>}
          {rows?.map((c) => (
            <button key={c.id} type="button" className={`wa-li${c.id === selected ? " on" : ""}`} onClick={() => pick(c.id)}>
              <span className="wa-av" style={{ width: 44, height: 44, background: "#dfe5e7", color: "#54656f", fontWeight: 700 }}>{c.business.slice(0, 1).toUpperCase()}</span>
              <span className="wa-li-m">
                <span className="wa-li-r"><b>{c.business}</b><small className={c.unread ? "un" : ""}>{c.last ? listTime(c.last.at) : ""}</small></span>
                <span className="wa-li-r"><span className="wa-li-p">{c.awb ? `AWB ${c.awb} · ` : ""}{c.last ? `${c.last.from === "support" ? "You: " : c.last.from === "bot" ? "Bot: " : ""}${c.last.body}` : c.subject}</span>
                  <small className={`wa-closed tks-${c.state}`}>{STATE_LABEL[c.state]}</small>{c.unread > 0 && <i className="wa-un">{c.unread}</i>}</span>
                {(!box || !isSupportBox(box) || c.person) && <span className="wa-li-r"><small className="sb-tag">{[!box || !isSupportBox(box) ? supportBox(c.box).label : null, c.person].filter(Boolean).join(" · ")}</small></span>}
              </span>
            </button>
          ))}
        </div>
      </aside>
      <div className="wai-main">
        {!selected
          ? <div className="wai-blank"><div><MessageCircle size={56} color="#00a884" aria-hidden /><p style={{ fontSize: 18, color: "#41525d", margin: "10px 0 4px" }}>Vishwaship Support Chat</p><p className="small">Pick a chat on the left. New customer messages appear here by themselves.</p></div></div>
          : <ChatPane key={selected} d={detail} canWrite={canWrite} onBack={() => pick(null)} onInfo={() => setInfo(true)} reload={async () => { await loadChat(); void loadList(); }} />}
      </div>
      <aside className="wai-info" aria-label="Customer and shipment">
        {info && <button type="button" className="wa-hbtn" style={{ color: "#54656f", float: "right" }} aria-label="Close details" onClick={() => setInfo(false)}><X size={18} /></button>}
        {detail ? <Details d={detail} canWrite={canWrite} reload={async () => { await loadChat(); void loadList(); }} /> : <p className="wa-empty">Customer and AWB details show here.</p>}
      </aside>
    </div>
    </>
  );
}

function ChatPane({ d, canWrite, onBack, onInfo, reload }: { d: Detail | null; canWrite: boolean; onBack: () => void; onInfo: () => void; reload: () => Promise<void> }) {
  const [local, setLocal] = useState<UiMessage[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  // the customer sees "typing…" while we type: repeated every 4 s (it runs out after 10 s), off when the box is emptied or left
  const typing = useRef<{ at: number; id: string; last: Promise<unknown> }>({ at: 0, id: "", last: Promise.resolve() });
  const signal = (chatId: string, on: boolean) => {
    const t = typing.current;
    if (on ? Date.now() - t.at < 4000 : !t.at) return;
    t.at = on ? Date.now() : 0; t.id = chatId;
    t.last = t.last.then(() => fetch(`/api/admin/support-chat/${chatId}/typing/`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ on }), keepalive: true })).catch(() => undefined);
  };
  const signalRef = useRef(signal); signalRef.current = signal;
  useEffect(() => () => signalRef.current(typing.current.id, false), []);
  if (!d) return <section className="wa-panel"><p className="wa-empty">Loading…</p></section>;
  const id = d.chat.id;

  const post = async (fd: FormData) => {
    const r = await fetch(`/api/admin/support-chat/${id}/`, { method: "POST", body: fd });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j?.error?.message ?? j?.message ?? "Not sent. Try again.");
    return j as { id: string | null };
  };
  const send = async (body: string, file: File | null) => {
    setErr(null);
    const key = cid("s");
    setLocal((l) => [...l, { id: key, from: "support", body, at: new Date().toISOString(), read: false, pending: true, attachments: file ? [{ name: file.name, kind: "document" }] : [] }]);
    const fd = new FormData();
    fd.set("cid", key); fd.set("body", body);
    if (file) fd.set("file", file);
    try {
      await typing.current.last; typing.current.at = 0; // a late "typing" never lands after the message
      const j = await post(fd);
      setLocal((l) => l.map((m) => (m.id === key ? { ...m, id: j.id ?? key, pending: false } : m)));
      await reload();
      return true;
    } catch (e) {
      setLocal((l) => l.filter((m) => m.id !== key));
      setErr((e as Error).message);
      return false;
    }
  };
  const called = async (solved: boolean) => {
    setBusy(true); setErr(null);
    try {
      const r = await fetch(`/api/admin/support-chat/${id}/called/`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ solved }) });
      if (!r.ok) throw new Error((await r.json().catch(() => null))?.error?.message ?? "Not saved. Try again.");
      await reload();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const setStatus = async (status: "open" | "closed") => {
    setBusy(true); setErr(null);
    const fd = new FormData();
    fd.set("cid", cid("st")); fd.set("body", ""); fd.set("status", status);
    try { await post(fd); await reload(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  const messages = [...d.messages, ...local.filter((m) => !d.messages.some((x) => x.id === m.id))];
  const closed = d.chat.status === "closed";

  return (
    <section className="wa-panel">
      <header className="wa-head">
        <button type="button" className="wa-hbtn hide-desk" aria-label="Back to chats" onClick={onBack}><ArrowLeft size={20} /></button>
        <span className="wa-av" style={{ width: 38, height: 38, background: "#dfe5e7", color: "#54656f", fontWeight: 700 }}>{d.customer.business.slice(0, 1).toUpperCase()}</span>
        <div className="wa-ht">
          <b>{d.customer.business}</b>
          <span>{d.chat.number}{d.chat.awb ? ` · AWB ${d.chat.awb}` : ""}{` · ${supportBox(d.chat.box).label}`}</span>
        </div>
        {canWrite && (closed
          ? <button type="button" className="wa-hbtn" title="Reopen chat" aria-label="Reopen chat" disabled={busy} onClick={() => void setStatus("open")}><RotateCcw size={19} /></button>
          : <button type="button" className="wa-hbtn" title="Close chat (solved)" aria-label="Close chat" disabled={busy} onClick={() => { if (confirm("Close this chat as solved? The customer can start a new chat any time.")) void setStatus("closed"); }}><Lock size={18} /></button>)}
        <button type="button" className="wa-hbtn" aria-label="Customer and AWB details" onClick={onInfo}><Info size={19} /></button>
      </header>
      {d.callSince && <div className="sb-callbar">
        <span><PhoneCall size={16} aria-hidden /> <b>Call {d.customer.name ?? d.customer.business}</b> Waiting since {listTime(d.callSince)}</span>
        <span className="sb-callacts">
          {d.customer.mobile && <a className="wai-btn green" href={`tel:${d.customer.mobile}`}>{d.customer.mobile}</a>}
          {canWrite && <><button type="button" className="wai-btn" disabled={busy} onClick={() => void called(true)}>Call done, solved</button><button type="button" className="wai-btn" disabled={busy} onClick={() => void called(false)}>Call done, not solved yet</button></>}
        </span>
      </div>}
      <Thread messages={messages} mine={(m) => m.from !== "customer"}
        label={(m) => (m.from === "bot" ? "🤖 Bot" : m.from === "support" ? m.by ?? "Vishwaship" : null)}
        fileHref={(m, i) => (m.pending ? null : `/api/admin/tickets/${id}/files/?m=${m.id}&i=${i}`)} />
      {err && <div className="wa-err" role="alert">{err}</div>}
      {!canWrite
        ? <div className="wa-closedbar"><span>You can read chats; replying needs the “tickets.write” permission.</span></div>
        : closed
          ? <div className="wa-closedbar"><span>Chat closed {d.messages.length ? `· last message ${timeOf(d.messages.at(-1)!.at)}` : ""}</span><button type="button" className="wa-new" disabled={busy} onClick={() => void setStatus("open")}><RotateCcw size={15} aria-hidden /> Reopen</button></div>
          : <>
            <div className="wai-canned" aria-label="Quick replies">{CANNED.map((c) => <button key={c} type="button" onClick={() => setDraft(c)} title={c}>{c.length > 34 ? `${c.slice(0, 34)}…` : c}</button>)}</div>
            {draft !== null
              ? <DraftComposer text={draft} onTyping={(on) => signal(id, on)} onCancel={() => { signal(id, false); setDraft(null); }} onSend={async (t) => { const ok = await send(t, null); if (ok) setDraft(null); return ok; }} />
              : <Composer onSend={send} placeholder="Type a reply" onTyping={(on) => signal(id, on)} />}
          </>}
    </section>
  );
}

/** A quick reply put in the box to edit before sending. */
function DraftComposer({ text, onSend, onCancel, onTyping }: { text: string; onTyping: (on: boolean) => void; onSend: (t: string) => Promise<boolean>; onCancel: () => void }) {
  const [t, setT] = useState(text);
  useEffect(() => setT(text), [text]);
  return (
    <div className="wa-foot">
      <div className="wa-inrow">
        <div className="wa-input"><button type="button" className="wa-clip" aria-label="Cancel quick reply" onClick={onCancel}><X size={18} /></button>
          <textarea rows={2} value={t} onChange={(e) => { setT(e.target.value); onTyping(!!e.target.value.trim()); }} aria-label="Message" autoFocus /></div>
        <button type="button" className="wa-send" aria-label="Send" disabled={!t.trim()} onClick={() => void onSend(t.trim())}>➤</button>
      </div>
    </div>
  );
}

function Details({ d, canWrite, reload }: { d: Detail; canWrite: boolean; reload: () => Promise<void> }) {
  const s = d.shipment;
  return (
    <>
      <h3>Ticket</h3>
      <p style={{ margin: "0 0 8px", overflowWrap: "anywhere" }}>{d.chat.subject}</p>
      <PlaceTicket key={d.chat.id} id={d.chat.id} box={d.chat.box} assignedTo={d.chat.assignedTo} staff={d.staff} canWrite={canWrite} limited={d.limited} onDone={() => void reload()} />
      <h3>Customer</h3>
      <p style={{ margin: "0 0 8px", fontSize: 15, fontWeight: 600 }}>{d.customer.business}</p>
      <div className="wai-kv">
        {d.customer.name && <><span>Name</span><b>{d.customer.name}</b></>}
        {d.customer.mobile && <><span>Mobile</span><b><a href={`tel:${d.customer.mobile}`}>{d.customer.mobile}</a></b></>}
        {d.customer.email && <><span>Email</span><b>{d.customer.email}</b></>}
        <span>KYC</span><b>{nice(d.customer.kyc || "—")}</b>
        {d.customer.walletPaise !== null && <><span>Wallet</span><b>{inr(d.customer.walletPaise)}</b></>}
      </div>
      <div className="wai-acts">
        {!d.limited && <Link className="wai-btn" href={`/admin/customers/${d.chat.orgId}/`}>Open customer</Link>}
        {d.customer.mobile && <a className="wai-btn" href={`https://wa.me/91${d.customer.mobile.replace(/\D/g, "").slice(-10)}`} target="_blank" rel="noopener">WhatsApp customer</a>}
      </div>
      <h3>Shipment</h3>
      {s ? (
        <>
          <div className="wai-kv">
            <span>AWB</span><b className="mono">{s.awb ?? "Pending"}</b>
            {s.orderNumber && <><span>Order</span><b>{s.orderNumber}</b></>}
            <span>Courier</span><b>{s.carrier}{s.service && s.service !== s.carrier ? ` · ${s.service}` : ""}</b>
            <span>Status</span><b>{nice(s.status)}</b>
            <span>Payment</span><b>{s.payment === "cod" ? `COD ${inr(s.codPaise)}` : nice(s.payment)}</b>
            <span>Receiver</span><b>{s.consignee}{s.city ? `, ${s.city}` : ""}{s.pincode ? ` ${s.pincode}` : ""}</b>
            <span>Booked</span><b>{new Date(s.bookedAt).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })}</b>
          </div>
          {!d.limited && s.awb && <div className="wai-acts"><Link className="wai-btn green" href={`/admin/tickets/?q=${encodeURIComponent(s.awb)}`}>Full AWB details</Link></div>}
        </>
      ) : <p className="small muted">No AWB attached.</p>}
      {!d.limited && <div className="wai-acts"><Link className="wai-btn" href={`/admin/tickets/?open=${d.chat.id}`}>Open as ticket</Link></div>}
      <h3>Chat</h3>
      <div className="wai-kv">
        <span>ID</span><b>{d.chat.number}</b>
        <span>Status</span><b><span className={`wai-status tks-${d.chat.state}`}>{STATE_LABEL[d.chat.state]}</span></b>
        {d.chat.topic && <><span>Topic</span><b>{d.chat.topic}</b></>}
        <span>Started</span><b>{new Date(d.chat.createdAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "numeric", minute: "2-digit" })}</b>
      </div>
    </>
  );
}

type Call = { ticketId: string; key: string; since: string; business: string; number: string; awb: string | null };
/** Every Admin page, also in a background tab: rings and shows a red popup for every new urgent call (owner 2026-12-31). */
export function UrgentCallWatcher() {
  const [calls, setCalls] = useState<Call[]>([]);
  useEffect(() => {
    const KEY = "vs-calls-rung";
    const read = (): string[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? "[]") as string[]; } catch { return []; } };
    let waiting = false;
    const ring = () => { waiting = !ringCall(); };
    // the browser plays nothing before the first click or key: a call that came earlier rings then
    const unlock = () => { unlockSound(); if (waiting) setTimeout(ring, 200); };
    const tick = async () => {
      const r = await once("calls", () => getJson<{ calls?: { list: Call[] } }>("/api/admin/support-chat/?lite=1"));
      if (!r?.calls) return;
      const rung = read(), fresh = r.calls.list.filter((c) => !rung.includes(c.key));
      setCalls((old) => [...old.filter((o) => r.calls!.list.some((c) => c.key === o.key)), ...fresh.filter((f) => !old.some((o) => o.key === f.key))]);
      if (!fresh.length) return;
      // written first, so a second tab of this computer does not ring too
      try { localStorage.setItem(KEY, JSON.stringify([...rung, ...fresh.map((c) => c.key)].slice(-300))); } catch { /* ignore */ }
      ring();
    };
    void tick();
    const t = setInterval(tick, 30_000);
    document.addEventListener("pointerdown", unlock); document.addEventListener("keydown", unlock);
    return () => { clearInterval(t); document.removeEventListener("pointerdown", unlock); document.removeEventListener("keydown", unlock); };
  }, []);
  const c = calls[0];
  if (!c) return null;
  return (
    <SwipeToast key={c.key} href={calls.length > 1 ? "/admin/support-chat/?b=call" : `/admin/support-chat/?b=call&c=${c.ticketId}`} className="wa-toast admin sb-calltoast" onClose={() => setCalls([])}>
      <span className="wa-av" style={{ width: 36, height: 36, background: "#b91c1c", color: "#fff" }}><PhoneCall size={18} aria-hidden /></span>
      <span className="wa-toast-t"><b>{calls.length > 1 ? `${calls.length} customers are waiting for our call` : `Urgent call: ${c.business}`}</b><span>{calls.length > 1 ? calls.slice(0, 4).map((x) => x.business).join(", ") : `${c.number}${c.awb ? `, AWB ${c.awb}` : ""}. We told them that our team will talk to them.`}</span></span>
    </SwipeToast>
  );
}

/** Every Admin page: a popup + nav badge refresh when a customer writes in Support Chat (polled every 20 s). */
export function SupportChatWatcher() {
  const path = usePathname();
  const router = useRouter();
  const [toast, setToast] = useState<null | { id: string; ticketId: string; business: string; awb: string | null; body: string }>(null);
  const last = useRef<string | null>(null);
  const count = useRef<number | null>(null);
  useEffect(() => {
    const KEY = "vs-admin-chat-toasted";
    const tick = async () => {
      if (document.visibilityState !== "visible") return;
      const r = await once("watch", () => getJson<{ chats: number; latest: null | { id: string; ticketId: string; business: string; awb: string | null; body: string } }>("/api/admin/support-chat/?lite=1"));
      if (!r) return;
      if (count.current !== null && r.chats !== count.current) router.refresh(); // nav badge
      count.current = r.chats;
      const l = r.latest;
      if (!l || l.id === last.current) return;
      last.current = l.id;
      let seen: string | null = null;
      try { seen = sessionStorage.getItem(KEY); } catch { /* ignore */ }
      if (seen === l.id || window.location.pathname.startsWith("/admin/support-chat")) return;
      try { sessionStorage.setItem(KEY, l.id); } catch { /* ignore */ }
      setToast(l);
    };
    void tick();
    const t = setInterval(tick, 20_000);
    return () => clearInterval(t);
  }, [router]);
  useEffect(() => { if (!toast) return; const t = setTimeout(() => setToast(null), 12_000); return () => clearTimeout(t); }, [toast]);
  if (!toast || path?.startsWith("/admin/support-chat")) return null;
  return (
    <SwipeToast key={toast.id} href={`/admin/support-chat/?c=${toast.ticketId}`} className="wa-toast admin" onClose={() => setToast(null)}>
      <span className="wa-av" style={{ width: 36, height: 36, background: "#dfe5e7", color: "#54656f", fontWeight: 700 }}>{toast.business.slice(0, 1).toUpperCase()}</span>
      <span className="wa-toast-t"><b>💬 {toast.business}{toast.awb ? ` · AWB ${toast.awb}` : ""}</b><span>{toast.body}</span></span>
    </SwipeToast>
  );
}
