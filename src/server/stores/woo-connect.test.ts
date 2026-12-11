import { describe, expect, it } from "vitest";
import { readWooState, saveWooKey, wooAuthorizeUrl, wooState } from "./woo-connect";

const S = { orgId: "org_1", userId: "usr_1", warehouseId: "wh_1", base: "https://shop.example.in" };

describe("WooCommerce one-click", () => {
  it("state round-trips and expires after 30 minutes", () => {
    const t = 1_765_000_000_000;
    const st = wooState(S, t);
    expect(readWooState(st, t + 60_000)).toMatchObject({ o: "org_1", w: "wh_1", b: "https://shop.example.in" });
    expect(readWooState(st, t + 31 * 60_000)).toBeNull();
    expect(readWooState(st.slice(0, -3) + "abc", t)).toBeNull();
    expect(readWooState("garbage", t)).toBeNull();
  });

  it("builds the store's wc-auth URL with https callback (trailing slash) and return URL", () => {
    const u = new URL(wooAuthorizeUrl("https://shop.example.in/store", "STATE", "https://vishwaship.com"));
    expect(u.origin + u.pathname).toBe("https://shop.example.in/store/wc-auth/v1/authorize");
    expect(u.searchParams.get("scope")).toBe("read_write");
    expect(u.searchParams.get("user_id")).toBe("STATE");
    expect(u.searchParams.get("callback_url")).toBe("https://vishwaship.com/api/webhooks/woocommerce-auth/");
    expect(u.searchParams.get("return_url")).toBe("https://vishwaship.com/portal/integrations/?woo=return");
  });

  it("rejects callbacks with a bad state, bad keys or read-only access before touching the database", async () => {
    const st = wooState(S);
    const key = "ck_" + "a".repeat(40), secret = "cs_" + "b".repeat(40);
    expect(await saveWooKey({ user_id: "forged", consumer_key: key, consumer_secret: secret })).toEqual({ ok: false, error: "expired or unknown request" });
    expect((await saveWooKey({ user_id: st, consumer_key: "nope", consumer_secret: secret })).ok).toBe(false);
    expect((await saveWooKey({ user_id: st, consumer_key: key, consumer_secret: secret, key_permissions: "read" })).ok).toBe(false);
  });
});
