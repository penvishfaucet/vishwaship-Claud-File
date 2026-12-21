"use client";
import { CheckCircle2, Menu, Minus, Plus, Search, ShoppingBag, Star, Trash2, Truck, User, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { BUY_ACTIVE, MAX_QTY, addToCart, captureAttribution, cartCount, clearBuyNow, clearCart, openCart, readCart, setBuyNow, useCartState, writeCart } from "./cart";
import { MiniRow, type RecData, bestMinis, pickAddons } from "./CartDrawer";
import type { SfLinked, SfOptionStyles, SfVariant } from "./types";
export { useCartState };

import { rupees } from "@/lib/store-themes";
import { sized } from "@/lib/store-img";

const useCart = (store: string) => useCartState(store) ?? [];

export function HeaderNav({ store, base, links, keep = "" }: { store: string; base: string; links: Array<{ href: string; label: string }>; keep?: string }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState(false);
  const n = cartCount(useCart(store));
  return (
    <>
      <nav className={`sf-nav${open ? " open" : ""}`} aria-label="Store">
        {links.map((l) => <a key={l.href} href={l.href} onClick={() => setOpen(false)}>{l.label}</a>)}
      </nav>
      <div className="sf-icons">
        <button className="sf-ic" aria-label="Search products" aria-expanded={search} onClick={() => setSearch(!search)}><Search size={20} aria-hidden /></button>
        <a className="sf-ic sf-hide-sm" href={`${base}/track/${keep}`} aria-label="Track order" title="Track order"><Truck size={20} aria-hidden /></a>
        <a className="sf-ic sf-hide-sm" href={`${base}/account/${keep}`} aria-label="My account" title="My account"><User size={20} aria-hidden /></a>
        <a className="sf-cart" data-no-transition href={`${base}/cart/${keep}`} aria-label={`Cart, ${n} item${n === 1 ? "" : "s"}`} onClick={(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); window.dispatchEvent(new CustomEvent("sf-cart-open", { detail: { store, browse: true } })); }}>
          <ShoppingBag size={20} aria-hidden />{n > 0 && <span className="n">{n}</span>}
        </a>
        <button className="sf-menu-btn" aria-label={open ? "Close menu" : "Open menu"} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <X size={22} /> : <Menu size={22} />}</button>
      </div>
      {search && <SearchBox store={store} base={base} keep={keep} onClose={() => setSearch(false)} />}
    </>
  );
}

/** Photos: swipe on phones (scroll-snap), arrows + thumbnails on desktop, tap/click to zoom full screen. */
/** Header search with live suggestions (name / SKU). Enter or "Search" opens the full results page. */
function SearchBox({ store, base, keep, onClose }: { store: string; base: string; keep: string; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<Array<{ title: string; slug: string; image: string | null }>>([]);
  const [active, setActive] = useState(-1);
  useEffect(() => {
    const term = q.trim();
    if (term.length < 2) { setItems([]); return; }
    const ctl = new AbortController();
    const t = setTimeout(() => {
      fetch(`/api/store/${store}/search/?q=${encodeURIComponent(term)}`, { signal: ctl.signal }).then((r) => (r.ok ? r.json() : { items: [] }))
        .then((j) => { setItems(Array.isArray(j.items) ? j.items : []); setActive(-1); }).catch(() => {});
    }, 220);
    return () => { clearTimeout(t); ctl.abort(); };
  }, [q, store]);
  const keepQ = keep ? `&${keep.slice(1)}` : "";
  return (
    <form className="sf-search" role="search" action={`${base}/shop/`} method="get"
      onKeyDown={(e) => {
        if (e.key === "Escape") { if (q) setQ(""); else onClose(); }
        if (e.key === "ArrowDown" && items.length) { e.preventDefault(); setActive((a) => Math.min(items.length - 1, a + 1)); }
        if (e.key === "ArrowUp" && items.length) { e.preventDefault(); setActive((a) => Math.max(-1, a - 1)); }
        if (e.key === "Enter" && active >= 0 && items[active]) { e.preventDefault(); window.location.href = `${base}/products/${items[active].slug}/${keep}`; }
      }}>
      {keep && [...new URLSearchParams(keep.slice(1)).entries()].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <label htmlFor="sfq" className="sr-only">Search products</label>
      <div className="sf-search-in">
        <input id="sfq" name="q" className="sf-input" placeholder="Search products" autoFocus maxLength={60} autoComplete="off" value={q} onChange={(e) => setQ(e.target.value)}
          role="combobox" aria-expanded={items.length > 0} aria-controls="sfq-list" aria-activedescendant={active >= 0 ? `sfq-${active}` : undefined} aria-autocomplete="list" />
        {q && <button type="button" className="sf-search-x" onClick={() => setQ("")} aria-label="Clear search"><X size={16} /></button>}
        {items.length > 0 && (
          <ul id="sfq-list" className="sf-suggest" role="listbox">
            {items.map((it, k) => (
              <li key={it.slug} id={`sfq-${k}`} role="option" aria-selected={k === active} className={k === active ? "on" : ""}>
                <a href={`${base}/products/${it.slug}/${keep}`}>{it.image ? <img src={sized(it.image, 128)} alt="" width={36} height={36} /> : <span className="ph" />}<span>{it.title}</span></a>
              </li>
            ))}
            <li role="option" aria-selected={false}><a className="all" href={`${base}/shop/?q=${encodeURIComponent(q.trim())}${keepQ}`}>See all results for “{q.trim()}”</a></li>
          </ul>
        )}
      </div>
      <button className="sf-btn">Search</button>
    </form>
  );
}

export { ProductGallery } from "./ProductGallery";

/** Records UTM / click ids from the landing URL once per visit (for ad attribution at checkout). */
export function AttributionCapture({ store }: { store: string }) {
  useEffect(() => { captureAttribution(store); }, [store]);
  return null;
}

type AddProduct = { id: string; slug: string; title: string; image: string | null; images?: string[]; pricePaise: number; comparePaise: number | null; inStock: boolean; options: string[]; variants: SfVariant[]; optionStyles?: SfOptionStyles; sku?: string | null; linked?: string[] };
const offPct = (price: number, compare: number | null) => (compare && compare > price ? Math.round((1 - price / compare) * 100) : 0);
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

const PICK = "sf-pick";
type Pick = { id: string; sel: Record<string, string> };
const readPick = (): Pick | null => { try { const x = JSON.parse(sessionStorage.getItem(PICK) ?? "null") as Pick | null; return x?.id && x.sel ? x : null; } catch { return null; } };
const savePick = (id: string, options: string[], sel: string[]) => { try { sessionStorage.setItem(PICK, JSON.stringify({ id, sel: Object.fromEntries(options.map((o, i) => [o.toLowerCase(), (sel[i] ?? "").toLowerCase()])) })); } catch { /* private mode */ } };

/**
 * Linked listings: the same item in other colours / designs, each its own listing. One tap opens that listing. The pages are fetched
 * ahead when the buyer points at or touches a photo (browsers that support it), so the change feels immediate.
 */
export function LinkedListings({ linked, current, base, q }: { linked: SfLinked; current: string; base: string; q: string }) {
  const [hover, setHover] = useState<string | null>(null);
  const href = (slug: string) => `${base}/products/${slug}/${q}`;
  const others = linked.items.filter((x) => x.id !== current).map((x) => href(x.slug)).join(" ");
  useEffect(() => {
    if (!HTMLScriptElement.supports?.("speculationrules")) return;
    const s = document.createElement("script");
    s.type = "speculationrules";
    s.textContent = JSON.stringify({ prefetch: [{ source: "list", urls: others.split(" "), eagerness: "moderate" }] });
    document.head.appendChild(s);
    return () => s.remove();
  }, [others]);
  const now = linked.items.find((x) => x.id === current);
  return (
    <div className="sf-linked" role="group" aria-label={linked.option}>
      <div className="sf-note">{linked.option}: <b style={{ color: "var(--sf-text)" }}>{hover ?? now?.value}</b></div>
      <div className="sf-vvals image">
        {linked.items.map((x) => {
          const on = x.id === current;
          return (
            <a key={x.id} href={href(x.slug)} className={`sf-vval th${on ? " on" : ""}${x.inStock ? "" : " oos"}`} aria-current={on ? "page" : undefined} aria-label={`${linked.option} ${x.value}${x.inStock ? "" : ", out of stock"}`} title={x.title}
              onClick={(e) => { if (on) e.preventDefault(); }} onMouseEnter={() => setHover(x.value)} onMouseLeave={() => setHover(null)}>
              {x.image ? <img src={sized(x.image, 128)} alt="" /> : <span className="ph">{x.value.slice(0, 2)}</span>}
              <small>{x.value}</small><small className="p">{x.inStock ? rupees(x.pricePaise) : "Sold out"}</small>
            </a>
          );
        })}
      </div>
    </div>
  );
}

/**
 * Buy box: variant picker (buttons, colour swatches, photo thumbnails or dropdown, as the merchant chose), live price /
 * MRP / % off / SKU / stock message, quantity, Add to cart and Buy now. Combinations that do not exist are disabled;
 * out-of-stock ones can be picked (to see them) but not bought. ?variant=<id> in the link pre-selects that variant
 * (Meta catalogue ads link to it). The server re-checks price and stock at checkout, so nothing here is trusted.
 */
export function AddToCart({ store, base, product }: { store: string; base: string; product: AddProduct }) {
  const [qty, setQty] = useState(1);
  const [toast, setToast] = useState("");
  const hasVariants = product.options.length > 0;
  const firstAvail = product.variants.find((v) => v.inStock) ?? product.variants[0];
  const [sel, setSel] = useState<string[]>(firstAvail?.values ?? []);
  const buyRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  // a link to one variant (catalogue ads, shared links) opens with it chosen
  useEffect(() => {
    const id = new URLSearchParams(window.location.search).get("variant");
    const v = id ? product.variants.find((x) => x.id === id) : null;
    if (v) { setSel(v.values); return; }
    // came from a linked listing (other colour): keep the size the buyer had picked there
    const was = readPick();
    if (!was || was.id === product.id || !product.linked?.includes(was.id)) return;
    const like = product.variants.find((x) => product.options.every((o, i) => was.sel[o.toLowerCase()] === (x.values[i] ?? "").toLowerCase()));
    if (like) setSel(like.values);
  }, [product.variants]); // eslint-disable-line react-hooks/exhaustive-deps
  // phones: once the buy buttons scroll away, a slim bar with price + buttons stays at the bottom
  useEffect(() => {
    const el = buyRef.current; if (!el || typeof IntersectionObserver === "undefined") return;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting && e.boundingClientRect.top < 0), { threshold: 0 });
    io.observe(el); return () => io.disconnect();
  }, []);
  const find = (vals: string[]) => product.variants.find((v) => v.values.length === vals.length && v.values.every((x, i) => same(x, vals[i] ?? "")));
  const variant = hasVariants ? find(sel) ?? null : null;
  // the gallery shows the chosen variant's own photos (or its one photo), else the product photos
  const gKey = variant ? `${variant.id}` : "";
  useEffect(() => {
    if (!hasVariants) return;
    window.dispatchEvent(new CustomEvent("sf-variant-gallery", { detail: { images: variant?.images?.length ? variant.images : null, image: variant?.image ?? null } }));
  }, [gKey]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!product.inStock) return <p className="sf-oos" style={{ fontSize: 15, margin: "20px 0" }}>Currently out of stock</p>;
  const price = variant?.pricePaise ?? product.pricePaise;
  const compare = variant ? variant.comparePaise : product.comparePaise;
  const canBuy = !hasVariants || !!variant?.inStock;
  const left = variant?.left ?? null;
  function add(go: boolean) {
    if (!canBuy) { setToast(variant ? "This option is out of stock" : `Choose ${product.options.join(" / ").toLowerCase()} first`); setTimeout(() => setToast(""), 2200); return; }
    const line = { productId: product.id, variantId: variant?.id ?? null, variantTitle: variant?.title ?? null, slug: product.slug, title: product.title, image: variant?.image ?? product.image, pricePaise: price };
    // Buy now: only this item goes to checkout; whatever is already in the cart stays there
    if (go) { setBuyNow(store, line, qty); window.location.href = `${base}/checkout/?buy=1`; return; }
    addToCart(store, line, qty);
    openCart(store);
  }
  const styleOf = (opt: string) => product.optionStyles?.[opt] ?? { style: "buttons" as const, swatches: {} as Record<string, string> };
  const pct = offPct(price, compare);
  return (
    <>
      {hasVariants && (
        <div className="sf-vpick">
          <div className="sf-price" aria-live="polite">
            <b style={{ fontSize: 24 }}>{rupees(price)}</b>
            {pct > 0 && <><s>{rupees(compare!)}</s><span className="off">{pct}% off</span></>}
            <span className="sf-note" style={{ flexBasis: "100%" }}>Inclusive of all taxes{variant?.sku ? <> · SKU <span className="mono">{variant.sku}</span></> : null}</span>
          </div>
          {product.options.map((opt, oi) => {
            const values = [...new Map(product.variants.map((v) => v.values[oi]).filter(Boolean).map((v) => [v.toLowerCase(), v])).values()];
            const st = styleOf(opt);
            const pick = (val: string) => {
              let next = sel.map((s, i) => (i === oi ? val : s));
              // no such combination: switch to the closest one that has this value (prefer in stock)
              if (!find(next)) { const alt = product.variants.filter((v) => same(v.values[oi] ?? "", val)).sort((a, b) => Number(b.inStock) - Number(a.inStock))[0]; if (alt) next = alt.values; }
              setSel(next);
              if (product.linked) savePick(product.id, product.options, next);
            };
            const info = (val: string) => { const v = find(sel.map((s, i) => (i === oi ? val : s))); return { exists: !!v || product.variants.some((x) => same(x.values[oi] ?? "", val)), inStock: !!v?.inStock, exact: v }; };
            if (st.style === "dropdown") {
              return (
                <div key={opt} className="sf-vopt">
                  <label className="sf-note" htmlFor={`vo-${oi}`}>{opt}</label>
                  <select id={`vo-${oi}`} className="sf-select" value={values.find((v) => same(v, sel[oi] ?? "")) ?? ""} onChange={(e) => pick(e.target.value)}>
                    {values.map((val) => { const x = info(val); return <option key={val} value={val} disabled={!x.exists}>{val}{x.exact && !x.inStock ? " — out of stock" : ""}</option>; })}
                  </select>
                </div>
              );
            }
            return (
              <fieldset key={opt} className="sf-vopt">
                <legend className="sf-note">{opt}: <b style={{ color: "var(--sf-text)" }}>{sel[oi]}</b></legend>
                <div className={`sf-vvals ${st.style}`}>
                  {values.map((val) => {
                    const x = info(val);
                    const on = same(sel[oi] ?? "", val);
                    const cls = `sf-vval${on ? " on" : ""}${x.exact && !x.inStock ? " oos" : ""}${!x.exists ? " na" : ""}`;
                    const label = `${opt} ${val}${x.exact && !x.inStock ? ", out of stock" : ""}`;
                    if (st.style === "swatch") {
                      const col = st.swatches[val] ?? null;
                      return <button key={val} type="button" className={`${cls} sw`} aria-pressed={on} aria-label={label} title={val} disabled={!x.exists} onClick={() => pick(val)}><span style={{ background: col ?? "var(--sf-soft)" }}>{col ? "" : val.slice(0, 2)}</span></button>;
                    }
                    if (st.style === "image") {
                      const v = product.variants.find((y) => same(y.values[oi] ?? "", val) && (y.images?.[0] || y.image));
                      const src = v?.images?.[0] ?? v?.image ?? product.image;
                      return <button key={val} type="button" className={`${cls} th`} aria-pressed={on} aria-label={label} title={val} disabled={!x.exists} onClick={() => pick(val)}>{src ? <img src={sized(src, 128)} alt="" loading="lazy" /> : <span>{val}</span>}<small>{val}</small></button>;
                    }
                    return <button key={val} type="button" className={cls} aria-pressed={on} aria-label={label} disabled={!x.exists} onClick={() => pick(val)}>{val}</button>;
                  })}
                </div>
              </fieldset>
            );
          })}
          {!variant ? <p className="sf-oos" style={{ margin: 0 }}>This combination is not available</p>
            : !variant.inStock ? <p className="sf-oos" style={{ margin: 0 }}>This option is out of stock. Choose another.</p>
            : left ? <p className="sf-low" style={{ margin: 0 }}>Only {left} left</p>
            : <p className="sf-instock" style={{ margin: 0 }}>In stock</p>}
        </div>
      )}
      <div className="sf-buy" ref={buyRef}>
        <div className="sf-qty" role="group" aria-label="Quantity">
          <button onClick={() => setQty(Math.max(1, qty - 1))} aria-label="Decrease quantity"><Minus size={16} /></button>
          <span aria-live="polite">{qty}</span>
          <button onClick={() => setQty(Math.min(MAX_QTY, left ?? MAX_QTY, qty + 1))} aria-label="Increase quantity"><Plus size={16} /></button>
        </div>
        <button className="sf-btn" onClick={() => add(false)} disabled={!canBuy}>Add to cart</button>
        <button className="sf-btn ghost" onClick={() => add(true)} disabled={!canBuy}>Buy now</button>
      </div>
      {toast && <div className="sf-toast" role="status">{toast}</div>}
      <div className={`sf-stickybuy${stuck ? " on" : ""}`} aria-hidden={!stuck}>
        <div className="p"><b>{rupees(price)}</b>{variant?.title && <span>{variant.title}</span>}</div>
        <button className="sf-btn" onClick={() => add(false)} tabIndex={stuck ? 0 : -1} disabled={!canBuy}>Add to cart</button>
        <button className="sf-btn ghost" onClick={() => add(true)} tabIndex={stuck ? 0 : -1} disabled={!canBuy}>Buy now</button>
      </div>
    </>
  );
}

export function CartView({ store, base, checkout, data }: { store: string; base: string; checkout: { codEnabled: boolean; shippingFeePaise: number; freeShippingAbovePaise: number; ready: boolean; demo: boolean }; data?: RecData }) {
  const state = useCartState(store);
  // a WhatsApp reminder link (?r=…) puts the buyer's saved cart back, priced today, then the link is tidied away
  const [restoring, setRestoring] = useState(false);
  useEffect(() => {
    const r = new URLSearchParams(window.location.search).get("r");
    if (!r) return;
    setRestoring(true);
    fetch(`/api/store/${store}/cart/?r=${encodeURIComponent(r)}`).then((x) => x.json()).then((j) => {
      if (Array.isArray(j.lines) && j.lines.length) writeCart(store, j.lines);
    }).catch(() => null).finally(() => {
      setRestoring(false);
      const u = new URL(window.location.href); u.searchParams.delete("r"); window.history.replaceState(null, "", u.toString());
    });
  }, [store]);
  if (state === null || restoring) return <p className="sf-note" role="status">Loading your cart…</p>;
  const lines = state;
  const set = (id: string, qty: number) => writeCart(store, readCart(store).flatMap((l) => (l.id !== id ? [l] : qty > 0 ? [{ ...l, qty: Math.min(MAX_QTY, qty) }] : [])));
  if (!lines.length) {
    const best = data ? bestMinis(data, 4) : [];
    return <div className="sf-empty"><p>Your cart is empty.</p><a className="sf-btn" href={`${base}/shop/`}>Continue shopping</a>
      {best.length > 0 && <div className="sf-recs" style={{ maxWidth: 520, margin: "24px auto 0", textAlign: "left" }}><h3>Best sellers</h3>{best.map((p) => <MiniRow key={p.id} store={store} base={base} p={p} list="cart_best_sellers" />)}</div>}</div>;
  }
  const addons = data ? pickAddons(lines, data, 3) : [];
  const sub = lines.reduce((s, l) => s + l.pricePaise * l.qty, 0);
  const ship = checkout.freeShippingAbovePaise > 0 && sub >= checkout.freeShippingAbovePaise ? 0 : checkout.shippingFeePaise;
  return (
    <div className="sf-cartgrid">
      <div className="sf-cartlist">
        {lines.map((l) => (
          <div className="sf-line" key={l.id}>
            {l.image ? <img src={sized(l.image, 256)} alt="" /> : <span />}
            <div>
              <a href={`${base}/products/${l.slug}/`} style={{ fontWeight: 600 }}>{l.title}</a>{l.variantTitle && <div className="sf-note">{l.variantTitle}</div>}
              <div className="sf-note">{rupees(l.pricePaise)} each</div>
              <div className="sf-qty" style={{ marginTop: 8 }} role="group" aria-label={`Quantity for ${l.title}`}>
                <button onClick={() => set(l.id, l.qty - 1)} aria-label="Decrease quantity"><Minus size={14} /></button>
                <span>{l.qty}</span>
                <button onClick={() => set(l.id, l.qty + 1)} aria-label="Increase quantity"><Plus size={14} /></button>
              </div>
            </div>
            <div style={{ textAlign: "right" }}>
              <b>{rupees(l.pricePaise * l.qty)}</b>
              <div><button className="sf-link" onClick={() => set(l.id, 0)} aria-label={`Remove ${l.title}`}><Trash2 size={14} style={{ verticalAlign: "-2px" }} /> Remove</button></div>
            </div>
          </div>
        ))}
        {addons.length > 0 && <div className="sf-recs"><h3>Complete your purchase</h3>{addons.map((p) => <MiniRow key={p.id} store={store} base={base} p={p} list="cart_addons" />)}</div>}
      </div>
      <aside className="sf-summary" aria-label="Order summary">
        <div className="row"><span>Subtotal</span><b>{rupees(sub)}</b></div>
        <div className="row"><span>Shipping</span><span>{ship ? rupees(ship) : "Free"}</span></div>
        <div className="row" style={{ borderTop: "1px solid var(--sf-line)", paddingTop: 10 }}><span>Total</span><b>{rupees(sub + ship)}</b></div>
        {checkout.codEnabled && <p className="sf-note" style={{ margin: 0 }}>Cash on Delivery available</p>}
        {checkout.ready ? <a className="sf-btn" href={`${base}/checkout/`}>Checkout</a> : <button className="sf-btn" disabled>Checkout</button>}
        {!checkout.ready && <p className="sf-note" style={{ margin: 0 }}>{checkout.demo ? "This is a demo store — orders can't be placed here." : "Checkout works once the store is published."}</p>}
        <p className="sf-note" style={{ margin: 0 }}>Final price, shipping and discounts are confirmed at checkout.</p>
      </aside>
    </div>
  );
}

/** Top bar while a sale runs, with a live "ends in" countdown. Hides itself when the sale ends. */
export function SaleBar({ text, endsAt }: { text: string; endsAt: string }) {
  const end = new Date(endsAt).getTime();
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => { setNow(Date.now()); const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);
  const left = now === null ? null : end - now;
  if (left !== null && left <= 0) return null;
  let label = "";
  if (left !== null) {
    const d = Math.floor(left / 86400_000), h = Math.floor((left % 86400_000) / 3600_000), m = Math.floor((left % 3600_000) / 60_000), s = Math.floor((left % 60_000) / 1000);
    label = d > 0 ? `${d}d ${h}h ${m}m` : `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return <div className="sf-salebar" role="status">{text}{label && <> · ends in <b>{label}</b></>}</div>;
}

const PIN_KEY = "sf_pin";
/** "Delivery by Tue, 25 Nov" for the buyer's pincode. Remembers the pincode in this browser only. */
export function DeliveryCheck({ store, demo }: { store: string; demo?: boolean }) {
  const [pin, setPin] = useState("");
  const [busy, setBusy] = useState(false);
  const [res, setRes] = useState<{ ok: boolean; text: string; cod?: boolean } | null>(null);
  async function check(p = pin) {
    if (!/^[1-9]\d{5}$/.test(p)) { setRes({ ok: false, text: "Enter a valid 6-digit pincode" }); return; }
    if (demo) { setRes({ ok: true, text: "Delivery in 3-5 days (demo)", cod: true }); return; }
    setBusy(true);
    try {
      const r = await fetch(`/api/store/${store}/edd/?pin=${p}`);
      const j = await r.json();
      if (!r.ok) setRes({ ok: false, text: j?.error?.message ?? "Could not check right now" });
      else if (!j.serviceable) setRes({ ok: false, text: "Sorry, we don't deliver to this pincode yet" });
      else {
        const d = new Date(`${j.date}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
        setRes({ ok: true, text: `Delivery by ${d} (in ${j.days} ${j.days === 1 ? "day" : "days"})`, cod: j.cod });
        try { localStorage.setItem(PIN_KEY, p); } catch { /* private mode */ }
      }
    } catch { setRes({ ok: false, text: "Could not check right now" }); }
    setBusy(false);
  }
  useEffect(() => {
    let saved = "";
    try { saved = localStorage.getItem(PIN_KEY) ?? ""; } catch { /* private mode */ }
    if (/^[1-9]\d{5}$/.test(saved)) { setPin(saved); void check(saved); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div className="sf-edd">
      <b style={{ display: "flex", gap: 6, alignItems: "center" }}><Truck size={16} aria-hidden /> Check delivery date</b>
      <form onSubmit={(e) => { e.preventDefault(); void check(); }}>
        <label htmlFor="sf-pin" className="sr-only">Pincode</label>
        <input id="sf-pin" className="sf-input" inputMode="numeric" maxLength={6} placeholder="Enter pincode" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, ""))} />
        <button className="sf-btn ghost" disabled={busy}>{busy ? "Checking…" : "Check"}</button>
      </form>
      {res && (res.ok
        ? <div role="status"><div className="ok"><CheckCircle2 size={16} aria-hidden /> {res.text}</div>{res.cod !== undefined && <div className="sf-note">{res.cod ? "Cash on Delivery available" : "Prepaid only for this pincode"}</div>}</div>
        : <div className="no" role="status">{res.text}</div>)}
    </div>
  );
}

/** Write a review. Published at once; mobile (optional) only checks for a "Verified buyer" badge. */
export function ReviewForm({ store, productId, demo }: { store: string; productId: string; demo?: boolean }) {
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ rating: 0, title: "", body: "", name: "", mobile: "", website: "" });
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(null);
  if (demo) return <p className="sf-note">Reviews can be written on real stores.</p>;
  if (!open) return <button className="sf-btn ghost" onClick={() => setOpen(true)}>Write a review</button>;
  async function send(e: React.FormEvent) {
    e.preventDefault();
    if (!f.rating) { setMsg({ err: "Pick a star rating" }); return; }
    setBusy(true); setMsg(null);
    const r = await fetch(`/api/store/${store}/reviews/`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...f, productId }) });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) { setMsg({ err: j?.error?.message ?? "Could not post your review" }); return; }
    setMsg({ ok: j.verified ? "Thanks! Your review is live with a Verified buyer badge." : "Thanks! Your review is live." });
    setTimeout(() => window.location.reload(), 1200);
  }
  return (
    <form className="sf-rv-form" onSubmit={send}>
      <div><span className="sf-note">Your rating</span>
        <div className="sf-rate" role="radiogroup" aria-label="Rating">{[1, 2, 3, 4, 5].map((k) => (
          <button type="button" key={k} role="radio" aria-checked={f.rating === k} aria-label={`${k} star${k > 1 ? "s" : ""}`} className={k <= f.rating ? "on" : ""} onClick={() => setF({ ...f, rating: k })}><Star size={26} fill="currentColor" aria-hidden /></button>
        ))}</div></div>
      <label className="sr-only" htmlFor="rv-title">Title</label>
      <input id="rv-title" className="sf-input" placeholder="Title (optional)" maxLength={80} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} />
      <label className="sr-only" htmlFor="rv-body">Review</label>
      <textarea id="rv-body" className="sf-input" rows={4} placeholder="What did you like or dislike?" maxLength={1500} required value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
        <label className="sr-only" htmlFor="rv-name">Your name</label>
        <input id="rv-name" className="sf-input" placeholder="Your name" maxLength={40} required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} />
        <label className="sr-only" htmlFor="rv-mob">Mobile used for the order</label>
        <input id="rv-mob" className="sf-input" placeholder="Order mobile (optional)" inputMode="numeric" maxLength={13} value={f.mobile} onChange={(e) => setF({ ...f, mobile: e.target.value })} />
      </div>
      <input tabIndex={-1} autoComplete="off" aria-hidden className="sr-only" name="website" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} />
      <span className="sf-note">Your mobile is only used to show a &quot;Verified buyer&quot; badge. It is never shown or shared.</span>
      {msg && <div role="status" className={msg.err ? "no" : ""} style={{ color: msg.err ? "#b91c1c" : "#15803d" }}>{msg.err ?? msg.ok}</div>}
      <div><button className="sf-btn" disabled={busy}>{busy ? "Posting…" : "Post review"}</button></div>
    </form>
  );
}

/** After an online payment is confirmed the buyer lands on the order page: empty the cart and the checkout key there. */
export function ClearCartOnMount({ store }: { store: string }) {
  useEffect(() => {
    let buy = false;
    try { buy = sessionStorage.getItem(BUY_ACTIVE(store)) === "1"; } catch { /* ignore */ }
    // a Buy now order empties only the Buy now item; the cart stays as it was
    if (buy) { clearBuyNow(store); try { sessionStorage.removeItem(`sf-ck:${store}:buy`); } catch { /* ignore */ } return; }
    clearCart(store);
    try { sessionStorage.removeItem(`sf-ck:${store}`); } catch { /* ignore */ }
  }, [store]);
  return null;
}
