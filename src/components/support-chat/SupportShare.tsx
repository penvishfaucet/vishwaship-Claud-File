"use client";
import { Check, Copy, FileSpreadsheet, Mail, MessageCircle, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SUPPORT_BOXES, type SupportBox, supportBox } from "@/lib/support-boxes";
import { openFor, type ShareData, shareMessage, type ShareRow, shareSubject } from "@/lib/support-share";
import { cid, listTime } from "./ui";

/**
 * Support Chat → "Send to partner" (owner 2026-12-31): the open AWBs of a box, sorted by courier partner. Copy one or all,
 * share the ready message to the partner's WhatsApp group, mail it with the Excel, or download the Excel.
 */
export type ShareBox = SupportBox | "all";
const API = "/api/admin/support-chat/share/";
/** WhatsApp opens with the text in the link; a longer one is cut by browsers, so it is copied and pasted instead. */
const LINK_MAX = 7000;

async function copyText(text: string) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* older phone browsers */ }
  const t = document.createElement("textarea");
  t.value = text; t.style.position = "fixed"; t.style.opacity = "0"; document.body.appendChild(t); t.select();
  try { return document.execCommand("copy"); } catch { return false; } finally { t.remove(); }
}

export function SupportShare({ box: first, onClose }: { box: ShareBox; onClose: () => void }) {
  const [box, setBox] = useState<ShareBox>(first);
  const [d, setD] = useState<ShareData | null>(null);
  const [failed, setFailed] = useState(false);
  const [partner, setPartner] = useState<string>("");
  const [courier, setCourier] = useState("");
  const [off, setOff] = useState<Set<string>>(new Set());
  const [view, setView] = useState<"wa" | "mail">("wa");
  const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const id = (r: ShareRow) => `${r.box}:${r.awb}`;

  const load = useCallback(async () => {
    setD(null); setFailed(false); setCourier("");
    try {
      const r = await fetch(`${API}?box=${box}`, { cache: "no-store" });
      if (!r.ok) throw new Error();
      const j = (await r.json()) as ShareData;
      setD(j); setPartner(j.partners[0]?.key ?? ""); setOff(new Set(j.rows.filter((x) => x.skip).map((x) => `${x.box}:${x.awb}`)));
    } catch { setFailed(true); }
  }, [box]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); }; document.addEventListener("keydown", k); return () => document.removeEventListener("keydown", k); }, [onClose]);
  useEffect(() => { document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = ""; }; }, []);
  useEffect(() => { if (!copied) return; const t = setTimeout(() => setCopied(null), 1800); return () => clearTimeout(t); }, [copied]);

  const p = d?.partners.find((x) => x.key === partner) ?? null;
  const ofPartner = useMemo(() => d?.rows.filter((r) => !partner || r.provider === partner) ?? [], [d, partner]);
  const couriers = [...new Set(ofPartner.map((r) => r.courier))];
  const rows = ofPartner.filter((r) => !courier || r.courier === courier);
  const on = rows.filter((r) => !off.has(id(r)));
  const awbs = [...new Set(on.map((r) => r.awb))];
  const key = `${box}|${partner}|${on.map(id).join()}`;

  const copy = async (text: string, what: string) => {
    if (await copyText(text)) { setCopied(what); setNote(null); } else setNote({ ok: false, text: "Could not copy. Hold the number and copy it by hand." });
  };
  const flip = (r: ShareRow) => setOff((o) => { const n = new Set(o); if (!n.delete(id(r))) n.add(id(r)); return n; });
  const all = on.length === rows.length && rows.length > 0;
  const excel = `${API}?format=xlsx&box=${box}${partner ? `&partner=${partner}` : ""}&awbs=${encodeURIComponent(awbs.join(","))}`;

  return (
    <div className="sb-back sh-back" onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sb-dlg sh" role="dialog" aria-modal="true" aria-label="Send AWBs to courier partners">
        <header className="sh-head">
          <h2>Send to partner</h2>
          <select aria-label="Kind of problem" value={box} onChange={(e) => { setNote(null); setBox(e.target.value as ShareBox); }}>
            <option value="all">All problems</option>{SUPPORT_BOXES.map((b) => <option key={b.key} value={b.key}>{b.label}</option>)}
          </select>
          <button type="button" className="sh-x" aria-label="Close" onClick={onClose}><X size={20} /></button>
        </header>
        <div className="sh-body">
          {!d && <p className="wa-empty" role="status">{failed ? <>Could not load the list. <button type="button" className="wai-btn" onClick={() => void load()}>Try again</button></> : "Loading…"}</p>}
          {d && !d.rows.length && <p className="wa-empty">No open ticket with an AWB here.</p>}
          {d && d.rows.length > 0 && <>
            <div className="sh-chips" role="group" aria-label="Courier partner">
              {d.partners.map((x) => <button key={x.key} type="button" aria-pressed={partner === x.key} onClick={() => { setPartner(x.key); setCourier(""); setNote(null); }}>{x.label} <b>{d.rows.filter((r) => r.provider === x.key).length}</b></button>)}
              {d.partners.length > 1 && <button type="button" aria-pressed={!partner} onClick={() => { setPartner(""); setCourier(""); setNote(null); }}>All partners <b>{d.rows.length}</b></button>}
            </div>
            {couriers.length > 1 && <div className="sh-chips small" role="group" aria-label="Courier">
              <button type="button" aria-pressed={!courier} onClick={() => setCourier("")}>All couriers</button>
              {couriers.map((c) => <button key={c} type="button" aria-pressed={courier === c} onClick={() => setCourier(c)}>{c} <b>{ofPartner.filter((r) => r.courier === c).length}</b></button>)}
            </div>}
            <div className="sh-bar">
              <label><input type="checkbox" checked={all} onChange={() => setOff((o) => { const n = new Set(o); for (const r of rows) if (all) n.add(id(r)); else n.delete(id(r)); return n; })} /> {on.length} of {rows.length} selected</label>
              <button type="button" className="wai-btn sh-main" disabled={!awbs.length} onClick={() => void copy(awbs.join("\n"), "all")}>{copied === "all" ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />} {copied === "all" ? "Copied" : `Copy ${awbs.length} AWB${awbs.length === 1 ? "" : "s"}`}</button>
              {awbs.length ? <a className="wai-btn" href={excel} download><FileSpreadsheet size={16} aria-hidden /> Excel</a> : <button type="button" className="wai-btn" disabled><FileSpreadsheet size={16} aria-hidden /> Excel</button>}
            </div>
            <ul className="sh-list">
              {rows.map((r) => (
                <li key={id(r)} className={off.has(id(r)) ? "off" : ""}>
                  <label><input type="checkbox" checked={!off.has(id(r))} onChange={() => flip(r)} aria-label={`Select AWB ${r.awb}`} />
                    <span><b>{r.awb}</b><small>{[partner ? null : r.partner, r.courier, box === "all" ? supportBox(r.box).label : null, r.business, openFor(r.daysOpen)].filter(Boolean).join(" · ")}</small>{r.skip && <small className="sh-skip">{r.skip}</small>}</span></label>
                  <button type="button" className="sh-copy" aria-label={`Copy AWB ${r.awb}`} onClick={() => void copy(r.awb, id(r))}>{copied === id(r) ? <Check size={17} color="#16803c" /> : <Copy size={17} />}</button>
                </li>
              ))}
            </ul>
            {d.without > 0 && <p className="sh-hint">{d.without} open ticket{d.without === 1 ? " has" : "s have"} no AWB and {d.without === 1 ? "is" : "are"} not in this list.</p>}
            {note && <p className={note.ok ? "sh-ok" : "wa-err"} role="status">{note.text}</p>}
            {!p ? <p className="sh-hint">Choose one partner above to get the ready message.</p>
              : !on.length ? <p className="sh-hint">Select at least one AWB to get the ready message.</p>
              : <>
                {d.canMail && <div className="sh-chips" role="group" aria-label="How to send">
                  <button type="button" aria-pressed={view === "wa"} onClick={() => setView("wa")}><MessageCircle size={15} aria-hidden /> WhatsApp</button>
                  <button type="button" aria-pressed={view === "mail"} onClick={() => setView("mail")}><Mail size={15} aria-hidden /> Mail</button>
                </div>}
                {view === "wa" || !d.canMail
                  ? <WhatsApp key={key} text={shareMessage(on, { partner: p.label, kind: "wa" })} copied={copied === "msg"} onCopy={(t) => copy(t, "msg")} onNote={(t) => setNote({ ok: true, text: t })} />
                  : <MailForm key={key} box={box} d={d} p={p} rows={on} onSent={(n) => { setNote({ ok: true, text: `Mail sent to ${p.label} with ${n} AWB${n === 1 ? "" : "s"}.` }); setView("wa"); setD((x) => x && { ...x, partners: x.partners.map((y) => (y.key === p.key ? { ...y, mailedAt: new Date().toISOString() } : y)) }); }} />}
              </>}
          </>}
        </div>
      </div>
    </div>
  );
}

function WhatsApp({ text, copied, onCopy, onNote }: { text: string; copied: boolean; onCopy: (t: string) => Promise<void>; onNote: (t: string) => void }) {
  const [t, setT] = useState(text);
  const link = encodeURIComponent(t), long = link.length > LINK_MAX;
  return (
    <div className="sh-msg">
      <textarea aria-label="WhatsApp message" rows={9} value={t} onChange={(e) => setT(e.target.value)} />
      <div className="sh-send">
        <button type="button" className="wai-btn" disabled={!t.trim()} onClick={() => void onCopy(t)}>{copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />} {copied ? "Copied" : "Copy message"}</button>
        <a className="wai-btn green" target="_blank" rel="noopener" href={long ? "https://web.whatsapp.com/" : `https://api.whatsapp.com/send/?text=${link}`}
          onClick={(e) => { if (!long) return; e.preventDefault(); void onCopy(t).then(() => { onNote("The message is long, so it was copied. Open the partner's group in WhatsApp and paste it."); window.location.href = "whatsapp://send"; }); }}><MessageCircle size={16} aria-hidden /> Send on WhatsApp</a>
      </div>
      <p className="sh-hint">WhatsApp opens and asks for the chat: choose the partner&apos;s group there.</p>
    </div>
  );
}

function MailForm({ box, d, p, rows, onSent }: { box: ShareBox; d: ShareData; p: ShareData["partners"][number]; rows: ShareRow[]; onSent: (n: number) => void }) {
  const [f, setF] = useState({ to: p.to.join(", "), cc: p.cc.join(", "), subject: shareSubject(rows), body: shareMessage(rows, { partner: p.label, kind: "mail", account: p.account, signature: d.signature }) });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const once = useRef(cid("sh"));
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));
  const send = async () => {
    setBusy(true); setErr(null);
    let r: Response;
    // no answer: the same try goes again under the same number, so the partner never gets it twice
    try { r = await fetch(API, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cid: once.current, box, provider: p.key, awbs: [...new Set(rows.map((x) => x.awb))], ...f }) }); }
    catch { setErr("No connection. Try again."); setBusy(false); return; }
    const j = await r.json().catch(() => null);
    if (r.ok) return onSent(j?.count ?? rows.length);
    if (r.status < 500) once.current = cid("sh");
    setErr(j?.error?.message ?? "Not sent. Try again."); setBusy(false);
  };
  return (
    <div className="sh-msg">
      {p.mailedAt && <p className="sh-skip">Already mailed today, {listTime(p.mailedAt)}. The partner gets one more mail if you send again.</p>}
      <label>To<input type="text" inputMode="email" autoCapitalize="none" value={f.to} onChange={set("to")} placeholder="partner@example.com" /></label>
      <label>CC<input type="text" inputMode="email" autoCapitalize="none" value={f.cc} onChange={set("cc")} /></label>
      <label>Subject<input type="text" value={f.subject} maxLength={200} onChange={set("subject")} /></label>
      <textarea aria-label="Mail text" rows={9} value={f.body} onChange={set("body")} />
      {err && <p className="wa-err" role="alert">{err}</p>}
      <div className="sh-send">
        <button type="button" className="wai-btn green" disabled={busy || !f.to.trim() || !d.from} onClick={() => void send()}><Mail size={16} aria-hidden /> {busy ? "Sending…" : `Send mail to ${p.label}`}</button>
      </div>
      <p className="sh-hint">{d.from ? `Goes from ${d.from} with the Excel attached.` : "No mailbox is connected. Connect one in Support Agent, Settings."}</p>
    </div>
  );
}
