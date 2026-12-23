"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AGREEMENT_SECTIONS, AGREEMENT_SUBTITLE, AGREEMENT_TITLE, ASK_LABEL, type AskField, DECLARATIONS, nameOk, type Party, partyRows } from "@/lib/client-agreement";

/**
 * Owner 2026-12-22 (kept simple): the agreement already filled from the account, scroll to the end, one tick, Accept.
 * A box to type in appears only for a name the account does not have in English letters.
 * The server builds the details again itself and stores the text, the PDF and the signing record.
 */
export function AgreementForm({ version, party, ask, onSigned }: { version: string; party: Party; ask: AskField[]; onSigned?: (a: { id: string; number: string }) => void }) {
  const router = useRouter();
  const [names, setNames] = useState<Partial<Record<AskField, string>>>({});
  const [read, setRead] = useState(false);
  const [tick, setTick] = useState(false);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null), opened = useRef(0);

  const onScroll = useCallback(() => {
    const b = box.current;
    if (b && b.clientHeight > 0 && b.scrollTop >= b.scrollHeight - b.clientHeight - 24) setRead(true);
  }, []);
  useEffect(() => { opened.current = Date.now(); onScroll(); }, [onScroll]);

  const shown: Party = { ...party, ...Object.fromEntries(ask.map((k) => [k, (names[k] ?? "").replace(/\s+/g, " ").trim()])) };
  const missing = ask.find((k) => !nameOk(names[k]));

  async function accept(e: React.FormEvent) {
    e.preventDefault();
    if (missing) { setErr(`Enter: ${ASK_LABEL[missing]}`); document.getElementById(`agr-${missing}`)?.focus(); return; }
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/portal/agreement/", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ version, party: shown, accepted: [tick], readToEnd: read, readSeconds: (Date.now() - opened.current) / 1000 }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error?.message ?? "It could not be saved. Please try again."); return; }
      if (onSigned) return onSigned({ id: j.id, number: j.number });
      router.refresh();
      window.scrollTo({ top: 0 });
    } catch { setErr("No internet connection. Please try again."); }
    finally { setBusy(false); }
  }

  return (
    <form onSubmit={accept} noValidate className="agr-form">
      {ask.length > 0 && <div className="agr-ask">{ask.map((k) => (
        <div className="field" key={k}><label htmlFor={`agr-${k}`}>{ASK_LABEL[k]}</label><input id={`agr-${k}`} className="input" value={names[k] ?? ""} onChange={(e) => { setNames({ ...names, [k]: e.target.value }); setErr(""); }} /></div>
      ))}</div>}
      <div className="agr-doc" ref={box} onScroll={onScroll} tabIndex={0} role="region" aria-label="Agreement text">
        <h3 className="agr-title">{AGREEMENT_TITLE}</h3>
        <p className="muted">{AGREEMENT_SUBTITLE} · Version {version}</p>
        <dl>{partyRows(shown).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {AGREEMENT_SECTIONS.map((s) => <section key={s.h}><h4>{s.h}</h4><ol>{s.items.map((t) => <li key={t}>{t}</li>)}</ol></section>)}
        <p className="agr-end">End of the agreement</p>
      </div>
      <div className="agr-accept">
        {read
          ? <label className="agr-tick"><input type="checkbox" checked={tick} onChange={(e) => { setTick(e.target.checked); setErr(""); }} disabled={busy} /><span>{DECLARATIONS[0]}</span></label>
          : <p className="small agr-wait" role="status">Scroll to the end of the agreement to accept it.</p>}
        {err && <p className="agr-err" role="alert">{err}</p>}
        <div className="row wrap" style={{ gap: 8 }}>
        <button className="btn btn-orange" disabled={!read || !tick || busy}>{busy ? "Saving…" : "Accept"}</button>
        <a className="btn btn-outline" href="/api/portal/agreement/unsigned/?download=1" download>Download PDF</a>
        </div>
      </div>
    </form>
  );
}
