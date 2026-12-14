import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { retryCatalogSync, saveStoreFeatures, toggleStoreFeature } from "@/server/admin/store-feature-actions";
import { FEATURE_KEYS, STORE_FEATURES, featureConfig } from "@/server/store/features";

const when = (d: Date | null) => (d ? d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }) : "—");

/**
 * Admin → Online Stores → Store features: Store Builder features for every store (on by default), stores where one is
 * switched off, limits, adoption numbers and integration health. Counts come straight from the database; nothing estimated.
 */
export async function FeaturesTab({ canWrite, canToggle }: { canWrite: boolean; canToggle: boolean }) {
  const db = await getDb();
  const cfg = await featureConfig();
  const since = new Date(Date.now() - 7 * 86400_000);
  const n = (rows: Array<{ n: number }>) => rows[0]?.n ?? 0;
  const [stores, live, withVariants, withPixel, withCatalog, withBar, events, runs] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(schema.stores),
    db.select({ n: sql<number>`count(*)::int` }).from(schema.stores).where(eq(schema.stores.status, "live")),
    db.select({ n: sql<number>`count(distinct ${schema.storeProducts.storeId})::int` }).from(schema.storeProducts).where(and(sql`jsonb_array_length(${schema.storeProducts.options}) > 0`, sql`${schema.storeProducts.status} <> 'archived'`)),
    db.select({ n: sql<number>`count(*)::int` }).from(schema.orgSettings).where(and(eq(schema.orgSettings.key, "store_marketing"), sql`coalesce(${schema.orgSettings.value}->'meta'->>'pixelId', '') <> ''`)),
    db.select({ n: sql<number>`count(*)::int` }).from(schema.orgSettings).where(and(eq(schema.orgSettings.key, "store_meta_catalog"), sql`${schema.orgSettings.value}->'check'->>'ok' = 'true'`)),
    db.select({ n: sql<number>`count(*)::int` }).from(schema.stores).where(sql`${schema.stores.publishedTheme}->'announcementBar'->>'enabled' = 'true'`),
    db.select({ status: schema.storeMetaEvents.status, n: sql<number>`count(*)::int` }).from(schema.storeMetaEvents).where(gte(schema.storeMetaEvents.createdAt, since)).groupBy(schema.storeMetaEvents.status),
    db.select({ r: schema.storeCatalogRuns, name: schema.stores.name }).from(schema.storeCatalogRuns).innerJoin(schema.stores, eq(schema.stores.id, schema.storeCatalogRuns.storeId))
      .where(and(eq(schema.storeCatalogRuns.status, "failed"), gte(schema.storeCatalogRuns.startedAt, since))).orderBy(desc(schema.storeCatalogRuns.startedAt)).limit(30),
  ]);
  const ev = (k: string) => events.find((e) => e.status === k)?.n ?? 0;
  const offIds = [...new Set(FEATURE_KEYS.flatMap((k) => cfg.offFor[k] ?? []))];
  const offStores = offIds.length ? await db.select({ id: schema.stores.id, name: schema.stores.name, slug: schema.stores.slug }).from(schema.stores).where(inArray(schema.stores.id, offIds)) : [];
  const failedByStore = [...new Map(runs.map((x) => [x.r.storeId, x])).values()];

  return (
    <div style={{ display: "grid", gap: 16, maxWidth: 1000 }}>
      <div className="card" style={{ padding: 16 }}>
        <h3 style={{ margin: "0 0 10px", fontSize: 15 }}>Adoption</h3>
        <div className="kpis" style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill,minmax(160px,1fr))", gap: 10 }}>
          {[["Stores", n(stores)], ["Live stores", n(live)], ["Stores using variants", n(withVariants)], ["Stores with Meta Pixel", n(withPixel)], ["Catalogue connected", n(withCatalog)], ["Announcement bar live", n(withBar)]].map(([l, v]) => (
            <div key={String(l)} className="card" style={{ padding: 10 }}><div className="tiny muted">{l}</div><b style={{ fontSize: 20 }}>{Number(v).toLocaleString("en-IN")}</b></div>
          ))}
        </div>
        <p className="tiny muted" style={{ marginTop: 8 }}>Conversions API, last 7 days (all stores): {ev("sent").toLocaleString("en-IN")} sent · {ev("pending").toLocaleString("en-IN")} waiting · <span className={ev("failed") ? "red" : ""}>{ev("failed").toLocaleString("en-IN")} failed</span> · {ev("skipped").toLocaleString("en-IN")} skipped (too old).</p>
      </div>

      <form action={saveStoreFeatures} className="card" style={{ padding: 16, display: "grid", gap: 12 }}>
        <h3 style={{ margin: 0, fontSize: 15 }}>Features for every store</h3>
        <div style={{ display: "grid", gap: 8 }}>{FEATURE_KEYS.map((k) => (
          <label key={k} className="row" style={{ gap: 8, alignItems: "flex-start" }}>
            <input type="checkbox" name="on" value={k} defaultChecked={cfg.on[k]} disabled={!canWrite} style={{ marginTop: 3 }} />
            <span><b className="small">{STORE_FEATURES[k].name}</b><span className="tiny muted" style={{ display: "block" }}>{STORE_FEATURES[k].hint}</span>
              {(cfg.offFor[k]?.length ?? 0) > 0 && <span className="tiny" style={{ color: "var(--orange)" }}>Switched off for {cfg.offFor[k].length} store(s)</span>}</span>
          </label>
        ))}</div>
        <div className="row wrap" style={{ gap: 12 }}>
          <div className="field"><label htmlFor="lv">Variants per product</label><input id="lv" name="maxVariants" className="input" inputMode="numeric" defaultValue={cfg.limits.maxVariants} style={{ width: 110 }} disabled={!canWrite} /></div>
          <div className="field"><label htmlFor="li">Photos per product</label><input id="li" name="maxImages" className="input" inputMode="numeric" defaultValue={cfg.limits.maxImages} style={{ width: 110 }} disabled={!canWrite} /></div>
          <div className="field"><label htmlFor="la">Announcements</label><input id="la" name="maxAnnouncements" className="input" inputMode="numeric" defaultValue={cfg.limits.maxAnnouncements} style={{ width: 110 }} disabled={!canWrite} /></div>
          <div className="field"><label htmlFor="lc">Catalogue items per store</label><input id="lc" name="catalogItems" className="input" inputMode="numeric" defaultValue={cfg.limits.catalogItems} style={{ width: 130 }} disabled={!canWrite} /></div>
        </div>
        <span className="tiny muted">These features are part of every Online Store plan at no extra charge. Switching one off hides it in the merchant portal and on the storefront; saved data is kept.</span>
        {canWrite && <div><button className="btn btn-orange">Save</button></div>}
      </form>

      <div className="card p0">
        <div className="card-h"><b>Stores with a feature switched off</b></div>
        {offStores.length === 0 ? <p className="small muted" style={{ padding: 12, margin: 0 }}>None — every store has every feature that is on above.</p> : (
          <table className="tbl"><tbody>{offStores.map((s) => (
            <tr key={s.id}><td className="small"><a className="link-navy" href={`/admin/online-stores/${s.id}/`}>{s.name}</a> <span className="tiny muted">/{s.slug}</span></td>
              <td className="small">{FEATURE_KEYS.filter((k) => cfg.offFor[k]?.includes(s.id)).map((k) => (
                <form key={k} action={toggleStoreFeature} style={{ display: "inline-flex", gap: 4, marginRight: 8, alignItems: "center" }}>
                  <input type="hidden" name="storeId" value={s.id} /><input type="hidden" name="feature" value={k} /><input type="hidden" name="on" value="1" />
                  <span className="chip c-draft">{STORE_FEATURES[k].name}</span>{canToggle && <button className="btn btn-sm btn-outline">Switch on</button>}
                </form>))}</td></tr>
          ))}</tbody></table>
        )}
        {canToggle && (
          <form action={toggleStoreFeature} className="row wrap" style={{ gap: 8, padding: 12, alignItems: "flex-end", borderTop: "1px solid var(--line)" }}>
            <input type="hidden" name="on" value="0" />
            <div className="field"><label htmlFor="fs">Store link name (slug)</label><input id="fs" name="slug" className="input" required style={{ width: 180 }} /></div>
            <div className="field"><label htmlFor="ff">Feature</label><select id="ff" name="feature" className="input select">{FEATURE_KEYS.map((k) => <option key={k} value={k}>{STORE_FEATURES[k].name}</option>)}</select></div>
            <button className="btn btn-outline">Switch off for this store</button>
          </form>
        )}
      </div>

      <div className="card p0">
        <div className="card-h"><b>Catalogue syncs that failed (7 days)</b></div>
        {failedByStore.length === 0 ? <p className="small muted" style={{ padding: 12, margin: 0 }}>No failed syncs.</p> : (
          <table className="tbl"><thead><tr><th>Store</th><th>When</th><th>Reason</th><th /></tr></thead><tbody>{failedByStore.map(({ r, name }) => (
            <tr key={r.id}><td className="small"><a className="link-navy" href={`/admin/online-stores/${r.storeId}/`}>{name}</a></td><td className="small">{when(r.startedAt)}</td>
              <td className="small" style={{ maxWidth: 420 }}>{r.message ?? "—"}</td>
              <td>{canToggle && <form action={retryCatalogSync}><input type="hidden" name="storeId" value={r.storeId} /><button className="btn btn-sm btn-outline">Retry</button></form>}</td></tr>
          ))}</tbody></table>
        )}
        <p className="tiny muted" style={{ padding: "0 12px 10px" }}>Reasons are Meta&apos;s messages; tokens and personal data are never logged.</p>
      </div>
    </div>
  );
}
