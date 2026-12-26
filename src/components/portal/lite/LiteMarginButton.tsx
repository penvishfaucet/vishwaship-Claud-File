"use client";
import { SlidersHorizontal } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { formatINR } from "@/lib/money";
import { marginOn } from "@/lib/franchise-lite";
import { Dialog } from "@/components/portal/orders/ui";
import { useLite } from "./Lite";
import "@/styles/orders-v2.css"; // the dialog's look, also on pages without the orders list

/** "Price settings": the account sets its margin. The button does not say margin, because it is on screens that get shared. */
export function LiteMarginButton() {
  const lite = useLite();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pct, setPct] = useState("");
  const [rs, setRs] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (!lite.on) return null;
  const m = lite.margin!;
  const show = () => { setPct(m.bps ? String(m.bps / 100) : ""); setRs(m.flatPaise ? String(m.flatPaise / 100) : ""); setErr(null); setOpen(true); };
  const typed = { bps: Math.round((Number(pct) || 0) * 100), flatPaise: Math.round((Number(rs) || 0) * 100) };
  async function save() {
    setBusy(true); setErr(null);
    try {
      const r = await fetch("/api/portal/franchise-lite/settings/", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ margin: { percent: Number(pct) || 0, rupees: Number(rs) || 0 } }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error?.message ?? "Could not save. Please try again."); return; }
      lite.setMargin!(j.margin); setOpen(false); router.refresh();
    } catch { setErr("No connection. Please try again."); }
    finally { setBusy(false); }
  }
  const clean = (v: string) => v.replace(/[^\d.]/g, "").slice(0, 9);
  return <>
    <button type="button" className="btn btn-sm btn-outline" onClick={show}><SlidersHorizontal size={15} aria-hidden /> Price settings</button>
    {open && (
      <Dialog title="Your margin" sub="Added to every rate you see. Your wallet still pays only the Vishwaship price." onClose={() => setOpen(false)}>
        {/* not a <form>: this button also sits inside other forms' pages */}
        <div style={{ display: "grid", gap: 14 }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
            <div className="field"><label htmlFor="lm-p">Percent (%)</label><input id="lm-p" className="input" inputMode="decimal" placeholder="0" value={pct} onChange={(e) => setPct(clean(e.target.value))} /></div>
            <div className="field"><label htmlFor="lm-r">Plus rupees (₹)</label><input id="lm-r" className="input" inputMode="decimal" placeholder="0" value={rs} onChange={(e) => setRs(clean(e.target.value))} /></div>
          </div>
          <p className="small" style={{ margin: 0 }}>Example: a {formatINR(10_000)} rate shows as <b>{formatINR(10_000 + marginOn(10_000, typed))}</b>. The margin includes GST. Parcels already booked keep their old margin.</p>
          {err && <p className="err small" role="alert" style={{ margin: 0 }}>{err}</p>}
          <button type="button" className="btn btn-orange" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save margin"}</button>
        </div>
      </Dialog>
    )}
  </>;
}
