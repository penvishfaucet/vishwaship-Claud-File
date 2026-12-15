"use client";
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useState } from "react";
import { COMMITMENT_KINDS, MEETING_STATUSES } from "@/lib/crm-app";
import { type Me, Sheet, Tag, ToastHost, fmtT, fromIstInputValue, isAdmin, istInputValue, post, useAct, useView } from "./ui";

/**
 * Extra cards on the Sales360 lead page (owner 2026-12-15: new features inside the Sales360 interface): promises to the
 * customer, meetings & demos with their result, and admin instructions. Calls, messages, follow-ups, stage, owner and
 * the timeline stay exactly where Sales360 has them.
 */
export function LeadExtras({ me, id }: { me: Me; id: string }) {
  return <ToastHost><div className="ca"><Extras me={me} id={id} /></div></ToastHost>;
}

function Extras({ me, id }: { me: Me; id: string }) {
  const v = useView("lead", { id });
  const [sheet, setSheet] = useState<null | "meeting" | "promise" | "remark" | "demo">(null);
  const [closeMeet, setCloseMeet] = useState<any>(null);
  const { busy, run } = useAct();
  if (!v.data) return v.err ? <section className="s3-card"><p className="s3-muted">{v.err} <button className="s3-btn sm" onClick={v.reload}>Retry</button></p></section> : null;
  const d = v.data, l = d.lead, admin = isAdmin(me);
  const done = () => { setSheet(null); void v.reload(); };
  const demoNow = d.options.demoStatuses.find((x: any) => x.key === l.demoStatus)?.label ?? "Not asked";
  return (
    <>
      <section className="s3-card" aria-label="Promises to the customer">
        <div className="ca-row sp"><h2>Promises to the customer</h2>{d.canWork && <button className="s3-btn sm" onClick={() => setSheet("promise")}>+ Add promise</button>}</div>
        {d.promises.length === 0 ? <p className="s3-muted">None. Add what you promised (rates, callback, demo…) and you get a reminder.</p> : (
          <ul className="s3-q ca-plain">{d.promises.map((p: any) => (
            <li key={p.id}><div style={{ flex: 1, minWidth: 0 }}><b>{COMMITMENT_KINDS.find((k) => k.key === p.kind)?.label ?? p.kind}</b>{p.details && p.details !== COMMITMENT_KINDS.find((k) => k.key === p.kind)?.label ? ` — ${p.details}` : ""}<div className="s3-muted">Due {fmtT(p.dueAt)} · {p.overdue ? <Tag tone="red">Overdue</Tag> : p.status}</div></div>
              {p.status === "open" && d.canWork && <button className="s3-btn sm" disabled={busy} onClick={() => run(() => post({ op: "commitment_close", id: p.id, status: "done", reason: "" }), "Marked done").then(() => v.reload())}>Done</button>}</li>
          ))}</ul>
        )}
      </section>
      <section className="s3-card" aria-label="Meetings and demo">
        <div className="ca-row sp"><h2>Meetings &amp; demo</h2>{d.canWork && <div className="ca-row"><button className="s3-btn sm" onClick={() => setSheet("demo")}>Demo status</button><button className="s3-btn sm" onClick={() => setSheet("meeting")}>+ Schedule</button></div>}</div>
        <p className="s3-muted" style={{ margin: "0 0 6px" }}>Dashboard demo (optional): <Tag tone={l.demoStatus === "completed" ? "green" : l.demoStatus === "declined" || l.demoStatus === "not_required" ? "grey" : "blue"}>{demoNow}</Tag>{Array.isArray(l.demoFeatures) && l.demoFeatures.length > 0 ? ` · explained: ${l.demoFeatures.join(", ")}` : ""}</p>
        {d.meetings.length > 0 && (
          <ul className="s3-q ca-plain">{d.meetings.map((m: any) => (
            <li key={m.id}><div style={{ flex: 1, minWidth: 0 }}><b>{m.title}</b><div className="s3-muted">{fmtT(m.startsAt)} · {MEETING_STATUSES.find((s) => s.key === m.status)?.label ?? m.status}{m.verifiedBy !== "provider" && m.status === "done" ? " · staff reported" : ""}{m.link ? <> · <a className="link" href={m.link} target="_blank" rel="noreferrer">Open link</a></> : null}</div></div>
              {m.status === "planned" && d.canWork && <button className="s3-btn sm" onClick={() => setCloseMeet(m)}>Close meeting</button>}</li>
          ))}</ul>
        )}
      </section>
      {(admin || d.notes.length > 0) && (
        <section className="s3-card" aria-label="Admin instructions">
          <div className="ca-row sp"><h2>Admin instructions</h2>{admin && <button className="s3-btn sm" onClick={() => setSheet("remark")}>+ Instruction</button>}</div>
          {d.notes.length === 0 ? <p className="s3-muted">None.</p> : (
            <ul className="s3-q ca-plain">{d.notes.map((r: any) => (
              <li key={r.id}><div style={{ flex: 1, minWidth: 0 }}>{r.priority === "high" && <Tag tone="red">High</Tag>} {r.instruction}<div className="s3-muted">{r.by} → {r.user} · {fmtT(r.createdAt)} · {r.status}</div>{r.response && <div className="s3-muted">Answer: {r.response}</div>}</div></li>
            ))}</ul>
          )}
        </section>
      )}
      {sheet === "demo" && <DemoSheet d={d} id={id} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet === "meeting" && <MeetingSheet d={d} id={id} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet === "promise" && <PromiseSheet id={id} onClose={() => setSheet(null)} onSaved={done} />}
      {sheet === "remark" && <RemarkSheet userId={l.assignedTo} leadId={id} onClose={() => setSheet(null)} onSaved={done} />}
      {closeMeet && <CloseMeetingSheet m={closeMeet} d={d} onClose={() => setCloseMeet(null)} onSaved={() => { setCloseMeet(null); void v.reload(); }} />}
    </>
  );
}

export const KIND: Record<string, string> = {
  call: "Call report", call_dial: "Dialer opened", whatsapp: "WhatsApp (plan message)", wa_out: "WhatsApp sent", wa_in: "Customer replied", note: "Note", status: "Stage",
  follow_up: "Follow-up", assign: "Assignment", created: "Lead created", form: "Form", demo_status: "Demo status", quality: "Tag", email: "Email",
};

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
