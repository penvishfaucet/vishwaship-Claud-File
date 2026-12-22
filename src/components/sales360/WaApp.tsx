"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, Check, CheckCheck, Clock, FileText, Info, Paperclip, Phone, RefreshCw, Search, Send, Sparkles, X, AlertTriangle, ExternalLink } from "lucide-react";
import type { ChatMsg, TemplateOpt } from "@/components/admin/CrmWaChat";
import type { AiDraftView } from "./SalesAiCard";

export type WaRow = {
  id: string; name: string; company: string; at: string | null; unread: number; needsReply: boolean; optOut: boolean;
  lastText: string; lastOut: boolean; lastStatus: string | null; ai: boolean;
};
export type WaChatHead = {
  id: string; name: string; mobile: string; ref: string; stage: string; owner: string | null; score: number; company: string; city: string; monthly: number | null; campaign: string;
  optOut: boolean; connected: boolean; windowOpen: boolean; windowEndsAt: string | null; templates: TemplateOpt[]; templatesError: string | null; chat: ChatMsg[]; draft: AiDraftView | null;
};

const API = "/api/admin/sales360";
async function post(body: Record<string, unknown>): Promise<{ ok: boolean; message: string }> {
  const r = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).catch(() => null);
  const j = r ? await r.json().catch(() => ({})) : {};
  return { ok: !!r?.ok, message: r?.ok ? j.message ?? "Done" : j.error?.message ?? "Internet problem — try again" };
}

const TZ = "Asia/Kolkata";
const dayKey = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: TZ });
const time = (iso: string) => new Date(iso).toLocaleTimeString("en-IN", { timeZone: TZ, hour: "numeric", minute: "2-digit", hour12: true });
function dayLabel(iso: string) {
  const k = dayKey(iso), today = dayKey(new Date().toISOString()), yest = dayKey(new Date(Date.now() - 86400_000).toISOString());
  if (k === today) return "Today";
  if (k === yest) return "Yesterday";
  return new Date(iso).toLocaleDateString("en-IN", { timeZone: TZ, day: "numeric", month: "long", year: "numeric" });
}
/** Chat list time: 2:34 pm today, "Yesterday", else 12/12/2026. */
function listTime(iso: string | null) {
  if (!iso) return "";
  const l = dayLabel(iso);
  return l === "Today" ? time(iso) : l === "Yesterday" ? l : new Date(iso).toLocaleDateString("en-IN", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
}
const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
const HUES = [14, 160, 200, 260, 320, 30, 100, 230];
const avatarBg = (id: string) => `hsl(${HUES[[...id].reduce((s, c) => s + c.charCodeAt(0), 0) % HUES.length]} 45% 55%)`;

function Ticks({ s }: { s?: string | null }) {
  if (s === "read") return <CheckCheck size={16} className="wa-tick read" aria-label="Read" />;
  if (s === "delivered") return <CheckCheck size={16} className="wa-tick" aria-label="Delivered" />;
  if (s === "sent") return <Check size={16} className="wa-tick" aria-label="Sent" />;
  if (s === "failed") return <AlertTriangle size={14} className="wa-tick fail" aria-label="Not delivered" />;
  if (s === "pending") return <Clock size={13} className="wa-tick" aria-label="Sending" />;
  return null;
}
const Avatar = ({ id, name, size = 49 }: { id: string; name: string; size?: number }) => (
  <span className="wa-av" style={{ width: size, height: size, background: avatarBg(id), fontSize: size * 0.36 }} aria-hidden>{initials(name)}</span>
);

const FILTERS = [
  { key: "all", label: "All" }, { key: "unread", label: "Unread" }, { key: "reply", label: "Needs reply" }, { key: "ai", label: "🤖 AI" }, { key: "optout", label: "STOP" },
] as const;

export function WaApp({ me, rows, tab, q, counts, aiMode, aiName, chat }: {
  me: string; rows: WaRow[]; tab: string; q: string; counts: { unread: number; reply: number; ai: number }; aiMode: string; aiName: string; chat: WaChatHead | null;
}) {
  const router = useRouter();
  const href = (p: Record<string, string | undefined>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ tab: tab === "all" ? undefined : tab, q: q || undefined, ...p })) if (v) u.set(k, v);
    const s = u.toString();
    return `/admin/chats/${s ? `?${s}` : ""}`;
  };
  // live: new messages and ticks every 8 s while the window is visible
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === "visible") router.refresh(); }, 8000);
    return () => clearInterval(t);
  }, [router]);

  return (
    <div className={`wa-app${chat ? " has-chat" : ""}`}>
      <aside className="wa-side" aria-label="Chats">
        <header className="wa-side-head">
          <span className="wa-av me" style={{ width: 40, height: 40, fontSize: 15 }} title={me}>{initials(me)}</span>
          <div className="wa-side-title"><b>Vishwaship Sales</b><small>{aiMode === "off" ? "AI off" : aiMode === "auto" ? `🤖 ${aiName} (AI) answers new leads` : `🤖 ${aiName} (AI) helping`}</small></div>
          <button className="wa-ic" onClick={() => router.refresh()} aria-label="Refresh" title="Refresh"><RefreshCw size={20} /></button>
          <Link className="wa-ic" href="/admin/sales360/" aria-label="Back to Sales360" title="Back to Sales360"><ArrowLeft size={20} /></Link>
        </header>
        <form className="wa-search" action="/admin/chats/" role="search">
          {tab !== "all" && <input type="hidden" name="tab" value={tab} />}
          <Search size={18} aria-hidden />
          <input name="q" defaultValue={q} placeholder="Search name, business or number" aria-label="Search chats" />
        </form>
        <nav className="wa-filters" aria-label="Filter chats">
          {FILTERS.map((f) => {
            const n = f.key === "unread" ? counts.unread : f.key === "reply" ? counts.reply : f.key === "ai" ? counts.ai : 0;
            return <Link key={f.key} className={tab === f.key ? "on" : ""} href={href({ tab: f.key === "all" ? undefined : f.key, lead: undefined })}>{f.label}{n ? ` ${n}` : ""}</Link>;
          })}
        </nav>
        <ul className="wa-list">
          {rows.map((r) => (
            <li key={r.id}>
              <Link className={chat?.id === r.id ? "on" : ""} href={href({ lead: r.id })} scroll={false}>
                <Avatar id={r.id} name={r.name} />
                <span className="wa-row">
                  <span className="wa-row-top"><b>{r.name}</b><small className={r.unread ? "new" : ""}>{listTime(r.at)}</small></span>
                  <span className="wa-row-bot">
                    <span className="wa-prev">
                      {r.optOut ? "⛔ " : ""}{r.ai ? <Sparkles size={14} className="wa-ai-dot" aria-label="AI reply ready" /> : null}
                      {r.lastOut && <Ticks s={r.lastStatus} />}{r.lastText.replace(/^🤖\s*/, "") || r.company}
                    </span>
                    {r.unread > 0 ? <span className="wa-badge">{r.unread}</span> : r.needsReply ? <span className="wa-dot" title="Waiting for your reply" /> : null}
                  </span>
                </span>
              </Link>
            </li>
          ))}
          {!rows.length && <li className="wa-empty">{q ? "No chats match your search." : tab === "ai" ? "No AI replies waiting." : "No chats here."}</li>}
        </ul>
      </aside>
      <main className="wa-main">
        {chat ? <ChatPane key={chat.id} c={chat} back={href({ lead: undefined })} aiName={aiName} /> : (
          <div className="wa-welcome">
            <div className="wa-welcome-logo" aria-hidden>💬</div>
            <h1>Vishwaship Sales WhatsApp</h1>
            <p>Business number +91 85320 32394. Pick a chat on the left. {aiMode === "auto" ? `${aiName} (AI) answers new leads by itself. Write in a chat and the AI stays quiet there for 24 hours. For older leads and customers it writes a reply — you check and send it.` : aiMode !== "off" ? `${aiName} (AI) writes a reply for every new message — you check and send it.` : ""}</p>
          </div>
        )}
      </main>
    </div>
  );
}

function ChatPane({ c, back, aiName }: { c: WaChatHead; back: string; aiName: string }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState<ChatMsg[]>([]);
  const [info, setInfo] = useState(false);
  const [sheet, setSheet] = useState<"" | "tpl" | "attach">("");
  const [mType, setMType] = useState<"image" | "video">("image");
  const [mUrl, setMUrl] = useState("");
  const [tpl, setTpl] = useState(c.templates[0]?.name ?? "");
  const [tplMedia, setTplMedia] = useState("");
  const [aiHidden, setAiHidden] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  // "sending" bubbles until the refreshed chat (with the real message and its tick) arrives
  useEffect(() => { setPending([]); }, [c.chat.length]);
  const shown = useMemo(() => [...c.chat, ...pending], [c.chat, pending]);
  const lastId = shown.at(-1)?.id;
  useEffect(() => { const el = scroller.current; if (el) el.scrollTop = el.scrollHeight; }, [lastId]);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(null), 5000); return () => clearTimeout(t); }, [note]);

  const d = c.draft;
  const aiOpen = !!d && d.status === "pending" && !aiHidden;

  // the customer sees "typing…" on WhatsApp while a reply is typed here (it lasts 25 s there, so one signal per 20 s)
  const typingAt = useRef(0);
  function typed(v: string) {
    if (v.trim().length < 2 || Date.now() - typingAt.current < 20_000) return;
    typingAt.current = Date.now();
    void post({ op: "wa_typing", id: c.id });
  }

  async function run(body: Record<string, unknown>, optimistic?: string) {
    setBusy(true); setNote(null);
    if (optimistic) setPending((p) => [...p, { id: `tmp${Date.now()}`, dir: "out", text: optimistic, at: new Date().toISOString(), status: "pending" }]);
    const r = await post({ id: c.id, ...body });
    setBusy(false);
    if (!r.ok) { setPending((p) => p.filter((m) => m.text !== optimistic)); setNote({ ok: false, text: r.message }); return false; }
    typingAt.current = 0; // a message ends "typing…" on their side
    if (!optimistic) setNote({ ok: true, text: r.message });
    router.refresh();
    return true;
  }
  async function sendText() {
    const t = text.trim();
    if (!t || busy) return;
    setText("");
    // the AI suggestion was edited into the box: send it as the suggestion (keeps the AI's record)
    const viaAi = d && d.status === "pending" && aiHidden;
    if (!(await run(viaAi ? { op: "ai_send", draftId: d!.id, text: t } : { op: "wa_text", text: t }, t))) setText(t);
  }
  const groups: Array<{ day: string; msgs: ChatMsg[] }> = [];
  for (const m of shown) {
    const day = dayLabel(m.at);
    if (groups.at(-1)?.day !== day) groups.push({ day, msgs: [] });
    groups.at(-1)!.msgs.push(m);
  }
  const t = c.templates.find((x) => x.name === tpl);
  const tplNeedsMedia = !!t && ["IMAGE", "VIDEO", "DOCUMENT"].includes(t.header);
  const tplShownMedia = tplMedia.trim() || t?.mediaUrl || "";
  const tplText = t ? t.vars.reduce((s, v) => s.replace(new RegExp(`\\{\\{\\s*${v}\\s*\\}\\}`, "g"), (c.name.split(/\s+/)[0] || "there")), t.body) : "";

  return (
    <div className="wa-chat">
      <header className="wa-chat-head">
        <Link className="wa-ic wa-back" href={back} aria-label="Back to chats"><ArrowLeft size={22} /></Link>
        <button className="wa-chat-who" onClick={() => setInfo((v) => !v)} aria-expanded={info}>
          <Avatar id={c.id} name={c.name} size={40} />
          <span><b>{c.name}</b><small>{c.ref} · {c.stage}{c.owner ? ` · ${c.owner}` : ""}{c.windowOpen ? "" : " · 24 h window closed"}</small></span>
        </button>
        {c.mobile && <a className="wa-ic" href={`tel:+91${c.mobile.replace(/\D/g, "").slice(-10)}`} aria-label={`Call ${c.name}`} title="Call"><Phone size={20} /></a>}
        <button className="wa-ic" onClick={() => setInfo((v) => !v)} aria-label="Lead info" title="Lead info"><Info size={20} /></button>
      </header>

      <div className="wa-body">
        <div className="wa-msgs" ref={scroller} aria-live="polite" aria-label={`Chat with ${c.name}`}>
          {!c.connected && <p className="wa-sys">WhatsApp business number is not connected (Admin → API Keys &amp; Services).</p>}
          {c.optOut && <p className="wa-sys warn">This customer sent STOP — only reply if they write to you.</p>}
          {!shown.length && <p className="wa-sys">No messages yet. Send a template to start the chat.</p>}
          {groups.map((g) => (
            <div key={g.day}>
              <div className="wa-day"><span>{g.day}</span></div>
              {g.msgs.map((m) => (
                <div key={m.id} className={`wa-bub ${m.dir === "in" ? "in" : "out"}${m.dir === "manual" ? " manual" : ""}`}>
                  {m.mediaUrl && m.mediaType === "image" && <img src={m.mediaUrl} alt="" className="wa-media" loading="lazy" />}
                  {m.mediaUrl && m.mediaType === "video" && <video src={m.mediaUrl} className="wa-media" controls preload="none" />}
                  <span className="wa-txt">{m.text.replace(/^🤖\s*/, "").replace(/^(🖼️|🎬)\s*/, "")}</span>
                  <span className="wa-meta">
                    {m.dir !== "in" && m.by ? <i>{m.by === "Automation" || m.text.startsWith("🤖") ? "auto" : m.by.split(" ")[0]}</i> : m.dir !== "in" && m.text.startsWith("🤖") ? <i>auto</i> : null}
                    {time(m.at)}{m.dir !== "in" && <Ticks s={m.status} />}
                  </span>
                  {m.error && <span className="wa-err">{m.error}</span>}
                </div>
              ))}
            </div>
          ))}
        </div>

        {info && (
          <aside className="wa-info" aria-label="Lead info">
            <header><button className="wa-ic" onClick={() => setInfo(false)} aria-label="Close"><X size={20} /></button><b>Lead info</b></header>
            <div className="wa-info-top"><Avatar id={c.id} name={c.name} size={96} /><h2>{c.name}</h2><p>+91 {c.mobile}</p></div>
            <dl>
              <div><dt>Lead</dt><dd>{c.ref}{c.company ? ` · ${c.company}` : ""}</dd></div>
              <div><dt>Step</dt><dd>{c.stage}</dd></div>
              <div><dt>Score</dt><dd>{c.score}/100</dd></div>
              <div><dt>Owner</dt><dd>{c.owner ?? "Unassigned"}</dd></div>
              {c.city && <div><dt>City</dt><dd>{c.city}</dd></div>}
              {c.monthly ? <div><dt>Monthly orders</dt><dd>{c.monthly}</dd></div> : null}
              {c.campaign && <div><dt>Came from</dt><dd>{c.campaign}</dd></div>}
            </dl>
            <Link className="wa-btn" href={`/admin/sales360/lead/${c.id}/`}><ExternalLink size={16} /> Open lead workspace</Link>
          </aside>
        )}
      </div>

      {aiOpen && d && (
        <section className="wa-ai" aria-label="AI suggested reply">
          <div className="wa-ai-head">
            <Sparkles size={16} /> <b>{aiName} (AI) suggests</b>
            <small>{d.language} · {d.stageLabel} · {d.quality}{d.handToOwner ? " · 🔥 talk yourself" : ""}</small>
            <button className="wa-ic sm" onClick={() => run({ op: "ai_dismiss", draftId: d.id })} aria-label="Dismiss suggestion" title="Dismiss"><X size={16} /></button>
          </div>
          {d.forPerson && <p className="wa-ai-sum">🙋 AI इसे खुद नहीं भेजेगा: आप देखकर जवाब दें</p>}
          {d.summaryHi && <p className="wa-ai-sum">{d.summaryHi}</p>}
          <p className="wa-ai-txt">{d.reply}</p>
          <div className="wa-ai-act">
            <button className="wa-btn pri" disabled={busy || !c.windowOpen} title={c.windowOpen ? "" : "24 h window closed — send a template"}
              onClick={() => run({ op: "ai_send", draftId: d.id, text: d.reply }, d.reply)}><Send size={15} /> Send</button>
            <button className="wa-btn" disabled={busy} onClick={() => { setText(d.reply); setAiHidden(true); setTimeout(() => box.current?.focus(), 0); }}>Edit</button>
            <button className="wa-btn" disabled={busy} onClick={() => run({ op: "ai_apply", draftId: d.id })}>Update CRM</button>
          </div>
        </section>
      )}

      {sheet === "tpl" && (
        <section className="wa-sheet" aria-label="Templates">
          <div className="wa-sheet-head"><b>Send a template</b><button className="wa-ic sm" onClick={() => setSheet("")} aria-label="Close"><X size={18} /></button></div>
          {c.templatesError ? <p className="wa-sys warn">{c.templatesError}</p> : !c.templates.length ? <p className="wa-sys">No approved templates yet.</p> : (
            <>
              <div className="wa-chips">{c.templates.map((x) => <button key={x.name} className={tpl === x.name ? "on" : ""} onClick={() => { setTpl(x.name); setTplMedia(""); }}>{x.name}{x.header === "IMAGE" ? " 🖼️" : x.header === "VIDEO" ? " 🎬" : ""}</button>)}</div>
              {t && <div className="wa-bub out preview">{tplNeedsMedia && tplShownMedia && t.header === "IMAGE" ? <img src={tplShownMedia} alt="" className="wa-media" /> : null}<span className="wa-txt">{tplText}</span>{t.buttons.length ? <span className="wa-tbtns">{t.buttons.map((b) => <span key={b}>{b}</span>)}</span> : null}</div>}
              {tplNeedsMedia && <input className="wa-in" value={tplMedia} onChange={(e) => setTplMedia(e.target.value)} placeholder={t?.mediaUrl ? "Saved photo / video is used — paste a link to change" : "Photo / video link (https://…)"} aria-label="Template photo or video link" />}
              <button className="wa-btn pri" disabled={busy || !t || (tplNeedsMedia && !tplShownMedia)} onClick={async () => { if (await run({ op: "wa_template", template: tpl, mediaUrl: tplMedia.trim() }, tplText)) setSheet(""); }}><Send size={15} /> Send template</button>
            </>
          )}
        </section>
      )}
      {sheet === "attach" && (
        <section className="wa-sheet" aria-label="Attach">
          <div className="wa-sheet-head"><b>Send a photo or video</b><button className="wa-ic sm" onClick={() => setSheet("")} aria-label="Close"><X size={18} /></button></div>
          <div className="wa-chips"><button className={mType === "image" ? "on" : ""} onClick={() => setMType("image")}>🖼️ Photo</button><button className={mType === "video" ? "on" : ""} onClick={() => setMType("video")}>🎬 Video</button></div>
          <input className="wa-in" value={mUrl} onChange={(e) => setMUrl(e.target.value)} placeholder="Link of the photo / video (https://… .jpg / .png / .mp4)" aria-label="Photo or video link" />
          <input className="wa-in" value={text} onChange={(e) => setText(e.target.value)} placeholder="Caption (optional)" aria-label="Caption" />
          <button className="wa-btn pri" disabled={busy || !/^https:\/\//i.test(mUrl.trim())} onClick={async () => { const cap = text; setText(""); if (await run({ op: "wa_text", text: cap, mediaType: mType, mediaUrl: mUrl.trim() }, `${mType === "image" ? "🖼️" : "🎬"} ${cap}`.trim())) { setMUrl(""); setSheet(""); } else setText(cap); }}><Send size={15} /> Send</button>
        </section>
      )}

      {note && <p className={`wa-note ${note.ok ? "ok" : "err"}`} role="status">{note.text}</p>}

      <footer className="wa-compose">
        {c.windowOpen ? (
          <>
            <button className="wa-ic" onClick={() => setSheet(sheet === "attach" ? "" : "attach")} aria-label="Attach photo or video" title="Attach"><Paperclip size={22} /></button>
            <button className="wa-ic" onClick={() => setSheet(sheet === "tpl" ? "" : "tpl")} aria-label="Templates" title="Templates"><FileText size={22} /></button>
            <textarea ref={box} className="wa-box" rows={1} value={text} placeholder="Type a message" aria-label="Message"
              onChange={(e) => { setText(e.target.value); typed(e.target.value); e.target.style.height = "auto"; e.target.style.height = `${Math.min(140, e.target.scrollHeight)}px`; }}
              onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); void sendText(); } }} />
            <button className="wa-send" disabled={busy || !text.trim()} onClick={() => void sendText()} aria-label="Send"><Send size={20} /></button>
          </>
        ) : (
          <div className="wa-closed">
            <span>24 hours have passed since their last message — WhatsApp allows only an approved template now.</span>
            <button className="wa-btn pri" onClick={() => setSheet(sheet === "tpl" ? "" : "tpl")}><FileText size={15} /> Choose template</button>
          </div>
        )}
      </footer>
    </div>
  );
}
