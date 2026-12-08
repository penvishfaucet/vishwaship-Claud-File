import { NextResponse } from "next/server";
import { and, eq, ne } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { enqueue } from "@/server/jobs/runner";
import { decryptJson, encryptJson } from "@/server/security/crypto";
import type { StoreCreds } from "@/server/stores/clients";
import { shopHost, shopifyAppConfig, verifyShopifyWebhook } from "@/server/stores/shopify-app";
import { newId } from "@/server/util/ids";

/**
 * Webhooks from stores that installed Vishwaship's Shopify app (one-click connections).
 *  - orders/create     → pull the store's new orders now instead of waiting for the 15-minute sync
 *  - app/uninstalled   → the merchant removed the app: mark the channel disconnected and delete its tokens
 *  - customers/data_request, customers/redact, shop/redact → Shopify's mandatory privacy webhooks
 * The signature is checked against the RAW body with the app's client secret; a bad signature gets 401 (Shopify requires it).
 */
export async function POST(req: Request) {
  const raw = await req.text();
  const app = shopifyAppConfig();
  if (!app || !verifyShopifyWebhook(raw, req.headers.get("x-shopify-hmac-sha256"), app.clientSecret)) return NextResponse.json({ error: "invalid signature" }, { status: 401 });
  const topic = req.headers.get("x-shopify-topic") ?? "";
  const shop = shopHost(req.headers.get("x-shopify-shop-domain"));
  if (!shop) return NextResponse.json({ ok: true });
  const db = await getDb();
  const eventId = req.headers.get("x-shopify-webhook-id") ?? req.headers.get("x-shopify-event-id") ?? newId("shpevt");
  // No order or buyer data is kept from the webhook body — the order itself is read through the normal sync.
  const ins = await db.insert(schema.inboundEvents).values({ id: newId("ie"), provider: "shopify", dedupeKey: `shopify:${eventId}`, verified: true, payloadRedacted: { topic, shop } }).onConflictDoNothing().returning();
  if (!ins.length) return NextResponse.json({ ok: true, duplicate: true });

  const conns = await db.select().from(schema.storeConnections)
    .where(and(eq(schema.storeConnections.platform, "shopify"), eq(schema.storeConnections.storeUrl, `https://${shop}`), ne(schema.storeConnections.status, "disconnected")));
  // Only connections made through our app; a merchant's own-app connection for the same store is not ours to touch.
  const ours = conns.filter((c) => { try { return decryptJson<StoreCreds>(c.credentialsEnc).oauth === true; } catch { return false; } });

  if (topic === "orders/create") {
    const slot = Math.floor(Date.now() / 60_000);
    for (const c of ours) if (c.status === "connected" && c.warehouseId) await enqueue("store.sync", { connectionId: c.id }, { dedupeKey: `store.sync:${c.id}:hook:${slot}` });
  } else if (topic === "app/uninstalled" || topic === "shop/redact") {
    for (const c of ours) await db.update(schema.storeConnections).set({ status: "disconnected", credentialsEnc: encryptJson({}), autoSync: false, lastError: "The Vishwaship app was removed from this Shopify store" }).where(eq(schema.storeConnections.id, c.id));
  }
  // customers/data_request and customers/redact: buyer details live only on the merchant's own orders inside their
  // Vishwaship account; the request is recorded above (inbound_events) for the support team to action with the merchant.
  return NextResponse.json({ ok: true });
}
