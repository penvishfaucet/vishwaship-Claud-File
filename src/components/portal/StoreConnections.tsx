"use client";
import { CheckCircle2, ChevronDown, ChevronUp, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { ChannelLogo, type ChannelKey } from "./ChannelLogo";
import { MarketplaceImport, type MarketplaceKey } from "./MarketplaceImport";
import { ChannelGuideView } from "@/components/guides/ChannelGuideView";
import { guideFor } from "@/lib/channel-guides";

type Conn = { id: string; platform: string; storeUrl: string; status: string; hint: string | null; warehouseId: string | null; autoSync: boolean; pushTracking: boolean; lastSyncAt: string | null; lastError: string | null; defaultPackage: { lengthCm: number; breadthCm: number; heightCm: number; weightKg: number } };
type Log = { id: string; connectionId: string; name: string | null; outcome: string; message: string | null; orderId: string | null; at: string };
type ApiPlatform = "shopify" | "woocommerce" | "cscart" | "amazon" | "flipkart";

const CHANNELS: Array<{ key: ChannelKey; name: string }> = [
  { key: "shopify", name: "Shopify" },
  { key: "woocommerce", name: "WooCommerce" },
  { key: "cscart", name: "CSCart" },
  { key: "opencart", name: "OpenCart" },
  { key: "amazon", name: "Amazon Channel" },
  { key: "flipkart", name: "Flipkart" },
  { key: "custom", name: "Custom Website / API" },
];
const NAME: Record<string, string> = { shopify: "Shopify", woocommerce: "WooCommerce", cscart: "CSCart", amazon: "Amazon", flipkart: "Flipkart" };

const HELP: Record<"shopify" | "woocommerce" | "cscart", { url: string; urlPh: string; key?: string; keyPh?: string; secret: string; secretPh: string; steps: string }> = {
  shopify: { url: "Store address (…myshopify.com)", urlPh: "yourstore.myshopify.com", secret: "Admin API access token", secretPh: "shpat_…",
    steps: "Create an app in Shopify’s Dev Dashboard with the scopes read_orders, read_merchant_managed_fulfillment_orders and write_merchant_managed_fulfillment_orders, install it on your store, and paste its Client ID and Client secret. The full steps and video are below." },
  woocommerce: { url: "Store URL (https)", urlPh: "https://yourstore.in", key: "Consumer key", keyPh: "ck_…", secret: "Consumer secret", secretPh: "cs_…",
    steps: "WordPress → WooCommerce → Settings → Advanced → REST API → Add key with Read/Write permission. Your site must use HTTPS." },
  cscart: { url: "Store URL (https)", urlPh: "https://yourstore.in", key: "Admin email", keyPh: "admin@yourstore.in", secret: "API key", secretPh: "API key from the admin profile",
    steps: "CS-Cart admin → Customers → Administrators → open your admin → API access tab → tick “Yes, allow this user to use the API” → Save, and copy the API key. Your site must use HTTPS." },
};

const chipStyle = (on: boolean, bad = false): React.CSSProperties => ({
  display: "inline-block", borderRadius: 999, padding: "3px 10px", fontSize: 11, fontWeight: 700, color: "#fff",
  background: bad ? "#C62828" : on ? "#1E7B3A" : "#F5A623",
});

export function StoreConnections({ conns, logs, warehouses, amazonOneClick = false, shopifyOneClick = false, shopifyAppKey = null, notice }: { /** Client id of the Vishwaship Shopify app: builds the "add the Track shipment block" theme-editor link. */ shopifyAppKey?: string | null; conns: Conn[]; logs: Log[]; warehouses: Array<{ id: string; label: string }>; amazonOneClick?: boolean; shopifyOneClick?: boolean; notice?: { ok?: string; err?: string } }) {
  const router = useRouter();
  const panelRef = useRef<HTMLDivElement>(null);
  const [pick, setPick] = useState<ChannelKey | null>(null);
  const [upload, setUpload] = useState<MarketplaceKey | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [f, setF] = useState({ storeUrl: "", token: "", key: "", secret: "", sellerId: "", clientId: "", clientSecret: "", refreshToken: "", warehouseId: warehouses[0]?.id ?? "" });
  const [busy, setBusy] = useState<string | null>(null);
  const [shopifyLegacy, setShopifyLegacy] = useState(false);
  const [shopifyManual, setShopifyManual] = useState(false);
  const [wooManual, setWooManual] = useState(false);
  const [msg, setMsg] = useState<{ ok?: string; err?: string } | null>(notice ?? null);
  const active = conns.filter((c) => c.status !== "disconnected");

  function choose(k: ChannelKey) {
    const c = active.find((x) => x.platform === k);
    setMsg(null); setPick(k);
    setUpload(null);
    setF({ ...f, storeUrl: c && k !== "amazon" ? c.storeUrl : "", token: "", key: "", secret: "", clientSecret: "", refreshToken: "" });
    setTimeout(() => panelRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  }

  async function connect(e: React.FormEvent) {
    e.preventDefault(); setBusy("connect"); setMsg(null);
    const p = pick as ApiPlatform;
    const body = p === "shopify" ? (shopifyLegacy ? { platform: p, storeUrl: f.storeUrl, token: f.secret, warehouseId: f.warehouseId } : { platform: p, storeUrl: f.storeUrl, clientId: f.clientId, clientSecret: f.clientSecret, warehouseId: f.warehouseId })
      : p === "flipkart" ? { platform: p, key: f.key, secret: f.secret, warehouseId: f.warehouseId }
      : p === "amazon" ? { platform: p, sellerId: f.sellerId.trim().toUpperCase(), clientId: f.clientId, clientSecret: f.clientSecret, refreshToken: f.refreshToken, warehouseId: f.warehouseId }
      : { platform: p, storeUrl: f.storeUrl, key: f.key, secret: f.secret, warehouseId: f.warehouseId };
    const r = await fetch("/api/portal/stores", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const j = await r.json(); setBusy(null);
    if (!r.ok) { setMsg({ err: j.error?.issues?.[0]?.message ?? j.error?.message ?? "Could not connect" }); return; }
    setMsg({ ok: `${j.message}. Click Sync in the table above to bring in your orders.` }); setPick(null); setExpanded(j.id);
    setF({ ...f, token: "", key: "", secret: "", clientSecret: "", refreshToken: "" }); router.refresh();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
  async function patch(id: string, set: Partial<Conn>) {
    setBusy(id);
    const r = await fetch("/api/portal/stores", { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify({ id, ...set }) });
    setBusy(null); if (!r.ok) setMsg({ err: (await r.json()).error?.message ?? "Could not save" }); router.refresh();
  }
  async function sync(id: string) {
    setBusy(id); setMsg(null);
    const r = await fetch(`/api/portal/stores/${id}/sync`, { method: "POST" });
    const j = await r.json(); setBusy(null);
    setMsg(r.ok ? { ok: `Sync done: ${j.imported} imported, ${j.duplicate} already imported, ${j.skipped} skipped, ${j.error} with errors.` } : { err: j.error?.message ?? "Sync failed" });
    router.refresh();
  }
  async function disconnect(id: string) {
    if (!confirm("Disconnect this channel? Saved credentials are deleted. Imported orders and history stay.")) return;
    await fetch(`/api/portal/stores?id=${encodeURIComponent(id)}`, { method: "DELETE" }); setExpanded(null); router.refresh();
  }

  const whSelect = (id: string) => (
    <div className="field"><label htmlFor={id}>Ship imported orders from</label>
      <select id={id} className="select" value={f.warehouseId} onChange={(e) => setF({ ...f, warehouseId: e.target.value })}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}</select></div>
  );
  const msgView = (
    <>
      {msg?.ok && <p className="small t-credit mt8" role="status">{msg.ok}</p>}
      {msg?.err && <p className="small err mt8" role="alert">{msg.err}</p>}
    </>
  );
  const submitRow = (
    <>
      <p className="tiny muted mt8">We test the connection before saving. Credentials are encrypted and can’t be viewed again.</p>
      {msgView}
      <div className="row" style={{ gap: 8 }}><button className="btn btn-orange" disabled={busy === "connect"}>{busy === "connect" ? "Testing…" : "Test & connect"}</button><button type="button" className="btn btn-outline" onClick={() => setPick(null)}>Cancel</button></div>
    </>
  );

  return (
    <>
      {/* ---------- Connected channels ---------- */}
      <section className="card" style={{ padding: 0, overflow: "hidden" }}>
        <div className="row between" style={{ padding: "14px 18px", borderBottom: "1px solid var(--line, #e3e8f2)" }}>
          <h2 style={{ fontSize: 15, margin: 0 }}>Connected channels</h2>
          <button type="button" className="btn btn-sm btn-outline" aria-label="Refresh" onClick={() => router.refresh()}><RefreshCw size={15} aria-hidden /></button>
        </div>
        <div className="tbl-wrap" style={{ margin: 0 }}>
          <table className="tbl">
            <thead><tr><th>Channel</th><th>ID and Name</th><th>Connection Status</th><th>Status</th><th>Last Order Sync</th><th style={{ textAlign: "right" }}>Action</th></tr></thead>
            <tbody>
              {active.length === 0 && <tr><td colSpan={6} className="small muted" style={{ padding: 18, textAlign: "center" }}>No channel connected yet. Pick one below and click Integrate.</td></tr>}
              {active.map((c) => {
                const open = expanded === c.id;
                const clogs = logs.filter((l) => l.connectionId === c.id);
                return [
                  <tr key={c.id}>
                    <td><ChannelLogo k={c.platform} size="sm" /></td>
                    <td className="small"><b>#{c.id.slice(-4).toUpperCase()}</b> | {c.hint}<div>{NAME[c.platform] ?? c.platform} | <span className="muted">{c.platform === "amazon" ? "Amazon.in" : c.storeUrl.replace(/^https:\/\//, "")}</span></div></td>
                    <td><span style={chipStyle(c.status === "connected", c.status === "error")}>{c.status === "connected" ? "Active" : c.status === "error" ? "Error" : "In-Active"}</span></td>
                    <td><span style={chipStyle(c.autoSync)}>{c.autoSync ? "Auto-sync" : "In-Active"}</span></td>
                    <td className="small">{c.lastSyncAt ? new Date(c.lastSyncAt).toLocaleString("en-IN") : "—"}{c.lastError ? <div className="err tiny">{c.lastError}</div> : null}</td>
                    <td style={{ textAlign: "right" }}>
                      <button type="button" aria-expanded={open} aria-label={open ? "Hide details" : "Show details"} onClick={() => setExpanded(open ? null : c.id)}
                        style={{ width: 34, height: 34, borderRadius: 999, border: 0, background: "#0B6E99", color: "#fff", display: "inline-flex", alignItems: "center", justifyContent: "center", cursor: "pointer" }}>
                        {open ? <ChevronUp size={18} aria-hidden /> : <ChevronDown size={18} aria-hidden />}
                      </button>
                    </td>
                  </tr>,
                  open && (
                    <tr key={`${c.id}-d`}><td colSpan={6} style={{ background: "var(--bg, #f5f7fc)", padding: 16 }}>
                      <div className="row wrap" style={{ gap: 6 }}>
                        <button className="btn btn-sm btn-orange" disabled={busy === c.id} onClick={() => sync(c.id)}>{busy === c.id ? "Syncing…" : "Sync orders now"}</button>
                        <button className="btn btn-sm btn-outline" onClick={() => choose(c.platform as ChannelKey)}>Update credentials</button>
                        <button className="btn btn-sm btn-outline" onClick={() => disconnect(c.id)}>Disconnect</button>
                      </div>
                      <div className="grid4 mt12" style={{ gap: 10, alignItems: "end" }}>
                        <div className="field"><label htmlFor={`w-${c.id}`}>Pickup address</label><select id={`w-${c.id}`} className="select" defaultValue={c.warehouseId ?? ""} onChange={(e) => { if (e.target.value) patch(c.id, { warehouseId: e.target.value }); }}>{!c.warehouseId && <option value="">Select pickup address…</option>}{warehouses.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}</select></div>
                        <label className="check small"><input type="checkbox" defaultChecked={c.autoSync} onChange={(e) => patch(c.id, { autoSync: e.target.checked })} /> Auto-sync every 15 min</label>
                        {c.platform === "flipkart"
                          ? <span className="tiny muted">After booking, mark dispatched in Flipkart Seller Hub with the courier and AWB.</span>
                          : <label className="check small"><input type="checkbox" defaultChecked={c.pushTracking} onChange={(e) => patch(c.id, { pushTracking: e.target.checked })} /> Send tracking back to {NAME[c.platform] ?? "store"}</label>}
                        <div className="tiny muted">Default box {c.defaultPackage.lengthCm}×{c.defaultPackage.breadthCm}×{c.defaultPackage.heightCm} cm, min {c.defaultPackage.weightKg} kg (used when the store has no dimensions)</div>
                      </div>
                      <h3 className="small b mt16">Import history</h3>
                      {clogs.length === 0 ? <p className="tiny muted">No imports yet.</p> : (
                        <div className="tbl-wrap"><table className="tbl"><thead><tr><th>Time</th><th>Store order</th><th>Result</th><th>Details</th></tr></thead>
                          <tbody>{clogs.map((l) => <tr key={l.id}><td className="small">{new Date(l.at).toLocaleString("en-IN")}</td><td className="small">{l.name}</td><td><span className={`chip ${l.outcome === "imported" ? "c-success" : l.outcome === "error" ? "c-urgent" : "c-draft"}`}>{l.outcome}</span></td><td className="small">{l.orderId ? <a className="link-navy" href={`/portal/orders/${l.orderId}/`}>View order</a> : null} {l.message}</td></tr>)}</tbody></table></div>
                      )}
                      {clogs.some((l) => l.outcome === "error") && <p className="tiny muted mt8">Fix the order in your store (e.g. add a phone number or PIN code) and click Sync orders now — already-imported orders are never duplicated.</p>}
                    </td></tr>
                  ),
                ];
              })}
            </tbody>
          </table>
        </div>
      </section>
      {!pick && msgView}

      {/* ---------- Shopify: Track shipment block for the merchant's online store (theme app extension) ---------- */}
      {shopifyAppKey && active.filter((c) => c.platform === "shopify").map((c) => {
        const shop = c.storeUrl.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
        const editor = `https://${shop}/admin/themes/current/editor?template=index&addAppBlockId=${shopifyAppKey}/track_order&target=newAppsSection`;
        return (
          <section key={`trk-${c.id}`} className="card mt16" style={{ padding: 18 }} aria-labelledby={`trk-h-${c.id}`}>
            <h2 id={`trk-h-${c.id}`} style={{ fontSize: 15, margin: 0 }}>Show order tracking on your Shopify store <span className="tiny muted">({shop})</span></h2>
            <p className="small muted" style={{ margin: "6px 0 10px" }}>Add the <b>Track shipment</b> box to any page of your store. Your buyers type the AWB number from their shipping email or SMS and see the live courier status. It changes nothing else in your theme, and you can remove it any time.</p>
            <ol className="small" style={{ paddingLeft: 18, margin: "0 0 12px" }}>
              <li>Click <b>Add to my store</b> below. Your Shopify theme editor opens with the Track shipment box already added to the home page.</li>
              <li>Drag it where you want it, change the heading, button text or colour on the right if you like.</li>
              <li>Click <b>Save</b> in the theme editor. To put it on another page (for example a "Track order" page), open that page in the theme editor, click <b>Add section</b> → <b>Apps</b> → <b>Track shipment</b>.</li>
              <li>To remove it, select the box in the theme editor and click <b>Remove block</b>, then Save.</li>
            </ol>
            <p className="tiny muted" style={{ margin: "0 0 10px" }}>Works with Online Store 2.0 themes (for example Dawn and the other free Shopify themes). Older “vintage” themes are not supported: if the theme editor shows no Apps section, your theme is a vintage theme.</p>
            <a className="btn btn-sm btn-orange" href={editor} target="_blank" rel="noopener">Add to my store</a>
          </section>
        );
      })}

      {/* ---------- Channel picker ---------- */}
      <section className="card mt16" style={{ padding: 0 }}>
        <div className="row between wrap" style={{ gap: 8, padding: "14px 18px", borderBottom: "1px solid var(--line, #e3e8f2)" }}>
          <h2 style={{ fontSize: 14, margin: 0 }}>Select the channel to integrate</h2>
          <a className="small link-navy" href="/connect-your-store/" target="_blank" rel="noopener">▶ Watch how to connect (video guides)</a>
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(200px, 1fr))", gap: 16, padding: 18 }}>
          {CHANNELS.map((ch) => {
            const integrated = active.some((c) => c.platform === ch.key);
            const selected = pick === ch.key;
            return (
              <article key={ch.key} style={{ position: "relative", border: `1px solid ${selected ? "#0B6E99" : "var(--line, #e3e8f2)"}`, borderRadius: 12, background: "#fff", padding: "34px 14px 18px", display: "flex", flexDirection: "column", alignItems: "center", gap: 14, minHeight: 210 }}>
                {integrated && <span className="tiny" style={{ position: "absolute", top: 10, right: 12, color: "#1E7B3A", fontWeight: 700, display: "inline-flex", alignItems: "center", gap: 4 }}>Integrated <CheckCircle2 size={13} aria-hidden /></span>}
                <div style={{ flex: 1, display: "flex", alignItems: "center" }}><ChannelLogo k={ch.key} /></div>
                <b className="small" style={{ fontSize: 14 }}>{ch.name}</b>
                <button type="button" onClick={() => choose(ch.key)} style={{ border: 0, borderRadius: 8, background: "#0B6E99", color: "#fff", fontWeight: 600, padding: "9px 18px", cursor: "pointer" }}>Integrate →</button>
              </article>
            );
          })}
        </div>
      </section>

      {/* ---------- Setup panel for the chosen channel ---------- */}
      <div ref={panelRef} style={{ scrollMarginTop: 80 }}>
        {pick === "shopify" && shopifyOneClick && !shopifyManual && (
          <section className="card mt12" style={{ padding: 0, overflow: "hidden" }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))" }}>
              <div style={{ padding: 22, borderRight: "1px solid var(--line, #e3e8f2)" }}>
                <ChannelLogo k="shopify" />
                <h2 className="b" style={{ fontSize: 16, margin: "14px 0 4px" }}>Shopify one-click integration</h2>
                <p className="small" style={{ color: "#E8590C", margin: "0 0 8px" }}>Follow these steps to connect Shopify:</p>
                <ol className="small" style={{ margin: 0, paddingLeft: 20, lineHeight: 1.7 }}>
                  <li>Enter your store address and click <b>One Click Integration</b>.</li>
                  <li>Shopify opens. If you are not logged in, log in to your Shopify account first.</li>
                  <li>On the <b>Install app</b> page, check the access asked for and click <b>Install</b>.</li>
                  <li>You come back here with Shopify connected. New orders appear in Orders → New on their own.</li>
                </ol>
                <p className="tiny muted mt8">हिंदी: स्टोर का पता डालें → One Click Integration दबाएँ → Shopify में Install दबाएँ। बस, आपका स्टोर Vishwaship से जुड़ गया।</p>
              </div>
              <form style={{ padding: 22 }} method="get" action="/api/portal/stores/shopify/authorize">
                <h3 className="b" style={{ fontSize: 15, marginTop: 0 }}>General information</h3>
                <div className="field"><label htmlFor="sh1-shop">Shopify store address</label><input id="sh1-shop" name="shop" className="input" required value={f.storeUrl} onChange={(e) => setF({ ...f, storeUrl: e.target.value })} placeholder="yourstore.myshopify.com" autoComplete="off" /><span className="tiny muted">Shopify admin → Settings → Domains shows the address ending in .myshopify.com</span></div>
                <div className="field mt8"><label htmlFor="sh1-wh">Ship imported orders from</label>
                  <select id="sh1-wh" name="warehouseId" className="select" required value={f.warehouseId} onChange={(e) => setF({ ...f, warehouseId: e.target.value })}>{warehouses.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}</select></div>
                {warehouses.length === 0 && <p className="small err mt8">Add a pickup address first (Settings → Pickup addresses).</p>}
                {msgView}
                <div className="row wrap mt12" style={{ gap: 8 }}>
                  <button className="btn btn-orange" disabled={warehouses.length === 0}>One Click Integration ↗</button>
                  <button type="button" className="btn btn-outline" onClick={() => setPick(null)}>Cancel</button>
                </div>
                <button type="button" className="tiny link-navy mt12" style={{ display: "block", background: "none", border: 0, padding: 0, cursor: "pointer", textDecoration: "underline" }} onClick={() => setShopifyManual(true)}>Connect with my own Shopify app (Client ID and secret) instead</button>
              </form>
            </div>
          </section>
        )}

        {pick === "woocommerce" && !wooManual && (
          <section className="card mt12" style={{ padding: 18 }}>
            <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>WooCommerce One Click Integration</h2>
            <p className="tiny muted" style={{ marginTop: 0 }}>Enter your store address and click Connect. You will see your own WordPress login (if not logged in) and a WooCommerce page asking to allow Vishwaship — click <b>Approve</b>. That’s it: no keys to copy. New “Processing” orders come in automatically, and after booking the tracking number is added to the order. Your site must use HTTPS.</p>
            <form onSubmit={(e) => { e.preventDefault(); window.location.href = `/api/portal/stores/woocommerce/authorize?storeUrl=${encodeURIComponent(f.storeUrl.trim())}&warehouseId=${encodeURIComponent(f.warehouseId)}`; }}>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field"><label htmlFor="woo-url">Store URL (https)</label><input id="woo-url" className="input" required value={f.storeUrl} onChange={(e) => setF({ ...f, storeUrl: e.target.value })} placeholder="https://yourstore.in" /></div>
                {whSelect("woo-wh")}
              </div>
              <button type="submit" className="btn btn-orange mt12" disabled={!warehouses.length}>Connect WooCommerce</button>
              <button type="button" className="tiny link-navy mt12" style={{ display: "block", background: "none", border: 0, padding: 0, cursor: "pointer", textDecoration: "underline" }} onClick={() => setWooManual(true)}>Connect with REST API keys (Consumer key and secret) instead</button>
            </form>
          </section>
        )}

        {((pick === "woocommerce" && wooManual) || pick === "cscart" || (pick === "shopify" && (!shopifyOneClick || shopifyManual))) && (() => {
          const h = HELP[pick];
          return (
            <form className="card mt12" style={{ padding: 18 }} onSubmit={connect}>
              <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Integrate {NAME[pick]}</h2>
              <p className="tiny muted" style={{ marginTop: 0 }}>{h.steps}</p>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field"><label htmlFor="su">{h.url}</label><input id="su" className="input" required value={f.storeUrl} onChange={(e) => setF({ ...f, storeUrl: e.target.value })} placeholder={h.urlPh} /></div>
                {whSelect("sw")}
                {pick === "shopify" && !shopifyLegacy ? <>
                  <div className="field"><label htmlFor="sh-cid">Client ID</label><input id="sh-cid" className="input" autoComplete="off" required value={f.clientId} onChange={(e) => setF({ ...f, clientId: e.target.value })} placeholder="From Dev Dashboard → your app → Settings" /></div>
                  <div className="field"><label htmlFor="sh-cs">Client secret</label><input id="sh-cs" className="input" type="password" autoComplete="off" required value={f.clientSecret} onChange={(e) => setF({ ...f, clientSecret: e.target.value })} /></div>
                </> : <>
                {h.key && <div className="field"><label htmlFor="sk">{h.key}</label><input id="sk" className="input" type={pick === "cscart" ? "email" : "password"} autoComplete="off" required value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} placeholder={h.keyPh} /></div>}
                <div className="field" style={h.key ? undefined : { gridColumn: "1 / -1" }}><label htmlFor="ss">{h.secret}</label><input id="ss" className="input" type="password" autoComplete="off" required value={f.secret} onChange={(e) => setF({ ...f, secret: e.target.value })} placeholder={h.secretPh} /></div>
                </>}
              </div>
              {pick === "shopify" && <button type="button" className="tiny link-navy mt8" style={{ background: "none", border: 0, padding: 0, cursor: "pointer", textDecoration: "underline" }} onClick={() => setShopifyLegacy(!shopifyLegacy)}>{shopifyLegacy ? "I have a Client ID and Client secret (app made in Dev Dashboard)" : "I have an older app with an Admin API access token (shpat_…)"}</button>}
              {pick === "woocommerce" && <button type="button" className="tiny link-navy mt8" style={{ display: "block", background: "none", border: 0, padding: 0, cursor: "pointer", textDecoration: "underline" }} onClick={() => setWooManual(false)}>← Back to One Click Integration</button>}
              {pick === "shopify" && shopifyOneClick && <button type="button" className="tiny link-navy mt8" style={{ display: "block", background: "none", border: 0, padding: 0, cursor: "pointer", textDecoration: "underline" }} onClick={() => setShopifyManual(false)}>← Back to One Click Integration</button>}
              {submitRow}
            </form>
          );
        })()}

        {pick === "flipkart" && (
          <section className="card mt12" style={{ padding: 18 }}>
            <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Integrate Flipkart (Self Ship)</h2>
            <p className="tiny muted" style={{ marginTop: 0 }}>Only Self Ship shipments are imported — orders Flipkart’s own courier picks up are not. New orders come in automatically every 15 minutes.</p>
            <form onSubmit={connect}>
              <div className="grid2" style={{ gap: 10 }}>
                <div className="field"><label htmlFor="fk-id">Application ID</label><input id="fk-id" className="input" autoComplete="off" required value={f.key} onChange={(e) => setF({ ...f, key: e.target.value })} placeholder="Seller Hub → Developer Access" /></div>
                <div className="field"><label htmlFor="fk-sec">Application Secret</label><input id="fk-sec" className="input" type="password" autoComplete="off" required value={f.secret} onChange={(e) => setF({ ...f, secret: e.target.value })} /></div>
                {whSelect("fk-wh")}
              </div>
              {submitRow}
            </form>
            <p className="tiny muted mt8">After booking, mark the shipment dispatched in Seller Hub with the courier name and AWB (Flipkart asks for the invoice there).</p>
            <button type="button" className="btn btn-sm btn-outline" onClick={() => setUpload(upload === "flipkart" ? null : "flipkart")}>Or upload the orders sheet instead</button>
          </section>
        )}

        {pick === "amazon" && (
          <section className="card mt12" style={{ padding: 18 }}>
            <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Integrate Amazon (Self Ship)</h2>
            <p className="tiny muted" style={{ marginTop: 0 }}>Only Self Ship orders are imported — Easy Ship and FBA orders are picked up by Amazon. After booking, our courier name and AWB are sent to Amazon so the order is marked shipped.</p>
            <div className="row wrap" style={{ gap: 8 }}>
              {amazonOneClick && <a className="btn btn-orange" href={`/api/portal/stores/amazon/authorize?warehouseId=${encodeURIComponent(f.warehouseId)}`}>Connect with Amazon</a>}
              <button type="button" className="btn btn-outline" onClick={() => setUpload(upload === "amazon" ? null : "amazon")}>Upload Unshipped Orders report instead</button>
            </div>
            {!amazonOneClick && (
              <form className="mt12" onSubmit={connect}>
                <p className="tiny muted" style={{ marginTop: 0 }}>Connect with your own Selling Partner API app: Seller Central → Apps and Services → Develop Apps → add a private app with the roles <b>Inventory and Order Tracking</b> and <b>Direct-to-Consumer Shipping</b> (needed to read the buyer address), then click <b>Authorize</b> to get a refresh token. Your Seller ID is under Settings → Account Info → Merchant Token.</p>
                <div className="grid2" style={{ gap: 10 }}>
                  <div className="field"><label htmlFor="az-sid">Seller ID (Merchant Token)</label><input id="az-sid" className="input" required value={f.sellerId} onChange={(e) => setF({ ...f, sellerId: e.target.value })} placeholder="A1B2C3D4E5F6G7" /></div>
                  {whSelect("az-wh")}
                  <div className="field"><label htmlFor="az-cid">LWA Client ID</label><input id="az-cid" className="input" autoComplete="off" required value={f.clientId} onChange={(e) => setF({ ...f, clientId: e.target.value })} placeholder="amzn1.application-oa2-client.…" /></div>
                  <div className="field"><label htmlFor="az-cs">LWA Client secret</label><input id="az-cs" className="input" type="password" autoComplete="off" required value={f.clientSecret} onChange={(e) => setF({ ...f, clientSecret: e.target.value })} /></div>
                  <div className="field" style={{ gridColumn: "1 / -1" }}><label htmlFor="az-rt">Refresh token</label><input id="az-rt" className="input" type="password" autoComplete="off" required value={f.refreshToken} onChange={(e) => setF({ ...f, refreshToken: e.target.value })} placeholder="Atzr|…" /></div>
                </div>
                {submitRow}
              </form>
            )}
          </section>
        )}

        {upload && <MarketplaceImport marketplace={upload} warehouses={warehouses} onClose={() => { setUpload(null); }} />}

        {pick && guideFor(pick) && (
          <details className="card mt12" style={{ padding: 18 }} open>
            <summary className="b" style={{ cursor: "pointer", fontSize: 15 }}>How to connect {guideFor(pick)!.name} — step-by-step guide &amp; video</summary>
            <div className="mt12"><ChannelGuideView guide={guideFor(pick)!} /></div>
            <p className="tiny muted mt8">Share these steps with your team: <a className="link-navy" href={`/connect-your-store/#${pick}`} target="_blank" rel="noopener">vishwaship.com/connect-your-store</a></p>
          </details>
        )}

        {pick === "opencart" && (
          <section className="card mt12" style={{ padding: 18 }}>
            <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Integrate OpenCart</h2>
            <p className="small" style={{ marginTop: 0 }}>OpenCart does not come with an order API that outside apps can read, so there are two ways to bring your OpenCart orders here:</p>
            <ol className="small" style={{ paddingLeft: 18 }}>
              <li><b>Bulk upload</b> — export your orders (or fill our template) and upload them. Best if you get a few orders a day.</li>
              <li><b>Our API</b> — your developer adds a small hook in OpenCart that sends each new order to Vishwaship automatically, and receives tracking updates back by webhook.</li>
            </ol>
            <div className="row wrap" style={{ gap: 8 }}>
              <a className="btn btn-orange" href="/portal/orders/bulk/">Bulk upload orders</a>
              <a className="btn btn-outline" href="/portal/integrations/api/">Get API key & docs</a>
              <button type="button" className="btn btn-outline" onClick={() => setPick(null)}>Close</button>
            </div>
          </section>
        )}

        {pick === "custom" && (
          <section className="card mt12" style={{ padding: 18 }}>
            <h2 className="b" style={{ fontSize: 15, marginTop: 0 }}>Custom website / API</h2>
            <p className="small" style={{ marginTop: 0 }}>Any website or app can send orders to <span className="mono">/api/v1/orders</span> with an API key and receive shipment status by webhook.</p>
            <div className="row wrap" style={{ gap: 8 }}><a className="btn btn-orange" href="/portal/integrations/api/">Manage API keys & webhooks</a><button type="button" className="btn btn-outline" onClick={() => setPick(null)}>Close</button></div>
          </section>
        )}
      </div>
    </>
  );
}
