"use client";
import { Download, Upload } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Msg, api, mediaSrc } from "./ui";

type Row = {
  id: string; productId: string; productTitle: string; title: string; sku: string | null; barcode: string | null; pricePaise: number; comparePaise: number | null;
  unitCostPaise: number | null; stock: number; reserved: number; weightGrams: number | null; productWeight: number; active: boolean; low: boolean; image: string | null;
};
type Data = { rows: Row[]; total: number; page: number; size: number };
type Change = { id: string; label: string; changes: string[]; error?: string };
type Result = { ok: boolean; applied: boolean; changes: Change[]; errors: number };
const rs = (p: number | null) => (p === null ? "—" : `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`);
const ACTIONS = [
  { k: "priceRupees", label: "Set price (₹)" }, { k: "pricePercent", label: "Change price by %" }, { k: "compareRupees", label: "Set MRP (₹)" },
  { k: "discountPercent", label: "Discount % off MRP" }, { k: "costRupees", label: "Set cost (₹)" }, { k: "stock", label: "Set stock" },
  { k: "stockAdd", label: "Add / remove stock (+/−)" }, { k: "weightGrams", label: "Set weight (g)" }, { k: "box", label: "Set box size (cm)" },
  { k: "on", label: "Switch on" }, { k: "off", label: "Switch off" }, { k: "autoSku", label: "Make SKUs automatically" },
] as const;
type ActionKey = (typeof ACTIONS)[number]["k"];

/** Bulk variant editor: filter, select, preview a change, apply; CSV export / import with preview. */
export function VariantsBoard({ data, filters }: { data: Data; filters: { q: string; status: string; sort: string; product: string } }) {
  const router = useRouter();
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [action, setAction] = useState<ActionKey>("priceRupees");
  const [val, setVal] = useState("");
  const [box, setBox] = useState({ l: "", b: "", h: "" });
  const [preview, setPreview] = useState<Result | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(null);
  const [csv, setCsv] = useState<{ text: string; name: string; res: Result | null } | null>(null);
  const pages = Math.max(1, Math.ceil(data.total / data.size));
  const all = data.rows.length > 0 && data.rows.every((r) => sel.has(r.id));
  const link = (over: Record<string, string | number>) => {
    const u = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...filters, page: data.page, ...over })) if (v !== "" && !(k === "page" && Number(v) <= 1)) u.set(k, String(v));
    return `?${u.toString()}`;
  };

  function body(apply: boolean) {
    const n = Number(val);
    const set: Record<string, unknown> = {};
    if (action === "on") set.active = true;
    else if (action === "off") set.active = false;
    else if (action === "autoSku") set.autoSku = true;
    else if (action === "box") { set.lengthCm = Number(box.l) || null; set.breadthCm = Number(box.b) || null; set.heightCm = Number(box.h) || null; }
    else {
      if (val.trim() === "" || !Number.isFinite(n)) return null;
      set[action] = action === "stock" || action === "stockAdd" || action === "weightGrams" ? Math.round(n) : n;
    }
    return { ids: [...sel], set, apply };
  }
  async function go(apply: boolean) {
    const b = body(apply);
    if (!b) { setMsg({ err: "Enter a value" }); return; }
    setBusy(true); setMsg(null);
    const r = await api<Result>("POST", "/api/portal/store/variants", b);
    setBusy(false);
    if (!r.ok) { setMsg({ err: r.error }); return; }
    if (!apply) { setPreview(r.data); return; }
    setPreview(null); setSel(new Set()); setVal("");
    setMsg({ ok: `Saved: ${r.data.changes.length} variant${r.data.changes.length === 1 ? "" : "s"} updated` });
    router.refresh();
  }
  async function csvRun(apply: boolean) {
    if (!csv) return;
    setBusy(true); setMsg(null);
    const r = await api<Result>("POST", "/api/portal/store/variants/csv", { text: csv.text, apply });
    setBusy(false);
    if (!r.ok) { setMsg({ err: r.error }); return; }
    if (!apply) { setCsv({ ...csv, res: r.data }); return; }
    setCsv(null); setMsg({ ok: `Imported: ${r.data.changes.filter((c) => c.changes.length).length} variant(s) changed` }); router.refresh();
  }

  return (
    <>
      <form className="card mb12 row wrap" style={{ padding: 12, gap: 8, alignItems: "flex-end" }} role="search">
        {filters.product && <input type="hidden" name="product" value={filters.product} />}
        <div className="field" style={{ flex: 1, minWidth: 180 }}><label htmlFor="vq">Search</label><input id="vq" name="q" type="search" className="input" defaultValue={filters.q} placeholder="Product, variant, SKU or barcode" /></div>
        <div className="field"><label htmlFor="vs">Show</label><select id="vs" name="status" className="input select" defaultValue={filters.status}>
          <option value="">On sale</option><option value="low">Low stock</option><option value="out">Out of stock</option><option value="inactive">Switched off</option></select></div>
        <div className="field"><label htmlFor="vo">Sort</label><select id="vo" name="sort" className="input select" defaultValue={filters.sort}>
          <option value="">Product</option><option value="price">Price</option><option value="stock">Stock</option><option value="sku">SKU</option></select></div>
        <button className="btn btn-outline" style={{ minHeight: 42 }}>Apply</button>
        <a className="btn btn-outline" style={{ minHeight: 42 }} href="/api/portal/store/variants/csv"><Download size={14} /> Export CSV</a>
        <label className="btn btn-outline" style={{ minHeight: 42, cursor: "pointer" }}><Upload size={14} /> Import CSV
          <input type="file" accept=".csv,text/csv" hidden onChange={async (e) => { const f = e.target.files?.[0]; if (!f) return; if (f.size > 3_000_000) { setMsg({ err: "File too big (max 3 MB)" }); return; } setCsv({ text: await f.text(), name: f.name, res: null }); e.target.value = ""; }} /></label>
      </form>
      {filters.product && <p className="small" style={{ marginTop: -4 }}>Showing one product. <a href="/portal/store/variants/">Show all</a></p>}
      <Msg m={msg} />

      {csv && (
        <div className="card mb12" style={{ padding: 16 }}>
          <b>{csv.name}</b>
          {!csv.res ? <p className="small muted">Check the file first; nothing changes until you confirm.</p> : (
            <>
              <p className="small">{csv.res.changes.filter((c) => c.changes.length).length} variant(s) will change · {csv.res.errors} row(s) with problems{csv.res.errors ? " — fix them and import again (nothing is saved while a row has a problem)" : ""}</p>
              <ul className="small" style={{ maxHeight: 220, overflow: "auto" }}>{csv.res.changes.filter((c) => c.changes.length || c.error).slice(0, 300).map((c, i) => <li key={i} className={c.error ? "red" : ""}><b>{c.label}</b>: {c.error ?? c.changes.join(", ")}</li>)}</ul>
            </>
          )}
          <div className="row" style={{ gap: 8 }}>
            {!csv.res ? <button className="btn btn-orange btn-sm" disabled={busy} onClick={() => csvRun(false)}>Check file</button>
              : <button className="btn btn-orange btn-sm" disabled={busy || csv.res.errors > 0} onClick={() => csvRun(true)}>Save changes</button>}
            <button className="btn btn-outline btn-sm" onClick={() => setCsv(null)}>Cancel</button>
          </div>
        </div>
      )}

      {sel.size > 0 && (
        <div className="os-vbulk" style={{ position: "sticky", top: 8, zIndex: 5 }}>
          <b className="small">{sel.size} selected</b>
          <select className="input select" style={{ width: 200, height: 32 }} value={action} onChange={(e) => { setAction(e.target.value as ActionKey); setPreview(null); }} aria-label="Change">
            {ACTIONS.map((a) => <option key={a.k} value={a.k}>{a.label}</option>)}</select>
          {action === "box" ? <>
            <input className="input" placeholder="L" inputMode="decimal" value={box.l} onChange={(e) => setBox({ ...box, l: e.target.value })} aria-label="Length cm" />
            <input className="input" placeholder="B" inputMode="decimal" value={box.b} onChange={(e) => setBox({ ...box, b: e.target.value })} aria-label="Breadth cm" />
            <input className="input" placeholder="H" inputMode="decimal" value={box.h} onChange={(e) => setBox({ ...box, h: e.target.value })} aria-label="Height cm" />
          </> : !["on", "off", "autoSku"].includes(action) && <input className="input" inputMode="decimal" value={val} onChange={(e) => { setVal(e.target.value); setPreview(null); }} aria-label="Value" placeholder={action === "pricePercent" || action === "stockAdd" ? "e.g. 10 or -5" : ""} />}
          <button className="btn btn-sm btn-outline" disabled={busy} onClick={() => go(false)}>Preview</button>
          <button className="link small" onClick={() => { setSel(new Set()); setPreview(null); }}>Clear</button>
        </div>
      )}
      {preview && (
        <div className="card mb12" style={{ padding: 14 }}>
          <b className="small">Preview — nothing is saved yet</b>
          <ul className="small" style={{ maxHeight: 220, overflow: "auto" }}>{preview.changes.map((c) => <li key={c.id} className={c.error ? "red" : ""}><b>{c.label}</b>: {c.error ?? (c.changes.join(", ") || "no change")}</li>)}</ul>
          <button className="btn btn-orange btn-sm" disabled={busy || preview.errors > 0} onClick={() => go(true)}>Apply to {preview.changes.length} variant{preview.changes.length === 1 ? "" : "s"}</button>
          {preview.errors > 0 && <span className="small red"> Fix the problems above first.</span>}
        </div>
      )}

      <div className="card tbl-wrap" style={{ padding: 0 }}>
        <table className="os-dns os-vtable">
          <thead><tr>
            <th><input type="checkbox" aria-label="Select all on this page" checked={all} onChange={(e) => { const n = new Set(sel); for (const r of data.rows) { if (e.target.checked) n.add(r.id); else n.delete(r.id); } setSel(n); setPreview(null); }} /></th>
            <th></th><th>Product · variant</th><th>SKU</th><th>Price</th><th>MRP</th><th>Cost</th><th>Stock</th><th>Weight</th><th>Status</th>
          </tr></thead>
          <tbody>
            {data.rows.map((r) => (
              <tr key={r.id} className={r.active ? "" : "off"}>
                <td><input type="checkbox" aria-label={`Select ${r.productTitle} ${r.title}`} checked={sel.has(r.id)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(r.id); else n.delete(r.id); setSel(n); setPreview(null); }} /></td>
                <td>{r.image && <img className="os-vthumb" src={mediaSrc(r.image)} alt="" />}</td>
                <td><a href={`/portal/store/products/${r.productId}/`}>{r.productTitle}</a><div className="small"><b>{r.title}</b></div></td>
                <td className="mono small">{r.sku || <span className="muted">—</span>}{r.barcode && <div className="tiny muted">{r.barcode}</div>}</td>
                <td>{rs(r.pricePaise)}</td><td>{rs(r.comparePaise)}</td><td>{rs(r.unitCostPaise)}</td>
                <td className={r.stock <= 0 ? "red" : r.low ? "orange" : ""}>{r.stock}{r.reserved > 0 && <div className="tiny muted">{r.reserved} reserved</div>}</td>
                <td>{r.weightGrams ?? <span className="muted">{r.productWeight}</span>} g</td>
                <td>{!r.active ? <span className="os-ann-state">Off</span> : r.stock <= 0 ? <span className="os-ann-state ended">Out</span> : r.low ? <span className="os-ann-state scheduled">Low</span> : <span className="os-ann-state live">On sale</span>}</td>
              </tr>
            ))}
            {!data.rows.length && <tr><td colSpan={10} className="muted" style={{ padding: 20, textAlign: "center" }}>No variants here. Add options (size, colour …) to a product to create variants.</td></tr>}
          </tbody>
        </table>
      </div>
      <div className="row between" style={{ marginTop: 10, alignItems: "center" }}>
        <span className="small muted">{data.total.toLocaleString("en-IN")} variant{data.total === 1 ? "" : "s"}</span>
        {pages > 1 && <div className="row" style={{ gap: 6 }}>
          {data.page > 1 && <a className="btn btn-sm btn-outline" href={link({ page: data.page - 1 })}>← Previous</a>}
          <span className="small muted">Page {data.page} of {pages}</span>
          {data.page < pages && <a className="btn btn-sm btn-outline" href={link({ page: data.page + 1 })}>Next →</a>}
        </div>}
      </div>
      <p className="tiny muted" style={{ marginTop: 8 }}>CSV: export, change the cells you want in Excel or Google Sheets, then import. Keep the variant_id column. Empty cells keep the current value. Stock changes are recorded in stock history.</p>
    </>
  );
}
