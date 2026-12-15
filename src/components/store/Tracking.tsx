"use client";
import { useEffect, useState } from "react";
import { IMG_ORIGIN } from "@/lib/store-img";

/**
 * Storefront consent + marketing tags. Nothing third-party loads until the buyer chooses:
 *  - "analytics" → GA4 (gtag, Consent Mode v2), unique-visitor counting
 *  - "marketing" → Meta Pixel and the Google Ads conversion tag
 * Page views are always counted (no identifier). Events from other components arrive as "sf-track" window events.
 */
export type Tags = { metaPixelId: string | null; ga4Id: string | null; gadsId: string | null; gadsLabel: string | null };
type Consent = { analytics: boolean; marketing: boolean };
/** id = variant id (or product id without variants): the same id as the Meta catalogue item. group = product with variants (product id). */
type Item = { id: string; name: string; price: number; qty: number; group?: boolean };
export type TrackEvent =
  | { name: "view_item"; item: Item }
  | { name: "add_to_cart"; item: Item }
  | { name: "begin_checkout"; value: number; items: Item[] }
  | { name: "search"; term: string }
  | { name: "add_payment_info"; value: number; method: string; items: Item[] }
  /** Recommendation shown in "Complete your purchase" / Best sellers: clicked (opened) or added straight to the cart. */
  | { name: "recommendation_click" | "recommendation_add"; list: string; item: Item }
  | { name: "purchase"; eventId: string; orderNumber: string; value: number; items: Item[] };

declare global { interface Window { fbq?: ((...a: unknown[]) => void) & { q?: unknown[]; loaded?: boolean }; dataLayer?: unknown[]; gtag?: (...a: unknown[]) => void } }

const cKey = (s: string) => `sf-consent:${s}`;
export function readConsent(store: string): Consent | null {
  try { const v = JSON.parse(localStorage.getItem(cKey(store)) ?? "null"); return v && typeof v.analytics === "boolean" ? v : null; } catch { return null; }
}
export const consentString = (c: Consent | null) => (c ? [c.analytics && "analytics", c.marketing && "marketing"].filter(Boolean).join(",") : "");

export function track(e: TrackEvent) {
  window.dispatchEvent(new CustomEvent("sf-track", { detail: e }));
}

function cookie(name: string) {
  return document.cookie.split("; ").find((c) => c.startsWith(`${name}=`))?.split("=").slice(1).join("=") ?? "";
}
/** Browser ids the server needs to match its events with the pixel (only after consent). */
export function browserIds(store: string): Record<string, string> {
  const c = readConsent(store);
  const out: Record<string, string> = { consent: consentString(c) };
  if (c?.marketing) { const fbp = cookie("_fbp"), fbc = cookie("_fbc"); if (fbp) out.fbp = fbp; if (fbc) out.fbc = fbc; }
  if (c?.analytics) { const ga = cookie("_ga").split(".").slice(-2).join("."); if (/^\d+\.\d+$/.test(ga)) out.gaClientId = ga; }
  return out;
}

function loadScript(src: string) {
  if (document.querySelector(`script[src="${src}"]`)) return;
  const s = document.createElement("script"); s.async = true; s.src = src; document.head.appendChild(s);
}

function startGtag(tags: Tags, c: Consent) {
  const ids = [c.analytics && tags.ga4Id, c.marketing && tags.gadsId].filter((x): x is string => !!x);
  if (!ids.length) return;
  window.dataLayer = window.dataLayer || [];
  if (!window.gtag) {
    // gtag must push the arguments object itself
    // eslint-disable-next-line prefer-rest-params
    window.gtag = function () { window.dataLayer!.push(arguments); };
    window.gtag("consent", "default", { ad_storage: "denied", ad_user_data: "denied", ad_personalization: "denied", analytics_storage: "denied" });
    window.gtag("js", new Date());
  }
  window.gtag("consent", "update", { analytics_storage: c.analytics ? "granted" : "denied", ad_storage: c.marketing ? "granted" : "denied", ad_user_data: c.marketing ? "granted" : "denied", ad_personalization: c.marketing ? "granted" : "denied" });
  for (const id of ids) window.gtag("config", id);
  loadScript(`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(ids[0])}`);
}

function startPixel(pixelId: string) {
  if (window.fbq) return;
  type Fbq = NonNullable<Window["fbq"]>;
  // Meta's official base-code stub: calls wait in fbq.queue until fbevents.js loads and replays them
  const f = function (...a: unknown[]) { const self = f as unknown as { callMethod?: (...x: unknown[]) => void; queue: unknown[] }; if (self.callMethod) self.callMethod(...a); else self.queue.push(a); } as Fbq;
  Object.assign(f, { push: f, loaded: true, version: "2.0", queue: [] });
  window.fbq = f;
  loadScript("https://connect.facebook.net/en_US/fbevents.js");
  window.fbq("init", pixelId);
  window.fbq("track", "PageView");
}

/** Meta name of a storefront event (Purchase is not here: it is sent by the order flow). */
const META_NAME: Partial<Record<TrackEvent["name"], string>> = { view_item: "ViewContent", add_to_cart: "AddToCart", begin_checkout: "InitiateCheckout", search: "Search", add_payment_info: "AddPaymentInfo" };
const newEventId = () => { try { return `ev_${crypto.randomUUID().replace(/-/g, "").slice(0, 24)}`; } catch { return `ev_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`; } };

/** Same event to our server: the store's funnel count always; with marketing consent also the Conversions API (same event id). */
function beacon(store: string, e: TrackEvent, eventId: string, c: Consent | null) {
  const name = META_NAME[e.name];
  if (!name) return;
  const items: Item[] = e.name === "view_item" || e.name === "add_to_cart" ? [e.item] : e.name === "begin_checkout" || e.name === "add_payment_info" ? e.items : [];
  const value = e.name === "view_item" ? e.item.price : e.name === "add_to_cart" ? e.item.price * e.item.qty : e.name === "begin_checkout" || e.name === "add_payment_info" ? e.value : undefined;
  const ids = c?.marketing ? browserIds(store) : {};
  const body = JSON.stringify({
    name, eventId, value, contentIds: items.map((i) => i.id), contents: items.map((i) => ({ id: i.id, quantity: i.qty, item_price: i.price })),
    search: e.name === "search" ? e.term.slice(0, 100) : undefined, url: location.origin + location.pathname, fbp: ids.fbp, fbc: ids.fbc, consent: consentString(c),
  });
  // straight to our own host: the merchant's domain goes through Cloudflare's European edge, which is slow from India and the event could be
  // lost when the buyer left the page. text/plain needs no CORS preflight; the route reads the body as JSON either way.
  const url = `${IMG_ORIGIN}/api/store/${store}/event/`;
  try { if (!navigator.sendBeacon?.(url, new Blob([body], { type: "text/plain" }))) throw new Error("no beacon"); }
  catch { fetch(url, { method: "POST", mode: "no-cors", headers: { "content-type": "text/plain" }, body, keepalive: true }).catch(() => {}); }
}

function send(e: TrackEvent, tags: Tags, c: Consent, eventId: string) {
  const ga = (name: string, p: Record<string, unknown>) => { if (window.gtag && (c.analytics || c.marketing)) window.gtag("event", name, { currency: "INR", ...p }); };
  const fb = (name: string, p: Record<string, unknown>, eventID?: string) => { if (window.fbq && c.marketing && tags.metaPixelId) window.fbq("track", name, { currency: "INR", ...p }, { eventID: eventID ?? eventId }); };
  const ctype = (items: Item[]) => (items.length === 1 && items[0].group ? "product_group" : "product");
  const gaItems = (items: Item[]) => items.map((i) => ({ item_id: i.id, item_name: i.name, price: i.price, quantity: i.qty }));
  if (e.name === "view_item") { ga("view_item", { value: e.item.price, items: gaItems([e.item]) }); fb("ViewContent", { value: e.item.price, content_ids: [e.item.id], content_type: ctype([e.item]), content_name: e.item.name }); }
  if (e.name === "add_to_cart") { ga("add_to_cart", { value: e.item.price * e.item.qty, items: gaItems([e.item]) }); fb("AddToCart", { value: e.item.price * e.item.qty, content_ids: [e.item.id], content_type: "product", contents: [{ id: e.item.id, quantity: e.item.qty, item_price: e.item.price }] }); }
  if (e.name === "recommendation_click") ga("select_item", { item_list_name: e.list, items: gaItems([e.item]) });
  // the cart add itself is already sent as add_to_cart; this only says it came from a recommendation
  if (e.name === "recommendation_add") ga("recommendation_add", { item_list_name: e.list, items: gaItems([e.item]) });
  if (e.name === "begin_checkout") { ga("begin_checkout", { value: e.value, items: gaItems(e.items) }); fb("InitiateCheckout", { value: e.value, num_items: e.items.reduce((n, i) => n + i.qty, 0), content_ids: e.items.map((i) => i.id), content_type: "product", contents: e.items.map((i) => ({ id: i.id, quantity: i.qty, item_price: i.price })) }); }
  if (e.name === "search") { ga("search", { search_term: e.term }); fb("Search", { search_string: e.term }); }
  if (e.name === "add_payment_info") { ga("add_payment_info", { value: e.value, payment_type: e.method, items: gaItems(e.items) }); fb("AddPaymentInfo", { value: e.value, content_ids: e.items.map((i) => i.id), content_type: "product" }); }
  if (e.name === "purchase") {
    ga("purchase", { transaction_id: e.orderNumber, value: e.value, items: gaItems(e.items) });
    fb("Purchase", { value: e.value, content_ids: e.items.map((i) => i.id), content_type: "product", num_items: e.items.reduce((n, i) => n + i.qty, 0) }, e.eventId);
    if (c.marketing && tags.gadsId && tags.gadsLabel && window.gtag) window.gtag("event", "conversion", { send_to: `${tags.gadsId}/${tags.gadsLabel}`, value: e.value, currency: "INR", transaction_id: e.orderNumber });
  }
}

export function StoreTracking({ store, tags, policyHref }: { store: string; tags: Tags; policyHref: string }) {
  const [consent, setConsent] = useState<Consent | null | undefined>(undefined);
  const [custom, setCustom] = useState(false);
  const [draft, setDraft] = useState<Consent>({ analytics: true, marketing: true });

  useEffect(() => { setConsent(readConsent(store)); }, [store]);

  // page view beacon (visitor id only with analytics consent)
  useEffect(() => {
    if (consent === undefined) return;
    let vid = "";
    if (consent?.analytics) {
      try { vid = localStorage.getItem("sf-vid") || crypto.randomUUID().replace(/-/g, ""); localStorage.setItem("sf-vid", vid); } catch { vid = ""; }
    }
    const body = JSON.stringify({ vid: vid || null });
    if (!navigator.sendBeacon?.(`/api/store/${store}/visit/`, new Blob([body], { type: "application/json" }))) {
      fetch(`/api/store/${store}/visit/`, { method: "POST", headers: { "content-type": "application/json" }, body, keepalive: true }).catch(() => {});
    }
  }, [store, consent]);

  useEffect(() => {
    if (!consent) return;
    if (consent.marketing && tags.metaPixelId) startPixel(tags.metaPixelId);
    startGtag(tags, consent);
  }, [consent, tags]);

  // every storefront event: pixel / GA (with consent) + our server (funnel count; Conversions API with consent), one event id
  useEffect(() => {
    if (consent === undefined) return;
    const on = (ev: Event) => {
      const e = (ev as CustomEvent<TrackEvent>).detail;
      const id = e.name === "purchase" ? e.eventId : newEventId();
      if (consent) send(e, tags, consent, id);
      beacon(store, e, id, consent);
    };
    window.addEventListener("sf-track", on);
    return () => window.removeEventListener("sf-track", on);
  }, [consent, tags, store]);

  function save(c: Consent) {
    try { localStorage.setItem(cKey(store), JSON.stringify({ ...c, at: new Date().toISOString() })); } catch { /* ignore */ }
    setConsent(c); setCustom(false);
  }

  if (consent !== null) return null;
  return (
    <div className="sf-consent" role="dialog" aria-label="Cookie choices" aria-live="polite">
      <p style={{ margin: 0 }}>We use cookies to run this store{tags.metaPixelId || tags.ga4Id || tags.gadsId ? ", measure visits and show relevant ads" : " and count visits"}. <a href={policyHref} style={{ textDecoration: "underline" }}>Privacy policy</a></p>
      {custom && (
        <div style={{ display: "grid", gap: 6, margin: "10px 0" }}>
          <label style={{ display: "flex", gap: 8 }}><input type="checkbox" checked disabled /> Necessary (cart, checkout)</label>
          <label style={{ display: "flex", gap: 8 }}><input type="checkbox" checked={draft.analytics} onChange={(e) => setDraft({ ...draft, analytics: e.target.checked })} /> Analytics (visits, Google Analytics)</label>
          <label style={{ display: "flex", gap: 8 }}><input type="checkbox" checked={draft.marketing} onChange={(e) => setDraft({ ...draft, marketing: e.target.checked })} /> Marketing (Meta and Google ads)</label>
        </div>
      )}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 10 }}>
        <button className="sf-btn" onClick={() => save(custom ? draft : { analytics: true, marketing: true })}>{custom ? "Save choices" : "Accept all"}</button>
        <button className="sf-btn ghost" onClick={() => save({ analytics: false, marketing: false })}>Only necessary</button>
        {!custom && <button className="sf-link" onClick={() => setCustom(true)}>Choose</button>}
      </div>
    </div>
  );
}

/** Fires one storefront event when mounted (e.g. product view, order confirmation). */
export function TrackOnMount({ event, onceKey }: { event: TrackEvent; onceKey?: string }) {
  useEffect(() => {
    if (onceKey) { try { if (localStorage.getItem(onceKey)) return; localStorage.setItem(onceKey, "1"); } catch { /* ignore */ } }
    // let the tracking component attach its listener first
    const t = setTimeout(() => track(event), 300);
    return () => clearTimeout(t);
  }, [event, onceKey]);
  return null;
}
