import "server-only";
import { and, eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { enqueue } from "@/server/jobs/runner";
import { decryptJson, encryptJson, maskSecret } from "@/server/security/crypto";
import { newId } from "@/server/util/ids";

/**
 * WooCommerce one-click connect, using WooCommerce's built-in app authorisation (/wc-auth/v1/authorize).
 * The merchant logs in to their own WordPress and clicks Approve; WooCommerce then POSTs a fresh read/write
 * REST key to our callback, server to server. No WooCommerce plugin or app review is needed.
 * The callback carries no cookie, so who asked for the key travels in `user_id` as an encrypted, short-lived state.
 */
export type WooState = { o: string; u: string; w: string; b: string; e: number };
const TTL_MS = 30 * 60_000;

export function wooState(s: { orgId: string; userId: string; warehouseId: string; base: string }, now = Date.now()): string {
  return encryptJson({ o: s.orgId, u: s.userId, w: s.warehouseId, b: s.base, e: now + TTL_MS } satisfies WooState);
}

export function readWooState(raw: string, now = Date.now()): WooState | null {
  try {
    const s = decryptJson<WooState>(raw);
    if (!s || typeof s.o !== "string" || typeof s.b !== "string" || !(s.e > now)) return null;
    return s;
  } catch { return null; }
}

export function wooAuthorizeUrl(base: string, state: string, appUrl: string): string {
  const u = new URL(`${base}/wc-auth/v1/authorize`);
  u.searchParams.set("app_name", "Vishwaship");
  u.searchParams.set("scope", "read_write");
  u.searchParams.set("user_id", state);
  u.searchParams.set("return_url", `${appUrl}/portal/integrations/?woo=return`);
  // trailing slash: the site redirects slash-less POSTs (308), which WordPress would not follow
  u.searchParams.set("callback_url", `${appUrl}/api/webhooks/woocommerce-auth/`);
  return u.toString();
}

/**
 * Saves the key WooCommerce sent. The key is not tested here: WooCommerce waits on this call, and on small
 * hosts a request back into the same site can time out. The first sync (queued now) tests it and shows any error.
 */
export async function saveWooKey(body: { user_id?: unknown; consumer_key?: unknown; consumer_secret?: unknown; key_permissions?: unknown }): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const st = typeof body.user_id === "string" ? readWooState(body.user_id) : null;
  if (!st) return { ok: false, error: "expired or unknown request" };
  const key = typeof body.consumer_key === "string" ? body.consumer_key.trim() : "";
  const secret = typeof body.consumer_secret === "string" ? body.consumer_secret.trim() : "";
  if (!/^ck_[a-f0-9]{20,}$/i.test(key) || !/^cs_[a-f0-9]{20,}$/i.test(secret)) return { ok: false, error: "bad key" };
  if (body.key_permissions !== undefined && body.key_permissions !== "read_write") return { ok: false, error: "read/write access is needed" };
  const db = await getDb();
  const [wh] = await db.select({ id: schema.warehouses.id }).from(schema.warehouses).where(and(eq(schema.warehouses.id, st.w), eq(schema.warehouses.orgId, st.o)));
  const [existing] = await db.select().from(schema.storeConnections).where(and(eq(schema.storeConnections.orgId, st.o), eq(schema.storeConnections.storeUrl, st.b)));
  const id = existing?.id ?? newId("store");
  const values = { credentialsEnc: encryptJson({ key, secret }), credentialsHint: `One-click ${maskSecret(key)}`, status: "connected", lastError: null, warehouseId: wh?.id ?? existing?.warehouseId ?? null };
  if (existing) await db.update(schema.storeConnections).set({ ...values, autoSync: true }).where(eq(schema.storeConnections.id, id));
  else await db.insert(schema.storeConnections).values({ id, orgId: st.o, platform: "woocommerce", storeUrl: st.b, autoSync: true, ...values });
  await audit({ actorUserId: st.u, actorKind: "customer", orgId: st.o, action: "store.connect", targetType: "store_connection", targetId: id, details: { platform: "woocommerce", via: "wc-auth", host: new URL(st.b).host } });
  if (values.warehouseId) try { await enqueue("store.sync", { connectionId: id }, { dedupeKey: `store.sync:${id}:connect:${Math.floor(Date.now() / 60_000)}` }); } catch { /* manual Sync still works */ }
  return { ok: true, id };
}
