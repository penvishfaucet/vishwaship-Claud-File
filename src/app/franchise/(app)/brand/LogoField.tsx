"use client";
import { useState } from "react";

/** Logo picker: reads a small PNG / JPG / WebP into a data URL for the hidden form field (max 150 KB). */
export function LogoField({ initial }: { initial: string }) {
  const [v, setV] = useState(initial);
  const [err, setErr] = useState("");
  return (
    <div className="field">
      <label htmlFor="lg">Logo (PNG, JPG or WebP, up to 150 KB)</label>
      <div className="row wrap" style={{ gap: 10, alignItems: "center" }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {v && <img src={v} alt="Logo preview" width={48} height={48} style={{ objectFit: "contain", borderRadius: 8, background: "#fff", border: "1px solid var(--line)" }} />}
        <input id="lg" type="file" accept="image/png,image/jpeg,image/webp" onChange={(e) => {
          const f = e.target.files?.[0]; setErr("");
          if (!f) return;
          if (f.size > 150_000) { setErr("Logo too large (max 150 KB)"); return; }
          const r = new FileReader(); r.onload = () => setV(String(r.result)); r.readAsDataURL(f);
        }} />
        {v && <button type="button" className="btn btn-sm btn-ghost" onClick={() => setV("")}>Remove</button>}
      </div>
      <input type="hidden" name="logo" value={v} />
      {err && <span className="tiny red" role="alert">{err}</span>}
    </div>
  );
}
