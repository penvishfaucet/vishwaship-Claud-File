import { GoogleAdsUpload, MarketingForm, MetaConnect } from "@/components/portal/store/Marketing";
import { MetaCatalogCard } from "@/components/portal/store/MetaCatalog";
import { storeFeatures } from "@/server/store/features";
import { marketingOverview } from "@/server/store/marketing";
import { catalogItems, catalogOverview, storeOrigin } from "@/server/store/meta-catalog";
import { metaAppConfigured, metaConnection } from "@/server/store/meta-connect";
import { eventDiagnostics, funnelReport } from "@/server/store/meta-events";
import { requireStorePage } from "@/server/store/portal";
import "@/styles/store.css";

export const metadata = { title: "Store marketing — Vishwaship" };
const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
const okDay = (s: string | undefined) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null);
const EVENT_LABEL: Record<string, string> = { ViewContent: "Product views", Search: "Searches", AddToCart: "Added to cart", AddToWishlist: "Wishlist", InitiateCheckout: "Checkout started", AddPaymentInfo: "Payment chosen", Purchase: "Purchases" };

export default async function StoreMarketing({ searchParams }: { searchParams: Promise<{ ok?: string; err?: string; from?: string; to?: string }> }) {
  const { ctx, store } = await requireStorePage();
  const sp = await searchParams;
  const today = istDay(new Date());
  const to = okDay(sp.to) ?? today;
  const from = okDay(sp.from) ?? istDay(new Date(Date.now() - 29 * 86400_000));
  const [overview, conn, feat] = await Promise.all([marketingOverview(ctx.org.id), metaConnection(ctx.org.id), storeFeatures(store.id)]);
  const [cat, items, origin, diag, fun] = await Promise.all([
    feat.meta_catalog ? catalogOverview(ctx.org.id, store.id) : null,
    feat.meta_catalog && store.status === "live" ? catalogItems(store.id).then((x) => x.length) : 0,
    storeOrigin(store),
    feat.meta_events ? eventDiagnostics(store.id, ctx.org.id) : null,
    funnelReport(store.id, from <= to ? from : to, to),
  ]);
  const steps = [["ViewContent", fun.ViewContent], ["AddToCart", fun.AddToCart], ["InitiateCheckout", fun.InitiateCheckout], ["AddPaymentInfo", fun.AddPaymentInfo]] as const;
  const pct = (a: number, b: number) => (b > 0 ? `${Math.round((a / b) * 100)}%` : "—");
  return (
    <>
      <div className="page-h"><div><p className="small muted" style={{ margin: 0 }}><a href="/portal/store/">Online Store</a></p><h1>Meta & Google</h1>
        <p className="small muted" style={{ margin: "4px 0 0" }}>Connect your ad accounts, tracking and product catalogue. Ad results show in <a className="orange" href="/portal/store/analytics/">Analytics</a>.</p></div></div>
      {sp.ok && <div className="small mb12" role="status" style={{ background: "var(--green-soft)", color: "var(--green)", borderRadius: 10, padding: "10px 12px", maxWidth: 860 }}>{sp.ok.slice(0, 200)}</div>}
      {sp.err && <div className="err-box small mb12" role="alert" style={{ maxWidth: 860 }}>{sp.err.slice(0, 200)}</div>}
      <div style={{ display: "grid", gap: 16 }}>
        <MetaConnect conn={conn as Parameters<typeof MetaConnect>[0]["conn"]} appReady={metaAppConfigured()} />
        <MarketingForm initial={overview} />
        {cat && <MetaCatalogCard initial={cat} feedUrl={`${origin}/feeds/meta-catalogue/`} live={store.status === "live"} connected={!!conn} itemCount={items} />}

        <div className="card" style={{ padding: 20, maxWidth: 860 }}>
          <div className="row between wrap" style={{ gap: 8, alignItems: "flex-end" }}>
            <div><h3 style={{ margin: 0 }}>Store funnel</h3><span className="os-src">Source: your store (Vishwaship)</span></div>
            <form className="row wrap" style={{ gap: 6, alignItems: "flex-end" }}>
              <div className="field"><label htmlFor="ff">From</label><input id="ff" name="from" type="date" className="input" defaultValue={from} max={today} /></div>
              <div className="field"><label htmlFor="ft">To</label><input id="ft" name="to" type="date" className="input" defaultValue={to} max={today} /></div>
              <button className="btn btn-outline btn-sm" style={{ minHeight: 40 }}>Show</button>
            </form>
          </div>
          <div className="os-kpis" style={{ marginTop: 12 }}>
            {steps.map(([k, n], i) => <div className="k" key={k}><span className="os-src">{EVENT_LABEL[k]}</span><b>{n.toLocaleString("en-IN")}</b>{i > 0 && <span className="tiny muted">{pct(n, steps[i - 1][1])} of previous</span>}</div>)}
            <div className="k"><span className="os-src">Orders placed</span><b>{fun.orders.toLocaleString("en-IN")}</b><span className="tiny muted">₹{(fun.revenuePaise / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })} · {pct(fun.orders, fun.ViewContent)} of views</span></div>
            <div className="k"><span className="os-src">Searches</span><b>{fun.Search.toLocaleString("en-IN")}</b></div>
          </div>
          <p className="tiny muted" style={{ marginTop: 8 }}>Counted by your store for every visitor, from 14 Dec 2026 onwards (earlier days show 0). Orders are real placed orders. These are not Meta&apos;s numbers — Meta&apos;s own ad results are in Analytics, marked “Meta”.</p>
        </div>

        {diag && (
          <div className="card" style={{ padding: 20, maxWidth: 860 }}>
            <h3 style={{ marginTop: 0, marginBottom: 2 }}>Conversions API — last 7 days</h3>
            <span className="os-src">Source: what Vishwaship sent to Meta</span>
            {overview.meta?.check?.ok ? null : <p className="small muted">Add your Pixel and Conversions API token above to send events to Meta. Until then nothing is sent.</p>}
            <table className="os-dns" style={{ marginTop: 8 }}>
              <thead><tr><th>Event</th><th>Sent</th><th>Waiting</th><th>Failed</th></tr></thead>
              <tbody>{diag.rows.map((r) => <tr key={r.name}><td>{EVENT_LABEL[r.name] ?? r.name} <span className="tiny muted mono">{r.name}</span></td><td>{r.sent}</td><td>{r.waiting}</td><td className={r.failed ? "red" : ""}>{r.failed}</td></tr>)}</tbody>
            </table>
            {diag.errors.length > 0 && <details style={{ marginTop: 8 }}><summary className="small" style={{ cursor: "pointer" }}>Latest errors</summary><ul className="small">{diag.errors.map((e, i) => <li key={i}>{new Date(e.at).toLocaleString("en-IN")} · {e.name}: {e.reason ?? "—"}</li>)}</ul></details>}
            <p className="tiny muted" style={{ marginTop: 8 }}>Browser and server events share one event ID, so Meta counts each action once. Events are sent only for visitors who accepted marketing cookies.</p>
          </div>
        )}
        <GoogleAdsUpload />
      </div>
    </>
  );
}
