"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { s3post } from "./S360Client";

/**
 * Sales360 Lead Workspace (owner 2026-12-11): mobile-first compact cards, 4 quick actions (Call | WhatsApp |
 * Follow-up | Notes) + Move Lead + More, bottom sheets instead of popups, and Start Working (one lead at a time).
 * Every rule is checked again on the server (POST /api/admin/sales360).
 */
type Opt = { key: string; label: string };
type Account = {
  id: string; registered: boolean; kyc: string; activated: boolean; recharged: boolean; firstRecharge: number | null; rechargeCount: number;
  rechargeTotal: number; lastRecharge: string; shipments: number; commission: number; beneficiary: string; convertedAt: string;
};
export type WCard = {
  id: string; ref: string; name: string; company: string; mobile: string; tel: string; wa: string; stage: string; stageLabel: string;
  business: string; channel: string; ship: string; priority: string; priorityLabel: string; priorityTone: string; volume: string;
  last: string; lastAt: string; next: string; nextAt: string | null; overdue: boolean; owner: string; canWork: boolean; closeReason: string | null; account: Account | null;
};
type Msg = { key: string; label: string; text: string };
type Props = {
  cards: WCard[]; stages: Opt[]; closeReasons: Opt[]; outcomes: Opt[]; presets: Opt[]; messages: Msg[]; priorities: Opt[]; showOwner: boolean; total: number;
};
type SheetKind = "call" | "wa" | "follow" | "note" | "move" | "more";

const rs = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const draftKey = (id: string, kind: string) => `s3-draft:${id}:${kind}`;
function useDraft(id: string, kind: string): [string, (v: string) => void, () => void] {
  const [v, setV] = useState("");
  useEffect(() => { try { setV(sessionStorage.getItem(draftKey(id, kind)) ?? ""); } catch { setV(""); } }, [id, kind]);
  const set = (x: string) => { setV(x); try { if (x) sessionStorage.setItem(draftKey(id, kind), x); else sessionStorage.removeItem(draftKey(id, kind)); } catch { /* private mode */ } };
  return [v, set, () => set("")];
}
const fill = (t: string, name: string) => t.replace(/\{name\}/g, name.split(" ")[0] || "");
/** Same chat link, only the text changed — the lead's number (phone=…) is always kept, so WhatsApp opens their chat, never the forward list. */
function waUrl(wa: string, text: string) {
  if (!wa) return "";
  try { const u = new URL(wa); if (text) u.searchParams.set("text", text); else u.searchParams.delete("text"); return u.toString().replace(/\+/g, "%20"); } catch { return wa; }
}

function Milestones({ a }: { a: Account | null }) {
  const steps = [
    { k: "Registration", done: !!a?.registered },
    { k: "KYC", done: !!a && ["pending", "approved", "changes_requested"].includes(a.kyc), part: a?.kyc === "pending" || a?.kyc === "changes_requested" },
    { k: "Activation", done: !!a?.activated },
  ];
  return (
    <div className="s3w-ms" aria-label="Account milestones">
      {steps.map((s) => <span key={s.k} className={`s3w-m ${s.done && !s.part ? "ok" : s.part ? "part" : ""}`}>{s.done && !s.part ? "✓" : s.part ? "…" : "○"} {s.k}</span>)}
    </div>
  );
}

/** Small line icons (stroke = currentColor); WhatsApp uses its own green logo. */
const I = {
  call: <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/></svg>,
  wa: <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden><path fill="#25D366" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2z"/><path fill="#fff" d="M17.3 14.4c-.3-.1-1.7-.8-1.9-.9-.3-.1-.5-.1-.6.1l-.9 1.1c-.2.2-.3.2-.6.1a7.6 7.6 0 0 1-3.8-3.3c-.3-.5.3-.5.8-1.6.1-.2 0-.4 0-.5l-.9-2.1c-.2-.5-.5-.5-.6-.5h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.4.8 3.2.7.5-.1 1.7-.7 1.9-1.4.2-.7.2-1.2.2-1.4-.1-.1-.2-.2-.5-.3z"/></svg>,
  clock: <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>,
  note: <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>,
  move: <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12h14M13 6l6 6-6 6"/></svg>,
  more: <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>,
  phone: <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/></svg>,
  shop: <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden><path d="M3 9l2-5h14l2 5M4 9v11h16V9M9 20v-6h6v6"/></svg>,
};
const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
const AV = ["#14294A", "#0f766e", "#7c3aed", "#c2410c", "#0369a1", "#15803d"];
const avColor = (n: string) => AV[[...n].reduce((t, ch) => t + ch.charCodeAt(0), 0) % AV.length];

function CardView({ c, open, showOwner }: { c: WCard; open: (k: SheetKind) => void; showOwner: boolean }) {
  const a = c.account;
  return (
    <article className={`s3w-card st-${c.stage}`} aria-label={c.name}>
      <header>
        <span className="s3w-av" style={{ background: avColor(c.name) }} aria-hidden>{initials(c.name)}</span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <b className="s3w-name">{c.name}</b>
          <div className="s3w-sub">{c.company ? <span>{I.shop} {c.company}</span> : null}{c.mobile ? <span>{I.phone} {c.mobile}</span> : null}</div>
        </div>
        {c.priorityLabel && <span className={`s3-pill ${c.priorityTone}`}>{c.priorityLabel}</span>}
      </header>
      <div className="s3w-tags">
        {c.business && <span className="s3w-tag biz">{c.business}</span>}
        {c.channel && <span className="s3w-tag ch">{c.channel}</span>}
        <span className="s3w-tag ship">{c.ship}</span>
        <span className="s3w-tag vol">📦 {c.volume} orders/mo</span>
      </div>
      {(c.stage === "interested" || c.stage === "recharge_pending") && <Milestones a={a} />}
      {(c.stage === "recharge_pending" || c.stage === "converted") && a && (
        <dl className="s3w-acct">
          <div><dt>Account ID</dt><dd>{a.id}</dd></div>
          {c.stage === "recharge_pending" ? <>
            <div><dt>KYC</dt><dd>{a.kyc.replace("_", " ")}</dd></div>
            <div><dt>Recharge</dt><dd>{a.recharged ? "Received" : "Not yet"}</dd></div>
          </> : <>
            <div><dt>Converted</dt><dd>{a.convertedAt || "—"}</dd></div>
            <div><dt>First recharge</dt><dd>{a.firstRecharge != null ? rs(a.firstRecharge) : "—"}</dd></div>
            <div><dt>Recharges</dt><dd>{a.rechargeCount} · {rs(a.rechargeTotal)}</dd></div>
            <div><dt>Last recharge</dt><dd>{a.lastRecharge || "—"}</dd></div>
            <div><dt>Shipments</dt><dd>{a.shipments}</dd></div>
            <div><dt>Commission</dt><dd>{rs(a.commission)} · {a.beneficiary}</dd></div>
          </>}
        </dl>
      )}
      <p className="s3w-last">{c.last ? <>“{c.last}” <span className="s3-muted">{c.lastAt}</span></> : <span className="s3-muted">No conversation yet</span>}</p>
      <div className="s3w-meta">
        <span className={c.overdue ? "s3w-over" : c.next ? "s3w-next" : "s3-muted"}>{I.clock} {c.next ? `${c.overdue ? "Overdue · " : "Next: "}${c.next}` : "No follow-up set"}</span>
        {showOwner && <span className="s3-muted">{c.owner}</span>}
        <Link href={`/admin/sales360/lead/${c.id}/`} className="link">View details</Link>
      </div>
      {c.canWork ? (
        <div className="s3w-acts">
          {c.tel ? <a className="s3w-act call" href={c.tel} onClick={() => open("call")}>{I.call}<span>Call</span></a> : <button className="s3w-act call" disabled>{I.call}<span>Call</span></button>}
          <button className="s3w-act wa" disabled={!c.wa} onClick={() => open("wa")}>{I.wa}<span>WhatsApp</span></button>
          <button className="s3w-act fu" onClick={() => open("follow")}>{I.clock}<span>Follow-up</span></button>
          <button className="s3w-act nt" onClick={() => open("note")}>{I.note}<span>Notes</span></button>
          <button className="s3w-act move" onClick={() => open("move")}>{I.move}<span>Move</span></button>
          <button className="s3w-act" onClick={() => open("more")} aria-label="More">{I.more}<span>More</span></button>
        </div>
      ) : <p className="s3-muted" style={{ margin: "6px 0 0" }}>View only (another executive&apos;s lead)</p>}
    </article>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);
  return (
    <div className="s3w-back" onClick={onClose}>
      <section className="s3w-sheet" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="s3w-grab" aria-hidden />
        <div className="row" style={{ justifyContent: "space-between", alignItems: "center" }}><h3 style={{ margin: 0 }}>{title}</h3><button className="s3-btn sm" onClick={onClose}>Close</button></div>
        {children}
      </section>
    </div>
  );
}

function Chips({ opts, v, set, label }: { opts: Opt[]; v: string; set: (k: string) => void; label: string }) {
  return (
    <div className="s3-chips" role="radiogroup" aria-label={label}>
      {opts.map((o) => <button key={o.key} type="button" role="radio" aria-checked={v === o.key} className={`s3-chip ${v === o.key ? "on" : ""}`} onClick={() => set(v === o.key ? "" : o.key)}>{o.label}</button>)}
    </div>
  );
}

function Sheets({ c, kind, p, close, done }: { c: WCard; kind: SheetKind; p: Props; close: () => void; done: (moved: boolean, text: string) => void }) {
  const [callNote, setCallNote, clearCall] = useDraft(c.id, "call");
  const [note, setNote, clearNote] = useDraft(c.id, "note");
  const [outcome, setOutcome] = useState("");
  const [nextStage, setNextStage] = useState("");
  const [closeReason, setCloseReason] = useState("");
  const [preset, setPreset] = useState("");
  const [at, setAt] = useState("");
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const send = async (body: Record<string, unknown>, moved: boolean, after?: () => void) => {
    setBusy(true); setErr("");
    const r = await s3post({ id: c.id, ...body });
    setBusy(false);
    if (!r.ok) { setErr(r.message); return; }
    after?.();
    done(moved, r.message);
  };
  const when = (
    <div style={{ marginTop: 10 }}>
      <div className="s3-muted" style={{ marginBottom: 6 }}>Next follow-up (IST)</div>
      <Chips opts={[...p.presets, { key: "custom", label: "Custom" }]} v={at ? "custom" : preset} set={(k) => { if (k === "custom") { setPreset(""); setAt(at || " "); } else { setPreset(k); setAt(""); } }} label="Follow-up time" />
      {at && <input type="datetime-local" className="input" aria-label="Custom follow-up time" value={at.trim()} onChange={(e) => setAt(e.target.value || " ")} style={{ marginTop: 8, maxWidth: 260 }} />}
    </div>
  );
  const errLine = err ? <p className="s3-msg err" role="alert">{err}</p> : null;
  if (kind === "call") return (
    <Sheet title={`Call · ${c.name}`} onClose={close}>
      <Chips opts={p.outcomes} v={outcome} set={setOutcome} label="Call outcome" />
      <textarea className="input" rows={3} value={callNote} onChange={(e) => setCallNote(e.target.value)} maxLength={2000} placeholder="What did they say?" style={{ marginTop: 10 }} aria-label="Call note" />
      {outcome !== "wrong_number" && <>
        <div className="s3-muted" style={{ margin: "10px 0 6px" }}>Next step (optional)</div>
        <Chips opts={[...p.stages.filter((s) => s.key !== c.stage && s.key !== "converted"), { key: "closed", label: "Close lead" }]} v={nextStage} set={setNextStage} label="Next step" />
        {nextStage === "closed" && <div style={{ marginTop: 8 }}><Chips opts={p.closeReasons.filter((r) => r.key !== "invalid")} v={closeReason} set={setCloseReason} label="Close reason" /></div>}
      </>}
      {nextStage !== "closed" && outcome !== "wrong_number" && when}
      {errLine}
      <button className="s3-btn pri" style={{ marginTop: 12, width: "100%" }} disabled={busy || !outcome || (nextStage === "closed" && !closeReason)}
        onClick={() => send({ op: "call", outcome, note: callNote, preset, at: at.trim(), stage: nextStage, closeReason }, !!nextStage || outcome === "wrong_number", clearCall)}>Save call</button>
    </Sheet>
  );
  if (kind === "wa") return (
    <Sheet title={`WhatsApp · ${c.name}`} onClose={close}>
      <div className="s3-muted" style={{ marginBottom: 4 }}>1. Pick a message (or write your own)</div>
      <div className="s3-chips">
        {p.messages.map((m) => <button key={m.key} type="button" className={`s3-chip ${custom === fill(m.text, c.name) ? "on" : ""}`} onClick={() => setCustom(fill(m.text, c.name))}>{m.label}</button>)}
        <button type="button" className="s3-chip" onClick={() => setCustom("")}>Write my own</button>
      </div>
      <div className="s3-muted" style={{ margin: "10px 0 4px" }}>2. Edit it if you want</div>
      <textarea className="input" rows={7} value={custom} onChange={(e) => setCustom(e.target.value)} maxLength={1500} placeholder="Type the message…" aria-label="Message to send" />
      <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
        <a className="s3-btn wa" style={{ flex: 1, textAlign: "center" }} href={waUrl(c.wa, custom.trim())} target="_blank" rel="noopener noreferrer" onClick={() => send({ op: "wa_opened" }, false)}>3. Open {c.name.split(" ")[0]}&apos;s chat</a>
        <Link className="s3-btn" href={`/admin/sales360/lead/${c.id}/#wa`}>Previous conversations</Link>
      </div>
      <p className="s3-muted" style={{ marginTop: 8 }}>WhatsApp opens this customer&apos;s chat with the message typed in — press send there. Your edits here do not change the saved message.</p>
      {errLine}
    </Sheet>
  );
  if (kind === "follow") return (
    <Sheet title={`Follow-up · ${c.name}`} onClose={close}>
      {when}
      <textarea className="input" rows={2} value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} placeholder="Note (optional)" style={{ marginTop: 10 }} aria-label="Follow-up note" />
      {errLine}
      <button className="s3-btn pri" style={{ marginTop: 12, width: "100%" }} disabled={busy || (!preset && !at.trim())} onClick={() => send({ op: "followup", preset, at: at.trim(), note }, false, clearNote)}>Save follow-up</button>
    </Sheet>
  );
  if (kind === "note") return (
    <Sheet title={`Notes · ${c.name}`} onClose={close}>
      {c.last && <p className="s3-muted" style={{ marginTop: 0 }}>Last: “{c.last}” · {c.lastAt}</p>}
      <textarea className="input" rows={4} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} placeholder="Write a note… (kept if you close this)" aria-label="Note" autoFocus />
      {errLine}
      <button className="s3-btn pri" style={{ marginTop: 12, width: "100%" }} disabled={busy || !note.trim()} onClick={() => send({ op: "note", body: note }, false, clearNote)}>Save note</button>
    </Sheet>
  );
  if (kind === "move") return (
    <Sheet title={`Move lead · ${c.name}`} onClose={close}>
      <div className="s3w-list">
        {p.stages.map((s) => (
          <button key={s.key} className={`s3w-li ${s.key === c.stage ? "on" : ""}`} disabled={busy || s.key === c.stage} onClick={() => send({ op: "stage", stage: s.key }, true)}>
            <b>{s.label}</b>{s.key === c.stage ? <span>Current step</span> : s.key === "recharge_pending" ? <span>Needs KYC approved</span> : s.key === "converted" ? <span>Needs the first verified recharge</span> : null}
          </button>
        ))}
      </div>
      <div className="s3-muted" style={{ margin: "12px 0 6px" }}>Close lead — pick why</div>
      <div className="s3-chips">
        {p.closeReasons.map((r) => <button key={r.key} type="button" className="s3-chip" disabled={busy} onClick={() => send({ op: "stage", stage: "closed", lostReason: r.key }, true)}>{r.label}</button>)}
      </div>
      {errLine}
    </Sheet>
  );
  return (
    <Sheet title={c.name} onClose={close}>
      <div className="s3-muted" style={{ marginBottom: 6 }}>Priority</div>
      <div className="s3-chips">
        {p.priorities.map((q) => <button key={q.key} type="button" className={`s3-chip ${(c.priority || "unrated") === q.key ? "on" : ""}`} disabled={busy} onClick={() => send({ op: "quality", quality: q.key }, false)}>{q.label}</button>)}
      </div>
      <div className="s3w-list" style={{ marginTop: 12 }}>
        <Link className="s3w-li" href={`/admin/sales360/lead/${c.id}/`}><b>View details</b><span>Profile, timeline, quotations, account</span></Link>
        <Link className="s3w-li" href={`/admin/sales360/lead/${c.id}/#profile`}><b>Correct business / shipping type</b><span>If the form answer was wrong</span></Link>
      </div>
      {errLine}
    </Sheet>
  );
}

export function LeadWorkspace(p: Props) {
  const router = useRouter();
  const [sheet, setSheet] = useState<{ id: string; kind: SheetKind } | null>(null);
  const [seq, setSeq] = useState<{ list: WCard[]; i: number } | null>(null);
  const [msg, setMsg] = useState("");
  const workable = p.cards.filter((c) => c.canWork);
  const current = seq ? seq.list[seq.i] : null;
  const byId = (id: string) => (seq?.list.find((c) => c.id === id) ?? p.cards.find((c) => c.id === id))!;
  const go = (d: number) => setSeq((s) => (s ? { ...s, i: Math.max(0, Math.min(s.list.length - 1, s.i + d)) } : s));
  const done = (moved: boolean, text: string) => {
    setSheet(null); setMsg(text);
    if (seq && moved) { if (seq.i < seq.list.length - 1) go(1); else { setSeq(null); setMsg(`${text} — that was the last lead in this list`); } }
    router.refresh();
  };
  useEffect(() => { if (!msg) return; const t = setTimeout(() => setMsg(""), 4000); return () => clearTimeout(t); }, [msg]);
  return (
    <>
      {msg && <p className="s3-msg ok s3w-toast" role="status">{msg}</p>}
      {seq && current ? (
        <section aria-label="Start Working">
          <div className="s3w-seqbar">
            <button className="s3-btn sm" onClick={() => go(-1)} disabled={seq.i === 0}>‹ Previous</button>
            <b>Lead {seq.i + 1} of {seq.list.length}</b>
            <button className="s3-btn sm" onClick={() => go(1)} disabled={seq.i >= seq.list.length - 1}>Next ›</button>
          </div>
          <CardView c={current} open={(k) => setSheet({ id: current.id, kind: k })} showOwner={p.showOwner} />
          <button className="s3-btn" style={{ width: "100%", marginTop: 8 }} onClick={() => setSeq(null)}>Stop working · back to list</button>
        </section>
      ) : (
        <>
          {workable.length > 0 && <button className="s3-btn pri s3w-start" onClick={() => setSeq({ list: workable, i: 0 })}>▶ Start Working ({workable.length} lead{workable.length === 1 ? "" : "s"})</button>}
          <div className="s3w-grid">
            {p.cards.map((c) => <CardView key={c.id} c={c} open={(k) => setSheet({ id: c.id, kind: k })} showOwner={p.showOwner} />)}
          </div>
          {!p.cards.length && <p className="s3-muted" style={{ textAlign: "center", padding: 24 }}>No leads here with these filters.</p>}
        </>
      )}
      {sheet && <Sheets key={`${sheet.id}-${sheet.kind}`} c={byId(sheet.id)} kind={sheet.kind} p={p} close={() => setSheet(null)} done={done} />}
    </>
  );
}
