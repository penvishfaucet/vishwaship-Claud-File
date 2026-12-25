"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { callResultsFor, nth } from "@/lib/simple-crm";
import { LiveSheetCard } from "./LiveSheetCard";
import { AssignInline, I, Sheet, type SheetKind, Sheets, type WCard, type WorkProps, avColor, initials, useDraft } from "./S360Work";

/**
 * Sales360 = Simple CRM (owner 2026-12-18, the only CRM screen since 2026-12-26): ten boxes, the leads of the open box
 * as cards, and Start Working = the leads of the box one after the other. Every rule is checked again on the server.
 */
type Box = { key: string; label: string; hint: string; tone: string; account: boolean; n: number };
export type SimpleCard = WCard & {
  source: string; came: string; city: string;
  callN: number; lastCall: string; missed: boolean; msgN: number; lastMsg: string;
  talks: Array<{ kind: string; text: string; at: string; by: string }>;
};
type Person = { id: string; name: string; open: number };
type Shared = Pick<WorkProps, "stages" | "closeReasons" | "outcomes" | "presets" | "messages" | "priorities" | "planMessages" | "me">;

const AFTER_CALL = [
  { key: "need_call", label: "📞 Need another call" },
  { key: "not_connected", label: "📵 Called – not connected" },
  { key: "potential", label: "⭐ Potential" },
  { key: "not_interested", label: "👎 Not interested" },
  { key: "junk", label: "🗑 Junk lead" },
];
const STEPS = [
  ["ready", "first_call"], ["need_call", "not_connected", "potential", "not_interested", "junk"], ["kyc_pending", "kyc_done", "converted"],
];
const STEP_TITLE = ["1 · New leads", "2 · After the first WhatsApp / call", "3 · Customer account"];
const TALK_ICON: Record<string, string> = { call: "📞", note: "📝", whatsapp: "💬", wa_out: "💬", wa_in: "📩" };

async function post(body: Record<string, unknown>, url = "/api/admin/sales360/simple/") {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), keepalive: true }).catch(() => null); // keepalive: still saved when the phone opens another app
  if (!r) return { ok: false, message: "No internet: not saved, try again" };
  const j = await r.json().catch(() => ({}));
  return { ok: r.ok, message: r.ok ? j.message ?? "Saved" : j.error?.message ?? "Something went wrong" };
}

export function SimpleCrm(p: {
  boxes: Box[]; box: string; cards: SimpleCard[]; total: number; page: number; pages: number; q: string; owner: string; work: boolean; manager: boolean; people: Person[];
  live: { on: boolean; last: string } | null; shared: Shared;
}) {
  const router = useRouter();
  const [sel, setSel] = useState<string[]>([]);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [sheet, setSheet] = useState<{ id: string; kind: SheetKind } | null>(null);
  const cur = p.boxes.find((b) => b.key === p.box)!;
  const canMove = !cur.account;
  const href = (o: Record<string, string | number>) => {
    const s = new URLSearchParams();
    for (const [k, x] of Object.entries({ box: p.box, q: p.q, owner: p.owner, ...o })) if (x !== "" && !(k === "page" && Number(x) <= 1)) s.set(k, String(x));
    return `/admin/sales360/simple/?${s}`;
  };

  // Start Working: the leads as they were at the start, so a lead that changed its box does not shift the others
  const [queue] = useState(p.cards);
  const [at, setAt] = useState(0);
  const placeKey = `sc-work:${p.box}`;
  useEffect(() => {
    if (!p.work) return;
    // the phone may reload the page after a call: continue at the same lead
    try { const i = queue.findIndex((c) => c.id === sessionStorage.getItem(placeKey)); if (i > 0) setAt(i); } catch { /* private mode */ }
  }, [p.work, placeKey, queue]);
  const go = (i: number) => { setAt(i); try { if (queue[i]) sessionStorage.setItem(placeKey, queue[i].id); else sessionStorage.removeItem(placeKey); } catch { /* private mode */ } window.scrollTo({ top: 0 }); };
  const fresh = (c: SimpleCard) => p.cards.find((x) => x.id === c.id) ?? c;

  useEffect(() => { if (!msg?.ok) return; const t = setTimeout(() => setMsg(null), 5000); return () => clearTimeout(t); }, [msg]);
  /** next = this lead is finished: Start Working goes on. */
  const done = (ok: boolean, text: string, next = false) => {
    setMsg({ ok, text }); setBusy(false);
    if (!ok) return;
    setSel([]); setSheet(null);
    if (p.work && next) go(at + 1);
    router.refresh();
  };

  async function assign(ids: string[], person: string) {
    if (!person) return setMsg({ ok: false, text: "Pick a salesman first" });
    setBusy(true);
    const r = await post({ op: "bulk_assign", ids, to: person }, "/api/admin/sales360");
    done(r.ok, r.ok ? `${ids.length} lead${ids.length > 1 ? "s" : ""} given to ${p.people.find((x) => x.id === person)?.name ?? "the salesman"}` : r.message);
  }
  async function move(ids: string[], box: string) {
    setBusy(true);
    let ok = 0; let err = "";
    for (const id of ids) { const r = await post({ op: "move", id, box }); if (r.ok) ok++; else err = r.message; }
    const label = p.boxes.find((b) => b.key === box)?.label ?? box;
    done(!err, err ? `${ok ? `${ok} moved. ` : ""}${err}` : `${ok} lead${ok > 1 ? "s" : ""} moved to ${label}`, true);
  }
  async function call(id: string, result: string, note: string, when: string) {
    setBusy(true);
    const r = await post({ op: "call", id, result, note, at: when });
    done(r.ok, r.message, true);
    return r.ok;
  }

  const people = p.people.map((x) => ({ key: x.id, label: `${x.name} (${x.open} open)` }));
  const view = (c: SimpleCard, work = false) => (
    <LeadCard key={c.id} c={c} work={work} manager={p.manager} canMove={canMove} people={people} busy={busy}
      checked={sel.includes(c.id)} onCheck={!work && (p.manager || canMove) ? () => setSel((s) => (s.includes(c.id) ? s.filter((x) => x !== c.id) : [...s, c.id])) : undefined}
      onSheet={(kind) => setSheet({ id: c.id, kind })} onAssigned={(t) => done(true, t, p.box === "ready")} onCall={(result, note, when) => call(c.id, result, note, when)} />
  );
  const sheetCard = sheet && (p.cards.find((c) => c.id === sheet.id) ?? queue.find((c) => c.id === sheet.id));
  const extras = (
    <>
      {msg && <p className={`s3-msg s3w-toast sc-toast ${msg.ok ? "ok" : "err"}`} role={msg.ok ? "status" : "alert"}>{msg.text}{!msg.ok && <button type="button" onClick={() => setMsg(null)} aria-label="Close message">✕</button>}</p>}
      {sheet && sheetCard && (sheet.kind === "move" ? (
        <Sheet title={`Move · ${sheetCard.name}`} onClose={() => setSheet(null)}>
          <div className="s3w-list">
            {AFTER_CALL.filter((m) => m.key !== p.box).map((m) => <button key={m.key} className="s3w-li" disabled={busy} onClick={() => move([sheetCard.id], m.key)}><b>{m.label}</b></button>)}
            {p.manager && p.box !== "ready" && <button className="s3w-li" disabled={busy} onClick={() => move([sheetCard.id], "ready")}><b>↩ Ready to Assign</b><span>Takes the salesman off this lead</span></button>}
          </div>
        </Sheet>
      ) : <Sheets key={`${sheet.id}-${sheet.kind}`} c={sheetCard} kind={sheet.kind} p={{ ...p.shared, cards: [], showOwner: p.manager, total: 0, people }} close={() => setSheet(null)} done={(_moved, text) => done(true, text)} />)}
    </>
  );

  if (p.work) {
    const c = queue[at];
    return (
      <div className="sc">
        <div className="s3w-seqbar">
          <button className="s3-btn sm" onClick={() => go(at - 1)} disabled={at === 0}>‹ Previous</button>
          <b>{c ? `Lead ${at + 1} of ${queue.length}` : "Finished"}</b>
          <button className="s3-btn sm" onClick={() => go(at + 1)} disabled={!c}>Skip ›</button>
        </div>
        <p className="sc-workbox"><span className="s3-pill navy">{cur.label}</span></p>
        {c ? view(fresh(c), true) : (
          <div className="s3-card sc-finish"><h2>{queue.length ? "All done 🎉" : "No leads in this box"}</h2><p>{queue.length ? `You went through ${queue.length} lead${queue.length > 1 ? "s" : ""} of “${cur.label}”.` : "Choose another box."}</p></div>
        )}
        <Link className="s3-btn sc-stop" href={href({})} prefetch={false}>{c ? "Stop working · back to the boxes" : "Back to the boxes"}</Link>
        {extras}
      </div>
    );
  }

  const all = p.cards.length > 0 && sel.length === p.cards.length;
  return (
    <div className="sc">
      <form className="sc-search" action="/admin/sales360/simple/" role="search">
        <input className="input" name="q" defaultValue={p.q} placeholder="Search name, mobile, city, VS-1048" aria-label="Search all leads" />
        {p.manager && (
          <select className="input" name="owner" defaultValue={p.owner} aria-label="Salesman" onChange={(e) => e.currentTarget.form?.requestSubmit()}>
            <option value="">All salesmen</option><option value="none">No salesman</option>
            {p.people.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
          </select>
        )}
        <button className="s3-btn">Search</button>
        {(p.q || p.owner) && <Link className="s3-btn" href="/admin/sales360/simple/" prefetch={false}>✕ Clear</Link>}
      </form>

      {STEPS.map((keys, i) => (
        <section key={i} className="sc-step">
          <h3>{STEP_TITLE[i]}</h3>
          <div className="sc-boxes">
            {p.boxes.filter((b) => (keys as readonly string[]).includes(b.key)).map((b) => { const k = b.key; return (
              <Link key={k} href={`${href({ box: k })}#leads`} className={`sc-box ${b.tone} ${p.box === k ? "on" : ""}`} aria-current={p.box === k ? "true" : undefined} prefetch={false}>
                <b>{b.n.toLocaleString("en-IN")}</b><span>{b.label}</span><small>{b.hint}</small>
              </Link>
            ); })}
          </div>
        </section>
      ))}

      <section className="sc-list" id="leads">
        <h2>{cur.label} <span className="s3-pill navy">{p.total.toLocaleString("en-IN")}</span></h2>
        {cur.account && <p className="sc-note">This box follows the customer&apos;s real account (KYC, recharge, booking). It changes by itself.</p>}
        {p.cards.length > 0 && <Link className="s3-btn pri s3w-start sc-start" href={href({ page: p.page, work: 1 })} prefetch={false} onClick={() => { try { sessionStorage.removeItem(placeKey); } catch { /* private mode */ } }}>▶ Start Working ({p.pages > 1 ? `${p.cards.length} of ${p.total.toLocaleString("en-IN")}` : p.total} lead{p.total === 1 ? "" : "s"})</Link>}

        {p.cards.length > 0 && (p.manager || canMove) && (
          <div className="sc-bulk">
            <label className="sc-all"><input type="checkbox" checked={all} onChange={() => setSel(all ? [] : p.cards.map((r) => r.id))} /> Select all on this page</label>
            {sel.length > 0 && <>
              <b>{sel.length} selected:</b>
              {p.manager && <>
                <select className="input" value={to} onChange={(e) => setTo(e.target.value)} aria-label="Give to salesman">
                  <option value="">Give to salesman…</option>
                  {people.map((x) => <option key={x.key} value={x.key}>{x.label}</option>)}
                </select>
                <button className="s3-btn sm pri" disabled={busy} onClick={() => assign(sel, to)}>Assign</button>
              </>}
              {canMove && p.box !== "ready" && AFTER_CALL.map((m) => <button key={m.key} className="s3-btn sm" disabled={busy || m.key === p.box} onClick={() => move(sel, m.key)}>{m.label}</button>)}
              {canMove && p.manager && p.box !== "ready" && <button className="s3-btn sm" disabled={busy} onClick={() => move(sel, "ready")}>↩ Ready to Assign</button>}
            </>}
          </div>
        )}

        {p.cards.length === 0 ? <p className="sc-empty">No leads in this box.</p> : <div className="s3w-grid">{p.cards.map((c) => view(c))}</div>}
        {p.pages > 1 && (
          <nav className="sc-pages" aria-label="Pages">
            {p.page > 1 && <Link className="s3-btn sm" href={`${href({ page: p.page - 1 })}#leads`}>← Previous</Link>}
            <span>Page {p.page} of {p.pages}</span>
            {p.page < p.pages && <Link className="s3-btn sm" href={`${href({ page: p.page + 1 })}#leads`}>Next →</Link>}
          </nav>
        )}
      </section>

      {p.manager && (
        <details className="sc-tools">
          <summary>⚙ Excel, Google Sheet and settings</summary>
          <ExcelBar onDone={(t, ok) => done(ok, t)} />
          {p.live && <LiveSheetCard on={p.live.on} last={p.live.last} />}
          <div className="sc-links">
            <Link className="s3-btn" href="/admin/sales360/leads/?table=1#add">+ Add a lead</Link>
            <Link className="s3-btn" href="/admin/sales360/import/">Import leads</Link>
            <Link className="s3-btn" href="/admin/sales360/team/">Salesmen and auto-assign</Link>
            <Link className="s3-btn" href="/admin/sales360/meta/">Meta ads</Link>
            <Link className="s3-btn" href="/admin/sales360/automation/">Automatic messages</Link>
            <Link className="s3-btn" href="/admin/sales360/reports/">Reports</Link>
          </div>
        </details>
      )}
      {extras}
    </div>
  );
}

function LeadCard({ c, work, manager, canMove, people, busy, checked, onCheck, onSheet, onAssigned, onCall }: {
  c: SimpleCard; work: boolean; manager: boolean; canMove: boolean; people: WorkProps["people"]; busy: boolean; checked: boolean; onCheck?: () => void;
  onSheet: (k: SheetKind) => void; onAssigned: (text: string) => void; onCall: (result: string, note: string, at: string) => Promise<boolean>;
}) {
  const [open, setOpen] = useState(work);
  const [note, setNote, clearNote] = useDraft(c.id, "simple-call"); // kept if the phone reloads the page after the call
  const [at, setAt] = useState("");
  const older = c.talks.slice(2);
  const talk = (t: SimpleCard["talks"][number], i: number) => <li key={i}><span aria-hidden>{TALK_ICON[t.kind] ?? "•"}</span> <span>{t.text}<small>{[t.at, t.kind === "wa_in" ? "customer" : t.by].filter(Boolean).join(" · ")}</small></span></li>;
  return (
    <article className={`s3w-card st-${c.stage} ${checked ? "s3w-sel" : ""}`} aria-label={c.name}>
      <header>
        {onCheck && <input type="checkbox" className="s3w-check" checked={checked} onChange={onCheck} aria-label={`Select ${c.name}`} />}
        <span className="s3w-av" style={{ background: avColor(c.name) }} aria-hidden>{initials(c.name)}</span>
        <div style={{ minWidth: 0, flex: 1 }}>
          <Link className="s3w-name" href={`/admin/sales360/lead/${c.id}/`} prefetch={false}>{c.name}</Link>
          <div className="s3w-sub">{c.company && c.company !== c.name ? <span>{I.shop} {c.company}</span> : null}{c.mobile ? <span>{I.phone} {c.mobile}</span> : null}</div>
        </div>
        {c.priorityLabel && <span className={`s3-pill ${c.priorityTone}`}>{c.priorityLabel}</span>}
      </header>
      <div className="s3w-tags">
        {c.business && <span className="s3w-tag biz">{c.business}</span>}
        <span className="s3w-tag ship">{c.ship}</span>
        <span className="s3w-tag vol">📦 {c.volume} orders/mo</span>
      </div>
      <p className="sc-from">{[c.ref, c.city, c.source, `came ${c.came}`].filter(Boolean).join(" · ")}</p>
      <div className={`s3w-call ${c.callN ? (c.missed ? "cl-na" : "sc-ok") : "cl-none"}`}>{c.callN ? `📞 ${nth(c.callN)} call done${c.lastCall ? ` (${c.lastCall})` : ""}` : "📞 Not called yet"}</div>
      <div className={`s3w-call ${c.msgN ? "sc-ok" : "cl-none"}`}>{c.msgN ? `💬 ${nth(c.msgN)} message sent${c.lastMsg ? ` (${c.lastMsg})` : ""}` : "💬 No message yet"}</div>
      {c.talks.length > 0 && (
        <div className="sc-talks">
          <b>What was discussed</b>
          <ul>{c.talks.slice(0, 2).map(talk)}</ul>
          {older.length > 0 && <details><summary>Show {older.length} older</summary><ul>{older.map(talk)}</ul></details>}
        </div>
      )}
      <div className="s3w-meta">
        <span className={c.overdue ? "s3w-over" : c.next ? "s3w-next" : "s3-muted"}>{I.clock} {c.next ? `${c.overdue ? "Overdue · " : "Next call: "}${c.next}` : "No follow-up set"}</span>
        {manager && c.ownerId && <><span className="s3-muted">{c.owner}</span><button type="button" className="s3w-transfer" onClick={() => onSheet("transfer")} aria-label={`Transfer ${c.name} to another salesman`}>⇄ Transfer</button></>}
      </div>
      {c.account?.canOpen && <Link className="s3w-cust" href={`/admin/sales360/customer/${c.account.id}/`} prefetch={false}>👤 Open customer profile</Link>}
      {manager && !c.ownerId && !!people?.length && <AssignInline c={c} people={people} done={onAssigned} />}
      <div className="s3w-acts">
        {c.tel ? <a className="s3w-act call" href={c.tel} onClick={() => setOpen(true)}>{I.call}<span>Call</span></a> : <button className="s3w-act call" disabled>{I.call}<span>Call</span></button>}
        <button className="s3w-act wa" disabled={!c.wa} onClick={() => onSheet("wa")}>{I.wa}<span>WhatsApp</span></button>
        <button className="s3w-act fu" onClick={() => onSheet("follow")}>{I.clock}<span>Follow-up</span></button>
        <button className="s3w-act nt" onClick={() => onSheet("note")}>{I.note}<span>Notes</span></button>
        {canMove && <button className="s3w-act move" onClick={() => onSheet("move")}>{I.move}<span>Move</span></button>}
        <button className="s3w-act" onClick={() => onSheet("more")}>{I.more}<span>More</span></button>
      </div>
      {open ? (
        <div className="sc-call">
          <b>{nth(c.callN + 1)} call: what happened?</b>
          <div className="sc-call-in">
            <input className="input" value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} placeholder="What was discussed? (optional)" aria-label="Note about the call" />
            <label>Next call (optional) <input className="input" type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></label>
          </div>
          <div className="sc-call-res">
            {callResultsFor(!!c.account).map((x) => (
              <button key={x.key} className="s3-btn" disabled={busy} onClick={async () => { if (await onCall(x.key, note, x.time ? at : "")) { clearNote(); setAt(""); if (!work) setOpen(false); } }}>{x.label}</button>
            ))}
          </div>
          <small>One tap saves the call{canMove ? " and moves the lead to its box" : ""}{work ? ", then the next lead opens" : ""}.</small>
          {!work && <button type="button" className="s3-btn sm" onClick={() => setOpen(false)}>Close</button>}
        </div>
      ) : <button className="s3-btn pri" disabled={busy} onClick={() => setOpen(true)}>✍ Save {nth(c.callN + 1)} call</button>}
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
