"use client";
import { useState } from "react";
import { Sheet } from "@/components/crm-app/ui";
import { COD_NEEDS, SEGMENTS } from "@/lib/sales360";
import { BUSINESS_TYPES } from "@/lib/sales360-class";
import { flowPost } from "./api";

const FIELDS: Array<{ k: string; label: string; type?: string; hint?: string; list?: ReadonlyArray<{ key: string; label: string }> }> = [
  { k: "monthly", label: "Shipments per month", type: "numeric", hint: "e.g. 300" }, { k: "segment", label: "Shipping type", list: SEGMENTS }, { k: "cod", label: "COD", list: COD_NEEDS },
  { k: "courier", label: "Current courier", hint: "Who do they ship with now?" }, { k: "rates", label: "Current rates", hint: "e.g. ₹45 for 500 g" }, { k: "weight", label: "Average weight (kg)", type: "decimal" },
  { k: "pickupPin", label: "Pickup PIN", type: "numeric", hint: "6 digits" }, { k: "company", label: "Business name" }, { k: "businessType", label: "Business type", list: BUSINESS_TYPES },
  { k: "productCategory", label: "What they ship" }, { k: "website", label: "Website or store link" }, { k: "onboardDate", label: "Expected start date", type: "date" },
];
/** Potential customer details: nothing is forced, fill what you know and add the rest after the next call. */
export function QualSheet({ id, v, onClose, onSaved }: { id: string; v: Record<string, string>; onClose: () => void; onSaved: () => void }) {
  const [x, setX] = useState<Record<string, string>>(v);
  const [all, setAll] = useState(false), [err, setErr] = useState(""), [busy, setBusy] = useState(false);
  return (
    <Sheet title="Shipping details" onClose={onClose}>
      <p className="c2-mut">Fill what you know. You can add the rest later.</p>
      {FIELDS.slice(0, all ? undefined : 5).map((f) => (
        <div key={f.k}><label className="c2-lab" htmlFor={`q-${f.k}`}>{f.label}</label>
          {f.list ? <select id={`q-${f.k}`} value={x[f.k] ?? ""} onChange={(e) => setX({ ...x, [f.k]: e.target.value })}><option value="">Not known</option>{f.list.map((o) => <option key={o.key} value={o.key}>{o.label}</option>)}</select>
            : <input id={`q-${f.k}`} type={f.type === "date" ? "date" : "text"} inputMode={f.type === "numeric" || f.type === "decimal" ? f.type : undefined} maxLength={200} placeholder={f.hint} value={x[f.k] ?? ""} onChange={(e) => setX({ ...x, [f.k]: e.target.value })} />}</div>
      ))}
      {!all && <button type="button" className="c2-link" onClick={() => setAll(true)}>More details</button>}
      {err && <p className="c2-err" role="alert">{err}</p>}
      <button type="button" className="c2-btn o full big" disabled={busy} onClick={async () => {
        const ch = Object.fromEntries(Object.entries(x).filter(([k, t]) => t !== (v[k] ?? "")));
        if (!Object.keys(ch).length) { onClose(); return; }
        setBusy(true); setErr("");
        try { await flowPost({ op: "qualify", id, v: ch }); onSaved(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
      }}>{busy ? "Saving…" : "Save details"}</button>
    </Sheet>
  );
}
