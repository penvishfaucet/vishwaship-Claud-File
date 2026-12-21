"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { AGREEMENT_SECTIONS, AGREEMENT_SUBTITLE, AGREEMENT_TITLE, BUSINESS_TYPES, checkParty, DECLARATIONS, type Party, partyRows } from "@/lib/client-agreement";

/**
 * 1. the client's details, 2. the agreement in a scroll box, 3. accept and sign (opens only at the end of the text).
 * The server checks everything again and stores the text, the PDF and the signing record.
 */
export function AgreementForm({ version, init, onSigned }: { version: string; init: Party; onSigned?: (a: { id: string; number: string }) => void }) {
  const router = useRouter();
  const [p, setP] = useState<Party>(init);
  const [noGst, setNoGst] = useState(false);
  const [read, setRead] = useState(false);
  const [pct, setPct] = useState(0);
  const [ticks, setTicks] = useState<boolean[]>(DECLARATIONS.map(() => false));
  const [signature, setSignature] = useState("");
  const [err, setErr] = useState<{ field?: string; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null), opened = useRef(0);

  const onScroll = useCallback(() => {
    const b = box.current;
    if (!b) return;
    const room = b.scrollHeight - b.clientHeight;
    setPct((x) => Math.max(x, room > 0 ? Math.min(100, Math.round((b.scrollTop / room) * 100)) : 100));
    if (b.scrollTop >= room - 24) setRead(true);
  }, []);
  useEffect(() => { opened.current = Date.now(); onScroll(); }, [onScroll]);

  const set = (k: keyof Party) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => { setP({ ...p, [k]: e.target.value }); if (err?.field === k) setErr(null); };
  const fail = (text: string, field?: string) => { setErr({ text, field }); if (field) document.getElementById(`agr-${field}`)?.focus(); };
  const field = (k: keyof Party, label: string, o: { type?: string; hint?: string; auto?: string; disabled?: boolean } = {}) => (
    <div className="field">
      <label htmlFor={`agr-${k}`}>{label}</label>
      <input id={`agr-${k}`} className="input" type={o.type ?? "text"} value={o.disabled ? "" : p[k]} onChange={set(k)} disabled={o.disabled} autoComplete={o.auto} aria-invalid={err?.field === k} aria-describedby={err?.field === k ? `agr-${k}-e` : undefined} />
      {err?.field === k ? <span className="agr-err" id={`agr-${k}-e`} role="alert">{err.text}</span> : o.hint && <span className="tiny muted">{o.hint}</span>}
    </div>
  );

  async function sign(e: React.FormEvent) {
    e.preventDefault();
    const c = checkParty({ ...p, noGst });
    if (!c.ok) return fail(c.error, c.field);
    if (!read) return fail("Please scroll and read the agreement to the end first.");
    if (!ticks.every(Boolean)) return fail("Please tick all the declarations.");
    setBusy(true); setErr(null);
    try {
      const r = await fetch("/api/portal/agreement/", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ version, party: { ...p, noGst }, accepted: ticks, readToEnd: read, signature, readSeconds: (Date.now() - opened.current) / 1000 }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { fail(j.error?.message ?? "It could not be signed. Please try again.", j.error?.field); return; }
      if (onSigned) return onSigned({ id: j.id, number: j.number });
      router.refresh();
      window.scrollTo({ top: 0 });
    } catch { fail("No internet connection. Please try again."); }
    finally { setBusy(false); }
  }

  const shown: Party = { ...p, gstin: noGst ? "" : p.gstin.toUpperCase() || "—" };
  return (
    <form onSubmit={sign} noValidate>
      <section className="card mb12 agr-card">
        <h2>1. Your business details</h2>
        <p className="small muted">These are printed on your agreement. Please write them as on your GST certificate or PAN.</p>
        <div className="agr-grid">
          {field("legalName", "Legal name of business *", { auto: "organization" })}
          {field("tradeName", "Trade / brand name", { hint: "Only if it is different" })}
          <div className="field">
            <label htmlFor="agr-businessType">Type of business *</label>
            <select id="agr-businessType" className="select" value={p.businessType} onChange={set("businessType")} aria-invalid={err?.field === "businessType"}>
              <option value="">Choose</option>{BUSINESS_TYPES.map((t) => <option key={t}>{t}</option>)}
            </select>
            {err?.field === "businessType" && <span className="agr-err" role="alert">{err.text}</span>}
          </div>
          <div>
            {field("gstin", noGst ? "GSTIN" : "GSTIN *", { disabled: noGst })}
            <label className="check small" style={{ marginTop: 6 }}><input type="checkbox" checked={noGst} onChange={(e) => { setNoGst(e.target.checked); setErr(null); }} /> Not registered under GST</label>
          </div>
          <div className="agr-wide">{field("address", "Business address with PIN code *", { auto: "street-address" })}</div>
          <div className="agr-wide">{field("goods", "What goods do you ship? *", { hint: "For example clothes, bath fittings, books" })}</div>
          {field("signatoryName", "Full name of the person signing *", { auto: "name" })}
          {field("designation", "Position *", { hint: "For example Owner, Partner, Director" })}
          {field("mobile", "Mobile number *", { type: "tel", auto: "tel-national" })}
          {field("email", "Email *", { type: "email", auto: "email" })}
        </div>
      </section>

      <section className="card mb12 agr-card">
        <h2 id="agr-doc-h">2. Read the agreement</h2>
        <p className="small muted">Scroll to the end. Accept &amp; Sign opens when you reach the last line.</p>
        <div className="agr-bar" role="progressbar" aria-label="Agreement read" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><i style={{ width: `${pct}%` }} /></div>
        <div className="agr-doc" ref={box} onScroll={onScroll} tabIndex={0} role="region" aria-labelledby="agr-doc-h">
          <h3 className="agr-title">{AGREEMENT_TITLE}</h3>
          <p className="muted">{AGREEMENT_SUBTITLE} · Version {version}</p>
          <dl>{partyRows(shown).map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v.replace(/^, |, $/g, "") || "—"}</dd></div>)}</dl>
          {AGREEMENT_SECTIONS.map((s) => <section key={s.h}><h4>{s.h}</h4><ol>{s.items.map((t) => <li key={t}>{t}</li>)}</ol></section>)}
          <p className="agr-end">End of the agreement</p>
        </div>
      </section>

      <section className="card agr-card">
        <h2>3. Accept and sign</h2>
        {!read && <p className="small agr-wait" role="status">Read the agreement to the end to continue.</p>}
        <fieldset disabled={!read || busy} aria-label="Declarations and signature">
          {DECLARATIONS.map((d, i) => (
            <label key={d} className="agr-tick"><input type="checkbox" checked={ticks[i]} onChange={(e) => setTicks(ticks.map((x, j) => (j === i ? e.target.checked : x)))} /><span>{d}</span></label>
          ))}
          <div className="field agr-sign">
            <label htmlFor="agr-signature">Sign by typing your full name{p.signatoryName ? `: ${p.signatoryName}` : ""}</label>
            <input id="agr-signature" className="input" value={signature} onChange={(e) => { setSignature(e.target.value); if (err?.field === "signature") setErr(null); }} autoComplete="off" aria-invalid={err?.field === "signature"} />
            {err?.field === "signature" && <span className="agr-err" role="alert">{err.text}</span>}
          </div>
          <p className="tiny muted">The date, time, your account, IP address and device are saved with your signature.</p>
          {err && err.field !== "signature" && <p className="agr-err" role="alert">{err.text}</p>}
          <button className="btn btn-orange" disabled={!read || busy}>{busy ? "Signing…" : "Accept & Sign"}</button>
        </fieldset>
      </section>
    </form>
  );
}
