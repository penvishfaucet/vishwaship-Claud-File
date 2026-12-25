"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { callResultsFor, nth } from "@/lib/simple-crm";
import { LiveSheetCard } from "./LiveSheetCard";

/** Sales360 → Simple CRM screen. Every rule (who may move / assign what) is checked again on the server. */
type Box = { key: string; label: string; hint: string; tone: string; account: boolean; n: number };
type Row = { id: string; ref: string; name: string; company: string; mobile: string; city: string; account: boolean; tel: string; wa: string; source: string; came: string; owner: string; ownerId: string; next: string; calls: number; lastCall: string; msgs: number; lastMsg: string; note: string };
type Person = { id: string; name: string; open: number };

const AFTER_CALL = [
  { key: "need_call", label: "📞 Need another call" },
  { key: "potential", label: "⭐ Potential" },
  { key: "not_interested", label: "👎 Not interested" },
  { key: "junk", label: "🗑 Junk lead" },
];
const STEPS = [
  ["ready", "first_call"], ["need_call", "potential", "not_interested", "junk"], ["kyc_pending", "kyc_done", "converted"],
];
const STEP_TITLE = ["1 · New leads", "2 · After the first WhatsApp / call", "3 · Customer account"];

async function post(body: Record<string, unknown>, url = "/api/admin/sales360/simple/") {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => null); // keepalive: still saved when the phone opens WhatsApp
  if (!r) return { ok: false, message: "No internet: not saved, try again" };
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, message: r.ok ? j.message ?? "Saved" : j.error?.message ?? "Something went wrong" };
}

export function SimpleCrm(p: { boxes: Box[]; box: string; rows: Row[]; total: number; page: number; pages: number; q: string; owner: string; manager: boolean; people: Person[]; live: { on: boolean; last: string } | null }) {
  const router = useRouter();
  const [sel, setSel] = useState<string[]>([]);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const cur = p.boxes.find((b) => b.key === p.box)!;
  const href = (o: Record<string, string | number>) => {
    const s = new URLSearchParams();
    const v = { box: p.box, q: p.q, owner: p.owner, ...o };
    for (const [k, x] of Object.entries(v)) if (x !== "" && x != null && !(k === "page" && String(x) === "1")) s.set(k, String(x));
    return `/admin/sales360/simple/?${s}`;
  };
  const done = (ok: boolean, text: string) => { setMsg({ ok, text }); setBusy(""); if (ok) { setSel([]); router.refresh(); } };

  async function assign(ids: string[], person: string) {
    if (!person) return setMsg({ ok: false, text: "Pick a salesman first" });
    setBusy("assign");
    const r = ids.length === 1 ? await post({ op: "assign", id: ids[0], to: person }, "/api/admin/sales360") : await post({ op: "bulk_assign", ids, to: person }, "/api/admin/sales360");
    done(r.ok, r.ok ? `${ids.length} lead${ids.length > 1 ? "s" : ""} given to ${p.people.find((x) => x.id === person)?.name ?? "the salesman"}` : r.message);
  }
  async function move(ids: string[], box: string) {
    setBusy(box);
    let ok = 0; let err = "";
    for (const id of ids) { const r = await post({ op: "move", id, box }); if (r.ok) ok++; else err = r.message; }
    const label = p.boxes.find((b) => b.key === box)?.label ?? box;
    done(!err, err ? `${ok ? `${ok} moved. ` : ""}${err}` : `${ok} lead${ok > 1 ? "s" : ""} moved to ${label}`);
  }

  async function call(id: string, result: string, note: string, at: string) {
    setBusy("call");
    const r = await post({ op: "call", id, result, note, at });
    done(r.ok, r.message);
    return r.ok;
  }
  async function message(id: string) { const r = await post({ op: "message", id }); setMsg({ ok: r.ok, text: r.message }); if (r.ok) router.refresh(); }

  const canMove = !cur.account;
  const all = p.rows.length > 0 && sel.length === p.rows.length;
  return (
    <div className="sc">
      <div className="sc-head">
        <div>
          <h2>Simple CRM</h2>
          <p>Every lead is in one box. Tap a box to see its leads.</p>
        </div>
        {p.manager && <ExcelBar onDone={(t, ok) => { setMsg({ ok, text: t }); if (ok) router.refresh(); }} />}
      </div>

      {p.live && <LiveSheetCard on={p.live.on} last={p.live.last} />}

      {STEPS.map((keys, i) => (
        <section key={i} className="sc-step">
          <h3>{STEP_TITLE[i]}</h3>
          <div className="sc-boxes">
            {keys.map((k) => { const b = p.boxes.find((x) => x.key === k)!; return (
              <Link key={k} href={`/admin/sales360/simple/?box=${k}`} className={`sc-box ${b.tone} ${p.box === k ? "on" : ""}`} prefetch={false}>
                <b>{b.n.toLocaleString("en-IN")}</b><span>{b.label}</span><small>{b.hint}</small>
              </Link>
            ); })}
          </div>
        </section>
      ))}

      <section className="s3-card sc-list">
        <div className="sc-list-h">
          <h2>{cur.label} <span className="s3-pill navy">{p.total.toLocaleString("en-IN")}</span></h2>
          <form className="sc-search" action="/admin/sales360/simple/">
            <input type="hidden" name="box" value={p.box} />
            <input className="input" name="q" defaultValue={p.q} placeholder="Search name, mobile, city" aria-label="Search in this box" />
            {p.manager && (
              <select className="input" name="owner" defaultValue={p.owner} aria-label="Salesman">
                <option value="">All salesmen</option><option value="none">No salesman</option>
                {p.people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
              </select>
            )}
            <button className="s3-btn sm">Search</button>
          </form>
        </div>
        {cur.account && <p className="sc-note">This box follows the customer&apos;s real account (KYC, recharge, booking). It changes by itself.</p>}
        {msg && <p className={`s3-msg ${msg.ok ? "ok" : "err"}`} role="status">{msg.text}</p>}

        {p.rows.length > 0 && (p.manager || canMove) && (
          <div className="sc-bulk">
            <label className="sc-all"><input type="checkbox" checked={all} onChange={() => setSel(all ? [] : p.rows.map((r) => r.id))} /> Select all on this page</label>
            {sel.length > 0 && <>
              <b>{sel.length} selected:</b>
              {p.manager && <>
                <select className="input" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Give to salesman">
                  <option value="">Give to salesman…</option>
                  {p.people.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.open} open)</option>)}
                </select>
                <button className="s3-btn sm pri" disabled={!!busy} onClick={() => assign(sel, to)}>Assign</button>
              </>}
              {canMove && p.box !== "ready" && AFTER_CALL.map((m) => <button key={m.key} className="s3-btn sm" disabled={!!busy || m.key === p.box} onClick={() => move(sel, m.key)}>{m.label}</button>)}
              {canMove && p.manager && p.box !== "ready" && <button className="s3-btn sm" disabled={!!busy} onClick={() => move(sel, "ready")}>↩ Ready to Assign</button>}
            </>}
          </div>
        )}

        {p.rows.length === 0 ? <p className="sc-empty">No leads in this box.</p> : (
          <div className="sc-rows">
            {p.rows.map((r) => (
              <LeadRow key={r.id} r={r} box={p.box} manager={p.manager} canMove={canMove} people={p.people} busy={!!busy}
                checked={sel.includes(r.id)} onCheck={() => setSel((s) => (s.includes(r.id) ? s.filter((x) => x !== r.id) : [...s, r.id]))}
                onAssign={(person) => assign([r.id], person)} onMove={(b) => move([r.id], b)} onCall={(result, note, at) => call(r.id, result, note, at)} onMessage={() => message(r.id)} />
            ))}
          </div>
        )}
        {p.pages > 1 && (
          <nav className="sc-pages" aria-label="Pages">
            {p.page > 1 && <Link className="s3-btn sm" href={href({ page: p.page - 1 })}>← Previous</Link>}
            <span>Page {p.page} of {p.pages}</span>
            {p.page < p.pages && <Link className="s3-btn sm" href={href({ page: p.page + 1 })}>Next →</Link>}
          </nav>
        )}
      </section>
    </div>
  );
}

function LeadRow({ r, box, manager, canMove, people, busy, checked, onCheck, onAssign, onMove, onCall, onMessage }: {
  r: Row; box: string; manager: boolean; canMove: boolean; people: Person[]; busy: boolean; checked: boolean;
  onCheck: () => void; onAssign: (to: string) => void; onMove: (box: string) => void;
  onCall: (result: string, note: string, at: string) => Promise<boolean>; onMessage: () => void;
}) {
  const [to, setTo] = useState(r.ownerId);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [at, setAt] = useState("");
  return (
    <article className={`sc-row ${checked ? "sel" : ""}`}>
      <div className="sc-row-top">
        {(manager || canMove) && <input type="checkbox" checked={checked} onChange={onCheck} aria-label={`Select ${r.name}`} />}
        <div className="sc-who">
          <Link href={`/admin/sales360/lead/${r.id}/`} prefetch={false}><b>{r.name}</b></Link>
          {r.company && r.company !== r.name && <span> · {r.company}</span>}
          <small>{r.ref} · {[r.city, r.source, `came ${r.came}`].filter(Boolean).join(" · ")}</small>
        </div>
        <div className="sc-contact">
          {r.tel && <a className="s3-btn sm" href={r.tel} onClick={() => setOpen(true)}>📞 {r.mobile}</a>}
          {r.wa && <a className="s3-btn sm wa" href={r.wa} target="_blank" rel="noreferrer" onClick={onMessage}>WhatsApp</a>}
        </div>
      </div>
      <div className="sc-row-info">
        <span>{r.owner ? <>Salesman: <b>{r.owner}</b></> : <span className="s3-pill orange">No salesman</span>}</span>
        <span className={r.calls ? "sc-did" : ""}>{r.calls ? <>📞 <b>{nth(r.calls)} call done</b>{r.lastCall && ` (${r.lastCall})`}</> : "📞 No call yet"}</span>
        <span className={r.msgs ? "sc-did" : ""}>{r.msgs ? <>💬 <b>{nth(r.msgs)} message sent</b>{r.lastMsg && ` (${r.lastMsg})`}</> : "💬 No message yet"}</span>
        {r.next && <span>Next call: <b>{r.next}</b></span>}
        {r.note && <span className="sc-last">“{r.note.slice(0, 120)}”</span>}
      </div>
      {open && (
        <div className="sc-call">
          <b>{nth(r.calls + 1)} call: what happened?</b>
          <div className="sc-call-in">
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="Note (optional)" aria-label="Note about the call" />
            <label>Next call (optional) <input className="input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></label>
          </div>
          <div className="sc-call-res">
            {callResultsFor(r.account).map((x) => (
              <button key={x.key} className="s3-btn" disabled={busy} onClick={async () => { if (await onCall(x.key, note, x.time ? at : "")) { setOpen(false); setNote(""); setAt(""); } }}>{x.label}</button>
            ))}
          </div>
          <small>One tap saves the call and moves the lead to its box.</small>
        </div>
      )}
      <div className="sc-row-act">
        <button className={`s3-btn sm ${open ? "" : "pri"}`} disabled={busy} onClick={() => setOpen(!open)}>{open ? "Close" : `✍ Save ${nth(r.calls + 1)} call`}</button>
        {manager && (
          <span className="sc-assign">
            <select className="input" value={to} onChange={(e) => setTo(e.target.value)} aria-label={`Salesman for ${r.name}`}>
              <option value="">{r.owner ? "Change salesman…" : "Give to salesman…"}</option>
              {people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
            </select>
            <button className="s3-btn sm pri" disabled={busy || !to || to === r.ownerId} onClick={() => onAssign(to)}>Assign</button>
          </span>
        )}
        {canMove && box !== "ready" && (
          <select className="input sc-move" value="" disabled={busy} onChange={(e) => e.target.value && onMove(e.target.value)} aria-label={`Move ${r.name} without a call`}>
            <option value="">Move without a call…</option>
            {AFTER_CALL.filter((m) => m.key !== box).map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
            {manager && <option value="ready">↩ Ready to Assign</option>}
          </select>
        )}
      </div>
    </article>
  );
}

function ExcelBar({ onDone }: { onDone: (text: string, ok: boolean) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [errs, setErrs] = useState<Array<{ row: number; lead: string; message: string }>>([]);
  async function upload(f: File) {
    setBusy(true); setErrs([]);
    const fd = new FormData();
    fd.set("file", f);
    const r = await fetch("/api/admin/sales360/simple/", { method: "POST", body: fd });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (file.current) file.current.value = "";
    if (!r.ok) return onDone(j.error?.message ?? "Upload failed", false);
    setErrs(j.errors ?? []);
    onDone(`Excel applied: ${j.moved} moved, ${j.assigned} assigned${j.notes ? `, ${j.notes} notes` : ""}${j.errors?.length ? ` · ${j.errors.length} rows not applied (see below)` : ""}`, true);
  }
  return (
    <div className="sc-excel">
      <a className="s3-btn" href="/api/admin/sales360/simple/">⬇ Download Excel</a>
      <label className={`s3-btn pri ${busy ? "disabled" : ""}`}>
        {busy ? "Uploading…" : "⬆ Upload Excel"}
        <input ref={file} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden onChange={(e) => e.target.files?.[0] && upload(e.target.files[0])} />
      </label>
      {errs.length > 0 && (
        <details className="sc-errs" open>
          <summary>{errs.length} rows not applied</summary>
          <ul>{errs.slice(0, 50).map((e, i) => <li key={i}>Row {e.row} ({e.lead}): {e.message}</li>)}</ul>
        </details>
      )}
    </div>
  );
}
