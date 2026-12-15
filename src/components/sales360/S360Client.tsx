"use client";
import { CallDetailsFields, NO_DETAILS, VoiceButton, withDetails } from "@/components/crm-app/CallHelp";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/** Sales360 client pieces. All rules are checked again on the server (POST /api/admin/sales360). */
export async function s3post(body: Record<string, unknown>): Promise<{ ok: boolean; message: string; nextId?: string | null }> {
  const r = await fetch("/api/admin/sales360", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, message: r.ok ? j.message ?? "Saved" : j.error?.message ?? "Something went wrong", nextId: j.nextId ?? null };
}

type Opt = { key: string; label: string };
function Msg({ m }: { m: { ok: boolean; text: string } | null }) {
  return m ? <p className={`s3-msg ${m.ok ? "ok" : "err"}`} role="status">{m.text}</p> : null;
}

// ---------------- lead list with bulk actions ----------------
export type Row = { id: string; ref: string; name: string; company: string; mobile: string; tel: string; wa: string; source: string; orders: string; quality: string; qualityTone: string; stage: string; score: number; owner: string; next: string; overdue: boolean; created: string; unassigned?: boolean; plan?: string };
export function LeadTable({ rows, people, manager, stages, lostReasons }: { rows: Row[]; people: Opt[]; manager: boolean; stages: Opt[]; lostReasons: Opt[] }) {
  const [sel, setSel] = useState<string[]>([]);
  const [to, setTo] = useState("");
  const [mode, setMode] = useState("manual");
  const [stage, setStage] = useState("");
  const [lost, setLost] = useState("");
  const [busy, setBusy] = useState(false);
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  const all = rows.length > 0 && sel.length === rows.length;
  const run = async (body: Record<string, unknown>) => {
    setBusy(true); setM(null);
    const r = await s3post(body);
    setBusy(false); setM({ ok: r.ok, text: r.message });
    if (r.ok) { setSel([]); router.refresh(); }
  };
  return (
    <>
      {manager && sel.length > 0 && (
        <div className="s3-bulk" role="region" aria-label="Bulk actions">
          <b>{sel.length} selected</b>
          <select className="select" value={mode} onChange={(e) => setMode(e.target.value)} aria-label="Assignment mode">
            <option value="manual">Assign to…</option><option value="round_robin">Round robin</option><option value="smart">Smart (fewest open)</option>
          </select>
          {mode === "manual" && <select className="select" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Sales executive"><option value="">— Unassign —</option>{people.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>}
          <button className="s3-btn pri sm" disabled={busy} onClick={() => run({ op: "bulk_assign", ids: sel, to, mode })}>Assign</button>
          <select className="select" value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Move to stage"><option value="">Move to stage…</option>{stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>
          {stage === "closed" && <select className="select" value={lost} onChange={(e) => setLost(e.target.value)} aria-label="Close reason"><option value="">Why closed?</option>{lostReasons.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>}
          {stage && <button className="s3-btn sm" disabled={busy} onClick={() => run({ op: "bulk_stage", ids: sel, stage, lostReason: lost })}>Move</button>}
          <button className="s3-btn sm" onClick={() => setSel([])}>Clear</button>
        </div>
      )}
      {manager && !sel.length && rows.some((r) => r.unassigned) && (
        <p className="s3w-unassigned-bar" role="status">⚠ {rows.filter((r) => r.unassigned).length} lead(s) on this page have no salesman.{" "}
          <button className="s3-btn sm pri" onClick={() => setSel(rows.filter((r) => r.unassigned).map((r) => r.id))}>Select all unassigned</button></p>
      )}
      <Msg m={m} />
      <div className="s3-wrap">
        <table className="s3-tbl">
          <thead><tr>
            {manager && <th><input type="checkbox" aria-label="Select all" checked={all} onChange={() => setSel(all ? [] : rows.map((r) => r.id))} /></th>}
            <th>Lead / business</th><th>Source</th><th>Orders / mo</th><th>Quality</th><th>Stage</th><th>Score</th><th>Owner</th><th>Next action</th><th>Actions</th>
          </tr></thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.id} className={`${sel.includes(r.id) ? "sel" : ""} ${r.unassigned ? "s3-unassigned" : ""}`}>
                {manager && <td><input type="checkbox" aria-label={`Select ${r.name}`} checked={sel.includes(r.id)} onChange={() => setSel((s) => (s.includes(r.id) ? s.filter((x) => x !== r.id) : [...s, r.id]))} /></td>}
                <td><Link href={`/admin/sales360/lead/${r.id}/`}><b>{r.name}</b>{r.company ? ` / ${r.company}` : ""}</Link><div className="s3-muted">{r.ref} · {r.created}</div></td>
                <td>{r.source}</td>
                <td>{r.orders}</td>
                <td><span className={`s3-pill ${r.qualityTone}`}>{r.quality}</span></td>
                <td>{r.stage}{r.plan ? <div className="s3-muted">{r.plan}</div> : null}</td>
                <td><span className={`s3-score ${r.score >= 60 ? "hi" : r.score >= 30 ? "mid" : ""}`}>{r.score}</span></td>
                <td>{r.unassigned ? <b style={{ color: "#b91c1c" }}>Unassigned</b> : r.owner}</td>
                <td style={r.overdue ? { color: "#b91c1c", fontWeight: 600 } : undefined}>{r.next}</td>
                <td style={{ whiteSpace: "nowrap" }}>
                  {r.tel ? <><a className="s3-btn sm" href={r.tel}>Call</a> <a className="s3-btn sm wa" href={r.wa} target="_blank" rel="noopener noreferrer" onClick={() => s3post({ op: "wa_opened", id: r.id })}>WA</a></> : <Link className="s3-btn sm" href={`/admin/sales360/lead/${r.id}/`}>Open</Link>}
                </td>
              </tr>
            ))}
            {!rows.length && <tr><td colSpan={10} className="s3-muted" style={{ padding: 20, textAlign: "center" }}>No leads here.</td></tr>}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ---------------- Kanban board ----------------
export type Card = { id: string; name: string; company: string; orders: string; quality: string; qualityTone: string; owner: string; tel: string; wa: string; stage: string };
export function Board({ columns, cards, movable, lostReasons }: { columns: Array<Opt & { count: number; system: boolean }>; cards: Card[]; movable: Opt[]; lostReasons: Opt[] }) {
  const [over, setOver] = useState("");
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  const move = async (id: string, stage: string) => {
    let lostReason = "";
    if (stage === "closed") {
      const pick = prompt(`Why is it closed? Type a number:\n${lostReasons.map((r, i) => `${i + 1}. ${r.label}`).join("\n")}`);
      const r = lostReasons[Number(pick) - 1];
      if (!r) return;
      lostReason = r.key;
    }
    const r = await s3post({ op: "stage", id, stage, lostReason });
    setM({ ok: r.ok, text: r.message });
    if (r.ok) router.refresh();
  };
  return (
    <>
      <Msg m={m} />
      <div className="s3-board">
        {columns.map((c) => (
          <section key={c.key} className={`s3-col ${over === c.key ? "over" : ""}`} aria-label={c.label}
            onDragOver={(e) => { if (!c.system) { e.preventDefault(); setOver(c.key); } }} onDragLeave={() => setOver("")}
            onDrop={(e) => { e.preventDefault(); setOver(""); const id = e.dataTransfer.getData("text/plain"); if (id && !c.system) move(id, c.key); }}>
            <h3><span>{c.label}</span><span className="s3-pill">{c.count}</span></h3>
            {c.system && <p className="s3-muted" style={{ margin: "0 6px 8px" }}>Moves by itself on the first verified recharge.</p>}
            {cards.filter((x) => x.stage === c.key).map((x) => (
              <article key={x.id} className="s3-kc" draggable onDragStart={(e) => e.dataTransfer.setData("text/plain", x.id)}>
                <Link className="n" href={`/admin/sales360/lead/${x.id}/`}>{x.name}</Link>
                <div className="m">{x.company ? `${x.company} · ` : ""}{x.orders} · {x.owner}</div>
                <span className={`s3-pill ${x.qualityTone}`}>{x.quality}</span>
                {x.tel && <span style={{ float: "right" }}><a href={x.tel} className="s3-muted">Call</a> · <a href={x.wa} target="_blank" rel="noopener noreferrer" className="s3-muted" onClick={() => s3post({ op: "wa_opened", id: x.id })}>WhatsApp</a></span>}
                {!columns.find((k) => k.key === x.stage)?.system && (
                  <select className="select" aria-label={`Move ${x.name}`} value="" onChange={(e) => e.target.value && move(x.id, e.target.value)}>
                    <option value="">Move to…</option>{movable.filter((s) => s.key !== x.stage).map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
                  </select>
                )}
              </article>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}

// ---------------- workspace ----------------
export function Workspace(p: {
  id: string; name: string; tel: string; wa: string; outcomes: Array<Opt & { connected?: boolean }>; qualities: Array<Opt & { tone: string }>; quality: string;
  stages: Opt[]; stage: string; stageSystem: boolean; lostReasons: Opt[]; presets: Opt[]; canWork: boolean; nextHref: string | null;
}) {
  const [details, setDetails] = useState(NO_DETAILS);
  const [outcome, setOutcome] = useState("");
  const [after, setAfter] = useState("");
  const [note, setNote] = useState("");
  const [preset, setPreset] = useState("");
  const [at, setAt] = useState("");
  const [stage, setStage] = useState(p.stage);
  const [lost, setLost] = useState("");
  const [busy, setBusy] = useState(false);
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  const noteRef = useRef<HTMLTextAreaElement>(null);
  const callRef = useRef<HTMLAnchorElement>(null);
  const waRef = useRef<HTMLAnchorElement>(null);
  const run = async (body: Record<string, unknown>, after?: (r: Awaited<ReturnType<typeof s3post>>) => void) => {
    setBusy(true); setM(null);
    const r = await s3post({ id: p.id, ...body });
    setBusy(false); setM({ ok: r.ok, text: r.message });
    if (r.ok) { if (after) after(r); else router.refresh(); }
  };
  const goNext = async () => {
    const r = await s3post({ op: "next", id: p.id });
    if (r.nextId) router.push(`/admin/sales360/lead/${r.nextId}/`); else setM({ ok: true, text: "Queue is empty — nothing more due right now." });
  };
  const connected = !!p.outcomes.find((o) => o.key === outcome)?.connected;
  const firstTalk = p.stage === "new" && connected;
  const saveCall = (andNext: boolean) => {
    if (!outcome) { setM({ ok: false, text: "Pick what happened on the call" }); return; }
    if (connected && note.trim().length < 3) { setM({ ok: false, text: "Write what was discussed on the call" }); return; }
    if (firstTalk && !after) { setM({ ok: false, text: "Move the lead to Follow-up, or close it as Junk / Not interested" }); return; }
    if (outcome === "callback" && !after.startsWith("closed") && !preset && !at) { setM({ ok: false, text: "Pick when to call back" }); return; }
    const [st, why] = firstTalk ? after.split(":") : ["", ""];
    run({ op: "call", outcome, note: connected ? withDetails(note, details) : note, preset, at, next: andNext, stage: st ?? "", closeReason: why ?? "" }, (r) => {
      setOutcome(""); setNote(""); setDetails(NO_DETAILS); setPreset(""); setAt(""); setAfter("");
      if (andNext && r.nextId) router.push(`/admin/sales360/lead/${r.nextId}/`); else router.refresh();
    });
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.ctrlKey || e.metaKey || e.altKey || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName)) return;
      if (e.key === "c") callRef.current?.click();
      else if (e.key === "w") waRef.current?.click();
      else if (e.key === "n") { e.preventDefault(); noteRef.current?.focus(); }
      else if (e.key === "j") goNext();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  if (!p.canWork) return <div className="s3-card"><p className="s3-muted">View only.</p></div>;
  return (
    <>
      <section className="s3-card" aria-label="Quick actions">
        <h2>Quick actions</h2>
        <div className="s3-actions">
          {p.tel ? <a ref={callRef} className="s3-btn pri" href={p.tel} onClick={() => noteRef.current?.focus()}>Call now</a> : <button className="s3-btn" disabled>No mobile</button>}
          {p.wa ? <a ref={waRef} className="s3-btn wa" href={p.wa} target="_blank" rel="noopener noreferrer" onClick={() => run({ op: "wa_opened" })}>WhatsApp</a> : <button className="s3-btn" disabled>WhatsApp</button>}
          <button className="s3-btn" onClick={() => document.getElementById("s3-follow")?.scrollIntoView({ behavior: "smooth" })}>Schedule</button>
          <button className="s3-btn" onClick={() => noteRef.current?.focus()}>Add note</button>
          <button className="s3-btn" onClick={goNext}>Next lead ›</button>
        </div>
        <p className="s3-kbd" style={{ marginTop: 8 }}>Shortcuts: <kbd>c</kbd> call · <kbd>w</kbd> WhatsApp · <kbd>n</kbd> note · <kbd>j</kbd> next lead</p>
      </section>

      <section className="s3-card" aria-label="Log call">
        <h2>Log call · {p.name}</h2>
        <div className="s3-chips" role="radiogroup" aria-label="Call outcome">
          {p.outcomes.map((o) => <button key={o.key} type="button" role="radio" aria-checked={outcome === o.key} className={`s3-chip ${outcome === o.key ? "on" : ""}`} onClick={() => { setOutcome(o.key); if (o.key === "callback" && p.stage === "new") setAfter("follow_up"); }}>{o.label}</button>)}
        </div>
        <div className="field" style={{ marginTop: 10 }}>
          <label htmlFor="s3-note">Discussion summary / note</label>
          <textarea id="s3-note" ref={noteRef} className="input" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} placeholder={connected ? "What was discussed? (required)" : "What did they say? What do they need?"} />
          <div><VoiceButton onText={(t) => setNote((x) => `${x} ${t}`.trim())} /></div>
          {connected && <CallDetailsFields v={details} set={setDetails} />}
        </div>
        {firstTalk && (
          <div style={{ marginTop: 10 }}>
            <div className="s3-muted" style={{ marginBottom: 6 }}><b>After this first talk, move the lead to (required)</b></div>
            <div className="s3-chips" role="radiogroup" aria-label="After the first call">
              {[{ key: "follow_up", label: "➜ Follow-up" }, { key: "closed:junk", label: "✕ Junk lead" }, { key: "closed:not_interested", label: "✕ Not interested" }, { key: "potential", label: "Potential" }, { key: "interested", label: "Interested" }].map((o) =>
                <button key={o.key} type="button" role="radio" aria-checked={after === o.key} className={`s3-chip ${after === o.key ? "on" : ""}`} onClick={() => setAfter(o.key)}>{o.label}</button>)}
            </div>
          </div>
        )}
        <div id="s3-follow" style={{ marginTop: 10 }}>
          <div className="s3-muted" style={{ marginBottom: 6 }}>Next follow-up (IST)</div>
          <div className="s3-chips">
            {p.presets.map((o) => <button key={o.key} type="button" className={`s3-chip ${preset === o.key ? "on" : ""}`} onClick={() => { setPreset(preset === o.key ? "" : o.key); setAt(""); }}>{o.label}</button>)}
            <input type="datetime-local" className="input" aria-label="Custom follow-up time" value={at} onChange={(e) => { setAt(e.target.value); setPreset(""); }} style={{ maxWidth: 220 }} />
          </div>
        </div>
        <div className="row wrap" style={{ gap: 8, marginTop: 12 }}>
          <button className="s3-btn pri" disabled={busy} onClick={() => saveCall(true)}>Save &amp; next lead</button>
          <button className="s3-btn" disabled={busy} onClick={() => saveCall(false)}>Save call</button>
          <button className="s3-btn" disabled={busy || !note.trim()} onClick={() => run({ op: "note", body: note }, () => { setNote(""); router.refresh(); })}>Save as note only</button>
          <button className="s3-btn" disabled={busy || (!preset && !at)} onClick={() => run({ op: "followup", preset, at, note }, () => { setPreset(""); setAt(""); router.refresh(); })}>Set follow-up only</button>
        </div>
        <Msg m={m} />
      </section>

      <section className="s3-card" aria-label="Quality and stage">
        <h2>Lead quality</h2>
        <div className="s3-chips">
          {p.qualities.map((q) => <button key={q.key} type="button" className={`s3-chip ${p.quality === q.key ? "on" : ""}`} disabled={busy} onClick={() => run({ op: "quality", quality: q.key })}>{q.label}</button>)}
        </div>
        <h2 style={{ marginTop: 14 }}>Sales step</h2>
        {p.stageSystem ? <p className="s3-muted">This lead is a customer now; only a manager can change its step.</p> : (
          <div className="row wrap" style={{ gap: 8, alignItems: "end" }}>
            <select className="select" value={stage} onChange={(e) => setStage(e.target.value)} aria-label="Stage">{p.stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>
            {stage === "closed" && <select className="select" value={lost} onChange={(e) => setLost(e.target.value)} aria-label="Close reason"><option value="">Why closed?</option>{p.lostReasons.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>}
            <button className="s3-btn" disabled={busy || stage === p.stage} onClick={() => run({ op: "stage", stage, lostReason: lost })}>Move lead</button>
          </div>
        )}
      </section>
      {p.nextHref && <p className="s3-muted">Next in your queue: <Link className="link" href={p.nextHref}>open</Link></p>}
    </>
  );
}

/** Manager: reassign one lead (with reason). */
export function AssignBox({ id, owner, people }: { id: string; owner: string; people: Opt[] }) {
  const [to, setTo] = useState(owner);
  const [reason, setReason] = useState("");
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  return (
    <div>
      <div className="row wrap" style={{ gap: 6 }}>
        <select className="select" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Owner"><option value="">— Unassigned —</option>{people.map((p) => <option key={p.key} value={p.key}>{p.label}</option>)}</select>
        <input className="input" placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} style={{ flex: 1, minWidth: 120 }} />
        <button className="s3-btn sm" disabled={to === owner} onClick={async () => { const r = await s3post({ op: "assign", id, to, reason }); setM({ ok: r.ok, text: r.message }); if (r.ok) router.refresh(); }}>{owner ? "Transfer" : "Assign"}</button>
      </div>
      <Msg m={m} />
    </div>
  );
}

/** Edit the lead's details (profile). */
export function ProfileForm({ id, v, segments, cods, businesses = [], channels = [] }: { id: string; v: Record<string, string>; segments: Opt[]; cods: Opt[]; businesses?: Opt[]; channels?: Opt[] }) {
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  const f = (name: string, label: string, type = "text") => <div className="field" key={name}><label htmlFor={`pf-${name}`}>{label}</label><input id={`pf-${name}`} name={name} type={type} className="input" defaultValue={v[name] ?? ""} inputMode={type === "tel" ? "tel" : undefined} /></div>;
  return (
    <form onSubmit={async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.currentTarget).entries());
      const r = await s3post({ op: "profile", id, ...fd });
      setM({ ok: r.ok, text: r.message }); if (r.ok) router.refresh();
    }}>
      <div className="s3-grid two">
        {f("name", "Name")}{f("company", "Business / brand")}{f("mobile", "Mobile", "tel")}{f("email", "Email", "email")}{f("city", "City")}{f("salesChannel", "Sales channel (Shopify, Instagram…)")}
        {f("monthlyOrders", "Monthly orders", "number")}{f("dailyOrders", "Daily orders", "number")}
        {businesses.length > 0 && <div className="field"><label htmlFor="pf-biz">Business type</label><select id="pf-biz" name="businessType" className="select" defaultValue={v.businessType ?? ""}><option value="">Not specified</option>{businesses.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></div>}
        {channels.length > 0 && <div className="field"><label htmlFor="pf-ch">Sells on</label><select id="pf-ch" name="sellChannel" className="select" defaultValue={v.sellChannel ?? ""}><option value="">Not specified</option>{channels.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></div>}
        <div className="field"><label htmlFor="pf-segment">Shipping type</label><select id="pf-segment" name="segment" className="select" defaultValue={v.segment ?? ""}><option value="">Not specified</option>{segments.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></div>
        <div className="field"><label htmlFor="pf-cod">COD</label><select id="pf-cod" name="codNeed" className="select" defaultValue={v.codNeed ?? ""}><option value="">—</option>{cods.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select></div>
        {f("interest", "What they ship")}{f("volume", "Volume (as they said)")}
      </div>
      <button className="s3-btn pri" style={{ marginTop: 10 }}>Save details</button>
      <Msg m={m} />
    </form>
  );
}

/**
 * Manager settings: assignment rules (owner 2026-12-14). Automatic assignment is OFF by default — a manager assigns
 * every new lead. Switched on, round robin / smart pick from the ticked people (share + daily cap) and routes.
 */
type RulePerson = { userId: string; share: number; dailyCap: number | null };
type RuleRoute = { field: string; value: string; to: string[] };
export function TeamControls({ settings, people, owner, routeOptions }: {
  settings: { assignMode: string; slaMinutes: number; slaReassign?: boolean; teamVisible?: boolean; rules?: { people: RulePerson[]; routes: RuleRoute[] } };
  people: Array<{ id: string; name: string; autoAssign: boolean; isManager: boolean; canAuto: boolean; canMgr: boolean }>; owner: boolean;
  routeOptions: Record<string, Opt[]>;
}) {
  const [on, setOn] = useState(settings.assignMode !== "manual");
  const [mode, setMode] = useState(settings.assignMode === "manual" ? "round_robin" : settings.assignMode);
  const [sla, setSla] = useState(String(settings.slaMinutes));
  const [re, setRe] = useState(!!settings.slaReassign);
  const [tv, setTv] = useState(!!settings.teamVisible);
  const saved = settings.rules?.people ?? [];
  const [pool, setPool] = useState<Record<string, { in: boolean; share: string; cap: string }>>(() => Object.fromEntries(people.map((p) => {
    const r = saved.find((x) => x.userId === p.id);
    return [p.id, { in: saved.length ? !!r : p.autoAssign && p.canAuto, share: String(r?.share ?? 1), cap: r?.dailyCap ? String(r.dailyCap) : "" }];
  })));
  const [routes, setRoutes] = useState<RuleRoute[]>(settings.rules?.routes ?? []);
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const run = async (b: Record<string, unknown>) => { setBusy(true); const r = await s3post(b); setBusy(false); setM({ ok: r.ok, text: r.message }); if (r.ok) router.refresh(); };
  const setP = (id: string, patch: Partial<{ in: boolean; share: string; cap: string }>) => setPool((x) => ({ ...x, [id]: { ...x[id], ...patch } }));
  const fields = [{ key: "business", label: "Business type" }, { key: "source", label: "Lead source" }, { key: "ship", label: "Shipping type" }];
  const save = () => run({
    op: "settings", assignMode: on ? mode : "manual", slaMinutes: Number(sla), slaReassign: re, teamVisible: tv,
    rules: {
      people: people.filter((p) => pool[p.id]?.in).map((p) => ({ userId: p.id, share: Number(pool[p.id].share) || 1, dailyCap: pool[p.id].cap.trim() ? Number(pool[p.id].cap) : null })),
      routes: routes.filter((r) => r.value && r.to.length),
    },
  });
  return (
    <>
      <div className={`s3-autobox ${on ? "on" : ""}`}>
        <label className="check" style={{ fontWeight: 700 }}>
          <input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} /> Automatic assignment {on ? "ON" : "OFF"}
        </label>
        <p className="s3-muted" style={{ margin: "4px 0 0" }}>{on ? "Every new lead goes to a salesman at once, by the rules below." : "OFF: every new lead waits in New Leads as “Unassigned” until a manager assigns it (card → Assign, or select many → Assign)."}</p>
      </div>
      {on && (
        <div className="field" style={{ marginTop: 10, maxWidth: 360 }}><label htmlFor="s3-mode">How to share leads</label>
          <select id="s3-mode" className="select" value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="round_robin">Round robin — in turn, by share</option><option value="smart">Smart — fewest open leads first</option>
          </select></div>
      )}
      <div className="s3-wrap" style={{ marginTop: 12 }}>
        <table className="s3-tbl">
          <thead><tr><th>Person</th><th>Gets new leads automatically</th><th>Share</th><th>Daily cap</th><th>Sales manager</th></tr></thead>
          <tbody>{people.map((p) => (
            <tr key={p.id}>
              <td>{p.name}</td>
              <td><label className="check small"><input type="checkbox" checked={!!pool[p.id]?.in} onChange={(e) => setP(p.id, { in: e.target.checked })} /> {pool[p.id]?.in ? "Yes" : "No"}</label></td>
              <td><input className="input" type="number" min={1} max={10} style={{ width: 70 }} value={pool[p.id]?.share ?? "1"} disabled={!pool[p.id]?.in} onChange={(e) => setP(p.id, { share: e.target.value })} aria-label={`Share for ${p.name}`} /></td>
              <td><input className="input" type="number" min={1} max={1000} placeholder="No cap" style={{ width: 90 }} value={pool[p.id]?.cap ?? ""} disabled={!pool[p.id]?.in} onChange={(e) => setP(p.id, { cap: e.target.value })} aria-label={`Daily cap for ${p.name}`} /></td>
              <td>{p.canMgr && owner ? <label className="check small"><input type="checkbox" checked={p.isManager} onChange={(e) => run({ op: "rep_manager", userId: p.id, on: e.target.checked })} /> {p.isManager ? "Manager" : "Executive"}</label> : <span className="s3-muted">{p.isManager ? "Manager" : "Executive"}</span>}</td>
            </tr>
          ))}</tbody>
        </table>
      </div>
      <p className="s3-muted">Share 2 = gets twice as many leads as share 1. Daily cap = most new leads a person gets in a day (blank = no cap); when everyone is full, the lead waits as Unassigned.</p>
      <h3 style={{ margin: "14px 0 6px" }}>Special routes (optional)</h3>
      <p className="s3-muted" style={{ marginTop: 0 }}>A lead that matches a route goes to its people first (e.g. B2B cargo → your cargo salesman). Others use the table above.</p>
      {routes.map((r, i) => (
        <div key={i} className="row wrap" style={{ gap: 6, alignItems: "center", marginBottom: 6 }}>
          <span>If</span>
          <select className="select" value={r.field} onChange={(e) => setRoutes((x) => x.map((y, j) => (j === i ? { ...y, field: e.target.value, value: "" } : y)))} aria-label="Route field">{fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</select>
          <span>is</span>
          <select className="select" value={r.value} onChange={(e) => setRoutes((x) => x.map((y, j) => (j === i ? { ...y, value: e.target.value } : y)))} aria-label="Route value"><option value="">— pick —</option>{(routeOptions[r.field] ?? []).map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select>
          <span>→ give to</span>
          {people.map((p) => <label key={p.id} className="check small"><input type="checkbox" checked={r.to.includes(p.id)} onChange={(e) => setRoutes((x) => x.map((y, j) => (j === i ? { ...y, to: e.target.checked ? [...y.to, p.id] : y.to.filter((u) => u !== p.id) } : y)))} /> {p.name}</label>)}
          <button className="s3-btn sm" onClick={() => setRoutes((x) => x.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      <button className="s3-btn sm" onClick={() => setRoutes((x) => [...x, { field: "business", value: "", to: [] }])}>+ Add route</button>
      <div className="row wrap" style={{ gap: 8, alignItems: "end", marginTop: 14 }}>
        <div className="field"><label htmlFor="s3-sla">First response within (minutes)</label><input id="s3-sla" className="input" type="number" min={5} max={1440} value={sla} onChange={(e) => setSla(e.target.value)} /></div>
        <label className="check small" style={{ flexBasis: "100%" }}><input type="checkbox" checked={re} onChange={(e) => setRe(e.target.checked)} disabled={!on} /> When the first response time is missed, give the lead to the next person {!on ? "(needs automatic assignment ON)" : ""}</label>
        <label className="check small" style={{ flexBasis: "100%" }}><input type="checkbox" checked={tv} onChange={(e) => setTv(e.target.checked)} /> Executives can see the whole team&apos;s leads (view only — they still work only their own)</label>
        <button className="s3-btn pri" disabled={busy} onClick={save}>Save assignment rules</button>
      </div>
      <Msg m={m} />
    </>
  );
}

/** Contact plan editor (manager): 5 messages + 5 calls, each due N hours after the lead is assigned. */
export function CadenceForm({ initial }: { initial: { messages: Array<{ text: string; afterHours: number }>; calls: Array<{ afterHours: number }> } }) {
  const [msgs, setMsgs] = useState(initial.messages.map((x) => ({ text: x.text, afterHours: String(x.afterHours) })));
  const [calls, setCalls] = useState(initial.calls.map((x) => String(x.afterHours)));
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const when = (h: string) => { const n = Number(h) || 0; return n === 0 ? "right after assignment" : n % 24 === 0 ? `day ${n / 24 + 1} (${n} h)` : `${n} h after assignment`; };
  return (
    <div>
      {msgs.map((x, i) => (
        <div key={i} className="s3-cad-row">
          <div className="row wrap" style={{ gap: 8, alignItems: "center" }}>
            <b>💬 Message {i + 1}</b>
            <label className="small">due after <input className="input" type="number" min={0} max={720} style={{ width: 80 }} value={x.afterHours} onChange={(e) => setMsgs((v) => v.map((y, j) => (j === i ? { ...y, afterHours: e.target.value } : y)))} aria-label={`Message ${i + 1} hours`} /> hours</label>
            <span className="s3-muted">({when(x.afterHours)})</span>
            <span style={{ flex: 1 }} />
            <b>📞 Call {i + 1}</b>
            <label className="small">due after <input className="input" type="number" min={0} max={720} style={{ width: 80 }} value={calls[i]} onChange={(e) => setCalls((v) => v.map((y, j) => (j === i ? e.target.value : y)))} aria-label={`Call ${i + 1} hours`} /> hours</label>
          </div>
          <textarea className="input" rows={5} maxLength={1000} value={x.text} onChange={(e) => setMsgs((v) => v.map((y, j) => (j === i ? { ...y, text: e.target.value } : y)))} aria-label={`Message ${i + 1} text`} style={{ marginTop: 6 }} />
        </div>
      ))}
      <p className="s3-muted">{"{name}"} = the lead&apos;s first name · {"{me}"} = the salesman&apos;s first name. Keep messages in formal English with a few emojis.</p>
      <button className="s3-btn pri" disabled={busy} onClick={async () => {
        setBusy(true);
        const r = await s3post({ op: "cadence", messages: msgs.map((x) => ({ text: x.text, afterHours: Number(x.afterHours) || 0 })), calls: calls.map((h) => ({ afterHours: Number(h) || 0 })) });
        setBusy(false); setM({ ok: r.ok, text: r.message }); if (r.ok) router.refresh();
      }}>Save contact plan</button>
      <Msg m={m} />
    </div>
  );
}

/** Meta ads: Sync now / Retry failed (manager). */
export function MetaActions({ on, failed }: { on: boolean; failed: number }) {
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  const run = async (op: string) => { setBusy(true); const r = await s3post({ op }); setBusy(false); setM({ ok: r.ok, text: r.message }); if (r.ok) router.refresh(); };
  return (
    <div>
      <div className="row wrap" style={{ gap: 8 }}>
        <button className="s3-btn pri" disabled={busy || !on} onClick={() => run("meta_sync")}>Sync now</button>
        <button className="s3-btn" disabled={busy || !failed} onClick={() => run("meta_retry")}>Retry failed ({failed})</button>
      </div>
      <Msg m={m} />
    </div>
  );
}

/** Meta form question → CRM field (design p.17). */
export function MappingForm({ rows, fields }: { rows: Array<{ key: string; count: number; saved: string | null; guess: string }>; fields: Opt[] }) {
  const [v, setV] = useState<Record<string, string>>(Object.fromEntries(rows.map((r) => [r.key, r.saved ?? r.guess])));
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  if (!rows.length) return <p className="s3-muted">No Meta leads received yet. The questions of your forms show up here after the first lead arrives.</p>;
  return (
    <>
      <div className="s3-wrap">
        <table className="s3-tbl">
          <thead><tr><th>Meta form question (key)</th><th>Seen in</th><th>CRM field</th></tr></thead>
          <tbody>{rows.map((r) => (
            <tr key={r.key}><td><code>{r.key}</code></td><td>{r.count} lead(s)</td>
              <td><select className="select" aria-label={`CRM field for ${r.key}`} value={v[r.key]} onChange={(e) => setV({ ...v, [r.key]: e.target.value })}>{fields.map((f) => <option key={f.key} value={f.key}>{f.label}{f.key === r.guess ? " (default)" : ""}</option>)}</select></td></tr>
          ))}</tbody>
        </table>
      </div>
      <button className="s3-btn pri" style={{ marginTop: 10 }} onClick={async () => { const r = await s3post({ op: "meta_mapping", mapping: v }); setM({ ok: r.ok, text: r.message }); if (r.ok) router.refresh(); }}>Save field mapping</button>
      <Msg m={m} />
    </>
  );
}

type AutoRuleUi = { id: string; kind: "followup" | "stage"; name: string; template: string; delayHours: number; stage?: string; active: boolean };
/** Sales360 → Automation: first message, follow-up sequence and stage messages (design p.15). */
export function AutomationForm({ initial, intro, templates, stages, connected }: {
  initial: { enabled: boolean; rules: AutoRuleUi[] }; intro: { enabled: boolean; template: string; b2bTemplate: string }; templates: string[]; stages: Opt[]; connected: boolean;
}) {
  const [on, setOn] = useState(initial.enabled);
  const [rules, setRules] = useState<AutoRuleUi[]>(initial.rules);
  const [first, setFirst] = useState(intro);
  const [m, setM] = useState<{ ok: boolean; text: string } | null>(null);
  const router = useRouter();
  const set = (i: number, p: Partial<AutoRuleUi>) => setRules(rules.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const move = (i: number, d: number) => { const n = [...rules]; const [x] = n.splice(i, 1); n.splice(i + d, 0, x); setRules(n); };
  const add = (kind: "followup" | "stage") => setRules([...rules, { id: `${kind === "stage" ? "st" : "fu"}${Date.now().toString(36)}`.slice(0, 30), kind, name: kind === "stage" ? "Stage message" : "Follow-up", template: "", delayHours: kind === "stage" ? 0 : 24, stage: kind === "stage" ? "qualified" : undefined, active: false }]);
  const tplSelect = (v: string, onChange: (v: string) => void, label: string) => templates.length
    ? <select className="select" aria-label={label} value={v} onChange={(e) => onChange(e.target.value)}><option value="">— approved template —</option>{templates.map((t) => <option key={t} value={t}>{t}</option>)}{v && !templates.includes(v) && <option value={v}>{v} (not approved)</option>}</select>
    : <input className="input" aria-label={label} value={v} placeholder="template name" onChange={(e) => onChange(e.target.value)} />;
  let fuStep = 0;
  return (
    <>
      <label className="check" style={{ fontWeight: 700, marginBottom: 10 }}><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} disabled={!connected && !on} /> Automation ON (sends 10 AM–8 PM only)</label>
      <h3 style={{ margin: "6px 0" }}>1 · First message (new ad lead)</h3>
      <div className="s3-rule" style={{ gridTemplateColumns: "28px 1fr 1fr" }}>
        <input type="checkbox" aria-label="First message active" checked={first.enabled} onChange={(e) => setFirst({ ...first, enabled: e.target.checked })} />
        <div><div className="s3-muted">Template</div>{tplSelect(first.template, (v) => setFirst({ ...first, template: v }), "First message template")}</div>
        <div><div className="s3-muted">B2B / cargo template (optional)</div>{tplSelect(first.b2bTemplate, (v) => setFirst({ ...first, b2bTemplate: v }), "B2B first message template")}</div>
      </div>
      <p className="s3-muted" style={{ margin: "0 0 12px" }}>Sent within a minute of a new lead, only if nobody has messaged them yet. Same switch as the old CRM&apos;s automatic intro.</p>
      <h3 style={{ margin: "6px 0" }}>2 · Follow-ups and stage messages</h3>
      {rules.map((r, i) => {
        const label = r.kind === "followup" ? `Follow-up ${++fuStep}` : "Stage message";
        return (
          <div className="s3-rule" key={r.id}>
            <input type="checkbox" aria-label={`${r.name} active`} checked={r.active} onChange={(e) => set(i, { active: e.target.checked })} />
            <div><div className="s3-muted">{label}</div><input className="input" aria-label="Rule name" value={r.name} maxLength={60} onChange={(e) => set(i, { name: e.target.value })} /></div>
            <div><div className="s3-muted">{r.kind === "stage" ? "When stage becomes" : "Wait after previous message"}</div>
              {r.kind === "stage"
                ? <select className="select" aria-label="Stage" value={r.stage} onChange={(e) => set(i, { stage: e.target.value })}>{stages.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}</select>
                : <span className="row" style={{ gap: 4 }}><input className="input" type="number" min={1} max={720} aria-label="Hours to wait" value={r.delayHours} onChange={(e) => set(i, { delayHours: Number(e.target.value) })} style={{ width: 80 }} /> hours</span>}
            </div>
            <div><div className="s3-muted">Template</div>{tplSelect(r.template, (v) => set(i, { template: v }), `${r.name} template`)}</div>
            {r.kind === "stage"
              ? <div><div className="s3-muted">Delay (hours)</div><input className="input" type="number" min={0} max={720} aria-label="Delay hours" value={r.delayHours} onChange={(e) => set(i, { delayHours: Number(e.target.value) })} /></div>
              : <div className="s3-muted">stops on reply</div>}
            <div className="row" style={{ gap: 2 }}>
              <button className="s3-btn" type="button" aria-label="Move up" disabled={!i} onClick={() => move(i, -1)}>↑</button>
              <button className="s3-btn" type="button" aria-label="Remove rule" onClick={() => setRules(rules.filter((_, j) => j !== i))}>✕</button>
            </div>
          </div>
        );
      })}
      <div className="row wrap" style={{ gap: 6, margin: "6px 0 12px" }}>
        <button className="s3-btn" type="button" disabled={rules.length >= 10} onClick={() => add("followup")}>+ Follow-up</button>
        <button className="s3-btn" type="button" disabled={rules.length >= 10} onClick={() => add("stage")}>+ Stage message</button>
      </div>
      <button className="s3-btn pri" onClick={async () => { const r = await s3post({ op: "automation", enabled: on, rules, intro: first }); setM({ ok: r.ok, text: r.message }); if (r.ok) router.refresh(); }}>Save workflow</button>
      <Msg m={m} />
    </>
  );
}
