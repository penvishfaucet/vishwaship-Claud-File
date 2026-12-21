"use client";
import { ChevronDown, ChevronUp, Copy, Plus, Search, Trash2, Wand2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { OPTION_PRESETS, OPTION_STYLES, type OptionStyleKey, autoSku, comboCount, comboKey, combinations, guessSwatch, isColourOption, mergeValues, rebuildVariants, valueSuggestions } from "@/lib/store-variants";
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
const QUICK = ["Colour", "Size", "Material", "Design"];

/**
 * Variant editor inside the product form, as merchants know it from Shopify: tap "Colour" or "Size", add the values one
 * by one, and the combinations appear by themselves with their own price, stock, SKU and photos. The bar above the table
 * changes all (or the ticked) variants at once. Removing a combination hides it from buyers; past orders keep it.
 */
export function VariantEditor({ value, onChange, photos, base, maxVariants }: {
  value: V; onChange: (v: V) => void; photos: string[];
  base: { title: string; sku: string; price: string; compare: string; weight: string }; maxVariants: number;
}) {
  const { options, variants, optionStyles } = value;
  // the values of each option, in the order buyers see them
  const [lists, setLists] = useState<string[][]>(() => options.map((_, i) => [...new Map(variants.map((v) => v.values[i]).filter(Boolean).map((x) => [x.toLowerCase(), x])).values()]));
  const [original] = useState(() => variants.filter((v) => v.id));
  // combinations the merchant took out on purpose: they must not come back when another value is added
  const [removed, setRemoved] = useState<string[][]>(() => { const have = new Set(variants.map((v) => comboKey(v.values))); return combinations(lists).filter((v) => !have.has(comboKey(v))); });
  const [draft, setDraft] = useState<string[]>(options.map(() => ""));
  const [sel, setSel] = useState<Set<number>>(new Set());
  const [q, setQ] = useState("");
  const [page, setPage] = useState(0);
  const [open, setOpen] = useState<number | null>(null);
  const [bulk, setBulk] = useState({ price: "", compare: "", stock: "", weight: "", cost: "" });
  const [warn, setWarn] = useState("");

  const set = (patch: Partial<V>) => onChange({ ...value, ...patch });

  /** Rebuild the table for new options / values; false when it would be more than the limit. */
  function rebuild(next: { lists: string[][]; options?: string[]; current?: VariantRow[]; removed?: string[][]; styles?: OptionStyleMap }) {
    const opts = next.options ?? options, gone = next.removed ?? removed;
    const n = comboCount(next.lists.map((l) => (l.length ? l : [""])));
    if (n > maxVariants) { setWarn(`That makes ${n} combinations. The limit is ${maxVariants}, so use fewer values.`); return false; }
    setWarn("");
    const colour = opts.findIndex(isColourOption);
    const make = (values: string[], like: VariantRow | null): VariantRow => ({
      id: null, values, sku: "", price: like?.price || base.price, compare: like ? like.compare : base.compare, stock: "0", weight: like?.weight ?? "", cost: like?.cost,
      lengthCm: like?.lengthCm, breadthCm: like?.breadthCm, heightCm: like?.heightCm, lowStockAt: like?.lowStockAt, active: true,
      // a new size of the same colour keeps that colour's photos
      ...(like && colour >= 0 && values[colour] && like.values[colour]?.toLowerCase() === values[colour].toLowerCase() ? { image: like.image, images: like.images } : {}),
    });
    const styles = { ...(next.styles ?? optionStyles) };
    opts.forEach((o, i) => {
      const st = styles[o] ?? { style: isColourOption(o) ? "swatch" as const : "buttons" as const, swatches: {} };
      const sw = { ...st.swatches };
      for (const v of next.lists[i] ?? []) if (!sw[v]) { const g = guessSwatch(v); if (g) sw[v] = g; }
      styles[o] = { ...st, swatches: sw };
    });
    setLists(next.lists); setRemoved(gone); setSel(new Set()); setPage(0); setOpen(null);
    set({ options: opts, optionStyles: styles, variants: rebuildVariants(next.lists, next.current ?? variants, original, gone, make) });
    return true;
  }
  function addOption(name: string) {
    if (rebuild({ lists: [...lists, []], options: [...options, name], current: variants.map((v) => ({ ...v, values: [...v.values, ""] })), removed: removed.map((r) => [...r, ""]) })) setDraft([...draft, ""]);
  }
  function removeOption(i: number) {
    if (lists[i]?.length && !confirm(`Remove the option "${options[i] || i + 1}" and its values?`)) return;
    const drop = <T,>(a: T[]) => a.filter((_, j) => j !== i);
    // one row is left per remaining combination, with the stock of the rows it replaces added up
    const merged = new Map<string, VariantRow>();
    for (const v of variants) {
      const values = drop(v.values), k = comboKey(values), was = merged.get(k);
      merged.set(k, was ? { ...was, stock: String((Number(was.stock) || 0) + (Number(v.stock) || 0)), active: was.active !== false || v.active !== false } : { ...v, id: null, values, sku: "", barcode: "" });
    }
    if (rebuild({ lists: drop(lists), options: drop(options), current: [...merged.values()], removed: [] })) setDraft(drop(draft));
  }
  function addValues(i: number, text: string) {
    const next = mergeValues(lists[i] ?? [], text);
    if (next.length !== (lists[i]?.length ?? 0) && !rebuild({ lists: lists.map((l, j) => (j === i ? next : l)) })) return;
    setDraft(draft.map((d, j) => (j === i ? "" : d)));
  }
  function removeValue(i: number, val: string) {
    // added again later, the value comes back with all its combinations
    rebuild({ lists: lists.map((l, j) => (j === i ? l.filter((x) => x !== val) : l)), removed: removed.filter((r) => r[i]?.toLowerCase() !== val.toLowerCase()) });
  }
  const hasValue = (v: VariantRow, i: number, val: string) => v.values[i]?.toLowerCase() === val.toLowerCase();
  const setValuePhoto = (i: number, val: string, m: string) => set({ variants: variants.map((v) => (hasValue(v, i, val) ? { ...v, image: m || null, images: m ? [m] : [] } : v)) });
  const upd = (i: number, patch: Partial<VariantRow>) => set({ variants: variants.map((v, j) => (j === i ? { ...v, ...patch } : v)) });

  const shown = useMemo(() => {
    const t = q.trim().toLowerCase();
    return variants.map((v, i) => ({ v, i })).filter(({ v }) => !t || `${v.values.join(" ")} ${v.sku} ${v.barcode ?? ""}`.toLowerCase().includes(t));
  }, [variants, q]);
  const pages = Math.max(1, Math.ceil(shown.length / PAGE));
  const pageRows = shown.slice(page * PAGE, page * PAGE + PAGE);
  const allOnPage = pageRows.length > 0 && pageRows.every(({ i }) => sel.has(i));
  const noStock = variants.length > 0 && variants.every((v) => v.active === false || !(Number(v.stock) > 0));

  /** Change the ticked variants, or all of them when none is ticked. */
  function applyBulk(patch: Partial<VariantRow>) {
    set({ variants: variants.map((v, j) => (!sel.size || sel.has(j) ? { ...v, ...patch } : v)) });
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
        const vals = lists[i] ?? [];
        const more = valueSuggestions(o).filter((s) => !vals.some((v) => v.toLowerCase() === s.toLowerCase()));
        return (
          <div key={i} className="os-opt">
            <div className="row" style={{ gap: 6, alignItems: "end" }}>
              <div className="field" style={{ flex: 1, minWidth: 0, maxWidth: 260 }}><label htmlFor={`on${i}`}>Option name</label>
                <input id={`on${i}`} className="input" list="opt-presets" value={o} maxLength={30} placeholder="Colour, Size, Design…"
                  onChange={(e) => { const name = e.target.value; const styles = { ...optionStyles }; if (styles[o]) { if (vals.length) styles[name] = styles[o]; delete styles[o]; } set({ options: options.map((x, j) => (j === i ? name : x)), optionStyles: styles }); }} /></div>
              <button type="button" className="os-ic" style={{ marginLeft: "auto" }} aria-label={`Remove option ${o || i + 1}`} onClick={() => removeOption(i)}><Trash2 size={16} /></button>
            </div>
            <div className="field" style={{ marginTop: 8 }}><label htmlFor={`ov${i}`}>{o.trim() || "Option"} values</label>
              <div className="os-vals">
                {vals.map((val) => (
                  <span key={val} className="os-val">
                    {st.style === "swatch" && <input type="color" value={st.swatches[val] ?? guessSwatch(val) ?? "#cccccc"} aria-label={`Colour for ${val}`} title={`Colour buyers see for ${val}`}
                      onChange={(e) => set({ optionStyles: { ...optionStyles, [o]: { ...st, swatches: { ...st.swatches, [val]: e.target.value } } } })} />}
                    {val}<button type="button" aria-label={`Remove ${val}`} onClick={() => removeValue(i, val)}><X size={13} /></button>
                  </span>
                ))}
                <input id={`ov${i}`} value={draft[i] ?? ""} placeholder={vals.length ? "Add another" : "Type a value and press Enter"} enterKeyHint="done" autoComplete="off"
                  onChange={(e) => { const t = e.target.value; if (/[,;\n]/.test(t)) addValues(i, t); else setDraft(draft.map((d, j) => (j === i ? t : d))); }}
                  onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addValues(i, draft[i] ?? ""); } }}
                  onBlur={() => { if (draft[i]?.trim()) addValues(i, draft[i]); }} />
              </div></div>
            {more.length > 0 && <div className="os-sugg" role="group" aria-label={`Common ${o} values`}>{more.map((s) => <button key={s} type="button" onClick={() => addValues(i, s)}>+ {s}</button>)}</div>}
            {vals.length > 0 && <div className="row wrap" style={{ gap: 10, alignItems: "center", marginTop: 8 }}>
              <label className="small" htmlFor={`os${i}`}>Show buyers as</label>
              <select id={`os${i}`} className="input select" style={{ width: 180, height: 32 }} value={st.style} onChange={(e) => set({ optionStyles: { ...optionStyles, [o]: { ...st, style: e.target.value as OptionStyleKey } } })}>
                {(Object.keys(OPTION_STYLES) as OptionStyleKey[]).map((k) => <option key={k} value={k}>{OPTION_STYLES[k]}</option>)}
              </select>
            </div>}
            {vals.length > 0 && (isColourOption(o) || st.style === "image") && (photos.length > 0 ? (
              <div style={{ marginTop: 8 }}><p className="small" style={{ margin: "0 0 4px" }}>Photo for each {o.toLowerCase()} <span className="tiny muted">(buyers see it when they pick that {o.toLowerCase()})</span></p>
                <div className="row wrap" style={{ gap: 8 }}>{vals.map((val) => {
                  const mine = variants.find((v) => hasValue(v, i, val) && (v.images?.length || v.image));
                  const m = mine?.images?.[0] ?? mine?.image ?? "";
                  return <label key={val} className="os-valph">{m ? <img className="os-vthumb" src={mediaSrc(m)} alt="" /> : <span className="os-vthumb" />}<span>{val}</span>
                    <select className="input select" value={m} aria-label={`Photo for ${val}`} onChange={(e) => setValuePhoto(i, val, e.target.value)}><option value="">Product photo</option>{photos.map((x, k) => <option key={x} value={x}>Photo {k + 1}</option>)}</select></label>;
                })}</div></div>
            ) : <p className="tiny muted" style={{ margin: "8px 0 0" }}>Add photos above to choose one for each {o.toLowerCase()}.</p>)}
          </div>
        );
      })}
      {options.length < 3 && <div className="row wrap" style={{ gap: 8, marginTop: 4, alignItems: "center" }}>
        {QUICK.filter((p) => !options.some((o) => o.toLowerCase() === p.toLowerCase())).map((p) => <button key={p} type="button" className="btn btn-outline btn-sm" onClick={() => addOption(p)}><Plus size={13} aria-hidden /> {p}</button>)}
        {!options.includes("") && <button type="button" className="btn btn-outline btn-sm" onClick={() => addOption("")}><Plus size={13} aria-hidden /> Other option</button>}
      </div>}
      {warn && <p className="small red" role="alert" style={{ margin: "6px 0 0" }}>{warn}</p>}

      {removed.length > 0 && options.length > 0 && <p className="small muted" style={{ margin: "8px 0 0" }}>Some combinations are left out. <button type="button" className="link" onClick={() => rebuild({ lists, removed: [] })}>Bring back all combinations</button></p>}
      {variants.length > 0 && (
        <div style={{ marginTop: 14 }}>
          <div className="row wrap between" style={{ gap: 8, alignItems: "center" }}>
            <b className="small">{variants.filter((v) => v.active !== false).length} of {variants.length} variants on sale</b>
            {variants.length > 8 && <label className="row small" style={{ gap: 6, alignItems: "center" }}><Search size={14} aria-hidden /><input className="input" style={{ height: 30, width: 200 }} placeholder="Find a variant or SKU" value={q} onChange={(e) => { setQ(e.target.value); setPage(0); }} aria-label="Find a variant" /></label>}
          </div>
          {noStock && <p className="small" role="status" style={{ margin: "6px 0 0", color: "#9a3412" }}>Stock is 0, so buyers see &quot;Out of stock&quot;. Type the stock below and press Apply.</p>}
          {variants.length > 1 && (
            <div className="os-vbulk" role="group" aria-label="Change many variants at once">
              <b className="small">{sel.size ? `${sel.size} selected` : `All ${variants.length} variants`}</b>
              <input className="input" placeholder="Price ₹" inputMode="decimal" value={bulk.price} onChange={(e) => setBulk({ ...bulk, price: num(e.target.value) })} aria-label="Price for these variants" />
              <input className="input" placeholder="MRP ₹" inputMode="decimal" value={bulk.compare} onChange={(e) => setBulk({ ...bulk, compare: num(e.target.value) })} aria-label="MRP for these variants" />
              <input className="input" placeholder="Stock" inputMode="numeric" value={bulk.stock} onChange={(e) => setBulk({ ...bulk, stock: int(e.target.value) })} aria-label="Stock for these variants" />
              <input className="input" placeholder="Cost ₹" inputMode="decimal" value={bulk.cost} onChange={(e) => setBulk({ ...bulk, cost: num(e.target.value) })} aria-label="Cost for these variants" />
              <input className="input" placeholder="Weight g" inputMode="numeric" value={bulk.weight} onChange={(e) => setBulk({ ...bulk, weight: int(e.target.value) })} aria-label="Weight for these variants" />
              <button type="button" className="btn btn-sm btn-orange" onClick={bulkFields}>Apply</button>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => set({ variants: variants.map((v, j) => (!sel.size || sel.has(j) ? { ...v, sku: autoSku(base.sku || base.title, v.values) } : v)) })}><Wand2 size={13} /> Auto SKU</button>
              {sel.size > 0 && <><button type="button" className="btn btn-sm btn-outline" onClick={() => applyBulk({ active: true })}>Switch on</button>
              <button type="button" className="btn btn-sm btn-outline" onClick={() => applyBulk({ active: false })}>Switch off</button></>}
              {photos.length > 0 && <select className="input select" style={{ height: 32, width: 150 }} value="" aria-label="Photo for selected" onChange={(e) => { if (e.target.value) applyBulk(e.target.value === "__none" ? { images: [], image: null } : { images: [e.target.value], image: e.target.value }); }}>
                <option value="">Set photo…</option>{photos.map((m, k) => <option key={m} value={m}>Photo {k + 1}</option>)}<option value="__none">(Product photos)</option></select>}
              {sel.size > 0 && <><button type="button" className="btn btn-sm btn-outline" onClick={() => { if (!confirm(`Remove ${sel.size} combination${sel.size === 1 ? "" : "s"}? They disappear from the store; past orders keep them.`)) return; setRemoved([...removed, ...variants.filter((_, j) => sel.has(j)).map((v) => v.values)]); set({ variants: variants.filter((_, j) => !sel.has(j)) }); setSel(new Set()); }}>Remove</button>
              <button type="button" className="link small" onClick={() => setSel(new Set())}>Clear</button></>}
            </div>
          )}
          <div className="tbl-wrap" style={{ marginTop: 8 }}>
            <table className="os-dns os-vtable">
              <thead><tr>
                <th><input type="checkbox" aria-label="Select all on this page" checked={allOnPage} onChange={(e) => { const n = new Set(sel); for (const { i } of pageRows) { if (e.target.checked) n.add(i); else n.delete(i); } setSel(n); }} /></th>
                <th>On</th><th>Variant</th><th>Price ₹</th><th>MRP ₹</th><th>Stock</th><th>SKU</th><th>Photo</th><th></th>
              </tr></thead>
              <tbody>{pageRows.map(({ v, i }) => {
                const label = v.values.filter(Boolean).join(" / ");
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
