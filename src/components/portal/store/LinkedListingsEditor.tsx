"use client";
import { ArrowDown, ArrowUp, Trash2 } from "lucide-react";
import { useState } from "react";
import { LINK_OPTIONS, MAX_LINKED, guessValue } from "@/lib/store-links";
import { valueSuggestions } from "@/lib/store-variants";
import type { CatalogItem } from "./CatalogForms";
import { mediaSrc } from "./ui";

export type LinkedValue = { option: string; value: string; items: Array<{ id: string; value: string }> };

/** Link this listing with the listings of the same product in other colours / designs. */
export function LinkedListingsEditor({ id, title, image, ownOptions, catalog, value, onChange }: {
  id?: string; title: string; image: string | null; ownOptions: string[]; catalog: CatalogItem[]; value: LinkedValue; onChange: (v: LinkedValue) => void;
}) {
  const [q, setQ] = useState("");
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const chosen = new Set(value.items.map((i) => i.id));
  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const hits = words.length ? catalog.filter((c) => c.id !== id && c.status !== "archived" && !chosen.has(c.id) && words.every((w) => `${c.title} ${c.sku ?? ""}`.toLowerCase().includes(w))).slice(0, 8) : [];
  const clash = value.items.length > 0 && ownOptions.some((o) => o.trim().toLowerCase() === value.option.trim().toLowerCase());
  const setItem = (i: number, v: string) => onChange({ ...value, items: value.items.map((x, j) => (j === i ? { ...x, value: v } : x)) });
  const move = (i: number, to: number) => { const items = [...value.items]; const [x] = items.splice(i, 1); items.splice(to, 0, x); onChange({ ...value, items }); };
  function add(c: CatalogItem) {
    // a listing that is already linked brings its whole family along
    const family = c.linkGroup ? catalog.filter((x) => x.linkGroup === c.linkGroup && x.id !== id && x.id !== c.id && !chosen.has(x.id)) : [];
    const option = !value.items.length && c.linkOption ? c.linkOption : value.option;
    const items = [...value.items, ...[c, ...family].map((x) => ({ id: x.id, value: x.linkValue || guessValue(x.title, option) }))].slice(0, MAX_LINKED - 1);
    onChange({ option, value: value.value || guessValue(title, option), items }); setQ("");
  }
  const thumb = (src: string | null | undefined) => (src ? <img src={mediaSrc(src)} alt="" width={40} height={40} loading="lazy" /> : <span className="os-link-ph" aria-hidden />);
  return (
    <div className="os-link">
      {value.items.length > 0 && (
        <>
          <div className="field" style={{ maxWidth: 260 }}><label htmlFor="lk-opt">What is different?</label>
            <input id="lk-opt" className="input" list="lk-opts" maxLength={30} value={value.option} onChange={(e) => onChange({ ...value, option: e.target.value })} />
            <datalist id="lk-opts">{LINK_OPTIONS.map((o) => <option key={o} value={o} />)}</datalist></div>
          <datalist id="lk-vals">{valueSuggestions(value.option).map((v) => <option key={v} value={v} />)}</datalist>
          <ul className="os-link-list">
            <li>{thumb(image)}<span className="t">{title || "This listing"} <span className="tiny muted">· this listing</span></span>
              <input className="input" list="lk-vals" maxLength={40} placeholder={value.option || "Colour"} aria-label={`${value.option} of this listing`} value={value.value} onChange={(e) => onChange({ ...value, value: e.target.value })} /><span className="a" /></li>
            {value.items.map((it, i) => {
              const c = byId.get(it.id); const name = c?.title ?? "Removed product";
              return (
                <li key={it.id}>{thumb(c?.image)}<span className="t">{name}{c && c.status !== "active" && <span className="tiny muted"> · {c.status}, buyers do not see it</span>}</span>
                  <input className="input" list="lk-vals" maxLength={40} placeholder={value.option || "Colour"} aria-label={`${value.option} of ${name}`} value={it.value} onChange={(e) => setItem(i, e.target.value)} />
                  <span className="a">
                    <button type="button" className="os-ic" disabled={i === 0} onClick={() => move(i, i - 1)} aria-label={`Move ${name} up`}><ArrowUp size={14} /></button>
                    <button type="button" className="os-ic" disabled={i === value.items.length - 1} onClick={() => move(i, i + 1)} aria-label={`Move ${name} down`}><ArrowDown size={14} /></button>
                    <button type="button" className="os-ic" onClick={() => onChange({ ...value, items: value.items.filter((_, j) => j !== i) })} aria-label={`Unlink ${name}`}><Trash2 size={14} /></button>
                  </span></li>
              );
            })}
          </ul>
          {clash && <p className="small red" style={{ margin: "0 0 8px" }}>This product already has {value.option} variants. Choose another name above, or remove {value.option} from Variants.</p>}
        </>
      )}
      <div className="row wrap" style={{ gap: 8, alignItems: "flex-start" }}>
        <div style={{ flex: "1 1 260px", minWidth: 0 }}>
          <input className="input" placeholder="Search a listing to link (name or SKU)" aria-label="Search a listing to link" value={q} autoComplete="off" disabled={value.items.length >= MAX_LINKED - 1}
            onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (hits[0]) add(hits[0]); } }} />
          {hits.length > 0 && <ul className="os-link-hits">{hits.map((c) => <li key={c.id}><button type="button" onClick={() => add(c)}>{thumb(c.image)}<span>{c.title}{c.sku ? <span className="tiny muted"> · {c.sku}</span> : null}{c.linkGroup ? <span className="tiny muted"> · linked family</span> : null}</span></button></li>)}</ul>}
          {words.length > 0 && !hits.length && <p className="tiny muted" style={{ margin: "4px 0 0" }}>No listing found.</p>}
        </div>
        {id && <a className="btn btn-outline" href={`/portal/store/products/new/?from=${id}`}>+ New listing in another colour</a>}
      </div>
      {id && <p className="tiny muted" style={{ margin: "6px 0 0" }}>Save your changes first. The new listing opens as a copy of this one, already linked: add its photos, colour and stock.</p>}
    </div>
  );
}
