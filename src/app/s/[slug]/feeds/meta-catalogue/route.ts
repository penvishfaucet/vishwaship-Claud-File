import { and, eq } from "drizzle-orm";
import { headers } from "next/headers";
import { getDb, schema } from "@/server/db/client";
import { storeByHost } from "@/server/store/domains";
import { storeFeatures } from "@/server/store/features";
import { catalogFeedCsv } from "@/server/store/meta-catalog";
import { merchantHost } from "../../_sf";

export const dynamic = "force-dynamic";

/**
 * Meta (Facebook / Instagram) catalogue data feed of one store, as CSV: one row per sellable product or variant with the
 * buyer price, stock status, photos and link. Commerce Manager → Data sources → Data feed → Scheduled feed → this URL.
 * Only live stores; never cost price, supplier or any secret. Works on the hosted link and on the store's own domain.
 */
export async function GET(_req: Request, ctx: { params: Promise<{ slug: string }> }) {
  const { slug } = await ctx.params;
  const db = await getDb();
  let storeId: string | null = null;
  if (slug === "_domain" || slug === "~d" || slug === "%7Ed") {
    const host = merchantHost(await headers());
    storeId = host ? await storeByHost(host) : null;
  } else if (slug !== "demo") {
    const [s] = await db.select({ id: schema.stores.id }).from(schema.stores).where(and(eq(schema.stores.slug, slug.toLowerCase()), eq(schema.stores.status, "live")));
    storeId = s?.id ?? null;
  }
  if (!storeId) return new Response("Not found", { status: 404 });
  const [store] = await db.select({ status: schema.stores.status }).from(schema.stores).where(eq(schema.stores.id, storeId));
  if (store?.status !== "live" || !(await storeFeatures(storeId)).meta_catalog) return new Response("Not found", { status: 404 });
  const csv = await catalogFeedCsv(storeId);
  return new Response(csv, { headers: { "content-type": "text/csv; charset=utf-8", "cache-control": "public, max-age=900", "x-robots-tag": "noindex" } });
}
