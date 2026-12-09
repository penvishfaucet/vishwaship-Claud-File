import "server-only";
import { and, eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { enqueue } from "@/server/jobs/runner";
import { encryptJson } from "@/server/security/crypto";
import type { StoreCreds } from "@/server/stores/clients";
import { shopifyRegisterWebhooks } from "@/server/stores/shopify-app";
import { newId } from "@/server/util/ids";

/** Cookie that keeps a just-installed store's token (encrypted) while the merchant logs in or signs up. */
export const PENDING_COOKIE = "vs_shp_pending";
export type PendingStore = { shop: string; creds: StoreCreds; at: number };

/**
 * Save (or refresh) a one-click Shopify connection for an account, register the live webhooks and queue a first import.
 * Returns whether a pickup address is mapped — without one, orders cannot be imported yet.
 */
export async function saveOneClickConnection(o: { orgId: string; userId: string; shop: string; creds: StoreCreds; warehouseId?: string | null; appUrl: string }): Promise<{ id: string; hasPickup: boolean }> {
  const base = `https://${o.shop}`;
  const db = await getDb();
  const [existing] = await db.select().from(schema.storeConnections).where(and(eq(schema.storeConnections.orgId, o.orgId), eq(schema.storeConnections.storeUrl, base)));
  const id = existing?.id ?? newId("store");
  let warehouseId = o.warehouseId ?? existing?.warehouseId ?? null;
  if (!warehouseId) {
    // installed from Shopify before logging in: use the account's first active pickup address, if it has one
    const [w] = await db.select({ id: schema.warehouses.id }).from(schema.warehouses).where(and(eq(schema.warehouses.orgId, o.orgId), eq(schema.warehouses.active, true)));
    warehouseId = w?.id ?? null;
  }
  const values = { credentialsEnc: encryptJson(o.creds), credentialsHint: "One-click app", status: "connected", lastError: null, warehouseId };
  // one-click means hands-free: auto-sync is on after every install — also a re-install, because removing the app
  // switched it off (bug 2026-12-09: a re-connected store stayed "In-Active"). The merchant can switch it off in the table.
  if (existing) await db.update(schema.storeConnections).set({ ...values, autoSync: true }).where(eq(schema.storeConnections.id, id));
  else await db.insert(schema.storeConnections).values({ id, orgId: o.orgId, platform: "shopify", storeUrl: base, autoSync: true, ...values });
  await audit({ actorUserId: o.userId, actorKind: "customer", orgId: o.orgId, action: "store.connect", targetType: "store_connection", targetId: id, details: { platform: "shopify", via: "oauth", host: o.shop } });
  // Best effort: live order webhooks and a first import. A failure here never undoes the connection (the 15-minute sync still runs).
  try { await shopifyRegisterWebhooks(base, o.creds, o.appUrl); } catch { /* falls back to scheduled sync */ }
  if (warehouseId) try { await enqueue("store.sync", { connectionId: id }, { dedupeKey: `store.sync:${id}:connect:${Math.floor(Date.now() / 60_000)}` }); } catch { /* manual Sync still works */ }
  return { id, hasPickup: !!warehouseId };
}
