import "server-only";
import { safeFetch } from "@/server/security/safe-fetch";
import type { AmazonOrder, AmazonOrderItem, CsCartOrder, FlipkartShipment, ShopifyOrder, WooOrder } from "./mapping";

/**
 * Store API clients. Auth per platform docs:
 *  - Shopify: custom app Admin API access token in X-Shopify-Access-Token. Scopes needed:
 *    read_orders, read_merchant_managed_fulfillment_orders, write_merchant_managed_fulfillment_orders.
 *  - WooCommerce: REST API consumer key/secret (Read/Write) via HTTP Basic over HTTPS.
 * All calls go through safeFetch (https only, private/metadata IPs blocked, no redirects).
 */
export const SHOPIFY_API_VERSION = process.env.SHOPIFY_API_VERSION ?? "2025-10";

export type StoreCreds = {
  token?: string; key?: string; secret?: string;
  /** Amazon: LWA refresh token (Atzr|…). clientId/secret only for a seller's own private app; otherwise the platform app from env. */
  refreshToken?: string; clientId?: string; clientSecret?: string; sellerId?: string;
  /** Shopify one-click (Vishwaship's own app): token is the hourly access token, refreshToken rotates. See shopify-app.ts. */
  oauth?: boolean; scope?: string; tokenExpiresAt?: number; refreshExpiresAt?: number;
};

export function normalizeStoreUrl(platform: string, raw: string): string {
  let u: URL;
  try { u = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); } catch { throw new Error("Enter a valid store address"); }
  if (u.protocol !== "https:") throw new Error("Store address must use https");
  if (platform === "shopify" && !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(u.hostname)) throw new Error("Use your permanent Shopify address, e.g. yourstore.myshopify.com");
  return `https://${u.hostname.toLowerCase()}${platform === "woocommerce" || platform === "cscart" ? u.pathname.replace(/\/+$/, "") : ""}`;
}

async function call(url: string, init: RequestInit & { allowedHosts?: string[] }) {
  const r = await safeFetch(url, { ...init, timeoutMs: 20_000 });
  if (r.status === 401 || r.status === 403) throw new Error("The store rejected the credentials (check token/keys and scopes)");
  if (r.status === 429) throw new Error("The store rate-limited us; will retry later");
  if (!r.ok) throw new Error(`Store API error HTTP ${r.status}`);
  return r;
}

const shopifyTokens = new Map<string, { token: string; until: number }>();

// ---- Shopify GraphQL Admin API: used for one-click (Vishwaship app) connections. Shopify requires public apps to use
// GraphQL only; merchants' own-app connections stay on the REST calls below, which they were set up and tested with.
export const SHOPIFY_GQL_VERSION = process.env.SHOPIFY_GQL_VERSION ?? "2026-10";
type GqlOrder = {
  legacyResourceId: string; name: string; phone: string | null; cancelledAt: string | null;
  displayFinancialStatus: string | null; displayFulfillmentStatus: string; paymentGatewayNames: string[];
  currentTotalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  shippingAddress: { name: string | null; firstName: string | null; lastName: string | null; address1: string | null; address2: string | null; city: string | null; province: string | null; zip: string | null; phone: string | null; countryCodeV2: string | null } | null;
  lineItems: { nodes: Array<{ title: string; quantity: number; sku: string | null; requiresShipping: boolean; originalUnitPriceSet: { shopMoney: { amount: string } }; weight: { value: number; unit: string } | null }> };
};
const GRAMS_PER: Record<string, number> = { GRAMS: 1, KILOGRAMS: 1000, OUNCES: 28.3495, POUNDS: 453.592 };
/** GraphQL order → the REST order shape, so mapShopifyOrder (and its tests) serve both. */
export function shopifyOrderFromGql(o: GqlOrder): ShopifyOrder {
  const a = o.shippingAddress;
  return {
    id: o.legacyResourceId, name: o.name, currency: o.currentTotalPriceSet.shopMoney.currencyCode, total_price: o.currentTotalPriceSet.shopMoney.amount,
    financial_status: (o.displayFinancialStatus ?? "").toLowerCase(), payment_gateway_names: o.paymentGatewayNames, cancelled_at: o.cancelledAt,
    fulfillment_status: o.displayFulfillmentStatus === "FULFILLED" ? "fulfilled" : null, phone: o.phone,
    shipping_address: a ? { name: a.name ?? undefined, first_name: a.firstName ?? undefined, last_name: a.lastName ?? undefined, address1: a.address1 ?? undefined, address2: a.address2 ?? undefined, city: a.city ?? undefined, province: a.province ?? undefined, zip: a.zip ?? undefined, phone: a.phone ?? undefined, country_code: a.countryCodeV2 ?? undefined } : null,
    line_items: o.lineItems.nodes.map((l) => ({ title: l.title, quantity: l.quantity, price: l.originalUnitPriceSet.shopMoney.amount, sku: l.sku, requires_shipping: l.requiresShipping, grams: l.weight ? Math.round(l.weight.value * (GRAMS_PER[l.weight.unit] ?? 1)) : 0 })),
  };
}
const GQL_ORDERS = `query OpenOrders($after: String) {
  orders(first: 50, after: $after, sortKey: CREATED_AT, query: "status:open fulfillment_status:unfulfilled") {
    nodes {
      legacyResourceId name phone cancelledAt displayFinancialStatus displayFulfillmentStatus paymentGatewayNames
      currentTotalPriceSet { shopMoney { amount currencyCode } }
      shippingAddress { name firstName lastName address1 address2 city province zip phone countryCodeV2 }
      lineItems(first: 50) { nodes { title quantity sku requiresShipping originalUnitPriceSet { shopMoney { amount } } weight { value unit } } }
    }
    pageInfo { hasNextPage endCursor }
  }
}`;
async function shopifyGql<T>(base: string, c: StoreCreds, query: string, variables: Record<string, unknown> = {}): Promise<T> {
  const r = await call(`${base}/admin/api/${SHOPIFY_GQL_VERSION}/graphql.json`, { method: "POST", headers: { "x-shopify-access-token": c.token ?? "", accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ query, variables }) });
  const j = (await r.json()) as { data?: T; errors?: Array<{ message?: string }> };
  if (j.errors?.length || !j.data) throw new Error(`Shopify: ${(j.errors?.[0]?.message ?? "empty reply").slice(0, 200)}`);
  return j.data;
}
const shopifyViaApp = {
  async test(base: string, c: StoreCreds) {
    const d = await shopifyGql<{ shop: { name: string; currencyCode: string } }>(base, c, "query { shop { name currencyCode } }");
    return `Connected to “${d.shop.name}” (${d.shop.currencyCode})`;
  },
  async openOrders(base: string, c: StoreCreds) {
    const out: ShopifyOrder[] = [];
    let after: string | null = null;
    for (let page = 0; page < 4; page++) { // up to 200 open orders per sync; the next sync continues (imports are deduped)
      const d: { orders: { nodes: GqlOrder[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await shopifyGql(base, c, GQL_ORDERS, { after });
      out.push(...d.orders.nodes.map(shopifyOrderFromGql));
      if (!d.orders.pageInfo.hasNextPage) break;
      after = d.orders.pageInfo.endCursor;
    }
    return out;
  },
  async pushTracking(base: string, c: StoreCreds, orderId: string, t: { number: string; company: string; url: string }) {
    const d = await shopifyGql<{ order: { fulfillmentOrders: { nodes: Array<{ id: string; status: string }> } } | null }>(base, c,
      "query FO($id: ID!) { order(id: $id) { fulfillmentOrders(first: 20) { nodes { id status } } } }", { id: `gid://shopify/Order/${orderId}` });
    const fos = (d.order?.fulfillmentOrders.nodes ?? []).filter((f) => f.status === "OPEN" || f.status === "IN_PROGRESS");
    if (!fos.length) return "No open fulfillment orders (already fulfilled?)";
    const m = await shopifyGql<{ fulfillmentCreate: { userErrors: Array<{ message: string }> } }>(base, c,
      "mutation Fulfil($fulfillment: FulfillmentInput!) { fulfillmentCreate(fulfillment: $fulfillment) { fulfillment { id } userErrors { field message } } }",
      { fulfillment: { lineItemsByFulfillmentOrder: fos.map((f) => ({ fulfillmentOrderId: f.id })), trackingInfo: { number: t.number, company: t.company, url: t.url }, notifyCustomer: true } });
    const err = m.fulfillmentCreate.userErrors[0];
    if (err) throw new Error(`Shopify did not accept the tracking: ${err.message.slice(0, 200)}`);
    return "Fulfilled with tracking";
  },
  /** Subscribe this store to a webhook topic (e.g. ORDERS_CREATE). "Already taken" means it is subscribed, which is fine. */
  async subscribe(base: string, c: StoreCreds, topic: string, uri: string) {
    const m = await shopifyGql<{ webhookSubscriptionCreate: { userErrors: Array<{ message: string }> } }>(base, c,
      "mutation Hook($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) { webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) { webhookSubscription { id } userErrors { field message } } }",
      { topic, sub: { uri } });
    const err = m.webhookSubscriptionCreate.userErrors[0];
    return !err || /taken|exist/i.test(err.message);
  },
};

export const shopify = {
  headers: (c: StoreCreds) => ({ "x-shopify-access-token": c.token ?? "", accept: "application/json", "content-type": "application/json" }),
  /**
   * Two ways to sign in:
   *  - legacy custom app (made in Shopify admin before 2026): fixed Admin API token shpat_…
   *  - Dev Dashboard app (all new stores since 1 Jan 2026): Client ID + secret → client-credentials grant, token valid ~24 h.
   */
  async auth(base: string, c: StoreCreds) {
    if (c.token) return shopify.headers(c);
    if (!c.clientId || !c.clientSecret) throw new Error("Shopify credentials are incomplete. Reconnect Shopify.");
    const k = `${base}|${c.clientId}`;
    const hit = shopifyTokens.get(k);
    if (hit && hit.until > Date.now()) return shopify.headers({ token: hit.token });
    const r = await safeFetch(`${base}/admin/oauth/access_token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams({ grant_type: "client_credentials", client_id: c.clientId, client_secret: c.clientSecret }).toString(), timeoutMs: 20_000 });
    const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
    if (!r.ok || !j.access_token) throw new Error(r.status === 400 || r.status === 401 ? "Shopify rejected the Client ID / secret (is the app installed on this store with the right scopes?)" : `Shopify login failed: ${j.error_description ?? j.error ?? `HTTP ${r.status}`}`);
    shopifyTokens.set(k, { token: j.access_token, until: Date.now() + Math.min((j.expires_in ?? 86_400) * 1000, 86_400_000) - 300_000 });
    return shopify.headers({ token: j.access_token });
  },
  viaApp: shopifyViaApp,
  async test(base: string, c: StoreCreds) {
    if (c.oauth) return shopifyViaApp.test(base, c);
    const r = await call(`${base}/admin/api/${SHOPIFY_API_VERSION}/shop.json`, { headers: await shopify.auth(base, c) });
    const j = (await r.json()) as { shop: { name: string; currency: string } };
    return `Connected to “${j.shop.name}” (${j.shop.currency})`;
  },
  async openOrders(base: string, c: StoreCreds, sinceId?: string) {
    if (c.oauth) return shopifyViaApp.openOrders(base, c);
    const q = new URLSearchParams({ status: "open", fulfillment_status: "unfulfilled", limit: "100", ...(sinceId ? { since_id: sinceId } : {}) });
    const r = await call(`${base}/admin/api/${SHOPIFY_API_VERSION}/orders.json?${q}`, { headers: await shopify.auth(base, c) });
    return ((await r.json()) as { orders: ShopifyOrder[] }).orders;
  },
  /** Create a fulfillment with tracking for all open fulfillment orders of the order. */
  async pushTracking(base: string, c: StoreCreds, orderId: string, t: { number: string; company: string; url: string }) {
    if (c.oauth) return shopifyViaApp.pushTracking(base, c, orderId, t);
    const fo = await call(`${base}/admin/api/${SHOPIFY_API_VERSION}/orders/${encodeURIComponent(orderId)}/fulfillment_orders.json`, { headers: await shopify.auth(base, c) });
    const fos = ((await fo.json()) as { fulfillment_orders: Array<{ id: number; status: string }> }).fulfillment_orders.filter((f) => f.status === "open" || f.status === "in_progress");
    if (!fos.length) return "No open fulfillment orders (already fulfilled?)";
    await call(`${base}/admin/api/${SHOPIFY_API_VERSION}/fulfillments.json`, {
      method: "POST", headers: await shopify.auth(base, c),
      body: JSON.stringify({ fulfillment: { line_items_by_fulfillment_order: fos.map((f) => ({ fulfillment_order_id: f.id })), tracking_info: { number: t.number, company: t.company, url: t.url }, notify_customer: true } }),
    });
    return "Fulfilled with tracking";
  },
};

export const woo = {
  headers: (c: StoreCreds) => ({ authorization: `Basic ${Buffer.from(`${c.key}:${c.secret}`).toString("base64")}`, accept: "application/json", "content-type": "application/json" }),
  async test(base: string, c: StoreCreds) {
    await call(`${base}/wp-json/wc/v3/orders?per_page=1`, { headers: woo.headers(c) });
    return "Connected to WooCommerce REST API v3";
  },
  async openOrders(base: string, c: StoreCreds) {
    const r = await call(`${base}/wp-json/wc/v3/orders?status=processing&per_page=100&orderby=date&order=asc`, { headers: woo.headers(c) });
    return (await r.json()) as WooOrder[];
  },
  /** Adds a customer-visible order note with tracking and marks the order completed. */
  async pushTracking(base: string, c: StoreCreds, orderId: string, t: { number: string; company: string; url: string }) {
    await call(`${base}/wp-json/wc/v3/orders/${encodeURIComponent(orderId)}/notes`, { method: "POST", headers: woo.headers(c), body: JSON.stringify({ note: `Shipped via ${t.company}. AWB ${t.number}. Track: ${t.url}`, customer_note: true }) });
    await call(`${base}/wp-json/wc/v3/orders/${encodeURIComponent(orderId)}`, { method: "PUT", headers: woo.headers(c), body: JSON.stringify({ status: "completed" }) });
    return "Tracking note added, order completed";
  },
};

// ---------------- Amazon Selling Partner API (India) ----------------
/** India is served from the EU SP-API endpoint. No AWS request signing is needed, only the LWA access token. */
export const AMAZON_IN = { endpoint: "https://sellingpartnerapi-eu.amazon.com", marketplaceId: "A21TJRUUN4KGV", sellerCentral: "https://sellercentral.amazon.in" };
const LWA_TOKEN_URL = "https://api.amazon.com/auth/o2/token";

/** Platform-level SP-API app (set once by Vishwaship after Amazon approves the app). Enables one-click "Connect with Amazon". */
export function amazonAppConfig() {
  const appId = process.env.AMAZON_SPAPI_APP_ID, clientId = process.env.AMAZON_LWA_CLIENT_ID, clientSecret = process.env.AMAZON_LWA_CLIENT_SECRET;
  return appId && clientId && clientSecret ? { appId, clientId, clientSecret, draft: process.env.AMAZON_SPAPI_DRAFT === "1" } : null;
}

async function lwa(params: Record<string, string>) {
  const r = await safeFetch(LWA_TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" }, body: new URLSearchParams(params).toString(), timeoutMs: 20_000 });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; error?: string; error_description?: string };
  if (!r.ok || !j.access_token) throw new Error(`Amazon login failed: ${j.error_description ?? j.error ?? `HTTP ${r.status}`}`);
  return j;
}

function lwaClient(c: StoreCreds) {
  const app = amazonAppConfig();
  const clientId = c.clientId || app?.clientId, clientSecret = c.clientSecret || app?.clientSecret;
  if (!clientId || !clientSecret || !c.refreshToken) throw new Error("Amazon credentials are incomplete. Reconnect Amazon.");
  return { clientId, clientSecret };
}

/** Exchange the one-time code from the Seller Central consent page for a long-lived refresh token. */
export async function amazonExchangeCode(code: string) {
  const app = amazonAppConfig();
  if (!app) throw new Error("Amazon app is not configured");
  const j = await lwa({ grant_type: "authorization_code", code, client_id: app.clientId, client_secret: app.clientSecret });
  if (!j.refresh_token) throw new Error("Amazon did not return a refresh token");
  return j.refresh_token;
}

const tokenCache = new Map<string, { token: string; until: number }>();
async function amazonToken(c: StoreCreds) {
  const key = c.refreshToken ?? "";
  const hit = tokenCache.get(key);
  if (hit && hit.until > Date.now()) return hit.token;
  const { clientId, clientSecret } = lwaClient(c);
  const j = await lwa({ grant_type: "refresh_token", refresh_token: key, client_id: clientId, client_secret: clientSecret });
  tokenCache.set(key, { token: j.access_token!, until: Date.now() + 50 * 60_000 }); // tokens live 60 min
  return j.access_token!;
}

async function spapi(path: string, token: string, init: RequestInit = {}) {
  const r = await safeFetch(`${AMAZON_IN.endpoint}${path}`, { ...init, headers: { "x-amz-access-token": token, accept: "application/json", "content-type": "application/json", ...(init.headers as Record<string, string> | undefined) }, timeoutMs: 25_000 });
  if (r.status === 429) throw new Error("Amazon rate-limited us; will retry on the next sync");
  if (!r.ok) {
    const j = (await r.json().catch(() => ({}))) as { errors?: Array<{ code?: string; message?: string }> };
    const m = j.errors?.[0];
    if (r.status === 401 || r.status === 403) throw new Error(`Amazon refused access${m?.message ? `: ${m.message}` : ""} (check the app's roles and that the seller authorised it)`);
    throw new Error(`Amazon API error HTTP ${r.status}${m?.message ? `: ${m.message}` : ""}`);
  }
  return r.status === 204 ? null : r.json();
}
const pause = (ms: number) => new Promise((res) => setTimeout(res, ms));

export const amazon = {
  async test(c: StoreCreds) {
    const j = (await spapi("/sellers/v1/marketplaceParticipations", await amazonToken(c))) as { payload?: Array<{ marketplace: { id: string } }> };
    if (!j.payload?.some((p) => p.marketplace.id === AMAZON_IN.marketplaceId)) throw new Error("This Amazon account does not sell on Amazon.in");
    return "Connected to Amazon.in Seller Central";
  },
  /** Unshipped Self Ship (MFN) orders of the last 30 days with their items. Buyer address needs a Restricted Data Token. */
  async openOrders(c: StoreCreds, max = 25) {
    const token = await amazonToken(c);
    const rdt = ((await spapi("/tokens/2021-03-01/restrictedDataToken", token, { method: "POST", body: JSON.stringify({ restrictedResources: [{ method: "GET", path: "/orders/v0/orders", dataElements: ["buyerInfo", "shippingAddress"] }] }) })) as { restrictedDataToken: string }).restrictedDataToken;
    const q = new URLSearchParams({ MarketplaceIds: AMAZON_IN.marketplaceId, CreatedAfter: new Date(Date.now() - 30 * 86_400_000).toISOString(), OrderStatuses: "Unshipped,PartiallyShipped", FulfillmentChannels: "MFN", MaxResultsPerPage: "100" });
    const orders = ((await spapi(`/orders/v0/orders?${q}`, rdt)) as { payload: { Orders: AmazonOrder[] } }).payload.Orders ?? [];
    const out: Array<{ order: AmazonOrder; items: AmazonOrderItem[] }> = [];
    // Easy Ship orders are picked up by Amazon's courier; they are logged as skipped without fetching items.
    // getOrderItems allows a burst of ~30 then 0.5/s, so take a batch per sync; the next sync picks up the rest.
    for (const o of orders) {
      if (o.EasyShipShipmentStatus || out.filter((x) => x.items.length).length >= max) { out.push({ order: o, items: [] }); continue; }
      out.push({ order: o, items: await amazon.orderItems(token, o.AmazonOrderId) });
      if (out.length > 20) await pause(2100);
    }
    return out;
  },
  async orderItems(token: string, orderId: string) {
    return ((await spapi(`/orders/v0/orders/${encodeURIComponent(orderId)}/orderItems`, token)) as { payload: { OrderItems: AmazonOrderItem[] } }).payload.OrderItems;
  },
  /** Confirms the Self Ship shipment on Amazon with our courier + AWB, so the buyer sees tracking and the order leaves "Unshipped". */
  async pushTracking(c: StoreCreds, orderId: string, t: { number: string; company: string; url: string }) {
    const token = await amazonToken(c);
    const items = (await amazon.orderItems(token, orderId)).map((i) => ({ orderItemId: i.OrderItemId, quantity: i.QuantityOrdered - (i.QuantityShipped ?? 0) })).filter((i) => i.quantity > 0);
    if (!items.length) return "Already shipped on Amazon";
    await spapi(`/orders/v0/orders/${encodeURIComponent(orderId)}/shipmentConfirmation`, token, {
      method: "POST",
      body: JSON.stringify({ marketplaceId: AMAZON_IN.marketplaceId, packageDetail: { packageReferenceId: "1", carrierCode: "Other", carrierName: t.company, shippingMethod: "Standard", trackingNumber: t.number, shipDate: new Date().toISOString(), orderItems: items } }),
    });
    return "Shipment confirmed on Amazon with tracking";
  },
};

// ---------------- CS-Cart REST API ----------------
// Auth: HTTP Basic with the admin's email + API key (Administration → Administrators → edit → API access).
// The api.php?_d= form works with and without SEO URL rewriting.
export const cscart = {
  headers: (c: StoreCreds) => ({ authorization: `Basic ${Buffer.from(`${c.key}:${c.secret}`).toString("base64")}`, accept: "application/json", "content-type": "application/json" }),
  url: (base: string, path: string, q?: Record<string, string>) => `${base}/api.php?${new URLSearchParams({ _d: path, ...(q ?? {}) })}`,
  async test(base: string, c: StoreCreds) {
    const r = await call(cscart.url(base, "orders", { items_per_page: "1" }), { headers: cscart.headers(c) })
      .catch((e: Error) => { throw /HTTP 404/.test(e.message) ? new Error("No CS-Cart API found at this address. Check the store URL (use the address where CS-Cart is installed).") : e; });
    const j = (await r.json().catch(() => null)) as { orders?: unknown[] } | null;
    if (!j || !Array.isArray(j.orders)) throw new Error("This address did not answer like a CS-Cart store API");
    return "Connected to CS-Cart REST API";
  },
  /** Open (O) and Processed (P) orders with full details (the list endpoint has no address or products). */
  async openOrders(base: string, c: StoreCreds) {
    const out: CsCartOrder[] = [];
    for (const status of ["P", "O"]) {
      const r = await call(cscart.url(base, "orders", { status, items_per_page: "50", sort_by: "date", sort_order: "asc" }), { headers: cscart.headers(c) });
      const list = ((await r.json()) as { orders?: Array<{ order_id: string | number }> }).orders ?? [];
      for (const o of list) {
        const d = await call(cscart.url(base, `orders/${encodeURIComponent(String(o.order_id))}`), { headers: cscart.headers(c) });
        out.push((await d.json()) as CsCartOrder);
      }
    }
    return out;
  },
  /** Marks the order Complete with a note carrying courier, AWB and tracking link. */
  async pushTracking(base: string, c: StoreCreds, orderId: string, t: { number: string; company: string; url: string }) {
    await call(cscart.url(base, `orders/${encodeURIComponent(orderId)}`), {
      method: "PUT", headers: cscart.headers(c),
      body: JSON.stringify({ status: "C", notes: `Shipped via ${t.company}. AWB ${t.number}. Track: ${t.url}`, notify_user: "Y" }),
    });
    return "Order completed with tracking note";
  },
};

// ---------------- Flipkart Seller API v3 (Self Ship) ----------------
// Auth: self-access application (App ID + App secret) → client-credentials token, sent as Bearer.
const FK_API = "https://api.flipkart.net/sellers";
const fkTokens = new Map<string, { token: string; until: number }>();
async function flipkartToken(c: StoreCreds) {
  if (!c.key || !c.secret) throw new Error("Flipkart App ID and secret are missing. Reconnect Flipkart.");
  const hit = fkTokens.get(c.key);
  if (hit && hit.until > Date.now()) return hit.token;
  const r = await safeFetch("https://api.flipkart.net/oauth-service/oauth/token?grant_type=client_credentials&scope=Seller_Api", {
    headers: { authorization: `Basic ${Buffer.from(`${c.key}:${c.secret}`).toString("base64")}`, accept: "application/json" }, timeoutMs: 20_000,
  });
  const j = (await r.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!r.ok || !j.access_token) throw new Error(r.status === 401 ? "Flipkart rejected the App ID or App secret" : `Flipkart login failed: ${j.error_description ?? j.error ?? `HTTP ${r.status}`}`);
  fkTokens.set(c.key, { token: j.access_token, until: Date.now() + Math.min((j.expires_in ?? 3600) * 1000, 24 * 3_600_000) - 60_000 });
  return j.access_token;
}
async function fk(path: string, c: StoreCreds, init: RequestInit = {}) {
  const url = path.startsWith("http") ? path : `${FK_API}${path.startsWith("/sellers/") ? path.slice(8) : path}`;
  const r = await safeFetch(url, { ...init, headers: { authorization: `Bearer ${await flipkartToken(c)}`, accept: "application/json", "content-type": "application/json" }, timeoutMs: 25_000, allowedHosts: ["api.flipkart.net"] });
  if (r.status === 401 || r.status === 403) { fkTokens.delete(c.key ?? ""); throw new Error("Flipkart refused access (check the app is a Self Access application and is active)"); }
  if (r.status === 429) throw new Error("Flipkart rate-limited us; will retry on the next sync");
  if (!r.ok) throw new Error(`Flipkart API error HTTP ${r.status}`);
  return r.json();
}

export const flipkart = {
  async test(c: StoreCreds) {
    await fk("/v3/shipments/filter/", c, { method: "POST", body: JSON.stringify({ filter: { type: "preDispatch", states: ["APPROVED"] }, pagination: { pageSize: 1 } }) });
    return "Connected to Flipkart Seller API";
  },
  /** Self Ship shipments waiting to be packed/dispatched, with delivery addresses (fetched 25 at a time). */
  async openShipments(c: StoreCreds): Promise<FlipkartShipment[]> {
    const found: FlipkartShipment[] = [];
    let page = (await fk("/v3/shipments/filter/", c, { method: "POST", body: JSON.stringify({
      filter: { type: "preDispatch", states: ["APPROVED", "PACKING_IN_PROGRESS", "PACKED", "FORM_FAILED", "READY_TO_DISPATCH"], shipmentTypes: ["SELF"] },
      pagination: { pageSize: 20 }, sort: { field: "orderDate", order: "asc" },
    }) })) as { shipments?: FlipkartShipment[]; hasMore?: boolean; nextPageUrl?: string };
    for (let n = 0; n < 10; n++) {
      found.push(...(page.shipments ?? []));
      if (!page.hasMore || !page.nextPageUrl) break;
      page = (await fk(page.nextPageUrl, c)) as typeof page;
    }
    for (let i = 0; i < found.length; i += 25) {
      const batch = found.slice(i, i + 25);
      const d = (await fk(`/v3/shipments/${batch.map((s) => encodeURIComponent(s.shipmentId)).join(",")}`, c)) as { shipments?: FlipkartShipment[] };
      for (const det of d.shipments ?? []) {
        const s = batch.find((b) => b.shipmentId === det.shipmentId);
        if (s) { s.deliveryAddress = det.deliveryAddress ?? s.deliveryAddress; s.buyerDetails = det.buyerDetails ?? s.buyerDetails; }
      }
    }
    return found;
  },
};
