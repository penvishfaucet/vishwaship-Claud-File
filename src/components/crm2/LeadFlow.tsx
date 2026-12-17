"use client";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { Check, ChevronRight, Copy, History, MessageCircle, Mic, Phone, UserRound } from "lucide-react";
import { Sheet, fmtT, fromIstInputValue, istInputValue, post, useToast } from "@/components/crm-app/ui";
import {
  INTRO_EXCEPTIONS, type MessageKind, OUTCOMES, QUICK_REMARKS, RESCHEDULE_REASONS, SAID, SKIP_REASONS, TIME_PRESETS, JUNK_REASONS, nextActionLabel, outcomeOf, pad2,
} from "@/lib/crm2";
import type { FlowLead, SaveResult } from "@/server/crm2/flow";
import type { WorkNow } from "@/server/crm2/work";
import { type Draft, FlowErr, emptyDraft, flowGet, flowPost, hasText, keepDraft, loadDraft } from "./api";
import { QualSheet } from "./QualSheet";

/** JSON turns the dates into text on the way to the phone. */
type Json<T> = T extends Date ? string : T extends Array<infer U> ? Array<Json<U>> : T extends object ? { [K in keyof T]: Json<T[K]> } : T;
export type ScreenLead = Json<FlowLead>;

/** "chat" = the open chat without a ready text. */
type Msg = MessageKind | "chat";
/** Ready message that fits the step the customer is at. */
const STEP_MSG: Record<string, MessageKind> = { contacted: "signup", potential: "signup", account_pending: "signup", kyc_pending: "kyc", kyc_fix: "kyc", recharge_pending: "recharge", first_booking: "booking", inactive: "winback" };
const MSG_BTN: Record<MessageKind, string> = { intro: "Send Introduction", signup: "Send Registration Link", kyc: "Send KYC Instructions", recharge: "Send Recharge Instructions", booking: "Send Booking Help", winback: "Send Restart Message" };
/** Outcomes that make no sense at the customer's step wait behind "More". */
const rare = (k: string, hasOrg: boolean) => (hasOrg ? ["link_requested", "account_exists", "highly_interested", "invalid_number"] : ["kyc_help", "recharge_help", "booking_help"]).includes(k);

/**
 * One customer, one screen (CRM 2.0 §10–§16): what to do now, WhatsApp, call, what happened, remark, next time, save.
 * Used by Start Work (`work`) and by the lead page. Everything typed stays on the phone until the server confirms it.
 */
export function LeadFlow({ id, userId, work, onWork, onPause, onSaved }: {
  id: string; userId: string; work?: WorkNow; /** Start Work: the next customer. */ onWork?: (w: WorkNow | null) => void; onPause?: () => void; /** Lead page: show the new state. */ onSaved?: () => void;
}) {
  const toast = useToast();
  const [l, setL] = useState<ScreenLead | null>(null);
  const [err, setErr] = useState("");
  const [d, setD] = useState<Draft>(emptyDraft);
  const [busy, setBusy] = useState(false);
  const [bad, setBad] = useState<{ field: string; text: string; offline?: boolean } | null>(null);
  const [sheet, setSheet] = useState<"" | "skip" | "history" | "intro" | "qual" | "msg">("");
  const [more, setMore] = useState(false);
  const [restored, setRestored] = useState(false);
  const saving = useRef(false);
  const outRef = useRef<HTMLElement>(null), remarkRef = useRef<HTMLTextAreaElement>(null), timeRef = useRef<HTMLDivElement>(null), introRef = useRef<HTMLElement>(null);

  const load = useCallback(async () => {
    try { setL(await flowGet<ScreenLead>("lead", { id })); setErr(""); } catch (e) { setErr((e as Error).message); }
  }, [id]);
  useEffect(() => { setL(null); setBad(null); setMore(false); const x = loadDraft(userId, id); setD(x); setRestored(hasText(x)); void load(); window.scrollTo({ top: 0 }); }, [id, userId, load]);
  const put = useCallback((p: Partial<Draft>) => { setBad(null); setD((x) => { const n = { ...x, ...p }; keepDraft(userId, id, n); return n; }); }, [id, userId]);
  useKeyboardGap();

  // back from the dialer: the call is not "connected" by itself, the salesperson says what happened
  useEffect(() => {
    const on = () => { if (document.visibilityState === "visible" && d.dialed && !d.result) outRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }); };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, [d.dialed, d.result]);

  if (!l) return <div className="c2-card">{err ? <><p className="c2-err">{err}</p><button className="c2-btn" onClick={() => void load()}>Try again</button></> : <p className="c2-mut">Loading customer…</p>}</div>;

  const o = outcomeOf(d.result);
  const said = SAID.find((x) => x.key === d.said);
  const wrongCustomer = !!o && o.core === "wrong_number" && !!l.org;
  const closes = !!o && !l.org && (o.stage === "closed" || o.core === "wrong_number");
  const noTime = closes || o?.key === "dnc";
  const needRemark = !!o && (o.connected || l.remarkAll);
  const autoAt = !o || noTime ? null : o.when === "auto" ? l.retry[o.key] : o.when ? l.times[o.when] : wrongCustomer ? l.times.tomorrow_am : o.stage === "closed" ? l.times["2d"] : null;
  const at = noTime ? null : d.at ? fromIstInputValue(d.at) : d.preset ? l.times[d.preset] : autoAt;
  const nextText = !o || noTime ? null : wrongCustomer ? nextActionLabel("fix_number") : o.connected ? nextActionLabel(said?.next ?? o.next) ?? l.nextLabel : nextActionLabel("reattempt");
  const stepMsg = l.org || l.introDone || !l.first ? STEP_MSG[l.life ?? ""] : undefined;

  const fail = (field: string, text: string, el?: HTMLElement | null) => { setBad({ field, text }); el?.scrollIntoView({ behavior: "smooth", block: "center" }); };
  const save = async () => {
    if (saving.current) return;
    if (!o && l.needIntro) return fail("intro", "First send the WhatsApp introduction, then call", introRef.current);
    if (!o) return fail("result", "Pick what happened on the call", outRef.current);
    if (l.needIntro) return fail("intro", "First send the WhatsApp introduction, or pick why it is not possible", introRef.current);
    if (needRemark && d.remark.trim().length < 3) { fail("remark", "Write a short remark: what was discussed", remarkRef.current); return; }
    if (!noTime && !at) return fail("time", "Pick when to call back", timeRef.current);
    saving.current = true; setBusy(true); setBad(null);
    try {
      const r = await flowPost<SaveResult>({ op: "save", id, key: d.key, result: d.result, said: d.said, remark: d.remark.trim(), preset: d.at || noTime ? "" : d.preset, at: d.at && !noTime ? fromIstInputValue(d.at) : "", quality: d.quality, voice: d.voice });
      keepDraft(userId, id, null);
      toast(r.closed ? "Saved ✓ Lead closed" : r.review ? "Saved ✓ Sent to the manager for review" : r.nextFollowUpAt ? `Saved ✓ Next: ${fmtT(r.nextFollowUpAt)}` : "Saved ✓");
      if (work) { try { onWork?.(await flowGet<WorkNow>("work")); } catch { onWork?.(null); } } else { setD(emptyDraft()); setRestored(false); await load(); onSaved?.(); }
    } catch (e) {
      const x = e as FlowErr;
      setBad({ field: "save", text: x.offline ? "Not saved yet: no internet. Your entry is safe on this phone. Press Save again" : x.message, offline: x.offline });
    } finally { saving.current = false; setBusy(false); }
  };
  const opened = (kind: Msg) => { put({ asked: kind }); void flowPost({ op: "message", id, kind, state: "opened" }, true).then(load).catch(() => null); };
  const confirmSent = async (kind: Msg) => {
    try { await flowPost({ op: "message", id, kind, state: "confirmed" }); put({ asked: "" }); await load(); onSaved?.(); } catch (e) { toast((e as Error).message); }
  };
  const copy = async (text: string, what: string) => { try { await navigator.clipboard.writeText(text); toast(`${what} copied`); } catch { toast("Could not copy on this phone"); } };
  const dial = () => { put({ dialed: true }); if (work) void post({ op: "dial", id }).catch(() => null); };
  const ask = (kind: Msg) => d.asked === kind && (
    <div className="c2-ask" role="status"><span>Did you send the message?</span>
      <button type="button" className="c2-btn g sm" onClick={() => void confirmSent(kind)}><Check size={16} aria-hidden /> Yes, sent</button>
      <button type="button" className="c2-btn sm" onClick={() => put({ asked: "" })}>Not sent</button></div>
  );
  const tile = (x: (typeof OUTCOMES)[number]) => (
    <button key={x.key} type="button" role="radio" aria-checked={d.result === x.key} className={`c2-out ${d.result === x.key ? "on" : ""}`}
      onClick={() => put({ result: x.key, preset: "", at: "", ...(x.connected ? {} : { said: "" }) })}>{x.label}</button>
  );
  const talk = l.talks[0];
  const numbered = l.first && !l.org;
  const canContact = l.canWork && l.stage !== "closed" && !l.quiet;
  /** A new lead's first WhatsApp is the introduction, so the button opens that text. */
  const introFirst = numbered && !l.introDone && !!l.messages.intro.href;

  return (
    <div className="c2-flow">
      {work && (
        <div className="c2-prog" aria-label="Work progress">
          <div className="c2-row sp"><b>Lead {pad2(work.index)} of {pad2(work.total)}</b><span>{work.bucket}</span><b>{work.pct}%</b></div>
          <div className="c2-bar" role="progressbar" aria-valuenow={work.pct} aria-valuemin={0} aria-valuemax={100}><i style={{ width: `${work.pct}%` }} /></div>
        </div>
      )}
      {restored && <p className="c2-note" role="status">Your unsaved entry was restored. <button type="button" className="c2-link" onClick={() => { keepDraft(userId, id, null); setD(emptyDraft()); setRestored(false); }}>Clear it</button></p>}

      <section className="c2-who" aria-label="Customer">
        <div className="c2-row sp"><h2>{l.name}</h2><span className={`c2-pill ${l.quality === "hot" ? "red" : l.quality === "cold" ? "grey" : l.quality === "unrated" ? "grey" : "orange"}`}>{l.quality === "unrated" ? l.ref : l.qualityLabel}</span></div>
        <p>{[l.company, l.city].filter(Boolean).join(" · ") || l.ref}</p>
        <p className="c2-num">{l.mobile || "No mobile number"}{l.mobile && <button type="button" className="c2-icon" aria-label="Copy number" onClick={() => void copy(l.mobile, "Number")}><Copy size={18} aria-hidden /></button>}</p>
        <p className="c2-pills"><span className={`c2-pill ${l.lifeTone}`}>{l.lifeLabel}</span><span className="c2-pill grey">{l.source}</span>{l.volume && <span className="c2-pill grey">{l.volume}</span>}{l.lastResultLabel && <span className="c2-pill grey">Last call: {l.lastResultLabel}</span>}</p>
        <p className="c2-mut">{l.lastContactAt ? `Last contact ${fmtT(l.lastContactAt)}` : "Not contacted yet"} · {l.attempts} call{l.attempts === 1 ? "" : "s"}{l.naStreak > 0 ? ` · ${l.naStreak} of ${l.maxAttempts} not answered` : ""}</p>
      </section>

      <section className={`c2-now ${l.overdue ? "late" : ""}`} aria-label="What you need to do now">
        <small>WHAT YOU NEED TO DO NOW</small><b>{l.now.title}</b>
        <span>{l.now.why}{l.nextFollowUpAt ? ` · ${l.overdue ? "was due" : "due"} ${fmtT(l.nextFollowUpAt)}` : ""}</span>
        {l.org?.reason && <span><b>KYC reason:</b> {l.org.reason}</span>}
        {canContact && (
          <>
            <div className="c2-two c2-go">
              {l.tel ? <a className="c2-btn n big" data-k="c" href={l.tel} onClick={dial}><Phone size={19} aria-hidden /> Call</a> : <button type="button" className="c2-btn big" disabled>No number</button>}
              {introFirst ? <a className="c2-btn g big" data-k="w" href={l.messages.intro.href} target="_blank" rel="noopener noreferrer" onClick={() => { opened("intro"); introRef.current?.scrollIntoView({ block: "center" }); }}><MessageCircle size={19} aria-hidden /> WhatsApp</a>
                : l.wa ? <a className="c2-btn g big" data-k="w" href={l.wa} target="_blank" rel="noopener noreferrer" onClick={() => opened("chat")}><MessageCircle size={19} aria-hidden /> WhatsApp</a>
                  : <button type="button" className="c2-btn big" disabled>{l.optOut ? "No WhatsApp (opted out)" : "WhatsApp"}</button>}
            </div>
            {ask("chat")}
            {l.mobile && <Link className="c2-link" href={`/admin/chats/?lead=${encodeURIComponent(id)}`}><MessageCircle size={15} aria-hidden /> Open chat on the Vishwaship number</Link>}
          </>
        )}
      </section>

      {talk && (
        <section className="c2-card" aria-label="Last discussion">
          <h3>Last discussion</h3>
          <p className="c2-talk">{talk.body}</p>
          <div className="c2-row sp"><span className="c2-mut">{talk.by} · {fmtT(talk.at)}</span><button type="button" className="c2-link" onClick={() => setSheet("history")}><History size={15} aria-hidden /> View full history</button></div>
        </section>
      )}
      {l.quiet && <p className="c2-note red">This person asked not to be contacted. Calls and messages are switched off.</p>}

      {l.canWork && l.stage !== "closed" && !l.quiet && (
        <>
          {numbered && (
            <section className={`c2-card ${bad?.field === "intro" ? "bad" : ""}`} ref={introRef} aria-label="Send WhatsApp introduction">
              <h3><i className="c2-step">{l.introDone ? "✓" : "01"}</i> Send WhatsApp introduction</h3>
              {l.introDone ? <p className="c2-mut">{l.introLabel}{l.introNote ? `: ${l.introNote}` : ""}</p> : (
                <>
                  <p className="c2-prev">{l.messages.intro.text}</p>
                  {l.messages.intro.href ? <a className="c2-btn g full" href={l.messages.intro.href} target="_blank" rel="noopener noreferrer" onClick={() => opened("intro")}><MessageCircle size={19} aria-hidden /> Open WhatsApp</a> : <p className="c2-mut">No WhatsApp number on this lead.</p>}
                  {ask("intro") || (l.introLabel && <div className="c2-ask"><span>{l.introLabel}</span><button type="button" className="c2-btn g sm" onClick={() => void confirmSent("intro")}>I sent it</button></div>)}
                  <button type="button" className="c2-link" onClick={() => setSheet("intro")}>WhatsApp not possible?</button>
                </>
              )}
              {bad?.field === "intro" && <p className="c2-err" role="alert">{bad.text}</p>}
            </section>
          )}
          <section className="c2-card" aria-label="Contact the customer">
            {numbered && <h3><i className="c2-step">02</i> Call customer</h3>}
            {numbered && (l.tel ? <a className="c2-btn n big full" href={l.tel} onClick={dial}><Phone size={19} aria-hidden /> Call</a> : <button type="button" className="c2-btn big full" disabled>No number</button>)}
            {d.dialed && !d.result && <p className="c2-note">Back from the call? Pick what happened below.</p>}
            <div className="c2-acts">
              {stepMsg && l.messages[stepMsg].href && <a className="c2-act" href={l.messages[stepMsg].href} target="_blank" rel="noopener noreferrer" onClick={() => opened(stepMsg)}><MessageCircle size={17} aria-hidden /> {MSG_BTN[stepMsg]}<ChevronRight size={16} aria-hidden /></a>}
              {stepMsg && ask(stepMsg)}
              {!numbered && <button type="button" className="c2-act" onClick={() => setSheet("msg")}><Copy size={17} aria-hidden /> Other ready messages<ChevronRight size={16} aria-hidden /></button>}
              {l.org && <Link className="c2-act" href={`/admin/sales360/customer/${l.org.id}/`}><UserRound size={17} aria-hidden /> View customer account<ChevronRight size={16} aria-hidden /></Link>}
            </div>
          </section>

          <section className={`c2-card ${bad?.field === "result" ? "bad" : ""}`} ref={outRef} aria-label="What happened on the call?">
            <h3>{numbered && <i className="c2-step">03</i>} What happened on the call?</h3>
            {bad?.field === "result" && <p className="c2-err" role="alert">{bad.text}</p>}
            <div role="radiogroup" aria-label="Call outcome">
              <p className="c2-lab">Not connected</p>
              <div className="c2-outs">{OUTCOMES.filter((x) => !x.connected && (more || !rare(x.key, !!l.org) || d.result === x.key)).map(tile)}</div>
              <p className="c2-lab">Connected</p>
              <div className="c2-outs">{OUTCOMES.filter((x) => x.connected && (more || !rare(x.key, !!l.org) || d.result === x.key)).map(tile)}</div>
            </div>
            {!more && <button type="button" className="c2-link" onClick={() => setMore(true)}>More outcomes</button>}
            {o && <p className="c2-tip">{l.org && (o.stage === "closed" || wrongCustomer) && o.key !== "dnc" ? "The customer has an account, so the lead stays open" : o.tip}</p>}
          </section>

          {o && (
            <section className="c2-card" aria-label="Remark and next follow-up">
              {o.connected && !closes && (
                <><p className="c2-lab">What did the customer say?</p>
                  <div className="c2-chips">{SAID.filter((x) => l.org ? !["send_link", "will_create"].includes(x.key) : !["will_kyc", "will_recharge", "will_book"].includes(x.key)).map((x) => (
                    <button key={x.key} type="button" aria-pressed={d.said === x.key} className={`c2-chip ${d.said === x.key ? "on" : ""}`}
                      onClick={() => put(d.said === x.key ? { said: "" } : { said: x.key, preset: x.when, at: "", remark: !d.remark.trim() || SAID.some((y) => y.remark === d.remark.trim()) ? x.remark : d.remark })}>{x.label}</button>))}</div></>
              )}
              <label className="c2-lab" htmlFor="c2-remark">Remarks{needRemark ? " (required)" : " (optional)"}</label>
              <textarea id="c2-remark" ref={remarkRef} className={bad?.field === "remark" ? "bad" : ""} rows={3} maxLength={1500} value={d.remark} placeholder={o.connected ? "What was discussed?" : "Anything to remember?"} onChange={(e) => put({ remark: e.target.value })} />
              {bad?.field === "remark" && <p className="c2-err" role="alert">{bad.text}</p>}
              <div className="c2-chips scroll"><Voice onText={(t) => put({ remark: `${d.remark} ${t}`.trim().slice(0, 1500), voice: true })} />
                {o.connected && QUICK_REMARKS.map((r) => <button key={r} type="button" className="c2-chip" onClick={() => put({ remark: d.remark.includes(r) ? d.remark : [d.remark.trim(), r].filter(Boolean).join(". ") })}>+ {r}</button>)}</div>
              {o.connected && !closes && (
                <><p className="c2-lab">How interested?</p><div className="c2-chips">{[["hot", "Hot"], ["warm", "Warm"], ["cold", "Cold"]].map(([k, t]) => <button key={k} type="button" aria-pressed={d.quality === k} className={`c2-chip ${d.quality === k ? "on" : ""}`} onClick={() => put({ quality: d.quality === k ? "" : k })}>{t}</button>)}
                  <button type="button" className="c2-chip" onClick={() => setSheet("qual")}>+ Shipping details</button></div></>
              )}
              {!noTime && (
                <div ref={timeRef} className={bad?.field === "time" ? "c2-badbox" : ""}>
                  <p className="c2-lab">Next follow-up</p>
                  {bad?.field === "time" && <p className="c2-err" role="alert">{bad.text}</p>}
                  <div className="c2-chips">{TIME_PRESETS.map((t) => <button key={t.key} type="button" aria-pressed={!d.at && d.preset === t.key} className={`c2-chip ${!d.at && d.preset === t.key ? "on" : ""}`} onClick={() => put({ preset: d.preset === t.key && !d.at ? "" : t.key, at: "" })}>{t.label}</button>)}</div>
                  <input type="datetime-local" aria-label="Exact date and time" value={d.at} min={istInputValue(new Date())} onChange={(e) => put({ at: e.target.value, preset: "" })} />
                </div>
              )}
              <div className="c2-next"><small>NEXT ACTION</small><b>{closes ? "No next action. The lead is closed" : o.key === "dnc" ? "No more sales calls to this customer" : nextText ?? "Follow up"}</b>{at && <span>{fmtT(at)}</span>}</div>
            </section>
          )}
        </>
      )}
      {l.stage === "closed" && <p className="c2-note">This lead is closed. {l.mgr ? "You can open it again under Manager tools on the lead page." : "Ask your manager to open it again."}</p>}

      {l.canWork && (l.stage !== "closed" || work) && (
        <div className={`c2-save ${work ? "fix" : ""}`}>
          {bad?.field === "save" && <p className="c2-err" role="alert">{bad.text}</p>}
          {work && (
            <div className="c2-row sp c2-sub">
              {work.prev ? <Link href={`/admin/sales360/lead/${work.prev}/?from=work`}>‹ Previous</Link> : <span />}
              <button type="button" onClick={() => setSheet("skip")}>Skip for later</button>
              <button type="button" onClick={onPause}>Pause work</button>
            </div>
          )}
          {l.stage !== "closed" && !l.quiet ? <button type="button" className="c2-btn o full big" disabled={busy} onClick={() => void save()}>{busy ? "Saving…" : bad?.offline ? "Save again" : work ? "Save & Next Lead ›" : "Save"}</button>
            : work && <button type="button" className="c2-btn o full big" onClick={() => setSheet("skip")}>Next Lead ›</button>}
        </div>
      )}

      {sheet === "skip" && <ReasonSheet title="Skip for later" hint="The customer stays in your list and comes back." reasons={SKIP_REASONS} button="Skip and open next" onClose={() => setSheet("")}
        onSave={async (reason, note) => { const w = await flowPost<WorkNow>({ op: "skip", id, reason, note }); setSheet(""); onWork?.(w); }} />}
      {sheet === "intro" && <ReasonSheet title="WhatsApp not possible" hint="The reason is kept on the lead. You can then call." reasons={INTRO_EXCEPTIONS} button="Save reason" onClose={() => setSheet("")}
        onSave={async (reason, note) => { await flowPost({ op: "intro_exception", id, reason, note }); setSheet(""); setBad(null); await load(); }} />}
      {sheet === "qual" && <QualSheet id={id} v={l.qual} onClose={() => setSheet("")} onSaved={() => { setSheet(""); toast("Details saved"); void load(); }} />}
      {sheet === "history" && (
        <Sheet title="History" onClose={() => setSheet("")}>
          <ol className="c2-tl">{l.talks.map((t, i) => <li key={i}><b>{t.by}</b><span className="c2-mut"> · {fmtT(t.at)}</span><p>{t.body}</p></li>)}</ol>
          {l.milestones.length > 0 && <><h3>Customer account</h3><ul className="c2-ms">{l.milestones.map((m) => <li key={m.key} className={m.done ? "ok" : ""}>{m.done ? "✓" : "○"} {m.label}{m.at ? <span className="c2-mut"> · {fmtT(m.at)}</span> : null}</li>)}</ul></>}
          <Link className="c2-btn full" href={`/admin/sales360/lead/${id}/?from=${work ? "work" : ""}#timeline`}>Open the complete timeline</Link>
        </Sheet>
      )}
      {sheet === "msg" && (
        <Sheet title="Ready messages" onClose={() => setSheet("")}>
          {(Object.keys(l.messages) as MessageKind[]).filter((k) => !(l.org && k === "signup") && !(!l.org && ["kyc", "recharge", "booking", "winback"].includes(k))).map((k) => (
            <div key={k} className="c2-msg"><b>{MSG_BTN[k]}</b><p className="c2-prev">{l.messages[k].text}</p>
              <div className="c2-two">{l.messages[k].href && <a className="c2-btn g" href={l.messages[k].href} target="_blank" rel="noopener noreferrer" onClick={() => opened(k)}>Open WhatsApp</a>}
                <button type="button" className="c2-btn" onClick={() => { void copy(l.messages[k].text, "Message"); void flowPost({ op: "message", id, kind: k, state: "copied" }).catch(() => null); }}>Copy text</button></div>{ask(k)}</div>
          ))}
        </Sheet>
      )}
    </div>
  );
}

/** Keeps the fixed Save bar above the on-screen keyboard. */
function useKeyboardGap() {
  useEffect(() => {
    const v = window.visualViewport;
    if (!v) return;
    const on = () => { const gap = Math.max(0, window.innerHeight - v.height - v.offsetTop); document.documentElement.style.setProperty("--c2-kb", `${v.scale > 1.05 || gap < 80 ? 0 : Math.round(gap)}px`); };
    on();
    v.addEventListener("resize", on); v.addEventListener("scroll", on);
    return () => { v.removeEventListener("resize", on); v.removeEventListener("scroll", on); document.documentElement.style.removeProperty("--c2-kb"); };
  }, []);
}

type SpeechEvent = { results: ArrayLike<ArrayLike<{ transcript: string }>> };
type Speech = { lang: string; interimResults: boolean; onresult: ((e: SpeechEvent) => void) | null; onend: (() => void) | null; onerror: (() => void) | null; start: () => void };
/** Speak the remark in Hindi or English. The browser turns speech into text; no recording is kept. */
export function Voice({ onText }: { onText: (t: string) => void }) {
  const [on, setOn] = useState("");
  const [ok, setOk] = useState(false);
  const make = () => { const w = window as unknown as Record<string, new () => Speech>; return w.SpeechRecognition ?? w.webkitSpeechRecognition; };
  useEffect(() => setOk(!!make()), []);
  if (!ok) return null;
  const start = (lang: string) => {
    const r = new (make())();
    r.lang = lang; r.interimResults = false;
    r.onresult = (e) => onText(Array.from(e.results).map((x) => x[0].transcript).join(" "));
    r.onend = r.onerror = () => setOn("");
    try { r.start(); setOn(lang); } catch { setOn(""); }
  };
  return <>{[["hi-IN", "हिंदी"], ["en-IN", "English"]].map(([k, t]) => <button key={k} type="button" className={`c2-chip ${on === k ? "on" : ""}`} disabled={!!on} onClick={() => start(k)}><Mic size={14} aria-hidden /> {on === k ? "Listening…" : t}</button>)}</>;
}

export function ReasonSheet({ title, hint, reasons, button, onSave, onClose, children }: { title: string; hint?: string; reasons: ReadonlyArray<{ key: string; label: string }>; button: string; onSave: (reason: string, note: string) => Promise<void>; onClose: () => void; children?: React.ReactNode }) {
  const [r, setR] = useState(""), [note, setNote] = useState(""), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  return (
    <Sheet title={title} onClose={onClose}>
      {hint && <p className="c2-mut">{hint}</p>}
      {children}
      <div className="c2-outs" role="radiogroup" aria-label="Reason">{reasons.map((x) => <button key={x.key} type="button" role="radio" aria-checked={r === x.key} className={`c2-out ${r === x.key ? "on" : ""}`} onClick={() => setR(x.key)}>{x.label}</button>)}</div>
      <label className="c2-lab" htmlFor="c2-why">Note{r === "other" ? " (required)" : " (optional)"}</label>
      <input id="c2-why" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} />
      {err && <p className="c2-err" role="alert">{err}</p>}
      <button type="button" className="c2-btn o full big" disabled={busy} onClick={async () => {
        if (!r) { setErr("Pick a reason"); return; }
        setBusy(true); setErr("");
        try { await onSave(r, note); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
      }}>{busy ? "Saving…" : button}</button>
    </Sheet>
  );
}

/** New time for a follow-up, with the reason. */
export function RescheduleSheet({ id, name, onClose, onSaved }: { id: string; name: string; onClose: () => void; onSaved: () => void }) {
  const [preset, setPreset] = useState("tomorrow_am"), [at, setAt] = useState("");
  return (
    <ReasonSheet title={`Reschedule · ${name}`} reasons={RESCHEDULE_REASONS} button="Save new time" onClose={onClose}
      onSave={async (reason, note) => { await flowPost({ op: "reschedule", id, reason, note, preset: at ? "" : preset, at: at ? fromIstInputValue(at) : "" }); onSaved(); }}>
      <p className="c2-lab">New time</p>
      <div className="c2-chips">{TIME_PRESETS.map((t) => <button key={t.key} type="button" className={`c2-chip ${!at && preset === t.key ? "on" : ""}`} onClick={() => { setPreset(t.key); setAt(""); }}>{t.label}</button>)}</div>
      <input type="datetime-local" aria-label="Exact date and time" value={at} min={istInputValue(new Date())} onChange={(e) => setAt(e.target.value)} />
      <p className="c2-lab">Why is it moved?</p>
    </ReasonSheet>
  );
}
export function JunkSheet({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: () => void }) {
  return <ReasonSheet title="Close this lead" hint="Nothing is deleted. A manager can open the lead again." reasons={JUNK_REASONS} button="Close lead" onClose={onClose} onSave={async (reason, note) => { await flowPost({ op: "junk", id, reason, note }); onSaved(); }} />;
}
