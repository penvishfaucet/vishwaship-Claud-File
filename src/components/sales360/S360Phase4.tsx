"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { s3post } from "./S360Client";

type Opt = { key: string; label: string };
type M = { ok: boolean; text: string } | null;
const Msg = ({ m }: { m: M }) => (m ? <p className={`s3-msg ${m.ok ? "ok" : "err"}`} role="status">{m.text}</p> : null);
function useRun() {
  const [m, setM] = useState<M>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const run = async (body: Record<string, unknown>, after?: () => void) => {
    setBusy(true); setM(null);
    const r = await s3post(body);
    setBusy(false); setM({ ok: r.ok, text: r.message });
    if (r.ok) { after?.(); router.refresh(); }
    return r.ok;
  };
  return { m, busy, run };
}

/** Plan a call / meeting / demo / visit (lead page or calendar). Time is IST. */
export function ScheduleForm({ leadId, leads, people, kinds, me }: { leadId?: string; leads?: Opt[]; people?: Opt[]; kinds: Opt[]; me: string }) {
  const { m, busy, run } = useRun();
  const [v, setV] = useState({ leadId: leadId ?? "", kind: "call", title: "", at: "", minutes: "30", userId: me, note: "" });
  const f = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <form className="col" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); run({ op: "event", ...v, minutes: Number(v.minutes) }, () => setV({ ...v, title: "", at: "", note: "" })); }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <label className="col small" style={{ gap: 2 }}>What<select className="select" value={v.kind} onChange={f("kind")}>{kinds.map((k) => <option key={k.key} value={k.key}>{k.label}</option>)}</select></label>
        <label className="col small" style={{ gap: 2 }}>When (IST)<input className="input" type="datetime-local" required value={v.at} onChange={f("at")} /></label>
        <label className="col small" style={{ gap: 2 }}>Minutes<input className="input" type="number" min={5} max={480} value={v.minutes} onChange={f("minutes")} style={{ width: 80 }} /></label>
        {people && people.length > 1 && <label className="col small" style={{ gap: 2 }}>For<select className="select" value={v.userId} onChange={f("userId")}>{people.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select></label>}
      </div>
      {!leadId && leads && <label className="col small" style={{ gap: 2 }}>Lead (optional)<select className="select" value={v.leadId} onChange={f("leadId")}><option value="">— no lead —</option>{leads.map((l) => <option key={l.key} value={l.key}>{l.label}</option>)}</select></label>}
      <input className="input" placeholder="Title (optional) e.g. B2B rate discussion" maxLength={120} value={v.title} onChange={f("title")} aria-label="Title" />
      <input className="input" placeholder="Note (optional)" maxLength={1000} value={v.note} onChange={f("note")} aria-label="Note" />
      <div><button className="s3-btn pri" disabled={busy}>Schedule</button></div>
      <Msg m={m} />
    </form>
  );
}

export function EventButtons({ id }: { id: string }) {
  const { m, busy, run } = useRun();
  return (
    <span className="row" style={{ gap: 4 }}>
      <button className="s3-btn" disabled={busy} onClick={() => run({ op: "event_status", id, status: "done" })}>Done</button>
      <button className="s3-btn" disabled={busy} onClick={() => run({ op: "event_status", id, status: "cancelled" })}>Cancel</button>
      <Msg m={m} />
    </span>
  );
}

/** New quotation = customised rate link at the default rates ± points (profit-guarded on the server). */
export function QuoteForm({ leadId, plans, limitText }: { leadId: string; plans: Opt[]; limitText: string }) {
  const { m, busy, run } = useRun();
  const [v, setV] = useState({ plan: "zone", origin: "", discount: "0", coverPct: "20", note: "" });
  const f = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <form className="col" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); run({ op: "quote_create", id: leadId, plan: v.plan, origin: v.origin, adjBps: -Math.round(Number(v.discount || 0) * 100), coverPct: Number(v.coverPct), note: v.note }); }}>
      <div className="row wrap" style={{ gap: 8 }}>
        <label className="col small" style={{ gap: 2 }}>Rates<select className="select" value={v.plan} onChange={f("plan")}>{plans.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select></label>
        <label className="col small" style={{ gap: 2 }}>Pickup PIN<input className="input" inputMode="numeric" pattern="[1-9][0-9]{5}" required maxLength={6} value={v.origin} onChange={f("origin")} style={{ width: 110 }} /></label>
        <label className="col small" style={{ gap: 2 }}>Discount (margin points)<input className="input" type="number" step="0.25" min={0} max={50} value={v.discount} onChange={f("discount")} style={{ width: 110 }} /></label>
        {v.plan === "net" && <label className="col small" style={{ gap: 2 }}>RTO cover %<input className="input" type="number" min={2} max={60} value={v.coverPct} onChange={f("coverPct")} style={{ width: 90 }} /></label>}
      </div>
      <input className="input" placeholder="Note for the record (optional)" maxLength={1000} value={v.note} onChange={f("note")} aria-label="Quotation note" />
      <p className="s3-muted" style={{ margin: 0 }}>{limitText}</p>
      <div><button className="s3-btn pri" disabled={busy}>Make quotation</button></div>
      <Msg m={m} />
    </form>
  );
}

/** Approve / share / close one quotation. */
export function QuoteActions({ id, status, url, waText, waHref, windowOpen, canDecide, canWork, lostReasons }: {
  id: string; status: string; url: string | null; waText: string; waHref: string | null; windowOpen: boolean; canDecide: boolean; canWork: boolean; lostReasons: Opt[];
}) {
  const { m, busy, run } = useRun();
  const [why, setWhy] = useState("");
  const [copied, setCopied] = useState(false);
  if (status === "pending_approval") return canDecide ? (
    <span className="row wrap" style={{ gap: 4 }}>
      <button className="s3-btn pri" disabled={busy} onClick={() => run({ op: "quote_decide", id, approve: true })}>Approve</button>
      <button className="s3-btn" disabled={busy} onClick={() => { const r = prompt("Why not? (optional)") ?? ""; run({ op: "quote_decide", id, approve: false, reason: r }); }}>Decline</button>
      <Msg m={m} />
    </span>
  ) : <span className="s3-muted">Waiting for the owner</span>;
  if (!canWork || !["draft", "sent"].includes(status)) return null;
  return (
    <span className="col" style={{ gap: 4 }}>
      <span className="row wrap" style={{ gap: 4 }}>
        {url && <a className="s3-btn" href={url} target="_blank" rel="noreferrer">Open</a>}
        {url && <button className="s3-btn" onClick={async () => { await navigator.clipboard.writeText(waText).catch(() => null); setCopied(true); }}>{copied ? "Copied" : "Copy message"}</button>}
        {waHref && <a className="s3-btn" href={waHref} target="_blank" rel="noreferrer" onClick={() => run({ op: "quote_send", id, via: "shared" })}>WhatsApp (your phone)</a>}
        {windowOpen && <button className="s3-btn pri" disabled={busy} onClick={() => run({ op: "quote_send", id, via: "whatsapp_business" })}>Send from business WhatsApp</button>}
        {status === "draft" && <button className="s3-btn" disabled={busy} onClick={() => run({ op: "quote_send", id, via: "shared" })}>Mark sent</button>}
      </span>
      <span className="row wrap" style={{ gap: 4 }}>
        {status === "sent" && <button className="s3-btn" disabled={busy} onClick={() => run({ op: "quote_close", id, outcome: "accepted" })}>Accepted</button>}
        {status === "sent" && <>
          <select className="select" aria-label="Why the client said no" value={why} onChange={(e) => setWhy(e.target.value)}><option value="">Rejected because…</option>{lostReasons.map((r) => <option key={r.key} value={r.key}>{r.label}</option>)}</select>
          <button className="s3-btn" disabled={busy || !why} onClick={() => run({ op: "quote_close", id, outcome: "lost", lostReason: why })}>Rejected</button>
        </>}
        <button className="s3-btn" disabled={busy} onClick={() => confirm("Withdraw this quotation? Its rate page stops working.") && run({ op: "quote_close", id, outcome: "withdrawn" })}>Withdraw</button>
      </span>
      <Msg m={m} />
    </span>
  );
}

/** Owner: discount limits and the minimum margin. */
export function QuoteRules({ s }: { s: { execMaxBps: number; mgrMaxBps: number; floorBps: number; validDays: number } }) {
  const { m, busy, run } = useRun();
  const [v, setV] = useState({ exec: String(s.execMaxBps / 100), mgr: String(s.mgrMaxBps / 100), floor: String(s.floorBps / 100), days: String(s.validDays) });
  const f = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <form className="row wrap" style={{ gap: 8, alignItems: "flex-end" }} onSubmit={(e) => { e.preventDefault(); run({ op: "quote_rules", execMaxBps: Math.round(Number(v.exec) * 100), mgrMaxBps: Math.round(Number(v.mgr) * 100), floorBps: Math.round(Number(v.floor) * 100), validDays: Number(v.days) }); }}>
      <label className="col small" style={{ gap: 2 }}>Executive may discount (points)<input className="input" type="number" step="0.25" min={0} max={20} value={v.exec} onChange={f("exec")} style={{ width: 100 }} /></label>
      <label className="col small" style={{ gap: 2 }}>Sales manager may discount<input className="input" type="number" step="0.25" min={0} max={20} value={v.mgr} onChange={f("mgr")} style={{ width: 100 }} /></label>
      <label className="col small" style={{ gap: 2 }}>Minimum margin for every courier (%)<input className="input" type="number" step="0.25" min={0} max={50} value={v.floor} onChange={f("floor")} style={{ width: 100 }} /></label>
      <label className="col small" style={{ gap: 2 }}>Valid for (days)<input className="input" type="number" min={1} max={90} value={v.days} onChange={f("days")} style={{ width: 80 }} /></label>
      <button className="s3-btn pri" disabled={busy}>Save limits</button>
      <Msg m={m} />
    </form>
  );
}
