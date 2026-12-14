"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Phone, MessageCircle, StickyNote, CalendarClock, Mic } from "lucide-react";
import { COMMITMENT_KINDS, QUICK_FOLLOWUPS, MEETING_STATUSES } from "@/lib/crm-app";
import { type Me, Empty, Loading, Sheet, Source, Tag, ago, fmtT, fromIstInputValue, isAdmin, istInputValue, post, QUALITY_TONE, STAGE_TONE, until, useAct, useView } from "./ui";

/**
 * The lead workspace (§15–20): everything about one lead on one screen, with the actions a salesperson needs.
 * Counting rules are enforced on the server: a call counts only after its report is saved; a plan message counts
 * when it is confirmed sent (own WhatsApp = staff reported) or sent through the Vishwaship number (verified).
 */
export function LeadWorkspace({ me, id, onDone }: { me: Me; id: string; onDone?: () => void }) {
  const v = useView(id ? "lead" : null, { id });
  const [sheet, setSheet] = useState<null | "call" | "msg" | "note" | "fu" | "stage" | "meeting" | "promise" | "remark" | "assign" | "demo">(null);
  const [closeMeet, setCloseMeet] = useState<any>(null);
  const dialed = useRef(false);
  const { run } = useAct();

  // back from the phone dialer → ask for the call report straight away
  useEffect(() => {
    const on = () => { if (document.visibilityState === "visible" && dialed.current) { dialed.current = false; setSheet("call"); } };
    document.addEventListener("visibilitychange", on);
    return () => document.removeEventListener("visibilitychange", on);
  }, []);

  if (!v.data) return <Loading err={v.err} reload={v.reload} />;
  const d = v.data, l = d.lead;
  const admin = isAdmin(me);
  const done = () => { setSheet(null); void v.reload(); };
  const nextMsg = d.msgs.find((m: any) => !m.done);
  const nextIsCall = d.next && d.next.find?.((s: any) => !s.done)?.kind === "call";
  void nextIsCall;

  return (
    <>
      <div className="ca-card">
        <div className="ca-row sp">
          <div style={{ minWidth: 0 }}>
            <div className="ca-small">#VS-{l.no} · {l.source}{l.campaign ? ` · ${l.campaign}` : ""}</div>
            <h2 style={{ fontSize: 19, margin: "2px 0" }}>{l.company || l.name}</h2>
            {l.company && <div className="ca-muted">{l.name}</div>}
          </div>
          <div style={{ textAlign: "right" }}>
            <Tag tone={STAGE_TONE[l.stage]}>{l.stageLabel}</Tag><br />
            {l.quality && <Tag tone={QUALITY_TONE[l.quality]}>{l.quality}</Tag>} {l.score != null && <Tag tone="grey" title="Lead score">★ {l.score}</Tag>}
          </div>
        </div>
        <div className="ca-small" style={{ marginTop: 6, display: "flex", gap: 10, flexWrap: "wrap" }}>
          <span>📱 {l.mobile ?? "—"}</span>{l.city && <span>📍 {l.city}</span>}{l.monthly && <span>📦 {l.monthly}/month</span>}
          <span>👤 {l.owner ?? "Unassigned"}</span><span>🕑 created {ago(l.createdAt)}</span>
          {l.optOut && <Tag tone="red">WhatsApp opt-out</Tag>}
        </div>
        {d.canWork && (
          <div className="ca-acts">
            {l.tel ? <a className="ca-btn g" href={l.tel} onClick={() => { dialed.current = true; void post({ op: "dial", id }).catch(() => null); }}><Phone size={17} /> Call</a> : <button className="ca-btn g" disabled>No mobile</button>}
            <button className="ca-btn" style={{ background: "#128c4a" }} onClick={() => setSheet("msg")} disabled={!l.mobile}><MessageCircle size={17} /> WhatsApp</button>
          </div>
        )}
        {d.canWork && (
          <div className="ca-acts">
            <button className="ca-btn l sm" onClick={() => setSheet("call")}>📝 Call report</button>
            <button className="ca-btn l sm" onClick={() => setSheet("fu")}><CalendarClock size={15} /> Follow-up</button>
            <button className="ca-btn l sm" onClick={() => setSheet("note")}><StickyNote size={15} /> Note</button>
          </div>
        )}
      </div>

      <div className="ca-card">
        <h2>Contact plan</h2>
        <div className="ca-small" style={{ margin: "4px 0" }}>Messages {l.waSteps}/5</div>
        <div className="ca-steps">{d.msgs.map((m: any) => (
          <button key={m.n} className={`ca-step ${m.done ? "done" : nextMsg?.n === m.n ? "next" : ""}`} title={m.done ? `${fmtT(m.at)} · ${m.by ?? ""} · ${m.status ?? ""}` : "Not sent"} onClick={() => !m.done && nextMsg?.n === m.n && setSheet("msg")}>
            Msg {m.n}{m.done ? (m.verified ? " ✓✓" : " ✓") : ""}
          </button>
        ))}</div>
        <div className="ca-small" style={{ margin: "8px 0 4px" }}>Calls {l.callAttempts}/5</div>
        <div className="ca-steps">{d.calls.map((c: any) => (
          <div key={c.n} className={`ca-step ${c.done ? "done" : c.n === l.callAttempts + 1 ? "next" : ""}`} title={c.done ? `${fmtT(c.at)} · ${c.outcome ?? ""}` : "Not done"}>
            Call {c.n}{c.done ? (c.connected ? " ☎" : " ✗") : ""}
          </div>
        ))}</div>
        <div className="ca-small" style={{ marginTop: 6 }}>✓ = sent from salesperson&apos;s WhatsApp (staff reported) · ✓✓ = sent via Vishwaship WhatsApp (verified). A call counts only after its report is saved.</div>
        {d.lastCall && <div className="ca-small" style={{ marginTop: 6 }}>Last call: {fmtT(d.lastCall.at)} — {(d.lastCall.meta?.result ?? d.lastCall.meta?.outcome) || ""} {d.lastCall.meta?.summary ? `· ${d.lastCall.meta.summary}` : ""}</div>}
      </div>

      <div className="ca-card">
        <div className="ca-row sp"><h2>Next follow-up</h2>{d.canWork && <button className="ca-btn l sm" onClick={() => setSheet("fu")}>Change</button>}</div>
        {l.nextFollowUpAt ? (
          <div>
            <b>{fmtT(l.nextFollowUpAt)}</b> <Tag tone={new Date(l.nextFollowUpAt) < new Date() ? "red" : "blue"}>{until(l.nextFollowUpAt)}</Tag>
            {l.fuReschedules > 0 && <div className="ca-small">Originally {fmtT(l.fuFirstDueAt)} · moved {l.fuReschedules}×</div>}
          </div>
        ) : <span className="ca-muted">No follow-up set.</span>}
      </div>

      <div className="ca-card">
        <div className="ca-row sp"><h2>Stage</h2>{d.canWork && <button className="ca-btn l sm" onClick={() => setSheet("stage")}>Change stage / tag</button>}</div>
        <div className="ca-row"><Tag tone={STAGE_TONE[l.stage]}>{l.stageLabel}</Tag>{l.lostReason && <Tag>{l.lostReason}</Tag>}</div>
        <h3>Customer journey</h3>
        {d.milestones.map((m: any) => <div key={m.key} className="ca-row" style={{ padding: "3px 0" }}><span>{m.done ? "✅" : "⬜"}</span><span>{m.label}</span>{m.at && <span className="ca-small">{fmtT(m.at)}</span>}{m.detail && <span className="ca-small">{m.detail}</span>}</div>)}
      </div>

      <div className="ca-card">
        <div className="ca-row sp"><h2>Dashboard demo <span className="ca-small">(optional)</span></h2>{d.canWork && <button className="ca-btn l sm" onClick={() => setSheet("demo")}>Update</button>}</div>
        <Tag tone={l.demoStatus === "completed" ? "green" : l.demoStatus === "declined" || l.demoStatus === "not_required" ? "grey" : "blue"}>{d.options.demoStatuses.find((x: any) => x.key === l.demoStatus)?.label}</Tag>
        {Array.isArray(l.demoFeatures) && l.demoFeatures.length > 0 && <div className="ca-small" style={{ marginTop: 4 }}>Explained: {l.demoFeatures.join(", ")}</div>}
        <div className="ca-small">A declined or not-required demo never lowers anyone&apos;s score.</div>
      </div>

      <div className="ca-card">
        <div className="ca-row sp"><h2>Meetings & demos</h2>{d.canWork && <button className="ca-btn l sm" onClick={() => setSheet("meeting")}>+ Schedule</button>}</div>
        {d.meetings.length === 0 ? <span className="ca-muted">None yet.</span> : d.meetings.map((m: any) => (
          <div key={m.id} className="ca-row sp" style={{ padding: "6px 0", borderBottom: "1px solid var(--ca-line)" }}>
            <div><b>{m.title}</b><div className="ca-small">{fmtT(m.startsAt)} · {MEETING_STATUSES.find((s) => s.key === m.status)?.label ?? m.status}{m.verifiedBy !== "provider" && m.status === "done" ? " · staff reported" : ""}</div>
              {m.link && <a className="ca-small" style={{ color: "var(--ca-blue)" }} href={m.link} target="_blank" rel="noreferrer">Open link</a>}</div>
            {m.status === "planned" && d.canWork && <button className="ca-btn l sm" onClick={() => setCloseMeet(m)}>Close</button>}
          </div>
        ))}
      </div>

      <div className="ca-card">
        <div className="ca-row sp"><h2>Promises to the customer</h2>{d.canWork && <button className="ca-btn l sm" onClick={() => setSheet("promise")}>+ Add</button>}</div>
        {d.promises.length === 0 ? <span className="ca-muted">None.</span> : d.promises.map((p: any) => (
          <div key={p.id} className="ca-row sp" style={{ padding: "6px 0" }}>
            <div><b>{COMMITMENT_KINDS.find((k) => k.key === p.kind)?.label ?? p.kind}</b> {p.details && `— ${p.details}`}<div className="ca-small">Due {fmtT(p.dueAt)} · {p.overdue ? <Tag tone="red">Overdue</Tag> : p.status}</div></div>
            {p.status === "open" && d.canWork && <button className="ca-btn g sm" onClick={() => run(() => post({ op: "commitment_close", id: p.id, status: "done", reason: "" }), "Marked done").then(() => v.reload())}>Done</button>}
          </div>
        ))}
      </div>

      {(admin || d.notes.length > 0) && (
        <div className="ca-card">
          <div className="ca-row sp"><h2>Admin instructions</h2>{admin && <button className="ca-btn l sm" onClick={() => setSheet("remark")}>+ Instruction</button>}</div>
          {d.notes.length === 0 ? <span className="ca-muted">None.</span> : d.notes.map((r: any) => (
            <div key={r.id} style={{ padding: "6px 0", borderBottom: "1px solid var(--ca-line)" }}>
              <div><Tag tone={r.priority === "high" ? "red" : "grey"}>{r.priority}</Tag> {r.instruction}</div>
              <div className="ca-small">{r.by} → {r.user} · {fmtT(r.createdAt)} · {r.status}</div>
              {r.response && <div className="ca-small">Reply: {r.response}</div>}
            </div>
          ))}
        </div>
      )}

      {admin && (
        <div className="ca-card">
          <div className="ca-row sp"><h2>Ownership</h2><button className="ca-btn l sm" onClick={() => setSheet("assign")}>Reassign</button></div>
          {d.ownership.length === 0 ? <span className="ca-muted">Never assigned.</span> : d.ownership.map((o: any, i: number) => (
            <div key={i} className="ca-small" style={{ padding: "3px 0" }}>{fmtT(o.at)} — {o.from ? `${o.from} → ` : ""}<b>{o.to}</b> by {o.by} ({o.mode}){o.reason ? ` · ${o.reason}` : ""}</div>
          ))}
        </div>
      )}

      <div className="ca-card">
        <h2>Activity timeline</h2>
        <div className="ca-tl">
          {d.timeline.length === 0 && <span className="ca-muted">No activity yet.</span>}
          {d.timeline.map((t: any) => (
            <div key={t.id} className={`e ${t.source}`}>
              <div className="ca-row" style={{ gap: 6 }}><b style={{ fontSize: 13 }}>{KIND[t.kind] ?? t.kind}</b><Source s={t.source} /><span className="ca-small">{fmtT(t.at)} · {t.user}</span></div>
              {t.body && <div style={{ fontSize: 13.5, whiteSpace: "pre-wrap" }}>{t.body}</div>}
            </div>
          ))}
        </div>
      </div>

      {sheet === "call" && <CallReport d={d} id={id} onClose={() => setSheet(null)} onSaved={() => { done(); onDone?.(); }} />}
      {sheet === "msg" && <MessageSheet d={d} id={id} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet === "note" && <NoteSheet id={id} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet === "fu" && <FollowSheet id={id} current={l.nextFollowUpAt} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet === "stage" && <StageSheet d={d} id={id} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet === "demo" && <DemoSheet d={d} id={id} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet === "meeting" && <MeetingSheet d={d} id={id} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet === "promise" && <PromiseSheet id={id} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet === "remark" && <RemarkSheet userId={l.assignedTo} leadId={id} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet === "assign" && <AssignSheet id={id} current={l.assignedTo} onClose={() => setSheet(null)} onSaved={done} />}
      {closeMeet && <CloseMeetingSheet m={closeMeet} d={d} onClose={() => setCloseMeet(null)} onSaved={() => { setCloseMeet(null); void v.reload(); }} />}
    </>
  );
}

export const KIND: Record<string, string> = {
  call: "Call report", call_dial: "Dialer opened", whatsapp: "WhatsApp (plan message)", wa_out: "WhatsApp sent", wa_in: "Customer replied", note: "Note", status: "Stage",
  follow_up: "Follow-up", assign: "Assignment", created: "Lead created", form: "Form", demo_status: "Demo status", quality: "Tag", email: "Email",
};

/** Voice → text into a field (user taps the mic; nothing is recorded or uploaded — the browser turns speech into text). */
function VoiceButton({ onText }: { onText: (t: string) => void }) {
  const [on, setOn] = useState(false);
  const R = typeof window !== "undefined" ? ((window as any).SpeechRecognition || (window as any).webkitSpeechRecognition) : null;
  if (!R) return null;
  return (
    <button type="button" className={`ca-btn sm ${on ? "r" : "l"}`} onClick={() => {
      const r = new R(); r.lang = "en-IN"; r.interimResults = false;
      r.onresult = (e: any) => onText(Array.from(e.results).map((x: any) => x[0].transcript).join(" "));
      r.onend = () => setOn(false); r.onerror = () => setOn(false);
      setOn(true); r.start();
    }}><Mic size={14} /> {on ? "Listening…" : "Speak"}</button>
  );
}

function FollowPick({ preset, setPreset, at, setAt }: { preset: string; setPreset: (s: string) => void; at: string; setAt: (s: string) => void }) {
  return (
    <>
      <div className="ca-chips" style={{ flexWrap: "wrap" }}>
        {QUICK_FOLLOWUPS.map((q) => <button type="button" key={q.key} className={`ca-chip ${preset === q.key ? "on" : ""}`} onClick={() => { setPreset(q.key); setAt(""); }}>{q.label}</button>)}
        <button type="button" className={`ca-chip ${preset === "custom" ? "on" : ""}`} onClick={() => { setPreset("custom"); setAt(istInputValue(new Date(Date.now() + 3600_000))); }}>Pick date & time</button>
      </div>
      {preset === "custom" && <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} style={{ marginTop: 6 }} />}
    </>
  );
}

function CallReport({ d, id, onClose, onSaved }: { d: any; id: string; onClose: () => void; onSaved: () => void }) {
  const [res, setRes] = useState("");
  const [f, setF] = useState({ said: "", requirement: "", objection: "", promise: "", nextAction: "" });
  const [preset, setPreset] = useState(""); const [at, setAt] = useState("");
  const [voice, setVoice] = useState(false);
  const { busy, run } = useAct();
  const r = d.options.callResults.find((x: any) => x.key === res);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <Sheet title="Call report" onClose={onClose}>
      <p className="ca-small">Saving this report is what counts the call. Be accurate — calls are not verified by a telephony provider.</p>
      <label className="f">What happened? *</label>
      <div className="ca-opts">{d.options.callResults.map((x: any) => <button key={x.key} className={`ca-opt ${res === x.key ? "on" : ""}`} onClick={() => setRes(x.key)}>{x.label}</button>)}</div>
      {r?.connected && (<>
        <label className="f">What did the customer say? *</label>
        <div style={{ position: "relative" }}><textarea value={f.said} onChange={set("said")} maxLength={600} placeholder="Short summary of the conversation" />
          <div style={{ marginTop: 4 }}><VoiceButton onText={(t) => { setVoice(true); setF((x) => ({ ...x, said: `${x.said} ${t}`.trim() })); }} /></div></div>
        <label className="f">Requirement</label><input value={f.requirement} onChange={set("requirement")} maxLength={400} placeholder="e.g. 300 COD parcels/month, 0.5 kg, Delhi NCR" />
        <label className="f">Objection</label><input value={f.objection} onChange={set("objection")} maxLength={400} placeholder="e.g. Rates higher than current courier" />
        <label className="f">What we promised</label><input value={f.promise} onChange={set("promise")} maxLength={400} placeholder="e.g. Send revised rates today" />
        <label className="f">Next action</label><input value={f.nextAction} onChange={set("nextAction")} maxLength={300} />
      </>)}
      {res && res !== "not_interested" && res !== "wrong_number" && (<><label className="f">Next follow-up</label><FollowPick preset={preset} setPreset={setPreset} at={at} setAt={setAt} /></>)}
      <button className="ca-btn o full" style={{ marginTop: 14 }} disabled={busy || !res} onClick={() => run(async () => {
        await post({ op: "call_report", id, result: res, ...f, objection: f.objection || undefined, followup: preset !== "custom" ? preset : "", followupAt: preset === "custom" ? fromIstInputValue(at) : "", voice });
        onSaved();
      }, "Call report saved")}>Save call report</button>
    </Sheet>
  );
}

function MessageSheet({ d, id, onClose, onSaved }: { d: any; id: string; onClose: () => void; onSaved: () => void }) {
  const m = d.msgs.find((x: any) => !x.done);
  const [text, setText] = useState(m?.text ?? "");
  const [opened, setOpened] = useState(false);
  const { busy, run } = useAct();
  const l = d.lead;
  const wa = l.mobile ? `https://wa.me/91${String(l.mobile).replace(/\D/g, "").slice(-10)}?text=${encodeURIComponent(text)}` : "";
  return (
    <Sheet title={m ? `WhatsApp — Message ${m.n} of 5` : "WhatsApp"} onClose={onClose}>
      {!m && <p className="ca-muted">All 5 plan messages are done. You can still chat from the WhatsApp tab.</p>}
      {m && (<>
        <textarea value={text} onChange={(e) => setText(e.target.value)} rows={7} maxLength={4000} />
        {d.windowOpen ? (
          <button className="ca-btn g full" style={{ marginTop: 8 }} disabled={busy || !text.trim()} onClick={() => run(async () => { await post({ op: "msg_step", id, step: m.n, via: "cloud", text }); onSaved(); }, "Sent via Vishwaship WhatsApp (verified)")}>
            Send via Vishwaship WhatsApp (verified)
          </button>
        ) : <p className="ca-small">The customer has not written in the last 24 hours, so send this from your WhatsApp. It will show as <b>staff reported</b>.</p>}
        <a className="ca-btn full" style={{ marginTop: 8, background: "#128c4a" }} href={wa} target="_blank" rel="noreferrer" onClick={() => setOpened(true)}>Open my WhatsApp with this message</a>
        {opened && <button className="ca-btn o full" style={{ marginTop: 8 }} disabled={busy} onClick={() => run(async () => { const r = await post({ op: "msg_step", id, step: m.n, via: "own" }); onSaved(); return r; }, `Message ${m.n} marked as sent`)}>✓ I sent it — count Message {m.n}</button>}
        <p className="ca-small" style={{ marginTop: 8 }}>Opening WhatsApp does not count the message — only confirming that you sent it.</p>
      </>)}
      <Link href={`/crm/whatsapp/${id}/`} className="ca-btn l full" style={{ marginTop: 8 }}>Open chat history</Link>
    </Sheet>
  );
}

function NoteSheet({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: () => void }) {
  const [t, setT] = useState(""); const [voice, setVoice] = useState(false);
  const { busy, run } = useAct();
  return (
    <Sheet title="Add note" onClose={onClose}>
      <textarea value={t} onChange={(e) => setT(e.target.value)} maxLength={2000} autoFocus />
      <div style={{ marginTop: 4 }}><VoiceButton onText={(x) => { setVoice(true); setT((y) => `${y} ${x}`.trim()); }} /></div>
      <button className="ca-btn o full" style={{ marginTop: 10 }} disabled={busy || !t.trim()} onClick={() => run(async () => { await post({ op: "note", id, body: t.trim(), voice }); onSaved(); }, "Note saved")}>Save note</button>
    </Sheet>
  );
}

function FollowSheet({ id, current, onClose, onSaved }: { id: string; current: string | null; onClose: () => void; onSaved: () => void }) {
  const [preset, setPreset] = useState(""); const [at, setAt] = useState(""); const [note, setNote] = useState(""); const [reason, setReason] = useState("");
  const { busy, run } = useAct();
  return (
    <Sheet title="Schedule follow-up" onClose={onClose}>
      {current && <p className="ca-small">Now: {fmtT(current)}. Moving it later is recorded (original time and number of moves).</p>}
      <FollowPick preset={preset} setPreset={setPreset} at={at} setAt={setAt} />
      {current && (<><label className="f">Why is it moving?</label>
        <div className="ca-chips"><button className={`ca-chip ${reason === "customer" ? "on" : ""}`} onClick={() => setReason("customer")}>Customer asked</button><button className={`ca-chip ${reason === "" ? "on" : ""}`} onClick={() => setReason("")}>Other</button></div></>)}
      <label className="f">Note</label><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} />
      <div className="ca-row" style={{ marginTop: 12 }}>
        {current && <button className="ca-btn l" disabled={busy} onClick={() => run(async () => { await post({ op: "followup", id, preset: "clear" }); onSaved(); }, "Follow-up removed")}>Remove</button>}
        <button className="ca-btn o" style={{ flex: 1 }} disabled={busy || !preset} onClick={() => run(async () => { await post({ op: "followup", id, preset: preset === "custom" ? "" : preset, at: preset === "custom" ? fromIstInputValue(at) : "", note, reason }); onSaved(); }, "Follow-up saved")}>Save</button>
      </div>
    </Sheet>
  );
}

function StageSheet({ d, id, onClose, onSaved }: { d: any; id: string; onClose: () => void; onSaved: () => void }) {
  const [stage, setStage] = useState(d.lead.stage); const [reason, setReason] = useState(""); const [note, setNote] = useState("");
  const { busy, run } = useAct();
  return (
    <Sheet title="Stage & tag" onClose={onClose}>
      <label className="f">Tag</label>
      <div className="ca-chips">{d.options.qualities.map((q: any) => <button key={q.key} className={`ca-chip ${d.lead.quality === q.key ? "on" : ""}`} onClick={() => run(async () => { await post({ op: "quality", id, quality: q.key }); onSaved(); }, "Tag saved")}>{q.label}</button>)}</div>
      <label className="f">Stage</label>
      <div className="ca-opts">{d.options.stages.filter((s: any) => s.key !== "converted").map((s: any) => <button key={s.key} className={`ca-opt ${stage === s.key ? "on" : ""}`} onClick={() => setStage(s.key)}>{s.label}</button>)}</div>
      <p className="ca-small">Converted is set automatically after the first verified wallet recharge.</p>
      {stage === "closed" && (<><label className="f">Close reason *</label><select value={reason} onChange={(e) => setReason(e.target.value)}><option value="">Pick…</option>{d.options.closeReasons.map((r: any) => <option key={r.key} value={r.key}>{r.label}</option>)}</select></>)}
      <label className="f">Note</label><input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      <button className="ca-btn o full" style={{ marginTop: 12 }} disabled={busy || stage === d.lead.stage || (stage === "closed" && !reason)} onClick={() => run(async () => { await post({ op: "stage", id, stage, lostReason: reason, note }); onSaved(); }, "Stage changed")}>Save stage</button>
    </Sheet>
  );
}

function DemoSheet({ d, id, onClose, onSaved }: { d: any; id: string; onClose: () => void; onSaved: () => void }) {
  const [st, setSt] = useState(d.lead.demoStatus); const [feat, setFeat] = useState<string[]>(Array.isArray(d.lead.demoFeatures) ? d.lead.demoFeatures : []);
  const { busy, run } = useAct();
  return (
    <Sheet title="Dashboard demo (optional)" onClose={onClose}>
      <div className="ca-opts">{d.options.demoStatuses.filter((s: any) => s.key !== "not_verified").map((s: any) => <button key={s.key} className={`ca-opt ${st === s.key ? "on" : ""}`} onClick={() => setSt(s.key)}>{s.label}</button>)}</div>
      <label className="f">Features explained</label>
      <div className="ca-opts">{d.options.demoFeatures.map((f: string) => <button key={f} className={`ca-opt ${feat.includes(f) ? "on" : ""}`} onClick={() => setFeat(feat.includes(f) ? feat.filter((x) => x !== f) : [...feat, f])}>{feat.includes(f) ? "☑ " : "☐ "}{f}</button>)}</div>
      <button className="ca-btn o full" style={{ marginTop: 12 }} disabled={busy} onClick={() => run(async () => { await post({ op: "demo", id, status: st, features: feat }); onSaved(); }, "Demo status saved")}>Save</button>
    </Sheet>
  );
}

function MeetingSheet({ d, id, onClose, onSaved }: { d: any; id: string; onClose: () => void; onSaved: () => void }) {
  const [f, setF] = useState({ kind: "demo", platform: "google_meet", purpose: "dashboard", at: istInputValue(new Date(Date.now() + 3600_000)), minutes: 30, link: "", note: "" });
  const { busy, run } = useAct();
  return (
    <Sheet title="Schedule meeting / demo" onClose={onClose}>
      <div className="ca-chips"><button className={`ca-chip ${f.kind === "demo" ? "on" : ""}`} onClick={() => setF({ ...f, kind: "demo" })}>Dashboard demo</button><button className={`ca-chip ${f.kind === "meeting" ? "on" : ""}`} onClick={() => setF({ ...f, kind: "meeting" })}>Meeting</button></div>
      <label className="f">Platform</label><select value={f.platform} onChange={(e) => setF({ ...f, platform: e.target.value })}>{d.options.platforms.map((p: any) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>
      <label className="f">Purpose</label><select value={f.purpose} onChange={(e) => setF({ ...f, purpose: e.target.value })}>{d.options.purposes.map((p: any) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>
      <label className="f">When</label><input type="datetime-local" value={f.at} onChange={(e) => setF({ ...f, at: e.target.value })} />
      <label className="f">Length (minutes)</label><input type="number" min={5} max={480} value={f.minutes} onChange={(e) => setF({ ...f, minutes: Number(e.target.value) })} />
      <label className="f">Meeting link (optional, https://…)</label><input value={f.link} onChange={(e) => setF({ ...f, link: e.target.value })} placeholder="https://meet.google.com/…" />
      {f.platform === "anydesk" && <p className="ca-small">Never save AnyDesk passwords or customer credentials here.</p>}
      <label className="f">Note</label><input value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} maxLength={500} />
      <button className="ca-btn o full" style={{ marginTop: 12 }} disabled={busy} onClick={() => run(async () => { await post({ op: "meeting", id, ...f, at: fromIstInputValue(f.at) }); onSaved(); }, "Scheduled — you will get a reminder 15 min before")}>Schedule</button>
    </Sheet>
  );
}

export function CloseMeetingSheet({ m, d, onClose, onSaved }: { m: any; d?: any; onClose: () => void; onSaved: () => void }) {
  const start = new Date(m.startsAt);
  const [f, setF] = useState({ status: "done", startedAt: istInputValue(start), endedAt: istInputValue(new Date(start.getTime() + 30 * 60_000)), feedback: "", nextAction: "" });
  const [feat, setFeat] = useState<string[]>([]);
  const { busy, run } = useAct();
  const feats: string[] = d?.options.demoFeatures ?? [];
  return (
    <Sheet title={`Close: ${m.title}`} onClose={onClose}>
      <div className="ca-opts">{MEETING_STATUSES.filter((s) => s.key !== "planned").map((s) => <button key={s.key} className={`ca-opt ${f.status === s.key ? "on" : ""}`} onClick={() => setF({ ...f, status: s.key })}>{s.label}</button>)}</div>
      {f.status === "done" && (<>
        <label className="f">Actual start</label><input type="datetime-local" value={f.startedAt} onChange={(e) => setF({ ...f, startedAt: e.target.value })} />
        <label className="f">Actual end</label><input type="datetime-local" value={f.endedAt} onChange={(e) => setF({ ...f, endedAt: e.target.value })} />
        {m.kind === "demo" && feats.length > 0 && (<><label className="f">Features explained</label><div className="ca-opts">{feats.map((x) => <button key={x} className={`ca-opt ${feat.includes(x) ? "on" : ""}`} onClick={() => setFeat(feat.includes(x) ? feat.filter((y) => y !== x) : [...feat, x])}>{feat.includes(x) ? "☑ " : "☐ "}{x}</button>)}</div></>)}
      </>)}
      <label className="f">Customer feedback</label><textarea value={f.feedback} onChange={(e) => setF({ ...f, feedback: e.target.value })} maxLength={1000} />
      <label className="f">Next action</label><input value={f.nextAction} onChange={(e) => setF({ ...f, nextAction: e.target.value })} maxLength={300} />
      <p className="ca-small">Times are staff reported (no meeting provider connected).</p>
      <button className="ca-btn o full" style={{ marginTop: 10 }} disabled={busy} onClick={() => run(async () => {
        await post({ op: "meeting_close", id: m.id, ...f, startedAt: f.status === "done" ? fromIstInputValue(f.startedAt) : "", endedAt: f.status === "done" ? fromIstInputValue(f.endedAt) : "", features: feat });
        onSaved();
      }, "Saved")}>Save</button>
    </Sheet>
  );
}

function PromiseSheet({ id, onClose, onSaved }: { id: string; onClose: () => void; onSaved: () => void }) {
  const [kind, setKind] = useState("rates"); const [details, setDetails] = useState(""); const [at, setAt] = useState(istInputValue(new Date(Date.now() + 3 * 3600_000)));
  const { busy, run } = useAct();
  return (
    <Sheet title="Promise to the customer" onClose={onClose}>
      <div className="ca-opts">{COMMITMENT_KINDS.map((k) => <button key={k.key} className={`ca-opt ${kind === k.key ? "on" : ""}`} onClick={() => setKind(k.key)}>{k.label}</button>)}</div>
      <label className="f">Details</label><input value={details} onChange={(e) => setDetails(e.target.value)} maxLength={500} />
      <label className="f">Due</label><input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
      <button className="ca-btn o full" style={{ marginTop: 12 }} disabled={busy} onClick={() => run(async () => { await post({ op: "commitment", id, kind, details, at: fromIstInputValue(at) }); onSaved(); }, "Promise saved — reminder set")}>Save</button>
    </Sheet>
  );
}

export function RemarkSheet({ userId, leadId, onClose, onSaved }: { userId: string | null; leadId?: string; onClose: () => void; onSaved: () => void }) {
  const people = useView("people");
  const [to, setTo] = useState(userId ?? ""); const [text, setText] = useState(""); const [prio, setPrio] = useState("normal"); const [due, setDue] = useState("");
  const { busy, run } = useAct();
  return (
    <Sheet title="Instruction / remark" onClose={onClose}>
      <label className="f">To</label>
      <select value={to} onChange={(e) => setTo(e.target.value)}><option value="">Pick employee…</option>{(people.data ?? []).map((p: any) => <option key={p.id} value={p.id}>{p.name}</option>)}</select>
      <label className="f">Instruction</label><textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={2000} placeholder="e.g. Call this customer again today and send revised rates." />
      <label className="f">Priority</label>
      <div className="ca-chips">{["low", "normal", "high"].map((p) => <button key={p} className={`ca-chip ${prio === p ? "on" : ""}`} onClick={() => setPrio(p)}>{p}</button>)}</div>
      <label className="f">Due (optional)</label><input type="datetime-local" value={due} onChange={(e) => setDue(e.target.value)} />
      <button className="ca-btn o full" style={{ marginTop: 12 }} disabled={busy || !to || text.trim().length < 3} onClick={() => run(async () => { await post({ op: "remark", userId: to, leadId: leadId ?? "", about: leadId ? "lead" : "employee", instruction: text.trim(), priority: prio, due: due ? fromIstInputValue(due) : "" }); onSaved(); }, "Sent — the employee is notified")}>Send instruction</button>
    </Sheet>
  );
}

function AssignSheet({ id, current, onClose, onSaved }: { id: string; current: string | null; onClose: () => void; onSaved: () => void }) {
  const people = useView("people");
  const { busy, run } = useAct();
  return (
    <Sheet title="Reassign lead" onClose={onClose}>
      {!people.data ? <Loading err={people.err} /> : (
        <div className="ca-list">
          {people.data.map((p: any) => (
            <button key={p.id} className={`ca-opt ${p.id === current ? "on" : ""}`} disabled={busy || p.id === current} onClick={() => run(async () => { await post({ op: "assign", id, to: p.id }); onSaved(); }, `Assigned to ${p.name}`)}>
              {p.name} <span className="ca-small">· {p.openLeads} open{p.isManager ? " · manager" : ""}</span>
            </button>
          ))}
          {current && <button className="ca-opt" disabled={busy} onClick={() => run(async () => { await post({ op: "assign", id, to: "" }); onSaved(); }, "Unassigned")}>Unassign</button>}
        </div>
      )}
    </Sheet>
  );
}
void Empty;
