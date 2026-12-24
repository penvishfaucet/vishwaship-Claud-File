"use client";
import { useState } from "react";
import { ParcelPicture, ParcelWeights, useDimFocus } from "@/components/ParcelSize";

const n = (v: string) => (Number(v) > 0 ? Number(v) : 0);

/** Weight and L × B × H fields of the Admin Rate Calculator (plain form fields), with the animated parcel under the form. */
export function RateCalcSize({ kg, l, b, h }: { kg: number; l: number; b: number; h: number }) {
  const [v, setV] = useState({ kg: String(kg), l: String(l), b: String(b), h: String(h) });
  const at = useDimFocus();
  const cm = { l: n(v.l), b: n(v.b), h: n(v.h) };
  return (
    <>
      <div className="field"><label htmlFor="rkg">Weight (kg)</label><input id="rkg" name="kg" className="input" type="number" step="0.01" min="0.01" required value={v.kg} onChange={(e) => setV({ ...v, kg: e.target.value })} style={{ maxWidth: 90 }} /></div>
      <div className="field" {...at.bind}><label>L × B × H (cm)</label>
        <div className="row" style={{ gap: 4 }}>
          {(["l", "b", "h"] as const).map((k) => <input key={k} name={k} data-dim={`0:${k}`} aria-label={k.toUpperCase()} className="input" type="number" step="0.1" min="0.1" required value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} style={{ maxWidth: 70 }} />)}
        </div>
      </div>
      <div className="psz-row" style={{ order: 9 }}>
        <ParcelPicture cm={cm} active={at.dim} />
        <ParcelWeights actual={n(v.kg)} vol={(cm.l * cm.b * cm.h) / 5000} />
      </div>
    </>
  );
}
