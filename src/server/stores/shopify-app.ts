import "server-only";
import { createHmac } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { decryptJson, encryptJson, hmacSha256Hex, safeEqual } from "@/server/security/crypto";
import { safeFetch } from "@/server/security/safe-fetch";
import { SHOPIFY_API_VERSION, type StoreCreds, shopify } from "./clients";

/**
 * Vishwaship's own Shopify app ("One Click Integration").
 * The merchant clicks one button, approves the app on Shopify's "Install app" screen and comes back connected —
 * no Client ID / secret to copy. Uses the authorization-code grant with EXPIRING offline tokens
 * (mandatory for public apps created after 1 April 2026): access token lives 1 hour, refresh token 90 days and
 * rotates on every refresh, so the refreshed pair is written back to store_connections each time.
 *
 * Set SHOPIFY_APP_CLIENT_ID / SHOPIFY_APP_CLIENT_SECRET (Shopify Dev Dashboard → the Vishwaship app → Settings).
 */
export const SHOPIFY_APP_DEFAULT_SCOPES = "read_orders,read_merchant_managed_fulfillment_orders,write_merchant_managed_fulfillment_orders";

export function shopifyAppConfig() {
  const clientId = process.env.SHOPIFY_APP_CLIENT_ID?.trim(), clientSecret = process.env.SHOPIFY_APP_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return null;
  return { clientId, clientSecret, scopes: process.env.SHOPIFY_APP_SCOPES?.trim() || SHOPIFY_APP_DEFAULT_SCOPES };
}

const SHOP_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

/** "mystore", "mystore.myshopify.com", "https://mystore.myshopify.com/admin" or "admin.shopify.com/store/mystore" → "mystore.myshopify.com" (or null). */
export function shopHost(raw: string | null | undefined): string | null {
  let s = (raw ?? "").trim().toLowerCase();
  if (!s) return null;
  const adminUrl = s.match(/admin\.shopify\.com\/store\/([a-z0-9][a-z0-9-]*)/);
  if (adminUrl) s = adminUrl[1];
  s = s.replace(/^https?:\/\//, "").replace(/[/?#].*$/, "");
  if (/^[a-z0-9][a-z0-9-]*$/.test(s)) s = `${s}.myshopify.com`;
  return SHOP_RE.test(s) ? s : null;
}

/** Shopify signs install and callback redirects: hex HMAC-SHA256 of the other query params, sorted, joined as k=v&k=v. */
export function verifyShopifyQuery(params: URLSearchParams, clientSecret: string): boolean {
  const hmac = params.get("hmac");
  if (!hmac) return false;
  const msg = [...params.entries()].filter(([k]) => k !== "hmac" && k !== "signature").sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join("&");
  return safeEqual(hmacSha256Hex(clientSecret, msg), hmac.toLowerCase());
}

/** Webhooks carry a base64 HMAC-SHA256 of the raw body in X-Shopify-Hmac-Sha256. */
export function verifyShopifyWebhook(rawBody: string, header: string | null, clientSecret: string): boolean {
  if (!header) return false;
  return safeEqual(createHmac("sha256", clientSecret).update(rawBody, "utf8").digest("base64"), header.trim());
}

type TokenResponse = { access_token?: string; scope?: string; expires_in?: number; refresh_token?: string; refresh_token_expires_in?: number; error?: string; error_description?: string };

function credsFrom(j: TokenResponse): StoreCreds {
  const now = Date.now();
  return {
    oauth: true, token: j.access_token, scope: j.scope,
    // no expires_in → a non-expiring token (apps created before the 2026 rule); it simply never refreshes
    tokenExpiresAt: j.expires_in ? now + j.expires_in * 1000 : undefined,
    refreshToken: j.refresh_token,
    refreshExpiresAt: j.refresh_token_expires_in ? now + j.refresh_token_expires_in * 1000 : undefined,
  };
}

async function tokenCall(shop: string, body: Record<string, string>) {
  const app = shopifyAppConfig();
  if (!app) throw new Error("Shopify one-click connect is not configured");
  const r = await safeFetch(`https://${shop}/admin/oauth/access_token`, {
    method: "POST", timeoutMs: 20_000, allowedHosts: ["myshopify.com"],
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ client_id: app.clientId, client_secret: app.clientSecret, ...body }).toString(),
  });
  const j = (await r.json().catch(() => ({}))) as TokenResponse;
  return { status: r.status, ok: r.ok && !!j.access_token, j };
}

/** Swap the one-time code from the install callback for the store's offline token pair. */
export async function shopifyExchangeCode(shop: string, code: string): Promise<StoreCreds> {
  const { ok, status, j } = await tokenCall(shop, { code, expiring: "1" });
  if (!ok) throw new Error(`Shopify did not issue a token: ${j.error_description ?? j.error ?? `HTTP ${status}`}`);
  return credsFrom(j);
}

/** Scopes the merchant must have granted. write_x also grants read_x. */
export function missingScopes(granted: string | undefined, wanted: string): string[] {
  const have = new Set((granted ?? "").split(",").map((s) => s.trim()).filter(Boolean));
  return wanted.split(",").map((s) => s.trim()).filter((s) => s && !have.has(s) && !(s.startsWith("read_") && have.has(`write_${s.slice(5)}`)));
}

const refreshing = new Map<string, Promise<StoreCreds>>();

/**
 * Credentials ready to call the Admin API for one connection. For one-click connections the hourly access token is
 * refreshed when it has under 5 minutes left and the rotated pair is saved. Manual connections pass through untouched.
 */
export async function shopifyCredsFor(conn: { id: string; storeUrl: string; credentialsEnc: string }): Promise<StoreCreds> {
  const creds = decryptJson<StoreCreds>(conn.credentialsEnc);
  if (!creds.oauth || !creds.tokenExpiresAt || creds.tokenExpiresAt - Date.now() > 300_000) return creds;
  const running = refreshing.get(conn.id);
  if (running) return running;
  const p = (async () => {
    const db = await getDb();
    const relink = async (why: string) => {
      await db.update(schema.storeConnections).set({ status: "error", lastError: why }).where(eq(schema.storeConnections.id, conn.id));
      return new Error(why);
    };
    if (!creds.refreshToken || (creds.refreshExpiresAt && creds.refreshExpiresAt < Date.now())) throw await relink("Shopify access expired. Click One Click Integration again to reconnect.");
    const { ok, status, j } = await tokenCall(new URL(conn.storeUrl).hostname, { grant_type: "refresh_token", refresh_token: creds.refreshToken });
    if (!ok) {
      if (status === 400 || status === 401) throw await relink("Shopify access was revoked or expired. Click One Click Integration again to reconnect.");
      throw new Error(`Shopify token refresh failed (HTTP ${status}); will retry`);
    }
    const next = { ...credsFrom(j), scope: j.scope ?? creds.scope };
    await db.update(schema.storeConnections).set({ credentialsEnc: encryptJson(next) }).where(eq(schema.storeConnections.id, conn.id));
    return next;
  })().finally(() => refreshing.delete(conn.id));
  refreshing.set(conn.id, p);
  return p;
}

/** Topics Vishwaship listens to. Privacy (GDPR) topics are set on the app itself in the Dev Dashboard, not per store. */
const WEBHOOK_TOPICS = ["orders/create", "app/uninstalled"];

/** Subscribe the store to our webhook so new orders arrive within seconds instead of at the next 15-minute sync. */
export async function shopifyRegisterWebhooks(base: string, creds: StoreCreds, appUrl: string) {
  const address = `${appUrl.replace(/\/+$/, "")}/api/webhooks/shopify/`; // trailing slash: the site redirects slash-less paths and Shopify does not follow redirects
  const failed: string[] = [];
  for (const topic of WEBHOOK_TOPICS) {
    const r = await safeFetch(`${base}/admin/api/${SHOPIFY_API_VERSION}/webhooks.json`, {
      method: "POST", timeoutMs: 20_000, headers: shopify.headers(creds),
      body: JSON.stringify({ webhook: { topic, address, format: "json" } }),
    }).catch(() => null);
    // 422 = this address is already subscribed to the topic (reconnect) → fine
    if (!r || (!r.ok && r.status !== 422)) failed.push(topic);
  }
  return failed;
}
