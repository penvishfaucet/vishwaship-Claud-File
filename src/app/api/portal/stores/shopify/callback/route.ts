import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { apiCustomer } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { enqueue } from "@/server/jobs/runner";
import { encryptJson } from "@/server/security/crypto";
import { shopify, type StoreCreds } from "@/server/stores/clients";
import { missingScopes, shopHost, shopifyAppConfig, shopifyExchangeCode, shopifyRegisterWebhooks, verifyShopifyQuery } from "@/server/stores/shopify-app";
import { newId } from "@/server/util/ids";

/** Shopify sends the merchant back here after "Install". The one-time code is swapped for the store's token and saved encrypted. */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const appUrl = (process.env.APP_URL ?? url.origin).replace(/\/+$/, "");
  const back = (q: string) => {
    const r = NextResponse.redirect(`${appUrl}/portal/integrations/?${q}`);
    r.cookies.delete({ name: "vs_shp_oauth", path: "/api/portal/stores/shopify" });
    return r;
  };
  const fail = (m: string) => back(`shopify_error=${encodeURIComponent(m.slice(0, 200))}`);
  const app = shopifyAppConfig();
  if (!app) return fail("One-click Shopify connect is not switched on.");
  const s = await apiCustomer();
  if (!s) return NextResponse.redirect(`${appUrl}/login/?next=${encodeURIComponent("/portal/integrations/")}`);
  const u = url.searchParams;
  let saved: { state?: string; shop?: string; orgId?: string; warehouseId?: string | null } = {};
  try { saved = JSON.parse((await cookies()).get("vs_shp_oauth")?.value ?? "{}"); } catch { /* treated as missing */ }
  const shop = shopHost(u.get("shop")), state = u.get("state"), code = u.get("code");
  if (!verifyShopifyQuery(u, app.clientSecret)) return fail("The reply from Shopify could not be verified. Please click One Click Integration again.");
  if (!state || state !== saved.state || saved.orgId !== s.orgId || !shop || shop !== saved.shop) return fail("The Shopify sign-in expired or did not match. Please click One Click Integration again.");
  if (!code) return fail("Shopify did not approve the connection.");
  const base = `https://${shop}`;
  let creds: StoreCreds, message: string;
  try {
    creds = await shopifyExchangeCode(shop, code);
    const missing = missingScopes(creds.scope, app.scopes);
    if (missing.length) return fail(`Shopify did not grant: ${missing.join(", ")}. Install the app again and approve all permissions.`);
    message = await shopify.test(base, creds);
  } catch (e) { return fail((e as Error).message); }
  const db = await getDb();
  const [existing] = await db.select().from(schema.storeConnections).where(and(eq(schema.storeConnections.orgId, s.orgId), eq(schema.storeConnections.storeUrl, base)));
  const id = existing?.id ?? newId("store");
  const warehouseId = saved.warehouseId ?? existing?.warehouseId ?? null;
  const values = { credentialsEnc: encryptJson(creds), credentialsHint: "One-click app", status: "connected", lastError: null, warehouseId };
  // one-click means hands-free: auto-sync is on after every install — also a re-install, because removing the app
  // switched it off (bug 2026-12-09: a re-connected store stayed "In-Active"). The merchant can switch it off in the table.
  if (existing) await db.update(schema.storeConnections).set({ ...values, autoSync: true }).where(eq(schema.storeConnections.id, id));
  else await db.insert(schema.storeConnections).values({ id, orgId: s.orgId, platform: "shopify", storeUrl: base, autoSync: true, ...values });
  await audit({ actorUserId: s.userId, actorKind: "customer", orgId: s.orgId, action: "store.connect", targetType: "store_connection", targetId: id, details: { platform: "shopify", via: "oauth", host: shop } });
  // Best effort: live order webhooks and a first import. A failure here never undoes the connection (the 15-minute sync still runs).
  try { await shopifyRegisterWebhooks(base, creds, appUrl); } catch { /* falls back to scheduled sync */ }
  if (warehouseId) try { await enqueue("store.sync", { connectionId: id }, { dedupeKey: `store.sync:${id}:connect:${Math.floor(Date.now() / 60_000)}` }); } catch { /* manual Sync still works */ }
  return back(`shopify=${warehouseId ? "connected" : "needs_pickup"}&shop_msg=${encodeURIComponent(message.slice(0, 120))}`);
}
