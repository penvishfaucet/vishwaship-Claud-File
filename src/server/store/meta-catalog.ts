import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, inArray, notInArray, sql } from "drizzle-orm";
import { z } from "zod";
import { toCsv } from "@/lib/csv";
import { orgSetting, saveOrgSetting } from "@/server/couriers";
import { getDb, schema } from "@/server/db/client";
import { enqueue } from "@/server/jobs/runner";
import { decryptJson, encryptJson, maskSecret } from "@/server/security/crypto";
import { safeFetch } from "@/server/security/safe-fetch";
import { newId } from "@/server/util/ids";
import { GRAPH } from "./marketing";
import { featureConfig, featureOn } from "./features";

/**
 * Meta (Facebook & Instagram) product catalogue of a store.
 *
 *  1. Feed URL — every store has a public, read-only feed (CSV, Meta's format) at <store>/feeds/meta-catalogue/.
 *     The merchant pastes it in Commerce Manager → Data sources → Data feed (scheduled fetch). Works without any login.
 *  2. Direct sync — with a catalogue ID and an access token that can manage it (a system-user token from Business
 *     Settings, or the Facebook connection when it has catalog_management), products and variants are pushed with the
 *     Catalog Batch API: automatically after edits, every 30 minutes (only changed items) and once a day (everything).
 *
 * One item per sellable variant (id = variant id, item_group_id = product id); a product without variants is one item
 * (id = product id). The same ids are the content_ids of the pixel and Conversions API events, so ads, retargeting and
 * purchases all match. Only buyer-facing data goes out: never cost price, margins, stock reservations or buyer data.
 */

const KEY = "store_meta_catalog";
type Check = { ok: boolean; message: string; at: string; name?: string; count?: number } | null;
export type CatalogSettings = {
  catalogId: string; tokenEnc: string | null; tokenHint: string | null; useConnection: boolean; autoSync: boolean;
  check: Check; lastSyncAt: string | null; lastSyncMessage: string | null;
};

let fetcher: (url: string, init?: RequestInit & { timeoutMs?: number; allowedHosts?: string[] }) => Promise<Response> = safeFetch;
export const __setCatalogFetch = (f: typeof fetcher) => { fetcher = f; };
const HOSTS = ["graph.facebook.com"];

export const appUrl = () => (process.env.APP_URL ?? (process.env.NODE_ENV === "production" ? "https://vishwaship.in" : "http://localhost:3000")).replace(/\/$/, "");

export async function catalogSettings(orgId: string): Promise<CatalogSettings | null> {
  return orgSetting<CatalogSettings>(orgId, KEY);
}

/** What the merchant sees (never the token). */
export async function catalogOverview(orgId: string, storeId: string) {
  const s = await catalogSettings(orgId);
  const db = await getDb();
  const counts = await db.select({ status: schema.storeCatalogItems.status, n: sql<number>`count(*)::int` }).from(schema.storeCatalogItems)
    .where(eq(schema.storeCatalogItems.storeId, storeId)).groupBy(schema.storeCatalogItems.status);
  const runs = await db.select().from(schema.storeCatalogRuns).where(eq(schema.storeCatalogRuns.storeId, storeId)).orderBy(desc(schema.storeCatalogRuns.startedAt)).limit(10);
  const failed = await db.select({ retailerId: schema.storeCatalogItems.retailerId, productId: schema.storeCatalogItems.productId, lastError: schema.storeCatalogItems.lastError, updatedAt: schema.storeCatalogItems.updatedAt })
    .from(schema.storeCatalogItems).where(and(eq(schema.storeCatalogItems.storeId, storeId), eq(schema.storeCatalogItems.status, "failed"))).limit(50);
  const n = (k: string) => counts.find((c) => c.status === k)?.n ?? 0;
  return {
    settings: s ? { catalogId: s.catalogId, tokenHint: s.tokenHint, useConnection: s.useConnection, autoSync: s.autoSync, check: s.check, lastSyncAt: s.lastSyncAt, lastSyncMessage: s.lastSyncMessage } : null,
    counts: { synced: n("synced"), failed: n("failed"), pending: n("pending"), deleted: n("deleted") },
    runs: runs.map((r) => ({ id: r.id, kind: r.kind, status: r.status, total: r.total, ok: r.ok, failed: r.failed, message: r.message, startedAt: r.startedAt.toISOString(), finishedAt: r.finishedAt?.toISOString() ?? null })),
    failed: failed.map((f) => ({ ...f, updatedAt: f.updatedAt.toISOString() })),
  };
}

export const CatalogInput = z.object({
  catalogId: z.string().trim().regex(/^$|^\d{8,25}$/, "Catalogue ID is a number (Commerce Manager → Settings)"),
  token: z.string().trim().max(600).default(""),
  useConnection: z.boolean().default(false),
  autoSync: z.boolean().default(true),
});

async function tokenFor(orgId: string, s: CatalogSettings): Promise<string | null> {
  if (s.tokenEnc) return decryptJson<string>(s.tokenEnc);
  if (s.useConnection) {
    const conn = await orgSetting<{ tokenEnc?: string }>(orgId, "store_meta_connect");
    if (conn?.tokenEnc) return decryptJson<string>(conn.tokenEnc);
  }
  return null;
}

async function graph<T>(path: string, token: string, init?: { method?: string; body?: Record<string, string> }): Promise<T> {
  const url = `${GRAPH()}/${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`;
  const r = await fetcher(url, init?.body
    ? { method: init.method ?? "POST", timeoutMs: 30_000, allowedHosts: HOSTS, headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(init.body).toString() }
    : { timeoutMs: 15_000, allowedHosts: HOSTS });
  const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string; code?: number } };
  if (!r.ok) { const e = new Error((j.error?.message ?? `Meta returned ${r.status}`).slice(0, 240)) as Error & { status?: number }; e.status = r.status; throw e; }
  return j;
}

/** Save the catalogue settings and check them live (the catalogue must be readable with the token). */
export async function saveCatalog(orgId: string, userId: string, input: z.infer<typeof CatalogInput>) {
  const old = await catalogSettings(orgId);
  if (!input.catalogId) {
    await saveOrgSetting(orgId, KEY, { ...(old ?? {}), catalogId: "", tokenEnc: null, tokenHint: null, useConnection: false, autoSync: false, check: null, lastSyncAt: old?.lastSyncAt ?? null, lastSyncMessage: old?.lastSyncMessage ?? null }, userId);
    return checkCatalog(orgId, userId);
  }
  const keep = old?.catalogId === input.catalogId && old?.tokenEnc;
  const token = input.token || (keep ? decryptJson<string>(old!.tokenEnc!) : "");
  const next: CatalogSettings = {
    catalogId: input.catalogId, tokenEnc: token ? encryptJson(token) : null, tokenHint: token ? maskSecret(token) : null, useConnection: input.useConnection,
    autoSync: input.autoSync, check: null, lastSyncAt: old?.lastSyncAt ?? null, lastSyncMessage: old?.lastSyncMessage ?? null,
  };
  await saveOrgSetting(orgId, KEY, next, userId);
  return checkCatalog(orgId, userId);
}

export async function checkCatalog(orgId: string, userId?: string) {
  const s = await catalogSettings(orgId);
  if (!s?.catalogId) return { ok: false, message: "No catalogue ID saved. The feed URL works without it." };
  const now = new Date().toISOString();
  const token = await tokenFor(orgId, s);
  let check: Check;
  if (!token) check = { ok: false, message: "Add an access token that can manage this catalogue (or use the Facebook connection)", at: now };
  else {
    try {
      const j = await graph<{ id: string; name?: string; product_count?: number }>(`${s.catalogId}?fields=id,name,product_count`, token);
      check = j.id === s.catalogId ? { ok: true, message: `Connected to catalogue "${j.name ?? j.id}"`, at: now, name: j.name, count: j.product_count } : { ok: false, message: "Meta returned a different catalogue", at: now };
    } catch (e) {
      check = { ok: false, message: `Meta did not accept the token for this catalogue: ${(e as Error).message}`, at: now };
    }
  }
  await saveOrgSetting(orgId, KEY, { ...s, check }, userId);
  return { ok: check.ok, message: check.message };
}

export async function disconnectCatalog(orgId: string) {
  const db = await getDb();
  await db.delete(schema.orgSettings).where(and(eq(schema.orgSettings.orgId, orgId), eq(schema.orgSettings.key, KEY)));
}

// ---------- the items (shared by the feed and the sync) ----------
export type CatalogItem = {
  id: string; item_group_id: string; title: string; description: string; availability: "in stock" | "out of stock"; condition: "new";
  price: string; sale_price: string; link: string; image_link: string; additional_image_link: string; brand: string;
  product_type: string; color: string; size: string; material: string; pattern: string; gtin: string; quantity_to_sell_on_facebook: string;
  productId: string; variantId: string | null;
};
export const FEED_COLUMNS = ["id", "item_group_id", "title", "description", "availability", "condition", "price", "sale_price", "link", "image_link", "additional_image_link", "brand", "product_type", "color", "size", "material", "pattern", "gtin", "quantity_to_sell_on_facebook"] as const;

const OPTION_FIELD: Array<[RegExp, "color" | "size" | "material" | "pattern"]> = [
  [/^(colou?r|shade|metal colou?r)$/i, "color"], [/^(size|ring size|length|width)$/i, "size"], [/^(material|metal|fabric)$/i, "material"], [/^(pattern|design|print|finish|style)$/i, "pattern"],
];
const money = (paise: number) => `${(paise / 100).toFixed(2)} INR`;
const plain = (s: string, max: number) => s.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const gtinOk = (b: string | null | undefined) => (b && /^\d{8}$|^\d{12,14}$/.test(b) ? b : "");

/** Primary verified domain with active SSL, else the hosted link. */
export async function storeOrigin(store: { id: string; slug: string }) {
  const db = await getDb();
  const [d] = await db.select({ host: schema.storeDomains.hostname }).from(schema.storeDomains)
    .where(and(eq(schema.storeDomains.storeId, store.id), eq(schema.storeDomains.isPrimary, true), eq(schema.storeDomains.status, "verified"), eq(schema.storeDomains.sslStatus, "active")));
  return d ? `https://${d.host}` : `${appUrl()}/s/${store.slug}`;
}

/** Catalogue items of a live store: sellable products and variants with buyer prices (running sales included). */
export async function catalogItems(storeId: string, limit = 5000): Promise<CatalogItem[]> {
  const db = await getDb();
  const [store] = await db.select().from(schema.stores).where(eq(schema.stores.id, storeId));
  if (!store) return [];
  const { loadStorefront } = await import("./public");
  const sf = await loadStorefront(store.slug);
  if (!sf || sf.unavailable) return [];
  const origin = await storeOrigin(store);
  const abs = (u: string) => (u.startsWith("http") ? u : `${appUrl()}${u}`);
  const cats = new Map(sf.categories.map((c) => [c.slug, c.name]));
  const ids = sf.products.map((p) => p.id);
  const extra = ids.length ? await db.select({ id: schema.storeProducts.id, sku: schema.storeProducts.sku, stock: schema.storeProducts.stock }).from(schema.storeProducts).where(inArray(schema.storeProducts.id, ids)) : [];
  const vrows = ids.length ? await db.select({ id: schema.storeProductVariants.id, barcode: schema.storeProductVariants.barcode, stock: schema.storeProductVariants.stock })
    .from(schema.storeProductVariants).where(and(inArray(schema.storeProductVariants.productId, ids), eq(schema.storeProductVariants.archived, false))) : [];
  const out: CatalogItem[] = [];
  for (const p of sf.products) {
    if (!p.images.length) continue; // Meta rejects items without a photo
    const base = {
      title: plain(p.title, 200), description: plain(p.description || p.title, 9999), condition: "new" as const, brand: plain(p.brand || sf.name, 100),
      product_type: p.categorySlug ? cats.get(p.categorySlug) ?? "" : "",
    };
    const priceOf = (price: number, compare: number | null) => (compare && compare > price ? { price: money(compare), sale_price: money(price) } : { price: money(price), sale_price: "" });
    if (!p.options.length || !p.variants.length) {
      const stock = extra.find((x) => x.id === p.id)?.stock ?? 0;
      out.push({
        id: p.id, item_group_id: "", ...base, availability: p.inStock ? "in stock" : "out of stock", ...priceOf(p.pricePaise, p.comparePaise),
        link: `${origin}/products/${p.slug}/`, image_link: abs(p.images[0]), additional_image_link: p.images.slice(1, 10).map(abs).join(","),
        color: "", size: "", material: "", pattern: "", gtin: "", quantity_to_sell_on_facebook: String(Math.max(0, stock)), productId: p.id, variantId: null,
      });
      continue;
    }
    for (const v of p.variants) {
      const attrs = { color: "", size: "", material: "", pattern: "" };
      p.options.forEach((o, i) => { const f = OPTION_FIELD.find(([re]) => re.test(o.trim()))?.[1]; if (f && !attrs[f]) attrs[f] = plain(v.values[i] ?? "", 100); });
      const imgs = v.images?.length ? v.images : p.images;
      const row = vrows.find((x) => x.id === v.id);
      out.push({
        id: v.id, item_group_id: p.id, ...base, title: plain(`${p.title} - ${v.title}`, 200), availability: v.inStock ? "in stock" : "out of stock",
        ...priceOf(v.pricePaise, v.comparePaise), link: `${origin}/products/${p.slug}/?variant=${encodeURIComponent(v.id)}`, image_link: abs(imgs[0]),
        additional_image_link: imgs.slice(1, 10).map(abs).join(","), ...attrs, gtin: gtinOk(row?.barcode), quantity_to_sell_on_facebook: String(Math.max(0, row?.stock ?? 0)),
        productId: p.id, variantId: v.id,
      });
    }
    if (out.length >= limit) break;
  }
  return out.slice(0, limit);
}

/** The public feed (CSV in Meta's column names). */
export async function catalogFeedCsv(storeId: string) {
  const items = await catalogItems(storeId, (await featureConfig()).limits.catalogItems);
  return toCsv([...FEED_COLUMNS], items.map((it) => FEED_COLUMNS.map((c) => it[c])));
}

// ---------- direct sync ----------
const hashOf = (it: CatalogItem) => createHash("sha1").update(JSON.stringify(FEED_COLUMNS.map((c) => it[c]))).digest("hex");
const batchData = (it: CatalogItem) => {
  const d: Record<string, unknown> = {
    id: it.id, title: it.title, description: it.description, availability: it.availability, condition: it.condition, price: it.price, link: it.link,
    image_link: it.image_link, brand: it.brand, inventory: Number(it.quantity_to_sell_on_facebook) || 0,
  };
  if (it.item_group_id) d.item_group_id = it.item_group_id;
  if (it.sale_price) d.sale_price = it.sale_price;
  if (it.additional_image_link) d.additional_image_link = it.additional_image_link.split(",");
  for (const k of ["product_type", "color", "size", "material", "pattern", "gtin"] as const) if (it[k]) d[k] = it[k];
  return d;
};

/** Did a merchant change something that should reach the catalogue? Queues a sync in a minute (edits are batched). */
export async function catalogChanged(storeId: string, _productId?: string) {
  void _productId;
  try {
    const db = await getDb();
    const [st] = await db.select({ orgId: schema.stores.orgId }).from(schema.stores).where(eq(schema.stores.id, storeId));
    if (!st) return;
    const s = await catalogSettings(st.orgId);
    if (!s?.catalogId || !s.autoSync || !s.check?.ok) return;
    if (!featureOn(await featureConfig(), "meta_catalog", storeId)) return;
    const slot = Math.floor(Date.now() / 120_000);
    await enqueue("store.catalog.sync", { storeId, kind: "incremental" }, { dedupeKey: `store.catalog.sync:${storeId}:${slot}`, runAt: new Date(Date.now() + 60_000) });
  } catch (e) { console.error("[catalog changed]", (e as Error).message); }
}

/**
 * Push changed (or, for kind "full"/"manual", all) items to Meta and delete the ones that are no longer sellable.
 * Returns retry=true for temporary Meta errors (rate limit / 5xx) so the job backs off and tries again.
 */
export async function syncCatalog(storeId: string, kind: "full" | "incremental" | "manual"): Promise<{ ok: boolean; retry: boolean; message: string }> {
  const db = await getDb();
  const [store] = await db.select().from(schema.stores).where(eq(schema.stores.id, storeId));
  if (!store) return { ok: false, retry: false, message: "Store not found" };
  const cfg = await featureConfig();
  if (!featureOn(cfg, "meta_catalog", storeId)) return { ok: false, retry: false, message: "Catalogue sync is switched off for this store" };
  const s = await catalogSettings(store.orgId);
  if (!s?.catalogId || !s.check?.ok) return { ok: false, retry: false, message: "Catalogue not connected" };
  const token = await tokenFor(store.orgId, s);
  if (!token) return { ok: false, retry: false, message: "No access token" };
  // one run at a time per store
  const [running] = await db.select({ id: schema.storeCatalogRuns.id }).from(schema.storeCatalogRuns)
    .where(and(eq(schema.storeCatalogRuns.storeId, storeId), eq(schema.storeCatalogRuns.status, "running"), sql`${schema.storeCatalogRuns.startedAt} > now() - interval '15 minutes'`));
  if (running) return { ok: false, retry: true, message: "Another sync is running" };
  const runId = newId("scr");
  await db.insert(schema.storeCatalogRuns).values({ id: runId, storeId, orgId: store.orgId, kind });
  const finish = async (status: "done" | "failed", v: { total: number; ok: number; failed: number; message: string }) => {
    await db.update(schema.storeCatalogRuns).set({ status, ...v, finishedAt: new Date() }).where(eq(schema.storeCatalogRuns.id, runId));
    await saveOrgSetting(store.orgId, KEY, { ...s, lastSyncAt: new Date().toISOString(), lastSyncMessage: v.message });
  };
  try {
    const items = await catalogItems(storeId, cfg.limits.catalogItems);
    const known = await db.select().from(schema.storeCatalogItems).where(eq(schema.storeCatalogItems.storeId, storeId));
    const byRid = new Map(known.map((k) => [k.retailerId, k]));
    const send = items.filter((it) => kind !== "incremental" || byRid.get(it.id)?.hash !== hashOf(it) || byRid.get(it.id)?.status !== "synced");
    const live = new Set(items.map((i) => i.id));
    const gone = known.filter((k) => !live.has(k.retailerId) && k.status !== "deleted");
    const requests = [
      ...send.map((it) => ({ method: "UPDATE", data: batchData(it) })),
      ...gone.map((k) => ({ method: "DELETE", data: { id: k.retailerId } })),
    ];
    if (!requests.length) { await finish("done", { total: 0, ok: 0, failed: 0, message: "Everything is up to date" }); return { ok: true, retry: false, message: "up to date" }; }
    const errors = new Map<string, string>();
    for (let i = 0; i < requests.length; i += 1000) {
      const chunk = requests.slice(i, i + 1000);
      const r = await graph<{ handles?: string[]; validation_status?: Array<{ retailer_id: string; errors?: Array<{ message: string }> }> }>(
        `${s.catalogId}/items_batch`, token, { body: { item_type: "PRODUCT_ITEM", allow_upsert: "true", requests: JSON.stringify(chunk) } });
      for (const v of r.validation_status ?? []) if (v.errors?.length) errors.set(v.retailer_id, v.errors.map((e) => e.message).join("; ").slice(0, 300));
      // Meta checks the batch in the background: read its result once (a few seconds) for per-item errors
      for (const h of r.handles ?? []) {
        for (let k = 0; k < 4; k++) {
          await new Promise((res) => setTimeout(res, k === 0 ? 2000 : 4000));
          const st = await graph<{ data?: Array<{ status: string; errors?: Array<{ id?: string; message: string }> }> }>(`${s.catalogId}/check_batch_request_status?handle=${encodeURIComponent(h)}`, token).catch(() => null);
          const d = st?.data?.[0];
          if (!d || d.status === "started" || d.status === "dispatched") continue;
          for (const e of d.errors ?? []) if (e.id) errors.set(e.id, e.message.slice(0, 300));
          break;
        }
      }
    }
    const now = new Date();
    for (const it of send) {
      const err = errors.get(it.id) ?? null;
      const v = { status: err ? "failed" : "synced", lastError: err, hash: err ? null : hashOf(it), syncedAt: err ? undefined : now, updatedAt: now, productId: it.productId, variantId: it.variantId };
      await db.insert(schema.storeCatalogItems).values({ id: newId("sci"), storeId, orgId: store.orgId, retailerId: it.id, ...v, syncedAt: err ? null : now })
        .onConflictDoUpdate({ target: [schema.storeCatalogItems.storeId, schema.storeCatalogItems.retailerId], set: v });
    }
    if (gone.length) await db.update(schema.storeCatalogItems).set({ status: "deleted", updatedAt: now })
      .where(and(eq(schema.storeCatalogItems.storeId, storeId), inArray(schema.storeCatalogItems.retailerId, gone.map((g) => g.retailerId)), notInArray(schema.storeCatalogItems.retailerId, errors.size ? [...errors.keys()] : ["-"])));
    const failed = send.filter((it) => errors.has(it.id)).length;
    const message = `${send.length - failed} item${send.length - failed === 1 ? "" : "s"} sent${gone.length ? `, ${gone.length} removed` : ""}${failed ? `, ${failed} rejected by Meta` : ""}`;
    await finish(failed && failed === send.length ? "failed" : "done", { total: requests.length, ok: send.length - failed + gone.length, failed, message });
    return { ok: !failed, retry: false, message };
  } catch (e) {
    const err = e as Error & { status?: number };
    const temp = !err.status || err.status === 429 || err.status >= 500;
    await finish("failed", { total: 0, ok: 0, failed: 0, message: `Sync failed: ${err.message}` });
    return { ok: false, retry: temp, message: err.message };
  }
}

/** Every 30 minutes: changed items of every connected store; once a day: everything (catches sale start / end). */
export async function sweepCatalogs(full: boolean) {
  const db = await getDb();
  const rows = await db.select({ orgId: schema.orgSettings.orgId }).from(schema.orgSettings)
    .where(and(eq(schema.orgSettings.key, KEY), sql`${schema.orgSettings.value}->'check'->>'ok' = 'true'`, sql`coalesce(${schema.orgSettings.value}->>'autoSync', 'true') = 'true'`));
  if (!rows.length) return 0;
  const stores = await db.select({ id: schema.stores.id }).from(schema.stores).where(and(inArray(schema.stores.orgId, rows.map((r) => r.orgId)), eq(schema.stores.status, "live")));
  const slot = full ? new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10) : String(Math.floor(Date.now() / 1_800_000));
  for (const s of stores) await enqueue("store.catalog.sync", { storeId: s.id, kind: full ? "full" : "incremental" }, { dedupeKey: `store.catalog.sync:${s.id}:${full ? "full" : "inc"}:${slot}` });
  return stores.length;
}

/** Sync report (CSV) for the merchant: every catalogue item and its last result. */
export async function catalogReportCsv(storeId: string) {
  const db = await getDb();
  const rows = await db.select({ i: schema.storeCatalogItems, title: schema.storeProducts.title }).from(schema.storeCatalogItems)
    .leftJoin(schema.storeProducts, eq(schema.storeProducts.id, schema.storeCatalogItems.productId))
    .where(eq(schema.storeCatalogItems.storeId, storeId)).orderBy(schema.storeCatalogItems.status).limit(20_000);
  return toCsv(["item_id", "product", "variant_id", "status", "last_synced", "error"], rows.map(({ i, title }) => [i.retailerId, title ?? "", i.variantId ?? "", i.status, i.syncedAt?.toISOString() ?? "", i.lastError ?? ""]));
}
