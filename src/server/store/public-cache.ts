import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { liveOrigin, storeByHost } from "./domains";
import { hotCache } from "./hot-cache";
import { type Storefront, loadStorefront } from "./public";
import { productReviews } from "./reviews";

/**
 * What a buyer's page view needs, from memory (hot-cache.ts). Only what every buyer sees alike: never carts, sessions,
 * buyer accounts or orders. Checkout reads the database itself, so an old copy can never decide a price or stock there.
 * Treat the returned objects as read-only: all visitors share them.
 */
const TTL_MS = 20_000, STALE_MS = 10 * 60_000;
type Kept = { sf: Storefront; orgId: string } | null;

const fronts = hotCache<Kept>("storefront", {
  ttlMs: TTL_MS, staleMs: STALE_MS, maxWeight: 20_000, keep: (v) => !!v, orgOf: (v) => v?.orgId ?? null,
  // roughly the size: one per product and per variant
  weigh: (v) => 5 + (v?.sf.products.reduce((n, p) => n + 1 + p.variants.length, 0) ?? 0),
});
const facts = hotCache<{ v: unknown }>("store-facts", { ttlMs: TTL_MS, staleMs: STALE_MS, maxWeight: 10_000, keep: (x) => x.v !== null });
const fact = async <T>(key: string, load: () => Promise<T>): Promise<T> => (await facts.get(key, async () => ({ v: await load() }))).v as T;

/** The live storefront as buyers see it. The owner's preview and the demo store never come through here. */
export async function cachedStorefront(slug: string): Promise<Storefront | null> {
  const k = await fronts.get(slug, async () => {
    const sf = await loadStorefront(slug);
    if (!sf) return null;
    const [s] = await (await getDb()).select({ orgId: schema.stores.orgId }).from(schema.stores).where(eq(schema.stores.id, sf.id));
    return s ? { sf, orgId: s.orgId } : null;
  });
  return k?.sf ?? null;
}

/** Merchant domain → store slug. "Not found" is not kept, so a newly connected domain works at once. */
export const cachedSlugByHost = (host: string) => fact<string | null>(`host:${host}`, async () => {
  const id = await storeByHost(host);
  if (!id) return null;
  const [s] = await (await getDb()).select({ slug: schema.stores.slug }).from(schema.stores).where(eq(schema.stores.id, id));
  return s?.slug ?? null;
});
export const cachedLiveOrigin = (slug: string) => fact(`origin:${slug}`, async () => (await liveOrigin(slug)) ?? "").then((x) => x || null);
export const cachedReviews = (storeId: string, productId: string) => fact(`reviews:${storeId}:${productId}`, () => productReviews(storeId, productId));
