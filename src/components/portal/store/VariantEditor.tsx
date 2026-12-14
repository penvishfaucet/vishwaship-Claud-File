"use client";
import { ChevronDown, ChevronUp, Copy, Search, Trash2, Wand2 } from "lucide-react";
import { useMemo, useState } from "react";
import { OPTION_PRESETS, OPTION_STYLES, type OptionStyleKey, autoSku, comboCount, comboKey, combinations, guessSwatch } from "@/lib/store-variants";
import { mediaSrc } from "./ui";

export type VariantRow = {
  id: string | null; values: string[]; sku: string; price: string; compare: string; stock: string; weight: string; image?: string | null;
  images?: string[]; barcode?: string; cost?: string; lengthCm?: string; breadthCm?: string; heightCm?: string; lowStockAt?: string; active?: boolean;
};
export type OptionStyleMap = Record<string, { style: OptionStyleKey; swatches: Record<string, string> }>;
type V = { options: string[]; variants: VariantRow[]; optionStyles: OptionStyleMap };

const num = (s: string) => s.replace(/[^0-9.]/g, "");
const int = (s: string) => s.replace(/\D/g, "");
const PAGE = 25;

/**
 * Variant editor inside the product form: options (Colour, Size …) with their values and how buyers see them, the
 * generated combinations, and a spreadsheet-style table with select-all, bulk changes, auto SKU, per-variant photos,
 * box size, barcode and cost. Removing a combination hides it from buyers; past orders keep it.
 */
export function VariantEditor({ value, onChange, photos, base, maxVariants }: {
  value: V; onChange: (v: V) => void; photos: string[];
  base: { title: string; sku: string; price: string; compare: string; weight: string }; maxVariants: number;
}) {
  const { options, variants, optionStyles } = value;
  const [texts, setTexts] = useState<string[]>(options.map((_, i) => [...new Map(variants.map((v) => v.values[i]).filter(Boolean).map((x) => [x.toLowerCase(), x])).values()].join(", ")));
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const [bulk, setBulk] = useState({ price: "", compare: "", stock: "", weight: "", cost: "" });
  const [warn, setWarn] = useState("");

  const lists = texts.map((t) => [...new Map(t.split(",").map((s) => s.trim()).filter(Boolean).map((x) => [x.toLowerCase(), x.slice(0, 40)])).values()].slice(0, 50));
  const willMake = comboCount(lists.slice(0, options.length));
  const set = (patch: Partial<V>) => onChange({ ...value, ...patch });

  function generate() {
    const ls = lists.slice(0, options.length);
    if (!options.length || ls.some((l) => !l.length)) { setWarn("Type at least one value for every option"); return; }
    if (willMake > maxVariants) { setWarn(`That makes ${willMake} combinations. The limit is ${maxVariants} — use fewer values.`); return; }
    setWarn("");
    const next = combinations(ls).map((vals) => {
      const old = variants.find((v) => comboKey(v.values) === comboKey(vals));
      return old ?? { id: null, values: vals, sku: "", price: base.price, compare: base.compare, stock: "0", weight: "", active: true };
    });
    // swatch colours for colour-like values the merchant has not picked yet
    const styles = { ...optionStyles };
    options.forEach((o, i) => {
      const st = styles[o] ?? { style: /colou?r|shade|metal/i.test(o) ? "swatch" as const : "buttons" as const, swatches: {} };
      const sw = { ...st.swatches };
      for (const v of ls[i]) if (!sw[v]) { const g = guessSwatch(v); if (g) sw[v] = g; }
      styles[o] = { ...st, swatches: sw };
    });
    setSel(new Set()); setPage(0);
    set({ variants: next, optionStyles: styles });
  }
  const upd = (i: number, patch: Partial<VariantRow>) => set({ variants: variants.map((v, j) => (j === i ? { ...v, ...patch } : v)) });

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return variants.map((v, i) => ({ v, i })).filter(({ v }) => !t || `${v.values.join(" ")} ${v.sku} ${v.barcode ?? ""}`.toLowerCase().includes(t));
  }, [variants, q]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const pageRows = shown.slice(page * PAGE, page * PAGE + PAGE);
  const allOnPage = pageRows.length > 0 && pageRows.every(({ i }) => sel.has(i));
  const targets = sel.size ? [...sel] : [];

  function applyBulk(patch: Partial<VariantRow>) {
    if (!targets.length) return;
    set({ variants: variants.map((v, j) => (sel.has(j) ? { ...v, ...patch } : v)) });
  }
  function bulkFields() {
    const p: Partial<VariantRow> = {};
    if (bulk.price) p.price = bulk.price; if (bulk.compare) p.compare = bulk.compare; if (bulk.stock) p.stock = bulk.stock;
    if (bulk.weight) p.weight = bulk.weight; if (bulk.cost) p.cost = bulk.cost;
    applyBulk(p); setBulk({ price: "", compare: "", stock: "", weight: "", cost: "" });
  }

  return (
    <div>
      <datalist id="opt-presets">{OPTION_PRESETS.map((o) => <option key={o} value={o} />)}</datalist>
      {options.map((o, i) => {
        const st = optionStyles[o] ?? { style: "buttons" as OptionStyleKey, swatches: {} };
        return (
          <div key={i} className="os-opt">
            <div className="grid2">
              <div className="field"><label htmlFor={`on${i}`}>Option {i + 1} name</label>
                <input id={`on${i}`} className="input" list="opt-presets" value={o} maxLength={30} placeholder="Colour"
                  onChange={(e) => { const name = e.target.value; const styles = { ...optionStyles }; if (styles[o]) { styles[name] = styles[o]; delete styles[o]; } set({ options: options.map((x, j) => (j === i ? name : x)), optionStyles: styles }); }} /></div>
              <div className="field"><label htmlFor={`ov${i}`}>Values (comma separated)</label>
                <div className="row" style={{ gap: 6 }}>
                  <input id={`ov${i}`} className="input" style={{ flex: 1, minWidth: 0 }} value={texts[i] ?? ""} onChange={(e) => setTexts(texts.map((x, j) => (j === i ? e.target.value : x)))} placeholder={i === 0 ? "Gold, Silver, Rose Gold" : "6, 7, 8, 9"} />
                  <button type="button" className="os-ic" aria-label={`Remove option ${o || i + 1}`} onClick={() => {
                    if (!confirm(`Remove the option "${o || i + 1}"? Its combinations are rebuilt from the other options.`)) return;
                    const opts = options.filter((_, j) => j !== i), tx = texts.filter((_, j) => j !== i);
                    setTexts(tx);
                    if (!opts.length) { set({ options: [], variants: [] }); return; }
                    const ls = tx.map((t) => [...new Set(t.split(",").map((s) => s.trim()).filter(Boolean))]);
                    set({ options: opts, variants: combinations(ls).slice(0, maxVariants).map((vals) => ({ id: null, values: vals, sku: "", price: base.price, compare: base.compare, stock: "0", weight: "", active: true })) });
                  }}><Trash2 size={14} /></button>
                </div></div>
            </div>
            <div className="row wrap" style={{ gap: 10, alignItems: "center", marginTop: 6 }}>
              <label className="small" htmlFor={`os${i}`}>Show buyers as</label>
              <select id={`os${i}`} className="input select" style={{ width: 180, height: 32 }} value={st.style} onChange={(e) => set({ optionStyles: { ...optionStyles, [o]: { ...st, style: e.target.value as OptionStyleKey } } })}>
                {(Object.keys(OPTION_STYLES) as OptionStyleKey[]).map((k) => <option key={k} value={k}>{OPTION_STYLES[k]}</option>)}
              </select>
              {st.style === "swatch" && lists[i]?.map((val) => (
                <label key={val} className="os-swatch" title={val}>
                  <input type="color" value={st.swatches[val] ?? guessSwatch(val) ?? "#cccccc"} aria-label={`Colour for ${val}`}
                    onChange={(e) => set({ optionStyles: { ...optionStyles, [o]: { ...st, swatches: { ...st.swatches, [val]: e.target.value } } } })} />
                  <span>{val}</span>
                </label>
              ))}
              {st.style === "image" && <span className="tiny muted">Each value shows the first photo of its variants (set photos in the table).</span>}
            </div>
          </div>
        );
      })}
      <div className="row wrap" style={{ gap: 8, marginTop: 4 }}>
        {options.length < 3 && <button type="button" className="btn btn-outline btn-sm" onClick={() => { const pick = OPTION_PRESETS.find((p) => !options.includes(p)) ?? "Option"; set({ options: [...options, pick] }); setTexts([...texts, ""]); }}>+ Add option</button>}
        {options.length > 0 && <button type="button" className="btn btn-orange btn-sm" onClick={generate}>{variants.length ? "Update combinations" : "Create combinations"}{willMake > 0 ? ` (${willMake})` : ""}</button>}
      </div>
      {warn && <p className="small red" role="alert" style={{ margin: "6px 0 0" }}>{warn}</p>}
      {willMake > maxVariants && !warn && <p className="small red" style={{ margin: "6px 0 0" }}>{willMake} combinations is more than the limit of {maxVariants}.</p>}

      {variants.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div className="row wrap between" style={{ gap: 8, alignItems: "center" }}>
            <b className="small">{variants.filter((v) => v.active !== false).length} of {variants.length} variants on sale</b>
            {variants.length > 8 && <label className="row small" style={{ gap: 6, alignItems: "center" }}><Search size={14} aria-hidden /><input className="input" style={{ height: 30, width: 200 }} placeholder="Find a variant or SKU" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} aria-label="Find a variant" /></label>}
          </div>
          {sel.size > 0 && (
            <div className="os-vbulk" role="group" aria-label="Change selected variants">
              <b className="small">{sel.size} selected</b>
              <input className="input" placeholder="Price ₹" inputMode="decimal" value={bulk.price} onChange={(e) => setBulk({ ...bulk, price: num(e.target.value) })} aria-label="Price for selected" />
              <input className="input" placeholder="MRP ₹" inputMode="decimal" value={bulk.compare} onChange={(e) => setBulk({ ...bulk, compare: num(e.target.value) })} aria-label="MRP for selected" />
              <input className="input" placeholder="Stock" inputMode="numeric" value={bulk.stock} onChange={(e) => setBulk({ ...bulk, stock: int(e.target.value) })} aria-label="Stock for selected" />
              <input className="input" placeholder="Cost ₹" inputMode="decimal" value={bulk.cost} onChange={(e) => setBulk({ ...bulk, cost: num(e.target.value) })} aria-label="Cost for selected" />
              <input className="input" placeholder="Weight g" inputMode="numeric" value={bulk.weight} onChange={(e) => setBulk({ ...bulk, weight: int(e.target.value) })} aria-label="Weight for selected" />
              <button type="button" className="btn btn-sm btn-orange" onClick={bulkFields}>Apply</button>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => set({ variants: variants.map((v, j) => (sel.has(j) ? { ...v, sku: autoSku(base.sku || base.title, v.values) } : v)) })}><Wand2 size={13} /> Auto SKU</button>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => applyBulk({ active: true })}>Switch on</button>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => applyBulk({ active: false })}>Switch off</button>
              {photos.length > 0 && <select className="input select" style={{ height: 32, width: 150 }} value="" aria-label="Photo for selected" onChange={(e) => { if (e.target.value) applyBulk({ images: [e.target.value], image: e.target.value }); }}>
                <option value="">Set photo…</option>{photos.map((m, k) => <option key={m} value={m}>Photo {k + 1}</option>)}<option value="__none">(Product photos)</option></select>}
              <button type="button" className="btn btn-sm btn-outline" onClick={() => { if (!confirm(`Remove ${sel.size} combination${sel.size === 1 ? "" : "s"}? They disappear from the store; past orders keep them.`)) return; set({ variants: variants.filter((_, j) => !sel.has(j)) }); setSel(new Set()); }}>Remove</button>
              <button type="button" className="link small" onClick={() => setSel(new Set())}>Clear</button>
            </div>
          )}
          <div className="tbl-wrap" style={{ marginTop: 8 }}>
            <table className="os-dns os-vtable">
              <thead><tr>
                <th><input type="checkbox" aria-label="Select all on this page" checked={allOnPage} onChange={(e) => { const n = new Set(sel); for (const { i } of pageRows) { if (e.target.checked) n.add(i); else n.delete(i); } setSel(n); }} /></th>
                <th>On</th><th>Variant</th><th>Price ₹</th><th>MRP ₹</th><th>Stock</th><th>SKU</th><th>Photo</th><th></th>
              </tr></thead>
              <tbody>{pageRows.map(({ v, i }) => {
                const label = v.values.join(" / ");
                const imgs = v.images?.length ? v.images : v.image ? [v.image] : [];
                return [
                  <tr key={`r-${i}`} className={v.active === false ? "off" : ""}>
                    <td><input type="checkbox" aria-label={`Select ${label}`} checked={sel.has(i)} onChange={(e) => { const n = new Set(sel); if (e.target.checked) n.add(i); else n.delete(i); setSel(n); }} /></td>
                    <td><input type="checkbox" className="os-switch" aria-label={`${label} on sale`} checked={v.active !== false} onChange={(e) => upd(i, { active: e.target.checked })} /></td>
                    <td><b>{label}</b></td>
                    <td><input className="input" style={{ width: 84 }} inputMode="decimal" aria-label={`Price for ${label}`} value={v.price} onChange={(e) => upd(i, { price: num(e.target.value) })} /></td>
                    <td><input className="input" style={{ width: 84 }} inputMode="decimal" aria-label={`MRP for ${label}`} value={v.compare} onChange={(e) => upd(i, { compare: num(e.target.value) })} /></td>
                    <td><input className="input" style={{ width: 66 }} inputMode="numeric" aria-label={`Stock for ${label}`} value={v.stock} onChange={(e) => upd(i, { stock: int(e.target.value) })} /></td>
                    <td><input className="input" style={{ width: 120 }} aria-label={`SKU for ${label}`} value={v.sku} maxLength={60} onChange={(e) => upd(i, { sku: e.target.value })} /></td>
                    <td>{imgs[0] ? <img className="os-vthumb" src={mediaSrc(imgs[0])} alt="" /> : <span className="tiny muted">Product</span>}{imgs.length > 1 && <span className="tiny muted"> +{imgs.length - 1}</span>}</td>
                    <td><button type="button" className="os-ic" aria-expanded={open === i} aria-label={`More for ${label}`} onClick={() => setOpen(open === i ? null : i)}>{open === i ? <ChevronUp size={14} /> : <ChevronDown size={14} />}</button></td>
                  </tr>,
                  open === i && (
                    <tr key={`d-${i}`} className="os-vmore"><td colSpan={9}>
                      <div className="grid3">
                        <div className="field"><label>Barcode</label><input className="input" maxLength={40} value={v.barcode ?? ""} onChange={(e) => upd(i, { barcode: e.target.value })} /></div>
                        <div className="field"><label>Cost per piece ₹</label><input className="input" inputMode="decimal" placeholder="Product's" value={v.cost ?? ""} onChange={(e) => upd(i, { cost: num(e.target.value) })} /></div>
                        <div className="field"><label>Weight (g)</label><input className="input" inputMode="numeric" placeholder={base.weight} value={v.weight} onChange={(e) => upd(i, { weight: int(e.target.value) })} /></div>
                        <div className="field"><label>Length (cm)</label><input className="input" inputMode="decimal" placeholder="Product's" value={v.lengthCm ?? ""} onChange={(e) => upd(i, { lengthCm: num(e.target.value) })} /></div>
                        <div className="field"><label>Breadth (cm)</label><input className="input" inputMode="decimal" placeholder="Product's" value={v.breadthCm ?? ""} onChange={(e) => upd(i, { breadthCm: num(e.target.value) })} /></div>
                        <div className="field"><label>Height (cm)</label><input className="input" inputMode="decimal" placeholder="Product's" value={v.heightCm ?? ""} onChange={(e) => upd(i, { heightCm: num(e.target.value) })} /></div>
                        <div className="field"><label>Low-stock alert at</label><input className="input" inputMode="numeric" placeholder="Product's" value={v.lowStockAt ?? ""} onChange={(e) => upd(i, { lowStockAt: int(e.target.value) })} /></div>
                        <div className="field"><label>SKU</label><div className="row" style={{ gap: 4 }}><input className="input" value={v.sku} maxLength={60} onChange={(e) => upd(i, { sku: e.target.value })} /><button type="button" className="os-ic" title="Make SKU" aria-label="Make SKU" onClick={() => upd(i, { sku: autoSku(base.sku || base.title, v.values) })}><Wand2 size={14} /></button></div></div>
                      </div>
                      {photos.length > 0 && <fieldset className="os-vphotos"><legend className="small">Photos of {label} <span className="tiny muted">(tick in the order buyers should see them; none = the product photos)</span></legend>
                        <div className="row wrap" style={{ gap: 6 }}>{photos.map((m, k) => {
                          const on = imgs.includes(m);
                          return <label key={m} className={`os-vph${on ? " on" : ""}`}><input type="checkbox" checked={on} onChange={(e) => { const next = e.target.checked ? [...imgs, m] : imgs.filter((x) => x !== m); upd(i, { images: next, image: next[0] ?? null }); }} /><img src={mediaSrc(m)} alt={`Photo ${k + 1}`} />{on && <span>{imgs.indexOf(m) + 1}</span>}</label>;
                        })}</div></fieldset>}
                      <button type="button" className="btn btn-outline btn-sm" style={{ marginTop: 8 }} onClick={() => {
                        if (!sel.size) { alert("Select the variants to copy to (tick them in the first column)."); return; }
                        set({ variants: variants.map((x, j) => (sel.has(j) && j !== i ? { ...x, price: v.price, compare: v.compare, stock: v.stock, weight: v.weight, cost: v.cost, lengthCm: v.lengthCm, breadthCm: v.breadthCm, heightCm: v.heightCm, lowStockAt: v.lowStockAt } : x)) });
                      }}><Copy size={13} /> Copy these details to the selected variants</button>
                    </td></tr>
                  ),
                ];
              })}</tbody>
            </table>
          </div>
          {pages > 1 && <div className="row" style={{ gap: 6, marginTop: 8, alignItems: "center" }}>
            <button type="button" className="btn btn-sm btn-outline" disabled={page === 0} onClick={() => setPage(page - 1)}>← Previous</button>
            <span className="small muted">Page {page + 1} of {pages}</span>
            <button type="button" className="btn btn-sm btn-outline" disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>Next →</button>
          </div>}
          <p className="tiny muted" style={{ marginTop: 6 }}>Empty weight, box size, cost or alert level use the product&apos;s. Switched-off variants stay saved but buyers cannot pick them.</p>
        </div>
      )}
    </div>
  );
}
