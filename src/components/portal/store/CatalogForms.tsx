"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Trash2 } from "lucide-react";
import { Msg, api } from "./ui";
import { linkProblem } from "@/lib/store-links";
import { PhotoManager } from "./PhotoManager";
import { type OptionStyleMap, type VariantRow, VariantEditor } from "./VariantEditor";
import { type LinkedValue, LinkedListingsEditor } from "./LinkedListingsEditor";
export type { VariantRow } from "./VariantEditor";

type Cat = { id: string; name: string };
export type ProductFormValue = {
  title: string; slug: string; description: string; price: string; compare: string; categoryId: string; images: string[];
  stock: string; weight: string; status: "draft" | "active" | "archived"; featured: boolean; seoTitle: string; seoDescription: string;
  sku: string; hsn: string; taxPercent: string; lowStockAt: string; lengthCm: string; breadthCm: string; heightCm: string;
  options: string[]; variants: VariantRow[];
  /** How buyers pick each option, alt text per photo, brand (optional: older callers leave them out) */
  optionStyles?: OptionStyleMap; imageAlts?: Record<string, string>; brand?: string;
  /** cost per piece in rupees (text inputs); product = purchase cost */
  costs?: { product: string; packaging: string; labour: string; other: string; overhead: string };
  /** "Frequently bought together" add-on product ids */
  addonIds?: string[];
  /** Listings of the same item in other colours / designs */
  linked?: LinkedValue;
  /** Filterable attributes (Finish, Material, Size…) and product page details */
  attributes?: Array<{ name: string; value: string }>;
  details?: { highlights: string; specs: Array<{ label: string; value: string }>; usage: string; inBox: string; care: string; warranty: string };
};
const NO_DETAILS = { highlights: "", specs: [] as Array<{ label: string; value: string }>, usage: "", inBox: "", care: "", warranty: "" };
const ATTR_SUGGEST = ["Brand", "Finish", "Material", "Size", "Colour", "Shape", "Surface type", "Pack size", "Fragrance", "Fabric", "Fit", "Capacity", "Power", "Warranty"];
export type CatalogItem = { id: string; title: string; sku: string | null; status: string; image?: string | null; linkGroup?: string; linkOption?: string; linkValue?: string };
const NO_COSTS = { product: "", packaging: "", labour: "", other: "", overhead: "" };

const GST = ["0", "0.25", "3", "5", "12", "18", "28"];

export function ProductForm({ id, initial, categories, storeSlug, catalog = [], limits = { maxVariants: 250, maxImages: 15 } }: { id?: string; initial: ProductFormValue; categories: Cat[]; storeSlug: string; catalog?: CatalogItem[]; limits?: { maxVariants: number; maxImages: number } }) {
  const router = useRouter();
  const [f, setF] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(null);
  const [cats, setCats] = useState(categories);
  const [newCat, setNewCat] = useState<string | null>(null);
  async function addCat() {
    const name = (newCat ?? "").trim();
    if (name.length < 2) return;
    const had = cats.find((c) => c.name.toLowerCase() === name.toLowerCase());
    if (had) { setF((cur) => ({ ...cur, categoryId: had.id })); setNewCat(null); return; }
    const r = await api<{ id: string }>("POST", "/api/portal/store/categories", { name });
    if (!r.ok) { setMsg({ err: r.error }); return; }
    setCats((cur) => [...cur, { id: r.data.id, name }]); setF((cur) => ({ ...cur, categoryId: r.data.id })); setNewCat(null); setMsg(null);
  }
  const set = <K extends keyof ProductFormValue>(k: K, v: ProductFormValue[K]) => setF({ ...f, [k]: v });
  const num = (v: string) => (v.trim() === "" ? NaN : Number(v));
  const hasVariants = f.options.length > 0;
  const cs = f.costs ?? NO_COSTS;
  const setCost = (k: keyof typeof NO_COSTS, v: string) => setF({ ...f, costs: { ...cs, [k]: v.replace(/[^0-9.]/g, "") } });
  const costTotal = (hasVariants ? 0 : Number(cs.product) || 0) + (Number(cs.packaging) || 0) + (Number(cs.labour) || 0) + (Number(cs.other) || 0) + (Number(cs.overhead) || 0);
  const priceNow = hasVariants ? Math.min(...f.variants.filter((v) => v.active !== false).map((v) => Number(v.price) || Infinity)) : Number(f.price) || 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true); setMsg(null);
    const opt = (x: string | undefined) => (x === undefined ? undefined : x.trim() === "" ? null : Number(x));
    const variants = f.variants.map((v) => {
      const imgs = (v.images ?? (v.image ? [v.image] : [])).filter((m) => f.images.includes(m));
      return {
        id: v.id, values: v.values, sku: v.sku, priceRupees: num(v.price), compareRupees: v.compare.trim() ? num(v.compare) : null, stock: Math.floor(num(v.stock) || 0),
        weightGrams: v.weight.trim() ? Math.floor(num(v.weight)) : null, image: imgs[0] ?? null, images: imgs, active: v.active !== false,
        ...(v.barcode !== undefined ? { barcode: v.barcode.trim() } : {}),
        ...(v.cost !== undefined ? { costRupees: opt(v.cost) } : {}),
        ...(v.lengthCm !== undefined ? { lengthCm: opt(v.lengthCm) } : {}), ...(v.breadthCm !== undefined ? { breadthCm: opt(v.breadthCm) } : {}), ...(v.heightCm !== undefined ? { heightCm: opt(v.heightCm) } : {}),
        ...(v.lowStockAt !== undefined ? { lowStockAt: opt(v.lowStockAt) === null ? null : Math.floor(Number(v.lowStockAt)) } : {}),
      };
    });
    const onSale = variants.filter((v) => v.active);
    const body = {
      title: f.title, slug: f.slug, description: f.description,
      priceRupees: hasVariants ? Math.min(...onSale.map((v) => v.priceRupees).filter((x) => x > 0), Infinity) : num(f.price),
      compareRupees: !hasVariants && f.compare.trim() ? num(f.compare) : null,
      categoryId: f.categoryId || null, images: f.images, stock: Math.floor(num(f.stock) || 0), weightGrams: Math.floor(num(f.weight) || 0),
      status: f.status, featured: f.featured, seoTitle: f.seoTitle, seoDescription: f.seoDescription,
      sku: f.sku, hsn: f.hsn, taxPercent: Number(f.taxPercent) || 0, lowStockAt: Math.floor(num(f.lowStockAt) || 0),
      lengthCm: num(f.lengthCm) || 0, breadthCm: num(f.breadthCm) || 0, heightCm: num(f.heightCm) || 0,
      options: f.options, variants: hasVariants ? variants : [],
      ...(f.optionStyles ? { optionStyles: Object.fromEntries(Object.entries(f.optionStyles).filter(([k]) => f.options.includes(k))) } : {}),
      ...(f.imageAlts ? { imageAlts: Object.fromEntries(Object.entries(f.imageAlts).filter(([k, v]) => f.images.includes(k) && v.trim())) } : {}),
      ...(f.brand !== undefined ? { brand: f.brand } : {}),
      addonIds: f.addonIds ?? [],
      ...(f.linked ? { linked: { option: f.linked.option.trim() || "Colour", value: f.linked.value.trim(), items: f.linked.items } } : {}),
      attributes: (f.attributes ?? []).map((a) => ({ name: a.name.trim(), value: a.value.trim() })).filter((a) => a.name && a.value),
      details: { ...(f.details ?? NO_DETAILS), specs: (f.details?.specs ?? []).map((x) => ({ label: x.label.trim(), value: x.value.trim() })).filter((x) => x.label && x.value) },
      costs: { productRupees: !hasVariants && cs.product.trim() ? Number(cs.product) || 0 : null, packagingRupees: Number(cs.packaging) || 0, labourRupees: Number(cs.labour) || 0, otherRupees: Number(cs.other) || 0, overheadRupees: Number(cs.overhead) || 0 },
    };
    const empty = f.options.findIndex((_, i) => !f.variants.some((v) => v.values[i]?.trim()));
    if (hasVariants && (empty >= 0 || f.variants.some((v) => v.values.some((x) => !x.trim())))) { setBusy(false); setMsg({ err: `Add at least one value for ${f.options[Math.max(empty, 0)]?.trim() || "every option"}, or remove that option` }); return; }
    if (hasVariants && variants.some((v) => !(v.priceRupees > 0))) { setBusy(false); setMsg({ err: "Enter a price for every variant" }); return; }
    if (hasVariants && !onSale.length) { setBusy(false); setMsg({ err: "Switch on at least one variant, or remove the options" }); return; }
    if (hasVariants && f.options.some((o, i) => !o.trim() || f.options.findIndex((x) => x.trim().toLowerCase() === o.trim().toLowerCase()) !== i)) { setBusy(false); setMsg({ err: "Give every option a different name" }); return; }
    if (!(body.priceRupees > 0) || !Number.isFinite(body.priceRupees)) { setBusy(false); setMsg({ err: "Enter a price more than 0" }); return; }
    if (!(body.weightGrams > 0)) { setBusy(false); setMsg({ err: "Enter the packed weight in grams" }); return; }
    const badLink = f.linked && linkProblem(f.linked, f.options);
    if (badLink) { setBusy(false); setMsg({ err: badLink }); return; }
    const r = await api<{ id: string; slug: string }>(id ? "PUT" : "POST", id ? `/api/portal/store/products/${id}` : "/api/portal/store/products", body);
    setBusy(false);
    if (!r.ok) { setMsg({ err: r.error }); return; }
    router.push("/portal/store/products/?saved=1"); router.refresh();
  }

  async function archive() {
    if (!id || !confirm("Archive this product? It disappears from your store but stays in past orders.")) return;
    const r = await api("DELETE", `/api/portal/store/products/${id}`);
    if (!r.ok) { setMsg({ err: r.error }); return; }
    router.push("/portal/store/products/"); router.refresh();
  }

  return (
    <form onSubmit={submit} style={{ display: "grid", gridTemplateColumns: "minmax(0,1fr) 300px", gap: 16, alignItems: "start" }} className="os-pform">
      <div>
        <div className="card mb12" style={{ padding: 20 }}>
          <div className="field"><label htmlFor="pt">Product name <span className="req">*</span></label><input id="pt" className="input" maxLength={140} value={f.title} onChange={(e) => set("title", e.target.value)} required /></div>
          <div className="field" style={{ marginTop: 12 }}><label htmlFor="pd">Description</label><textarea id="pd" className="input" rows={6} maxLength={5000} value={f.description} onChange={(e) => set("description", e.target.value)} /></div>
        </div>
        <div className="card mb12" style={{ padding: 20 }}>
          <h3 style={{ marginBottom: 8 }}>Photos</h3>
          <PhotoManager images={f.images} alts={f.imageAlts ?? {}} max={limits.maxImages}
            onChange={(images) => setF((cur) => ({ ...cur, images, variants: cur.variants.map((v) => ({ ...v, images: v.images?.filter((m) => images.includes(m)), image: v.image && images.includes(v.image) ? v.image : null })) }))}
            onAlts={(imageAlts) => setF((cur) => ({ ...cur, imageAlts }))} />
        </div>
        <div className="card mb12" style={{ padding: 20 }}>
          <h3 style={{ marginBottom: 8 }}>Price & stock</h3>
          <div className="grid2">
            {!hasVariants && <>
              <div className="field"><label htmlFor="pp">Price (₹) <span className="req">*</span></label><input id="pp" className="input" inputMode="decimal" value={f.price} onChange={(e) => set("price", e.target.value.replace(/[^0-9.]/g, ""))} required /></div>
              <div className="field"><label htmlFor="pc">Compare-at price (₹)</label><input id="pc" className="input" inputMode="decimal" value={f.compare} onChange={(e) => set("compare", e.target.value.replace(/[^0-9.]/g, ""))} placeholder="MRP, shown struck out" /></div>
              <div className="field"><label htmlFor="ps">Stock</label><input id="ps" className="input" inputMode="numeric" value={f.stock} onChange={(e) => set("stock", e.target.value.replace(/\D/g, ""))} /></div>
              <div className="field"><label htmlFor="psku">SKU</label><input id="psku" className="input" maxLength={60} value={f.sku} onChange={(e) => set("sku", e.target.value)} /></div>
            </>}
            <div className="field"><label htmlFor="pw">Packed weight (grams) <span className="req">*</span></label><input id="pw" className="input" inputMode="numeric" value={f.weight} onChange={(e) => set("weight", e.target.value.replace(/\D/g, ""))} required /></div>
            <div className="field"><label htmlFor="plow">Low-stock alert at</label><input id="plow" className="input" inputMode="numeric" value={f.lowStockAt} onChange={(e) => set("lowStockAt", e.target.value.replace(/\D/g, ""))} /></div>
          </div>
        </div>
        <div className="card mb12" style={{ padding: 20 }}>
          <h3 style={{ marginBottom: 4 }}>Variants (size, colour…)</h3>
          <p className="small muted" style={{ marginTop: 0 }}>Is this product sold in more than one size, colour, design or material? Tap an option and add its values. Each variant has its own price, stock, SKU and photos. {id && f.variants.length > 0 && <a href={`/portal/store/variants/?product=${id}`}>Edit many variants at once →</a>}</p>
          <VariantEditor value={{ options: f.options, variants: f.variants, optionStyles: f.optionStyles ?? {} }} onChange={(v) => setF((cur) => ({ ...cur, ...v }))}
            photos={f.images} maxVariants={limits.maxVariants} base={{ title: f.title, sku: f.sku, price: f.price, compare: f.compare, weight: f.weight }} />
        </div>
        {f.linked && <div className="card mb12" style={{ padding: 20 }}>
          <h3 style={{ marginBottom: 4 }}>Linked listings (other colours)</h3>
          <p className="small muted" style={{ marginTop: 0 }}>Is another colour or design of this product a separate listing? Link them. Buyers see all colours on each page, and one tap opens that colour&apos;s own listing with its photos and price, like on Amazon or Flipkart.</p>
          <LinkedListingsEditor id={id} title={f.title} image={f.images[0] ?? null} ownOptions={f.options} catalog={catalog} value={f.linked} onChange={(linked) => setF((cur) => ({ ...cur, linked }))} />
        </div>}
        <div className="card mb12" style={{ padding: 20 }}>
          <h3 style={{ marginBottom: 4 }}>Cost per piece</h3>
          <p className="small muted" style={{ marginTop: 0 }}>Used for each order&apos;s profit &amp; loss. Packaging and the other costs are added to every piece sold. Update many products at once from Inventory → Export / Import CSV.</p>
          <div className="grid2">
            {!hasVariants && <div className="field"><label htmlFor="cp">Product / purchase cost (₹)</label><input id="cp" className="input" inputMode="decimal" value={cs.product} onChange={(e) => setCost("product", e.target.value)} placeholder="What one piece costs you" /></div>}
            <div className="field"><label htmlFor="cpk">Packaging (₹)</label><input id="cpk" className="input" inputMode="decimal" value={cs.packaging} onChange={(e) => setCost("packaging", e.target.value)} placeholder="Box, tape, bubble wrap" /></div>
            <div className="field"><label htmlFor="clb">Labour / handling (₹)</label><input id="clb" className="input" inputMode="decimal" value={cs.labour} onChange={(e) => setCost("labour", e.target.value)} placeholder="Packing, quality check" /></div>
            <div className="field"><label htmlFor="cot">Other variable cost (₹)</label><input id="cot" className="input" inputMode="decimal" value={cs.other} onChange={(e) => setCost("other", e.target.value)} placeholder="Freebie, printing" /></div>
            <div className="field"><label htmlFor="cov">Overheads per piece (₹)</label><input id="cov" className="input" inputMode="decimal" value={cs.overhead} onChange={(e) => setCost("overhead", e.target.value)} placeholder="Share of rent, salaries" /></div>
          </div>
          {hasVariants && <p className="tiny muted" style={{ margin: "4px 0 0" }}>With variants, each variant&apos;s purchase cost is set in Inventory; the costs above are added to every variant.</p>}
          <p className="small" style={{ margin: "8px 0 0" }}><b>Total cost per piece: ₹{costTotal.toLocaleString("en-IN", { maximumFractionDigits: 2 })}</b>
            {priceNow > 0 && Number.isFinite(priceNow) && costTotal > 0 && <span className={priceNow - costTotal < 0 ? "red" : "muted"}> · margin before shipping &amp; GST ₹{(priceNow - costTotal).toLocaleString("en-IN", { maximumFractionDigits: 2 })}</span>}</p>
        </div>
        <DetailsCard value={f} onChange={(patch) => setF((cur) => ({ ...cur, ...patch }))} />
        <div className="card mb12" style={{ padding: 20 }}>
          <h3 style={{ marginBottom: 8 }}>Tax & box size</h3>
          <div className="grid3">
            <div className="field"><label htmlFor="phsn">HSN code</label><input id="phsn" className="input" inputMode="numeric" maxLength={8} value={f.hsn} onChange={(e) => set("hsn", e.target.value.replace(/\D/g, ""))} /></div>
            <div className="field"><label htmlFor="pgst">GST rate</label><select id="pgst" className="input select" value={f.taxPercent} onChange={(e) => set("taxPercent", e.target.value)}>{GST.map((g) => <option key={g} value={g}>{g}%</option>)}</select></div>
            <div />
            <div className="field"><label htmlFor="pl">Length (cm)</label><input id="pl" className="input" inputMode="decimal" value={f.lengthCm} onChange={(e) => set("lengthCm", e.target.value.replace(/[^0-9.]/g, ""))} /></div>
            <div className="field"><label htmlFor="pb">Breadth (cm)</label><input id="pb" className="input" inputMode="decimal" value={f.breadthCm} onChange={(e) => set("breadthCm", e.target.value.replace(/[^0-9.]/g, ""))} /></div>
            <div className="field"><label htmlFor="ph">Height (cm)</label><input id="ph" className="input" inputMode="decimal" value={f.heightCm} onChange={(e) => set("heightCm", e.target.value.replace(/[^0-9.]/g, ""))} /></div>
          </div>
          <p className="small muted" style={{ marginTop: 8 }}>Prices include GST. Box size and weight are used for exact courier rates when you ship.</p>
        </div>
        <div className="card mb12" style={{ padding: 20 }}>
          <h3 style={{ marginBottom: 8 }}>Search engines (optional)</h3>
          <div className="field"><label htmlFor="sl">Page link</label><div className="small muted" style={{ marginBottom: 4 }}>/s/{storeSlug}/products/<b>{f.slug || "auto-from-name"}</b>/</div><input id="sl" className="input" maxLength={80} value={f.slug} onChange={(e) => set("slug", e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))} placeholder="Leave empty to create from the name" /></div>
          <div className="field" style={{ marginTop: 10 }}><label htmlFor="sti">SEO title</label><input id="sti" className="input" maxLength={70} value={f.seoTitle} onChange={(e) => set("seoTitle", e.target.value)} /></div>
          <div className="field" style={{ marginTop: 10 }}><label htmlFor="sde">SEO description</label><textarea id="sde" className="input" rows={2} maxLength={160} value={f.seoDescription} onChange={(e) => set("seoDescription", e.target.value)} /></div>
        </div>
      </div>
      <div className="sticky-side">
        <div className="card mb12" style={{ padding: 16 }}>
          <div className="field"><label htmlFor="pst">Status</label>
            <select id="pst" className="input select" value={f.status} onChange={(e) => set("status", e.target.value as ProductFormValue["status"])}><option value="active">Active (visible)</option><option value="draft">Draft (hidden)</option>{id && <option value="archived">Archived</option>}</select></div>
          <div className="field" style={{ marginTop: 10 }}><label htmlFor="pca">Category</label>
            <select id="pca" className="input select" value={f.categoryId} onChange={(e) => set("categoryId", e.target.value)}><option value="">No category</option>{cats.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
            {newCat === null ? <button type="button" className="link small" style={{ marginTop: 6 }} onClick={() => setNewCat("")}>+ New category</button>
              : <div className="row" style={{ gap: 6, marginTop: 6 }}><input className="input" style={{ flex: 1, minWidth: 0 }} autoFocus maxLength={60} placeholder="Category name" aria-label="New category name" value={newCat} onChange={(e) => setNewCat(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void addCat(); } else if (e.key === "Escape") setNewCat(null); }} />
                <button type="button" className="btn btn-outline btn-sm" disabled={newCat.trim().length < 2} onClick={() => void addCat()}>Add</button></div>}</div>
          <label className="row" style={{ gap: 8, marginTop: 12, fontWeight: 500 }}><input type="checkbox" checked={f.featured} onChange={(e) => set("featured", e.target.checked)} /> Show in Featured products</label>
          {catalog.length > 0 && <AddonPicker catalog={catalog.filter((c) => c.id !== id && c.status !== "archived")} value={f.addonIds ?? []} onChange={(v) => set("addonIds", v)} />}
          <Msg m={msg} />
          <button className="btn btn-orange" style={{ width: "100%", marginTop: 14 }} disabled={busy}>{busy ? "Saving…" : id ? "Save product" : "Add product"}</button>
          {id && f.status !== "archived" && <button type="button" className="btn btn-outline" style={{ width: "100%", marginTop: 8 }} onClick={archive}>Archive</button>}
        </div>
      </div>
      <style>{`@media (max-width:900px){.os-pform{grid-template-columns:1fr!important}}`}</style>
    </form>
  );
}

/** Filters (attributes) + product page sections. Empty fields are not shown to buyers. */
function DetailsCard({ value, onChange }: { value: ProductFormValue; onChange: (p: Partial<ProductFormValue>) => void }) {
  const attrs = value.attributes ?? [];
  const d = value.details ?? NO_DETAILS;
  const setD = (p: Partial<typeof d>) => onChange({ details: { ...d, ...p } });
  const area = (k: "highlights" | "usage" | "inBox" | "care" | "warranty", label: string, hint: string, rows = 3) => (
    <div className="field" style={{ marginTop: 10 }}><label htmlFor={`pdx-${k}`}>{label}</label>
      <textarea id={`pdx-${k}`} className="input" rows={rows} maxLength={k === "usage" ? 3000 : k === "care" ? 2000 : 1000} value={d[k]} onChange={(e) => setD({ [k]: e.target.value })} placeholder={hint} /></div>
  );
  return (
    <div className="card mb12" style={{ padding: 20 }}>
      <h3 style={{ marginBottom: 4 }}>Details &amp; filters</h3>
      <p className="small muted" style={{ margin: "0 0 10px" }}>Attributes become shop filters for this category (e.g. Finish, Material, Size for taps; Surface, Pack size for cleaners) and show under Specifications. To sell different sizes or colours, use Variants above.</p>
      <datalist id="attr-names">{ATTR_SUGGEST.map((x) => <option key={x} value={x} />)}</datalist>
      {attrs.map((a, i) => (
        <div key={i} className="row" style={{ gap: 6, marginBottom: 6 }}>
          <input className="input" list="attr-names" placeholder="Name (e.g. Finish)" aria-label={`Attribute ${i + 1} name`} maxLength={30} value={a.name} onChange={(e) => onChange({ attributes: attrs.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })} />
          <input className="input" placeholder="Value (e.g. Chrome)" aria-label={`Attribute ${i + 1} value`} maxLength={60} value={a.value} onChange={(e) => onChange({ attributes: attrs.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) })} />
          <button type="button" className="icon-btn" aria-label={`Remove attribute ${i + 1}`} onClick={() => onChange({ attributes: attrs.filter((_, j) => j !== i) })}><Trash2 size={16} /></button>
        </div>
      ))}
      {attrs.length < 12 && <button type="button" className="btn btn-outline btn-sm" onClick={() => onChange({ attributes: [...attrs, { name: "", value: "" }] })}>+ Add attribute</button>}
      {area("highlights", "Key benefits (one per line)", "Rust-proof brass body\nCeramic disc cartridge — drip free", 3)}
      <div className="field" style={{ marginTop: 10 }}><label>Specifications</label>
        {d.specs.map((x, i) => (
          <div key={i} className="row" style={{ gap: 6, marginBottom: 6 }}>
            <input className="input" placeholder="e.g. Body" aria-label={`Specification ${i + 1} label`} maxLength={40} value={x.label} onChange={(e) => setD({ specs: d.specs.map((y, j) => (j === i ? { ...y, label: e.target.value } : y)) })} />
            <input className="input" placeholder="e.g. Brass, 1.2 kg" aria-label={`Specification ${i + 1} value`} maxLength={200} value={x.value} onChange={(e) => setD({ specs: d.specs.map((y, j) => (j === i ? { ...y, value: e.target.value } : y)) })} />
            <button type="button" className="icon-btn" aria-label={`Remove specification ${i + 1}`} onClick={() => setD({ specs: d.specs.filter((_, j) => j !== i) })}><Trash2 size={16} /></button>
          </div>
        ))}
        {d.specs.length < 20 && <button type="button" className="btn btn-outline btn-sm" onClick={() => setD({ specs: [...d.specs, { label: "", value: "" }] })}>+ Add specification</button>}
      </div>
      {area("usage", "How to use / installation", "Steps or tips for using the product")}
      {area("inBox", "What's in the box", "1 tap, 2 wall flanges, Teflon tape", 2)}
      {area("care", "Care", "Wipe with a soft dry cloth; no acid cleaners", 2)}
      {area("warranty", "Warranty", "5-year warranty against manufacturing defects", 2)}
    </div>
  );
}

/** Pick up to 6 compatible add-ons (e.g. Overhead shower → Shower arm). Shown with the buy buttons and in the cart. */
function AddonPicker({ catalog, value, onChange }: { catalog: CatalogItem[]; value: string[]; onChange: (v: string[]) => void }) {
  const [q, setQ] = useState("");
  const byId = new Map(catalog.map((c) => [c.id, c]));
  const term = q.trim().toLowerCase();
  const hits = term ? catalog.filter((c) => !value.includes(c.id) && `${c.title} ${c.sku ?? ""}`.toLowerCase().includes(term)).slice(0, 8) : [];
  return (
    <div className="field" style={{ marginTop: 14 }}>
      <label htmlFor="paddon">Frequently bought together</label>
      <p className="tiny muted" style={{ margin: "0 0 6px" }}>Compatible add-ons shown next to Buy and in the cart (max 6). Example: shower arm for an overhead shower.</p>
      {value.length > 0 && <div className="row wrap" style={{ gap: 6, marginBottom: 6 }}>{value.map((id) => {
        const c = byId.get(id);
        return <span key={id} className="chip c-draft" style={{ display: "inline-flex", gap: 4, alignItems: "center" }}>{c ? c.title : "Removed product"}{c && c.status !== "active" ? " (hidden)" : ""}<button type="button" className="link" aria-label={`Remove ${c?.title ?? "add-on"}`} onClick={() => onChange(value.filter((x) => x !== id))}>×</button></span>;
      })}</div>}
      {value.length < 6 && <input id="paddon" className="input" placeholder="Search product name or SKU" value={q} onChange={(e) => setQ(e.target.value)} autoComplete="off" />}
      {hits.length > 0 && <ul className="plain-list" style={{ border: "1px solid var(--line, #e5e7eb)", borderRadius: 8, marginTop: 4, maxHeight: 220, overflow: "auto" }}>{hits.map((c) => (
        <li key={c.id}><button type="button" className="link" style={{ display: "block", width: "100%", textAlign: "left", padding: "6px 10px" }} onClick={() => { onChange([...value, c.id]); setQ(""); }}>{c.title}{c.sku ? <span className="tiny muted"> · {c.sku}</span> : null}{c.status !== "active" ? <span className="tiny muted"> · {c.status}</span> : null}</button></li>
      ))}</ul>}
    </div>
  );
}

export function CategoryManager({ categories }: { categories: Array<Cat & { count: number }> }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(null);
  async function add(e: React.FormEvent) {
    e.preventDefault();
    const r = await api("POST", "/api/portal/store/categories", { name });
    if (!r.ok) { setMsg({ err: r.error }); return; }
    setName(""); setMsg(null); router.refresh();
  }
  async function del(c: Cat) {
    if (!confirm(`Delete category "${c.name}"? Its products stay, without a category.`)) return;
    const r = await api("DELETE", `/api/portal/store/categories?id=${encodeURIComponent(c.id)}`);
    if (!r.ok) setMsg({ err: r.error }); else router.refresh();
  }
  return (
    <div className="card" style={{ padding: 16 }}>
      <h3 style={{ fontSize: 14, marginBottom: 8 }}>Categories</h3>
      <ul style={{ listStyle: "none", padding: 0, margin: "0 0 10px", display: "grid", gap: 4 }}>
        {categories.map((c) => <li key={c.id} className="row between" style={{ alignItems: "center" }}><span>{c.name} <span className="tiny muted">({c.count})</span></span><button className="os-ic" onClick={() => del(c)} aria-label={`Delete ${c.name}`}><Trash2 size={14} /></button></li>)}
        {!categories.length && <li className="small muted">No categories yet.</li>}
      </ul>
      <form className="row" style={{ gap: 6 }} onSubmit={add}>
        <label htmlFor="newcat" className="sr-only">New category</label>
        <input id="newcat" className="input" placeholder="New category" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
        <button className="btn btn-outline btn-sm" disabled={name.trim().length < 2}>Add</button>
      </form>
      <Msg m={msg} />
    </div>
  );
}
