import { describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createDecipheriv, createECDH, createPublicKey, hkdfSync, randomBytes, verify } from "node:crypto";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const calls: Array<{ url: string; headers: Record<string, string>; body: Buffer }> = [];
let status = 201;
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: RequestInit & { allowedHosts?: string[] } = {}) => {
    const host = new URL(url).hostname;
    if (!init.allowedHosts?.some((h) => host === h || host.endsWith("." + h))) throw new Error("blocked host " + host);
    calls.push({ url, headers: init.headers as Record<string, string>, body: Buffer.from(init.body as Uint8Array) });
    return new Response(null, { status });
  },
}));

const wp = await import("./web-push");

/** What a browser does with a push it receives (RFC 8291): decrypt with its own key pair and auth secret. */
function browserDecrypt(body: Buffer, ua: ReturnType<typeof createECDH>, auth: Buffer) {
  const salt = body.subarray(0, 16);
  const idlen = body[20];
  const asPublic = body.subarray(21, 21 + idlen);
  const ct = body.subarray(21 + idlen);
  const shared = ua.computeSecret(asPublic);
  const ikm = Buffer.from(hkdfSync("sha256", shared, auth, Buffer.concat([Buffer.from("WebPush: info\0"), ua.getPublicKey(), asPublic]), 32));
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const d = createDecipheriv("aes-128-gcm", cek, nonce);
  d.setAuthTag(ct.subarray(ct.length - 16));
  const plain = Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
  expect(plain[plain.length - 1]).toBe(2); // last-record delimiter
  return plain.subarray(0, plain.length - 1).toString("utf8");
}

describe("web push", () => {
  it("only talks to real browser push services", () => {
    expect(wp.pushEndpointAllowed("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(wp.pushEndpointAllowed("https://web.push.apple.com/QG")).toBe(true);
    expect(wp.pushEndpointAllowed("https://updates.push.services.mozilla.com/wpush/v2/x")).toBe(true);
    expect(wp.pushEndpointAllowed("https://wns2-pn1p.notify.windows.com/w/?token=1")).toBe(true);
    expect(wp.pushEndpointAllowed("https://evil.example.com/fcm.googleapis.com")).toBe(false);
    expect(wp.pushEndpointAllowed("http://fcm.googleapis.com/x")).toBe(false);
    expect(wp.pushEndpointAllowed("https://fcm.googleapis.com.evil.com/x")).toBe(false);
  });

  it("encrypts so the browser can read it, signs a valid VAPID token, and keeps one key pair", async () => {
    await migrate(db, { migrationsFolder: "./migrations" });
    const ua = createECDH("prime256v1"); ua.generateKeys();
    const auth = randomBytes(16);
    const sub = { id: "s1", endpoint: "https://fcm.googleapis.com/fcm/send/xyz", p256dh: ua.getPublicKey().toString("base64url"), auth: auth.toString("base64url") };
    expect(await wp.sendWebPush(sub, { title: "Shipment update", body: "Delivered ✓ AWB 123", url: "/portal/orders/o1/" })).toBe("sent");
    const c = calls.at(-1)!;
    expect(c.headers["content-encoding"]).toBe("aes128gcm");
    expect(JSON.parse(browserDecrypt(c.body, ua, auth))).toEqual({ title: "Shipment update", body: "Delivered ✓ AWB 123", url: "/portal/orders/o1/" });

    // VAPID: t = ES256 JWT for the push service's origin, k = our public key
    const m = /^vapid t=([^,]+), k=(.+)$/.exec(c.headers.authorization)!;
    const [h, p, sig] = m[1].split(".");
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(claims.aud).toBe("https://fcm.googleapis.com");
    expect(claims.exp).toBeGreaterThan(Date.now() / 1000);
    const pub = Buffer.from(m[2], "base64url");
    const key = createPublicKey({ key: { kty: "EC", crv: "P-256", x: pub.subarray(1, 33).toString("base64url"), y: pub.subarray(33).toString("base64url") }, format: "jwk" });
    expect(verify("sha256", Buffer.from(`${h}.${p}`), { key, dsaEncoding: "ieee-p1363" }, Buffer.from(sig, "base64url"))).toBe(true);
    expect((await wp.vapidKeys()).publicKey).toBe(m[2]);
    // the private key is stored encrypted, never in plain text
    const [row] = await db.select().from(schema.pricingSettings);
    expect(JSON.stringify(row.value)).not.toContain((await wp.vapidKeys()).privateKey);
  });

  it("drops a subscription the browser has removed", async () => {
    const ua = createECDH("prime256v1"); ua.generateKeys();
    await wp.saveSubscription({ userId: "u1", orgId: "o1", kind: "customer", sessionId: "sess", endpoint: "https://fcm.googleapis.com/fcm/send/gone", p256dh: ua.getPublicKey().toString("base64url"), auth: randomBytes(16).toString("base64url") });
    const [s] = await db.select().from(schema.webPushSubscriptions);
    status = 410;
    expect(await wp.sendToSubscriptions([s], { title: "t", body: "b" })).toBe(0);
    status = 201;
    const [after] = await db.select().from(schema.webPushSubscriptions);
    expect(after.revokedAt).not.toBeNull();
  });
});
