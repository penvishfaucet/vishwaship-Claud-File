import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { missingScopes, shopHost, verifyShopifyQuery, verifyShopifyWebhook } from "./shopify-app";

const SECRET = "shpss_test_secret_not_real";

describe("Shopify one-click: shop address", () => {
  it("accepts the common ways a merchant types the store", () => {
    for (const raw of ["demo-store", "Demo-Store.myshopify.com", "https://demo-store.myshopify.com/admin", "https://admin.shopify.com/store/demo-store/orders"]) expect(shopHost(raw)).toBe("demo-store.myshopify.com");
  });
  it("rejects anything that is not a myshopify.com host", () => {
    for (const raw of ["", "shop.example.com", "demo.myshopify.com.attacker.example", "demo.myshopify.com@evil.example", "-bad.myshopify.com", "a b"]) expect(shopHost(raw)).toBeNull();
  });
});

describe("Shopify one-click: signatures", () => {
  const sign = (q: Record<string, string>) => createHmac("sha256", SECRET).update(Object.keys(q).sort().map((k) => `${k}=${q[k]}`).join("&")).digest("hex");

  it("verifies the callback query and rejects a tampered one", () => {
    const q = { code: "abc123", shop: "demo-store.myshopify.com", state: "shp_nonce", timestamp: "1765238400" };
    const good = new URLSearchParams({ ...q, hmac: sign(q) });
    expect(verifyShopifyQuery(good, SECRET)).toBe(true);
    expect(verifyShopifyQuery(new URLSearchParams({ ...q, shop: "other.myshopify.com", hmac: sign(q) }), SECRET)).toBe(false);
    expect(verifyShopifyQuery(new URLSearchParams(q), SECRET)).toBe(false);
    expect(verifyShopifyQuery(good, "wrong-secret")).toBe(false);
  });

  it("verifies a webhook body against the base64 header", () => {
    const body = JSON.stringify({ id: 1, name: "#1001" });
    const header = createHmac("sha256", SECRET).update(body).digest("base64");
    expect(verifyShopifyWebhook(body, header, SECRET)).toBe(true);
    expect(verifyShopifyWebhook(body + " ", header, SECRET)).toBe(false);
    expect(verifyShopifyWebhook(body, null, SECRET)).toBe(false);
  });
});

describe("Shopify one-click: granted scopes", () => {
  const wanted = "read_orders,read_merchant_managed_fulfillment_orders,write_merchant_managed_fulfillment_orders";
  it("treats write_x as covering read_x", () => {
    expect(missingScopes("read_orders,write_merchant_managed_fulfillment_orders", wanted)).toEqual([]);
  });
  it("lists what the merchant did not grant", () => {
    expect(missingScopes("read_orders", wanted)).toEqual(["read_merchant_managed_fulfillment_orders", "write_merchant_managed_fulfillment_orders"]);
  });
});
