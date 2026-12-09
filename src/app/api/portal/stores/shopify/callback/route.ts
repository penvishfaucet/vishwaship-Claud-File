import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { apiCustomer } from "@/server/auth/session";
import { encryptJson } from "@/server/security/crypto";
import { shopify, type StoreCreds } from "@/server/stores/clients";
import { missingScopes, shopHost, shopifyAppConfig, shopifyExchangeCode, verifyShopifyQuery } from "@/server/stores/shopify-app";
import { PENDING_COOKIE, saveOneClickConnection, type PendingStore } from "@/server/stores/shopify-connect";

/**
 * Shopify sends the merchant back here after "Install". The one-time code is swapped for the store's token and saved encrypted.
 * A merchant who installed straight from Shopify and is not logged in to Vishwaship yet: the token waits in an
 * encrypted, http-only cookie (1 hour) while they log in or sign up; …/shopify/claim then attaches the store.
 */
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
  const u = url.searchParams;
  let saved: { state?: string; shop?: string; orgId?: string | null; warehouseId?: string | null } = {};
  try { saved = JSON.parse((await cookies()).get("vs_shp_oauth")?.value ?? "{}"); } catch { /* treated as missing */ }
  const shop = shopHost(u.get("shop")), state = u.get("state"), code = u.get("code");
  if (!verifyShopifyQuery(u, app.clientSecret)) return fail("The reply from Shopify could not be verified. Please click One Click Integration again.");
  // The install must have been started by this browser, and — when it was started from an account — by this account.
  if (!state || state !== saved.state || !shop || shop !== saved.shop || (saved.orgId && saved.orgId !== s?.orgId)) return fail("The Shopify sign-in expired or did not match. Please click One Click Integration again.");
  if (!code) return fail("Shopify did not approve the connection.");
  let creds: StoreCreds, message: string;
  try {
    creds = await shopifyExchangeCode(shop, code);
    const missing = missingScopes(creds.scope, app.scopes);
    if (missing.length) return fail(`Shopify did not grant: ${missing.join(", ")}. Install the app again and approve all permissions.`);
    message = await shopify.test(`https://${shop}`, creds);
  } catch (e) { return fail((e as Error).message); }
  if (!s) {
    const r = NextResponse.redirect(`${appUrl}/login/?next=${encodeURIComponent("/api/portal/stores/shopify/claim/")}&msg=${encodeURIComponent("Shopify store approved. Log in or create your Vishwaship account to finish connecting it.")}`);
    r.cookies.delete({ name: "vs_shp_oauth", path: "/api/portal/stores/shopify" });
    r.cookies.set(PENDING_COOKIE, encryptJson({ shop, creds, at: Date.now() } satisfies PendingStore), { httpOnly: true, secure: true, sameSite: "lax", path: "/api/portal/stores/shopify", maxAge: 3600 });
    return r;
  }
  const r = await saveOneClickConnection({ orgId: s.orgId, userId: s.userId, shop, creds, warehouseId: saved.warehouseId, appUrl });
  return back(`shopify=${r.hasPickup ? "connected" : "needs_pickup"}&shop_msg=${encodeURIComponent(message.slice(0, 120))}`);
}
