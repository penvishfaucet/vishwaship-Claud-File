import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { apiCustomer } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { shopHost, shopifyAppConfig, verifyShopifyQuery } from "@/server/stores/shopify-app";
import { newId } from "@/server/util/ids";

/**
 * "One Click Integration" for Shopify. Two ways in:
 *  1. Portal → Integrations → Shopify → One Click Integration (?shop=…&warehouseId=…)
 *  2. From Shopify itself (App Store / install link). Shopify opens this URL — it is the app's "App URL" —
 *     with ?shop=…&hmac=…&timestamp=…. Shopify requires the app to authenticate IMMEDIATELY, before any other
 *     screen, so a visitor who is not logged in to Vishwaship goes straight to Shopify's install screen too; the
 *     callback then keeps the store's token (encrypted cookie) while they log in or sign up, and …/shopify/claim
 *     attaches the store to their account.
 * Either way the merchant lands on Shopify's "Install app" screen, and Shopify returns to …/shopify/callback.
 * Needs SHOPIFY_APP_CLIENT_ID / SHOPIFY_APP_CLIENT_SECRET and `${APP_URL}/api/portal/stores/shopify/callback`
 * as an allowed redirect URL on the app.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const appUrl = (process.env.APP_URL ?? url.origin).replace(/\/+$/, "");
  const fail = (m: string) => NextResponse.redirect(`${appUrl}/portal/integrations/?shopify_error=${encodeURIComponent(m)}`);
  const app = shopifyAppConfig();
  if (!app) return fail("One-click Shopify connect is not switched on yet. Use your own app's Client ID and secret instead.");
  const q = url.searchParams;
  // A request that claims to come from Shopify must carry Shopify's signature.
  if (q.has("hmac") && !verifyShopifyQuery(q, app.clientSecret)) return fail("The request from Shopify could not be verified. Please start again from Integrations.");
  const shop = shopHost(q.get("shop"));
  if (!shop) return fail("Enter your Shopify store address, e.g. yourstore.myshopify.com");
  const s = await apiCustomer();
  // Not logged in: only a request signed by Shopify may start the install without an account (see 2. above).
  if (!s && !q.has("hmac")) return NextResponse.redirect(`${appUrl}/login/?next=${encodeURIComponent(`/api/portal/stores/shopify/authorize?shop=${shop}`)}`);
  let warehouseId: string | undefined;
  if (s) {
    if (!(await hasFeature(s.orgId, "store_channels"))) return fail("Store channels is not enabled for your account");
    const db = await getDb();
    const whs = await db.select({ id: schema.warehouses.id }).from(schema.warehouses).where(and(eq(schema.warehouses.orgId, s.orgId), eq(schema.warehouses.active, true)));
    const wanted = q.get("warehouseId");
    // Arriving from Shopify there is no pickup address chosen yet: use the account's only/first one; it can be changed after connecting.
    warehouseId = wanted ? whs.find((w) => w.id === wanted)?.id : whs[0]?.id;
    if (wanted && !warehouseId) return fail("Choose a pickup address");
  }
  const state = newId("shp", 24);
  const consent = new URL(`https://${shop}/admin/oauth/authorize`);
  consent.searchParams.set("client_id", app.clientId);
  consent.searchParams.set("scope", app.scopes);
  consent.searchParams.set("redirect_uri", `${appUrl}/api/portal/stores/shopify/callback`);
  consent.searchParams.set("state", state);
  const res = NextResponse.redirect(consent.toString());
  res.cookies.set("vs_shp_oauth", JSON.stringify({ state, shop, orgId: s?.orgId ?? null, warehouseId: warehouseId ?? null }), { httpOnly: true, secure: true, sameSite: "lax", path: "/api/portal/stores/shopify", maxAge: 900 });
  return res;
}
