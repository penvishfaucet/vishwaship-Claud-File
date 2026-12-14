import "server-only";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";
import { audit } from "@/server/audit";

/**
 * Platform switches for the Store Builder upgrade (owner 2026-12-14). Every feature is ON for every store by default
 * and free (no plan gate). Vishwaship Admin → Online Stores → Store features can switch a feature off for everyone, or
 * only for chosen stores (phased rollout / a store that misuses it), and set the limits. Stored in pricing_settings.
 *
 * Switching a feature off never deletes a merchant's data: it only hides the feature until it is switched on again.
 */
export const STORE_FEATURES = {
  variants: { name: "Advanced product variants", hint: "Variant photos, swatches, box size, barcode, bulk editor and variant CSV" },
  gallery: { name: "Product image gallery", hint: "Gallery layouts, zoom, alt text and photo fit settings" },
  announcement: { name: "Announcement bar", hint: "Rotating / scrolling announcements with schedule and page rules" },
  meta_catalog: { name: "Meta product catalogue", hint: "Catalogue feed URL and automatic sync to Facebook & Instagram catalogues" },
  meta_events: { name: "Meta Conversions API (all events)", hint: "ViewContent, AddToCart, InitiateCheckout … sent from the server too (Purchase is always sent)" },
} as const;
export type StoreFeature = keyof typeof STORE_FEATURES;
/** Org setting: the merchant closed the "New in your store builder" card. */
export const DISCOVER_KEY = "store_upgrade_2026_12_seen";
export const FEATURE_KEYS = Object.keys(STORE_FEATURES) as StoreFeature[];

export const LIMIT_DEFAULTS = { maxVariants: 250, maxImages: 15, maxAnnouncements: 10, catalogItems: 5000 };
export type FeatureConfig = {
  /** Global switch per feature. */
  on: Record<StoreFeature, boolean>;
  /** Stores (ids) a feature is switched off for, while it is on for everyone else. */
  offFor: Record<StoreFeature, string[]>;
  limits: typeof LIMIT_DEFAULTS;
};
const KEY = "store_features";
const DEFAULTS: FeatureConfig = {
  on: Object.fromEntries(FEATURE_KEYS.map((k) => [k, true])) as Record<StoreFeature, boolean>,
  offFor: Object.fromEntries(FEATURE_KEYS.map((k) => [k, []])) as unknown as Record<StoreFeature, string[]>,
  limits: LIMIT_DEFAULTS,
};

export async function featureConfig(): Promise<FeatureConfig> {
  const v = (await getSetting<Partial<FeatureConfig>>(KEY, {})).value ?? {};
  return {
    on: { ...DEFAULTS.on, ...(v.on ?? {}) },
    offFor: { ...DEFAULTS.offFor, ...(v.offFor ?? {}) },
    limits: { ...LIMIT_DEFAULTS, ...(v.limits ?? {}) },
  };
}

/** Is this feature available to this store? */
export function featureOn(cfg: FeatureConfig, f: StoreFeature, storeId: string) {
  return cfg.on[f] && !(cfg.offFor[f] ?? []).includes(storeId);
}

/** All features of one store in one read (storefront / portal pages). */
export async function storeFeatures(storeId: string) {
  const cfg = await featureConfig();
  return { ...(Object.fromEntries(FEATURE_KEYS.map((k) => [k, featureOn(cfg, k, storeId)])) as Record<StoreFeature, boolean>), limits: cfg.limits };
}

export const FeatureConfigInput = z.object({
  on: z.record(z.string(), z.boolean()),
  offFor: z.record(z.string(), z.array(z.string().regex(/^[A-Za-z0-9_-]{4,64}$/)).max(5000)),
  limits: z.object({
    maxVariants: z.coerce.number().int().min(10).max(1000),
    maxImages: z.coerce.number().int().min(1).max(30),
    maxAnnouncements: z.coerce.number().int().min(1).max(30),
    catalogItems: z.coerce.number().int().min(100).max(50_000),
  }),
});

export async function saveFeatureConfig(staffId: string, input: z.infer<typeof FeatureConfigInput>) {
  const next: FeatureConfig = {
    on: Object.fromEntries(FEATURE_KEYS.map((k) => [k, input.on[k] ?? true])) as Record<StoreFeature, boolean>,
    offFor: Object.fromEntries(FEATURE_KEYS.map((k) => [k, [...new Set(input.offFor[k] ?? [])]])) as Record<StoreFeature, string[]>,
    limits: input.limits,
  };
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  if (row) await db.update(schema.pricingSettings).set({ value: next, version: row.version + 1, updatedAt: new Date() }).where(eq(schema.pricingSettings.key, KEY));
  else await db.insert(schema.pricingSettings).values({ key: KEY, value: next });
  await audit({ actorUserId: staffId, actorKind: "staff", action: "store.features", targetType: "setting", targetId: KEY, details: next });
  return next;
}

/** Switch one feature on/off for one store (Admin → store page). */
export async function setStoreFeature(staffId: string, storeId: string, f: StoreFeature, on: boolean) {
  const cfg = await featureConfig();
  const list = new Set(cfg.offFor[f] ?? []);
  if (on) list.delete(storeId); else list.add(storeId);
  return saveFeatureConfig(staffId, { on: cfg.on, offFor: { ...cfg.offFor, [f]: [...list] }, limits: cfg.limits });
}
