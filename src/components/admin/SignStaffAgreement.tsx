"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { JOINING_DECLARATION, type agreementParts } from "@/lib/staff-joining";

/** Read to the end, father's / mother's / spouse's name, address, one tick, typed name. The server builds the text again itself. */
export function SignStaffAgreement({ parts, name, version, termsSha256, parentName = "", address = "" }: { parts: ReturnType<typeof agreementParts>; name: string; version: string; termsSha256: string; parentName?: string; address?: string }) {
  const [v, setV] = useState({ parentName, address, typedName: "" });
  const [read, setRead] = useState(false), [tick, setTick] = useState(false), [busy, setBusy] = useState(false), [err, setErr] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const onScroll = useCallback(() => { const b = box.current; if (b && b.clientHeight > 0 && b.scrollTop >= b.scrollHeight - b.clientHeight - 24) setRead(true); }, []);
  useEffect(() => { onScroll(); }, [onScroll]);
  const field = (k: keyof typeof v, label: string, auto: string) => (
    <div className="field"><label htmlFor={`sj-${k}`}>{label}</label><input id={`sj-${k}`} className="input" autoComplete={auto} maxLength={300} value={v[k]} onChange={(e) => { setV({ ...v, [k]: e.target.value }); setErr(""); }} disabled={busy} /></div>
  );

  async function sign(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setErr("");
    try {
      const r = await fetch("/api/admin/joining/sign/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...v, version, termsSha256, agree: tick, readToEnd: read }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error?.message ?? "It could not be saved. Please try again."); return; }
      window.location.assign("/admin/joining/");
    } catch { setErr("No internet connection. Please try again."); }
    finally { setBusy(false); }
  }

  return (
    <form onSubmit={sign} noValidate className="agr-form">
      <div className="agr-doc" ref={box} onScroll={onScroll} tabIndex={0} role="region" aria-label="Agreement text">
        <h3 className="agr-title">Staff Agreement</h3>
        {parts.intro.map((t) => <p key={t}>{t}</p>)}
        <h4>Appointment terms</h4>
        <dl>{parts.terms.map(([k, t]) => <div key={k}><dt>{k}</dt><dd>{t}</dd></div>)}</dl>
        {parts.sections.map((s) => <section key={s.h}><h4>{s.h}</h4>{s.items.map((t) => <p key={t}>{t}</p>)}</section>)}
        <p className="agr-end">End of the agreement</p>
      </div>
      {!read && <p className="small agr-wait" role="status">Scroll to the end of the agreement to sign it.</p>}
      {read && (
        <div className="agr-accept">
          <div className="agr-ask">
            {field("parentName", "Father's / mother's / spouse's name", "off")}
            {field("address", "Your full address with PIN code", "street-address")}
          </div>
          <label className="agr-tick"><input type="checkbox" checked={tick} onChange={(e) => { setTick(e.target.checked); setErr(""); }} disabled={busy} /><span>{JOINING_DECLARATION}</span></label>
          {field("typedName", `Your signature: type your full name (${name})`, "off")}
        </div>
      )}
      {err && <p className="agr-err" role="alert">{err}</p>}
      <div className="row wrap" style={{ gap: 8 }}>
        <button className="btn btn-orange" disabled={!read || !tick || busy}>{busy ? "Saving…" : "Sign agreement"}</button>
        <a className="btn btn-outline" href="/api/admin/joining/draft/?download=1" download>Download to read (PDF)</a>
      </div>
    </form>
  );
}
