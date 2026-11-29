"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";

export type MarketplaceKey = "amazon" | "flipkart" | "meesho";

const HOW: Record<MarketplaceKey, { name: string; steps: string; after: string }> = {
  amazon: {
    name: "Amazon",
    steps: "Seller Central → Orders → Order Reports → Unshipped Orders → Request report → Download (.txt). Only Self Ship orders — Easy Ship and FBA orders are picked up by Amazon.",
    after: "After booking, open the order in Seller Central → Confirm shipment → Carrier “Other”, enter the courier name and AWB.",
  },
  flipkart: {
    name: "Flipkart",
    steps: "Seller Hub → Orders → Active Orders → Self Ship / “Upcoming” tab → Download orders (CSV/Excel). Only orders Flipkart has marked as Self Ship.",
    after: "After booking, mark the shipment as dispatched in Seller Hub (Self Ship → Mark dispatched) with the courier name and AWB.",
  },
  meesho: {
    name: "Meesho",
    steps: "Supplier Panel → Orders → Pending / Ready to Ship → Download order sheet. Use this only for orders Meesho lets you ship with your own courier.",
    after: "After booking, update the courier name and AWB for the sub-order in the Supplier Panel.",
  },
};

type Preview = { total: number; valid: number; duplicates: number; orders: Array<{ id: string; rows: number[]; ok: boolean; duplicate: boolean; errors: string[]; summary: string }> };

export function MarketplaceImport({ marketplace, warehouses, onClose }: { marketplace: MarketplaceKey; warehouses: Array<{ id: string; label: string }>; onClose: () => void }) {
  const router = useRouter();
  const h = HOW[marketplace];
  const [file, setFile] = useState<File | null>(null);
  const [f, setF] = useState({ warehouseId: warehouses[0]?.id ?? "", lengthCm: "20", breadthCm: "15", heightCm: "10", weightKg: "0.5" });
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(null);

  async function send(mode: "preview" | "import") {
    if (!file) { setMsg({ err: "Choose the order report file" }); return; }
    setBusy(true); setMsg(null);
    const fd = new FormData();
    fd.append("marketplace", marketplace); fd.append("file", file); fd.append("mode", mode);
    for (const [k, v] of Object.entries(f)) fd.append(k, v);
    const r = await fetch("/api/portal/stores/marketplace-import", { method: "POST", body: fd });
    const j = await r.json(); setBusy(false);
    if (!r.ok) { setMsg({ err: j.error?.message ?? "Upload failed" }); return; }
    if (mode === "preview") { setPreview(j); return; }
    setPreview(null); setFile(null);
    setMsg({ ok: `${j.created} order(s) added to Orders → New${j.codHeld ? ` (${j.codHeld} waiting for COD confirmation)` : ""}. ${j.skipped ? `${j.skipped} skipped.` : ""}` });
    router.refresh();
  }

  return (
    <section className="card mt12" style={{ padding: 18 }}>
      <div className="row between"><h2 className="b" style={{ fontSize: 15, margin: 0 }}>Upload {h.name} orders</h2><button type="button" className="btn btn-sm btn-outline" onClick={onClose}>Close</button></div>
      <p className="tiny muted"><b>1. Download:</b> {h.steps}</p>
      <div className="grid3 mt8" style={{ gap: 10 }}>
        <div className="field" style={{ gridColumn: "1 / -1" }}><label htmlFor="mp-file">Order report (CSV, TXT or XLSX)</label>
          <input id="mp-file" className="input" type="file" accept=".csv,.txt,.tsv,.xlsx" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setPreview(null); }} /></div>
        <div className="field"><label htmlFor="mp-wh">Ship from</label><select id="mp-wh" className="select" value={f.warehouseId} onChange={(e) => setF({ ...f, warehouseId: e.target.value })}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}</select></div>
        <div className="field"><label>Default box L × B × H (cm)</label>
          <div className="row" style={{ gap: 4 }}>
            {(["lengthCm", "breadthCm", "heightCm"] as const).map((k) => <input key={k} aria-label={k} className="input" inputMode="decimal" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} />)}
          </div></div>
        <div className="field"><label htmlFor="mp-wt">Default weight (kg)</label><input id="mp-wt" className="input" inputMode="decimal" value={f.weightKg} onChange={(e) => setF({ ...f, weightKg: e.target.value })} /></div>
      </div>
      <p className="tiny muted">You can change the weight and box of any order before booking. Orders already uploaded are never added twice.</p>
      <div className="row" style={{ gap: 8 }}>
        <button type="button" className="btn btn-outline" disabled={busy || !file} onClick={() => send("preview")}>{busy && !preview ? "Checking…" : "2. Check file"}</button>
        {preview && preview.valid > 0 && <button type="button" className="btn btn-orange" disabled={busy} onClick={() => send("import")}>{busy ? "Adding…" : `3. Add ${preview.valid} order(s)`}</button>}
      </div>
      {preview && (
        <div className="mt12">
          <p className="small"><b>{preview.valid}</b> of {preview.total} ready{preview.duplicates ? ` · ${preview.duplicates} already uploaded` : ""}{preview.total - preview.valid - preview.duplicates > 0 ? ` · ${preview.total - preview.valid - preview.duplicates} need fixing` : ""}</p>
          <div className="tbl-wrap"><table className="tbl"><thead><tr><th>{h.name} order</th><th>Buyer</th><th>Status</th></tr></thead>
            <tbody>{preview.orders.slice(0, 200).map((o) => (
              <tr key={o.id}><td className="small mono">{o.id}</td><td className="small">{o.summary}</td>
                <td className="small">{o.duplicate ? <span className="chip c-draft">Already uploaded</span> : o.ok ? <span className="chip c-success">Ready</span> : <><span className="chip c-urgent">Fix</span> {o.errors.join("; ")}</>}</td></tr>
            ))}</tbody></table></div>
        </div>
      )}
      {msg?.ok && <p className="small t-credit mt8" role="status">{msg.ok}</p>}
      {msg?.err && <p className="small err mt8" role="alert">{msg.err}</p>}
      <p className="tiny muted mt8"><b>After booking:</b> {h.after} Your buyer then sees live tracking on {h.name}.</p>
    </section>
  );
}
