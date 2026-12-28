"use client";
import Link from "next/link";
import { RateBadge } from "@/components/RateBadge";
import type { AccountRate } from "@/lib/account-rate";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { s3post } from "./S360Client";
import { useCrmEnv } from "./crm-env";
import { post } from "@/components/crm-app/ui";
import { CallDetailsFields, NO_DETAILS, VoiceButton, withDetails } from "@/components/crm-app/CallHelp";

/**
 * Sales360 Lead Workspace (owner 2026-12-11): mobile-first compact cards, 4 quick actions (Call | WhatsApp |
 * Follow-up | Notes) + Move Lead + More, bottom sheets instead of popups, and Start Working (one lead at a time).
 * Every rule is checked again on the server (POST /api/admin/sales360).
 */
export type Opt = { key: string; label: string };
type Account = {
  id: string; registered: boolean; kyc: string; activated: boolean; recharged: boolean; firstRecharge: number | null; rechargeCount: number;
  rechargeTotal: number; lastRecharge: string; shipments: number; commission: number; beneficiary: string; convertedAt: string; rate: Pick<AccountRate, "kind" | "label" | "extras"> | null; canOpen: boolean;
};
export type WCard = {
  id: string; ref: string; name: string; company: string; mobile: string; tel: string; wa: string; stage: string; stageLabel: string;
  business: string; channel: string; ship: string; priority: string; priorityLabel: string; priorityTone: string; volume: string;
  last: string; lastAt: string; next: string; nextAt: string | null; overdue: boolean; owner: string; canWork: boolean; closeReason: string | null; account: Account | null;
  ownerId: string; inPlan: boolean; msgs: number; calls: number; planNext: string; planNextKey: string; planDue: string; planOverdue: boolean;
  callList: string; callLine: string;
};
type Msg = { key: string; label: string; text: string };
export type WorkProps = {
  cards: WCard[]; stages: Opt[]; closeReasons: Opt[]; outcomes: Array<Opt & { connected?: boolean }>; presets: Opt[]; messages: Msg[]; priorities: Opt[]; showOwner: boolean; total: number;
  /** Managers: the sales team, for Assign / bulk assign (empty for executives). */ people?: Opt[];
  /** Managers: the list's filter, so "select all" covers every page, not only the cards shown. */ filter?: Record<string, string>;
  /** Contact plan Message 1–5; {name} = lead, {me} = the lead's salesman (else the viewer, `me`). */ planMessages?: string[]; me?: string;
  /** A call list is open: after a call the lead leaves it, so Start Working goes to the next one. */ callView?: boolean;
};
const OPEN = ["new", "potential", "follow_up", "interested", "recharge_pending"];
const needsOwner = (c: WCard) => !c.ownerId && OPEN.includes(c.stage);
export type SheetKind = "call" | "wa" | "follow" | "note" | "move" | "more" | "transfer";

const rs = (n: number) => `₹${n.toLocaleString("en-IN")}`;
const draftKey = (id: string, kind: string) => `s3-draft:${id}:${kind}`;
export function useDraft(id: string, kind: string): [string, (v: string) => void, () => void] {
  const [v, setV] = useState("");
  useEffect(() => { try { setV(localStorage.getItem(draftKey(id, kind)) ?? ""); } catch { setV(""); } }, [id, kind]);
  const set = (x: string) => { setV(x); try { if (x) localStorage.setItem(draftKey(id, kind), x); else localStorage.removeItem(draftKey(id, kind)); } catch { /* private mode */ } };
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
export const I = {
  call: <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2z"/></svg>,
  wa: <svg viewBox="0 0 24 24" width="21" height="21" aria-hidden><path fill="#25D366" d="M12 2a10 10 0 0 0-8.6 15.1L2 22l5-1.3A10 10 0 1 0 12 2z"/><path fill="#fff" d="M17.3 14.4c-.3-.1-1.7-.8-1.9-.9-.3-.1-.5-.1-.6.1l-.9 1.1c-.2.2-.3.2-.6.1a7.6 7.6 0 0 1-3.8-3.3c-.3-.5.3-.5.8-1.6.1-.2 0-.4 0-.5l-.9-2.1c-.2-.5-.5-.5-.6-.5h-.5a1 1 0 0 0-.7.3 3 3 0 0 0-.9 2.2 5.2 5.2 0 0 0 1.1 2.7 11.8 11.8 0 0 0 4.5 4c1.7.7 2.4.8 3.2.7.5-.1 1.7-.7 1.9-1.4.2-.7.2-1.2.2-1.4-.1-.1-.2-.2-.5-.3z"/></svg>,
  clock: <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>,
  note: <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h5"/></svg>,
  move: <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M5 12h14M13 6l6 6-6 6"/></svg>,
  more: <svg viewBox="0 0 24 24" width="20" height="20" fill="currentColor" aria-hidden><circle cx="5" cy="12" r="2"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/></svg>,
  phone: <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden><rect x="6" y="2" width="12" height="20" rx="2"/><path d="M11 18h2"/></svg>,
  shop: <svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" aria-hidden><path d="M3 9l2-5h14l2 5M4 9v11h16V9M9 20v-6h6v6"/></svg>,
};
export const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? "").join("") || "?";
const AV = ["#14294A", "#0f766e", "#7c3aed", "#c2410c", "#0369a1", "#15803d"];
export const avColor = (n: string) => AV[[...n].reduce((t, ch) => t + ch.charCodeAt(0), 0) % AV.length];

/** Manager: pick a salesman for this lead right on the card. */
export function AssignInline({ c, people, done }: { c: WCard; people: Opt[]; done: (text: string) => void }) {
  const env = useCrmEnv();
  const [to, setTo] = useState(c.ownerId);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  return (
    <div className="s3w-assign">
      <select className="select" value={to} onChange={(e) => setTo(e.target.value)} aria-label={`Assign ${c.name} to`}>
        <option value="">{c.ownerId ? "— Unassign —" : "Assign to salesman…"}</option>{people.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}
      </select>
      <button className="s3-btn sm pri" disabled={busy || to === c.ownerId || (!c.ownerId && !to)} onClick={async () => {
        setBusy(true); setErr("");
        const r = await s3post({ op: "assign", id: c.id, to }, env.api);
        setBusy(false);
        if (r.ok) done(r.message); else setErr(r.message);
      }}>{c.ownerId ? "Reassign" : "Assign"}</button>
      {err && <span className="s3-msg err" role="alert">{err}</span>}
    </div>
  );
}

function PlanLine({ c }: { c: WCard }) {
  if (!c.inPlan) return null;
  return (
    <div className="s3w-plan" aria-label="Contact plan">
      <span className={`s3w-cnt ${c.msgs >= 5 ? "ok" : ""}`}>💬 Msg {c.msgs}/5</span>
      <span className={`s3w-cnt ${c.calls >= 5 ? "ok" : ""}`}>📞 Call {c.calls}/5</span>
      {c.planNext ? <span className={c.planOverdue ? "s3w-over" : "s3-muted"}>Next: <b>{c.planNext}</b> {c.planOverdue ? "· due now" : c.planDue ? `· ${c.planDue}` : ""}</span> : <span className="s3-muted">Plan complete ✓</span>}
    </div>
  );
}

function CardView({ c, open, showOwner, people, selected, toggle, assigned }: { c: WCard; open: (k: SheetKind) => void; showOwner: boolean; people?: Opt[]; selected?: boolean; toggle?: () => void; assigned?: (t: string) => void }) {
  const a = c.account;
  const unassigned = showOwner && needsOwner(c);
  return (
    <article className={`s3w-card st-${c.stage} ${unassigned ? "s3w-noowner" : ""} ${selected ? "s3w-sel" : ""}`} aria-label={c.name}>
      {unassigned && <div className="s3w-noowner-tag">⚠ Not assigned — assign a salesman first</div>}
      <header>
        {toggle && <input type="checkbox" className="s3w-check" checked={!!selected} onChange={toggle} aria-label={`Select ${c.name}`} />}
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
        {a?.rate && <RateBadge rate={a.rate} />}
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
      {c.callLine && <div className={`s3w-call cl-${c.callList}`}>{c.callLine}</div>}
      <PlanLine c={c} />
      <p className="s3w-last">{c.last ? <>“{c.last}” <span className="s3-muted">{c.lastAt}</span></> : <span className="s3-muted">No conversation yet</span>}</p>
      <div className="s3w-meta">
        <span className={c.overdue ? "s3w-over" : c.next ? "s3w-next" : "s3-muted"}>{I.clock} {c.next ? `${c.overdue ? "Overdue · " : "Next: "}${c.next}` : "No follow-up set"}</span>
        {showOwner && <span className={unassigned ? "s3w-over" : "s3-muted"}>{c.owner}</span>}
        {showOwner && !!people?.length && c.ownerId && <button type="button" className="s3w-transfer" onClick={() => open("transfer")} aria-label={`Transfer ${c.name} to another salesman`}>⇄ Transfer</button>}
        <Link href={`/admin/sales360/lead/${c.id}/`} className="link">View details</Link>
      </div>
      {a?.canOpen && <Link className="s3w-cust" href={`/admin/sales360/customer/${a.id}/`}>👤 Open customer profile</Link>}
      {unassigned && people && assigned ? <AssignInline c={c} people={people} done={assigned} /> : c.canWork ? (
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

export function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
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

export function Sheets({ c, kind, p, close, done }: { c: WCard; kind: SheetKind; p: WorkProps; close: () => void; done: (moved: boolean, text: string) => void }) {
  const env = useCrmEnv();
  const [callNote, setCallNote, clearCall] = useDraft(c.id, "call");
  const [note, setNote, clearNote] = useDraft(c.id, "note");
  const [details, setDetails] = useState(NO_DETAILS);
  const [outcome, setOutcome] = useState("");
  const [nextStage, setNextStage] = useState("");
  const [afterNew, setAfterNew] = useState("");
  const [moreSteps, setMoreSteps] = useState(false);
  const [step, setStep] = useState<number | null>(null);
  const [closeReason, setCloseReason] = useState("");
  const [preset, setPreset] = useState("");
  const [at, setAt] = useState("");
  const [custom, setCustom] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const send = async (body: Record<string, unknown>, moved: boolean, after?: () => void) => {
    setBusy(true); setErr("");
    const r = await s3post({ id: c.id, ...body }, env.api);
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
  const connected = !!p.outcomes.find((o) => o.key === outcome)?.connected;
  // New lead + we spoke: it must leave New — Follow-up, or Closed as Junk / Not interested (owner 2026-12-14)
  const firstTalk = c.stage === "new" && connected;
  const needTime = outcome === "callback" && nextStage !== "closed" && !preset && !at.trim();
  const AFTER_NEW = [{ key: "follow_up", label: "➜ Follow-up" }, { key: "closed:junk", label: "✕ Junk lead" }, { key: "closed:not_interested", label: "✕ Not interested" }];
  const pickAfterNew = (k: string) => { setAfterNew(k); const [st, why] = k.split(":"); setNextStage(st ?? ""); setCloseReason(why ?? ""); };
  if (kind === "call") return (
    <Sheet title={`Call ${Math.min(5, c.calls + 1)}${c.inPlan ? "/5" : ""} · ${c.name}`} onClose={close}>
      <Chips opts={p.outcomes} v={outcome} set={(k) => {
        setOutcome(k);
        // asked to talk later → Follow-up with a time (owner 2026-12-15); undone when another result is picked
        const toFollow = c.stage === "new" || c.stage === "potential";
        if (k === "callback" && toFollow) { setAfterNew("follow_up"); setNextStage("follow_up"); setCloseReason(""); return; }
        if (outcome === "callback" && toFollow) { setAfterNew(""); setNextStage(""); }
        if (!(p.outcomes.find((o) => o.key === k)?.connected) && c.stage === "new") { setAfterNew(""); setNextStage(""); setCloseReason(""); } }} label="Call outcome" />
      <textarea className="input" rows={3} value={callNote} onChange={(e) => setCallNote(e.target.value)} maxLength={2000} placeholder={connected ? "What was discussed? (required)" : "What did they say?"} style={{ marginTop: 10 }} aria-label="Call note" />
      <VoiceButton onText={(t) => setCallNote(`${callNote} ${t}`.trim())} />
      {connected && <CallDetailsFields v={details} set={setDetails} />}
      {firstTalk && !moreSteps && <>
        <div className="s3-muted" style={{ margin: "10px 0 6px" }}><b>Move this lead to (required)</b></div>
        <Chips opts={AFTER_NEW} v={afterNew} set={pickAfterNew} label="After the first call" />
        <button type="button" className="link" style={{ marginTop: 6, background: "none", border: 0, padding: 0 }} onClick={() => { setMoreSteps(true); setAfterNew(""); setNextStage(""); setCloseReason(""); }}>Other step (Potential / Interested…)</button>
      </>}
      {outcome !== "wrong_number" && (!firstTalk || moreSteps) && <>
        <div className="s3-muted" style={{ margin: "10px 0 6px" }}>Next step{firstTalk ? " (required)" : " (optional)"}</div>
        <Chips opts={[...p.stages.filter((s) => s.key !== c.stage && s.key !== "converted"), { key: "closed", label: "Close lead" }]} v={nextStage} set={setNextStage} label="Next step" />
        {nextStage === "closed" && <div style={{ marginTop: 8 }}><Chips opts={p.closeReasons.filter((r) => r.key !== "invalid")} v={closeReason} set={setCloseReason} label="Close reason" /></div>}
      </>}
      {c.inPlan && <p className="s3-muted" style={{ margin: "8px 0 0" }}>Contact plan: Msg {c.msgs}/5 · Call {c.calls}/5 — this call will be Call {Math.min(5, c.calls + 1)}.</p>}
      {nextStage !== "closed" && outcome !== "wrong_number" && when}
      {needTime && <p className="s3-muted" style={{ margin: "6px 0 0" }}>Pick when to call back (required).</p>}
      {errLine}
      <button className="s3-btn pri" style={{ marginTop: 12, width: "100%" }} disabled={busy || !outcome || (nextStage === "closed" && !closeReason) || (connected && callNote.trim().length < 3) || (firstTalk && (!nextStage || nextStage === "new")) || needTime}
        onClick={() => send({ op: "call", outcome, note: connected ? withDetails(callNote, details) : callNote, preset, at: at.trim(), stage: nextStage, closeReason }, !!nextStage || outcome === "wrong_number" || !!p.callView, clearCall)}>Save call</button>
    </Sheet>
  );
  if (kind === "wa") return (
    <Sheet title={`WhatsApp · ${c.name}`} onClose={close}>
      {(p.planMessages?.length ?? 0) > 0 && <>
        <div className="s3-muted" style={{ marginBottom: 4 }}>1. Contact plan — send the next message in order {c.inPlan ? `(Msg ${c.msgs}/5 sent)` : ""}</div>
        <div className="s3-chips" style={{ marginBottom: 8 }}>
          {p.planMessages!.map((t, i) => {
            const n = i + 1, sent = n <= c.msgs, next = n === c.msgs + 1;
            return <button key={n} type="button" className={`s3-chip ${step === n ? "on" : ""} ${next ? "s3-chip-next" : ""}`} onClick={() => { setStep(n); setCustom(fill(t, c.name).replace(/\{me\}/g, (c.ownerId ? c.owner : p.me ?? "").split(" ")[0] || "Vishwaship team")); }}>{sent ? "✓ " : ""}Message {n}{next ? " · next" : ""}</button>;
          })}
        </div>
        <div className="s3-muted" style={{ marginBottom: 4 }}>Other ready messages</div>
      </>}
      {!(p.planMessages?.length) && <div className="s3-muted" style={{ marginBottom: 4 }}>1. Pick a message (or write your own)</div>}
      <div className="s3-chips">
        {p.messages.map((m) => <button key={m.key} type="button" className={`s3-chip ${step === null && custom === fill(m.text, c.name) ? "on" : ""}`} onClick={() => { setStep(null); setCustom(fill(m.text, c.name)); }}>{m.label}</button>)}
        <button type="button" className="s3-chip" onClick={() => { setStep(null); setCustom(""); }}>Write my own</button>
      </div>
      <div className="s3-muted" style={{ margin: "10px 0 4px" }}>2. Edit it if you want</div>
      <textarea className="input" rows={7} value={custom} onChange={(e) => setCustom(e.target.value)} maxLength={1500} placeholder="Type the message…" aria-label="Message to send" />
      <div className="row wrap" style={{ gap: 8, marginTop: 8 }}>
        <a className="s3-btn wa" style={{ flex: 1, textAlign: "center" }} href={waUrl(c.wa, custom.trim())} target="_blank" rel="noopener noreferrer" onClick={() => send({ op: "wa_opened", ...(step && step === c.msgs + 1 ? { step } : {}) }, false)}>3. Open {c.name.split(" ")[0]}&apos;s chat{step && step === c.msgs + 1 ? ` (counts as Message ${step})` : ""}</a>
        <Link className="s3-btn" href={`${env.leadBase}${c.id}/#wa`}>Previous conversations</Link>
      </div>
      {step && step !== c.msgs + 1 && <p className="s3-muted" style={{ margin: "6px 0 0" }}>{step <= c.msgs ? `Message ${step} was already sent.` : `Send Message ${c.msgs + 1} first — messages count in order.`}</p>}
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
      <VoiceButton onText={(t) => setNote(`${note} ${t}`.trim())} />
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
  if (kind === "transfer") return (
    <Sheet title={`Transfer ${c.name}`} onClose={close}>
      <p className="s3-muted" style={{ margin: "0 0 8px" }}>Now with <b>{c.owner}</b>. Pick the new salesman — the step, notes and follow-ups stay the same.</p>
      <div className="s3w-list">
        {p.people?.filter((x) => x.key !== c.ownerId).map((x) => (
          <button key={x.key} className="s3w-li" disabled={busy} onClick={() => send({ op: "assign", to: x.key, reason: "Transfer" }, false)}><b>{x.label}</b></button>
        ))}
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
      {p.people && p.people.length > 0 && <>
        <div className="s3-muted" style={{ margin: "12px 0 6px" }}>Salesman ({c.owner})</div>
        <AssignInline c={c} people={p.people} done={(t) => done(false, t)} />
      </>}
      <div className="s3w-list" style={{ marginTop: 12 }}>
        <Link className="s3w-li" href={`${env.leadBase}${c.id}/`}><b>View details</b><span>{env.client ? "Details, form answers, history, WhatsApp" : "Profile, timeline, quotations, account"}</span></Link>
        {c.account?.canOpen && <Link className="s3w-li" href={`/admin/sales360/customer/${c.account.id}/`}><b>Customer profile</b><span>Pricing, wallet, KYC</span></Link>}
        {!env.client && !c.account && p.people && <div className="s3w-li"><b>Customer profile</b><span>Opens after this person makes a Vishwaship account</span></div>}
        {env.client ? <Link className="s3w-li" href={`${env.leadBase}${c.id}/#profile`}><b>Correct the details</b><span>Name, mobile, city, what they want</span></Link>
          : <Link className="s3w-li" href={`/admin/sales360/lead/${c.id}/#profile`}><b>Correct business / shipping type</b><span>If the form answer was wrong</span></Link>}
      </div>
      {errLine}
    </Sheet>
  );
}

export function LeadWorkspace(p: WorkProps) {
  const router = useRouter();
  const [sheet, setSheet] = useState<{ id: string; kind: SheetKind } | null>(null);
  const [seq, setSeq] = useState<{ list: WCard[]; i: number } | null>(null);
  const [msg, setMsg] = useState("");
  const [sel, setSel] = useState<string[]>([]);
  const [bulkTo, setBulkTo] = useState("");
  const [bulkBusy, setBulkBusy] = useState(false);
  const mgr = !!p.people?.length;
  const [every, setEvery] = useState(false); // every lead of this list (all pages)
  const shown = p.cards.map((c) => c.id);
  const picked = every ? p.total : sel.length;
  const clear = () => { setSel([]); setEvery(false); };
  const toggle = (id: string) => every ? (setEvery(false), setSel(shown.filter((x) => x !== id))) : setSel((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  const assigned = (text: string) => { setMsg(text); router.refresh(); };
  const bulk = async () => {
    const name = (p.people?.find((x) => x.key === bulkTo)?.label ?? "").replace(/ \(\d+ open\)$/, "");
    if (every && !window.confirm(`Transfer all ${picked.toLocaleString("en-IN")} leads of this list to ${name}?`)) return;
    setBulkBusy(true);
    try {
      // a bulk job: any number of leads, and the server finishes it even when this screen is closed
      let j = await post({ op: "bulk_start", spec: { kind: "assign", mode: "one", to: [bulkTo], ...(every ? { filter: p.filter } : { ids: sel }) } });
      do {
        j = await post({ op: "bulk_step", id: j.id });
        setMsg(`${Number(j.done).toLocaleString("en-IN")} of ${Number(j.total).toLocaleString("en-IN")} leads done…`);
      } while (j.status !== "done");
      setMsg(`${Number(j.changed).toLocaleString("en-IN")} leads are now with ${name}${j.failed ? ` · ${j.failed} failed` : ""}`);
      clear(); setBulkTo(""); router.refresh();
    } catch (e) { setMsg((e as Error).message); }
    setBulkBusy(false);
  };
  const unassignedIds = p.cards.filter(needsOwner).map((c) => c.id);
  const workable = p.cards.filter((c) => c.canWork && !(mgr && needsOwner(c)));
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
          <CardView c={current} open={(k) => setSheet({ id: current.id, kind: k })} showOwner={p.showOwner} people={p.people} assigned={assigned} />
          <button className="s3-btn" style={{ width: "100%", marginTop: 8 }} onClick={() => setSeq(null)}>Stop working · back to list</button>
        </section>
      ) : (
        <>
          {mgr && picked === 0 && shown.length > 0 && <button className="s3-btn s3w-all" onClick={() => setSel(shown)}>☑ Select all leads to transfer</button>}
          {mgr && (picked > 0 || unassignedIds.length > 0) && (
            <div className={picked > 0 ? "s3-bulk s3w-bulk" : "s3w-unassigned-bar"} role="region" aria-label="Assign leads">
              {picked > 0 ? <>
                <b>{picked.toLocaleString("en-IN")} selected</b>
                {!every && p.filter && p.total > sel.length && <button className="s3-btn sm" disabled={bulkBusy} onClick={() => setEvery(true)}>Select all {p.total.toLocaleString("en-IN")} in this list</button>}
                <select className="select" value={bulkTo} onChange={(e) => setBulkTo(e.target.value)} aria-label="Assign selected leads to"><option value="">Assign / transfer to…</option>{p.people!.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}</select>
                <button className="s3-btn pri sm" disabled={bulkBusy || !bulkTo} onClick={bulk}>{bulkBusy ? "Transferring…" : `Transfer ${picked.toLocaleString("en-IN")}`}</button>
                <button className="s3-btn sm" disabled={bulkBusy} onClick={clear}>Clear</button>
              </> : <>
                <b>⚠ {unassignedIds.length} lead{unassignedIds.length === 1 ? "" : "s"} here {unassignedIds.length === 1 ? "has" : "have"} no salesman</b>
                <button className="s3-btn pri sm" onClick={() => setSel(unassignedIds)}>Select all unassigned</button>
              </>}
            </div>
          )}
          {workable.length > 0 && <button className="s3-btn pri s3w-start" onClick={() => setSeq({ list: workable, i: 0 })}>▶ Start Working ({workable.length} lead{workable.length === 1 ? "" : "s"})</button>}
          <div className="s3w-grid">
            {p.cards.map((c) => <CardView key={c.id} c={c} open={(k) => setSheet({ id: c.id, kind: k })} showOwner={p.showOwner} people={p.people} assigned={assigned}
              selected={every || sel.includes(c.id)} toggle={mgr ? () => toggle(c.id) : undefined} />)}
          </div>
          {!p.cards.length && <p className="s3-muted" style={{ textAlign: "center", padding: 24 }}>No leads here with these filters.</p>}
        </>
      )}
      {sheet && <Sheets key={`${sheet.id}-${sheet.kind}`} c={byId(sheet.id)} kind={sheet.kind} p={p} close={() => setSheet(null)} done={done} />}
    </>
  );
}

/** Lead page: the contact plan step by step — each message (send in order) and each call with its outcome and notes. */
export type PlanRow = { kind: "msg" | "call"; n: number; due: string; done: boolean; dueNow: boolean; next: boolean; detail: string; text: string };
export function PlanPanel({ id, wa, rows, msgs, calls, canWork }: { id: string; wa: string; rows: PlanRow[]; msgs: number; calls: number; canWork: boolean }) {
  const router = useRouter();
  const [msg, setMsg] = useState("");
  return (
    <section className="s3-card" aria-label="Contact plan" id="plan">
      <h2>Contact plan · 💬 Msg {msgs}/5 · 📞 Call {calls}/5</h2>
      <ol className="s3-plan">
        {rows.map((r) => (
          <li key={`${r.kind}${r.n}`} className={`${r.done ? "done" : ""} ${r.dueNow ? "due" : ""} ${r.next ? "next" : ""}`}>
            <span className="ic" aria-hidden>{r.done ? "✓" : r.kind === "msg" ? "💬" : "📞"}</span>
            <div style={{ flex: 1, minWidth: 0 }}>
              <b>{r.kind === "msg" ? "Message" : "Call"} {r.n}</b>
              <span className="s3-muted"> · {r.done ? "done" : r.dueNow ? `due since ${r.due}` : `due ${r.due}`}</span>
              {r.detail && <div className="s3-plan-detail">{r.detail}</div>}
            </div>
            {canWork && r.kind === "msg" && r.next && wa && (
              <a className="s3-btn sm wa" href={waUrl(wa, r.text)} target="_blank" rel="noopener noreferrer"
                onClick={async () => { const x = await s3post({ id, op: "wa_opened", step: r.n }); setMsg(x.message); router.refresh(); }}>Send Message {r.n}</a>
            )}
            {canWork && r.kind === "call" && r.next && <a className="s3-btn sm" href="#s3-note">Log Call {r.n}</a>}
          </li>
        ))}
      </ol>
      {msg && <p className="s3-msg ok" role="status">{msg}</p>}
      <p className="s3-muted" style={{ margin: "6px 0 0" }}>Messages open in your WhatsApp with the text typed in — press send there. Calls count when you log them below with what was discussed.</p>
    </section>
  );
}
