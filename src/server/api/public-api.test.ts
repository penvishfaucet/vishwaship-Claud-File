import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Vishwaship public API (owner 2026-12-18): keys, limits, isolation, auto-book, PDF.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { createApiKey, revokeApiKey, updateKeyLimits } = await import("@/server/api/keys");
const { ipAllowed } = await import("@/server/api/auth");
const orders = await import("@/app/api/v1/orders/route");
const one = await import("@/app/api/v1/orders/[id]/route");
const me = await import("@/app/api/v1/me/route");
const cancel = await import("@/app/api/v1/orders/[id]/cancel/route");
const { apiDocsPdf } = await import("@/server/api/docs-pdf");
const { withLedger } = await import("@/server/ledger/db-store");
const { credit } = await import("@/server/ledger/wallet");

const A = "org_api_a", B = "org_api_b";
const ALL = ["orders:write", "shipments:write", "orders:read", "quotes:read", "tracking:read", "labels:read"] as const;
let keyA = "", keyB = "", readOnly = "";

const order = (n: string, over: Record<string, unknown> = {}) => ({
  orderNumber: n, mode: "B2C", paymentType: "prepaid", declaredValueRupees: 999,
  consignee: { name: "Rahul Sharma", mobile: "9876543210", line1: "House 12 Ranipur", pincode: "110001", city: "Delhi", state: "Delhi" },
  products: [{ name: "Tap", qty: 1, unitPriceRupees: 999 }],
  packages: [{ count: 1, lengthCm: 20, breadthCm: 15, heightCm: 10, weightKg: 0.5 }], auto_book: "off", ...over,
});
const call = (url: string, key: string, init: { method?: string; body?: unknown; idem?: string; ip?: string } = {}) =>
  new Request(`http://localhost${url}`, {
    method: init.method ?? "GET",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-real-ip": init.ip ?? "1.2.3.4", ...(init.idem ? { "idempotency-key": init.idem } : {}) },
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
  });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [id, n] of [[A, "Alpha Traders"], [B, "Beta Traders"]]) {
    await db.insert(schema.orgs).values({ id, name: n, businessName: n, kycStatus: "approved", profileCompletedAt: new Date() });
    await db.insert(schema.users).values({ id: `usr_${id}`, kind: "customer", orgId: id, name: n, email: `${id}@t.test`, emailVerifiedAt: new Date() });
    await db.insert(schema.wallets).values({ id: `wal_${id}`, orgId: id });
    await db.insert(schema.warehouses).values({ id: `wh_${id}`, orgId: id, label: "Main", contactName: "Ravi", mobile: "9876543210", mobileVerifiedAt: new Date(), line1: "Plot 1", pincode: "249401", city: "Haridwar", state: "Uttarakhand", code: `W${id.slice(-1)}` });
  }
  await withLedger((s) => credit(s, { walletId: `wal_${A}`, amount: 5_000_00, kind: "adjustment_credit", idempotencyKey: "seed_a", refType: "staff", refId: "usr_staff", memo: "seed" }));
  await db.insert(schema.providerAccounts).values({ id: "pa_demo_api", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} });
  const a = await createApiKey({ orgId: A, label: "Store", scopes: [...ALL], createdBy: "usr_a", dailyOrderLimit: 3, maxOrderValueRupees: 5000 });
  const b = await createApiKey({ orgId: B, label: "Store B", scopes: [...ALL], createdBy: "usr_b" });
  const r = await createApiKey({ orgId: A, label: "Read", scopes: ["tracking:read"], createdBy: "usr_a" });
  keyA = `${a.id}.${a.secret}`; keyB = `${b.id}.${b.secret}`; readOnly = `${r.id}.${r.secret}`;
});

describe("keys", () => {
  it("stores only a hash of the secret", async () => {
    const [k] = await db.select().from(schema.apiKeys).where(eq(schema.apiKeys.id, keyA.split(".")[0]));
    expect(k.secretHash).not.toContain(keyA.split(".")[1]);
    expect(k.dailyOrderLimit).toBe(3);
    expect(k.maxOrderValuePaise).toBe(5000_00);
  });
  it("GET /me answers with account and limits", async () => {
    const r = await me.GET(call("/api/v1/me/", keyA));
    expect(r.status).toBe(200);
    const j = await r.json();
    expect(j.data.account).toBe("Alpha Traders");
    expect(j.data.limits.orders_per_day).toBe(3);
  });
  it("refuses a wrong secret, a missing header and a key without the scope", async () => {
    expect((await me.GET(call("/api/v1/me/", `${keyA.split(".")[0]}.wrongwrongwrongwrongwrong`, { ip: "9.9.9.1" }))).status).toBe(401);
    expect((await me.GET(new Request("http://localhost/api/v1/me/"))).status).toBe(401);
    expect((await orders.GET(call("/api/v1/orders/", readOnly))).status).toBe(403);
  });
  it("blocks an IP after 20 wrong keys", async () => {
    for (let i = 0; i < 20; i++) await me.GET(call("/api/v1/me/", "vsk_0000000000000000.wrongwrongwrongwrongwrong", { ip: "7.7.7.7" }));
    expect((await me.GET(call("/api/v1/me/", keyA, { ip: "7.7.7.7" }))).status).toBe(429); // even a right key from that IP waits
    expect((await me.GET(call("/api/v1/me/", keyA, { ip: "7.7.7.8" }))).status).toBe(200);
  });
  it("allowed IPs: exact and prefix", async () => {
    expect(ipAllowed([], "1.2.3.4")).toBe(true);
    expect(ipAllowed(["1.2.3.4"], "1.2.3.4")).toBe(true);
    expect(ipAllowed(["1.2.3."], "1.2.3.99")).toBe(true);
    expect(ipAllowed(["1.2.3."], "1.2.4.1")).toBe(false);
    const id = keyB.split(".")[0];
    await updateKeyLimits(id, B, { allowedIps: ["5.5.5.5"] });
    expect((await me.GET(call("/api/v1/me/", keyB, { ip: "1.2.3.4" }))).status).toBe(403);
    expect((await me.GET(call("/api/v1/me/", keyB, { ip: "5.5.5.5" }))).status).toBe(200);
    await updateKeyLimits(id, B, { allowedIps: [] });
  });
  it("a key cannot change another account's key", async () => {
    expect(await updateKeyLimits(keyA.split(".")[0], B, { dailyOrderLimit: 5000 })).toBeNull();
  });
});

describe("orders", () => {
  let first = "";
  it("creates an order (warehouse optional) and replays a retry with the same Idempotency-Key", async () => {
    const r1 = await orders.POST(call("/api/v1/orders/", keyA, { method: "POST", body: order("A-1"), idem: "a1" }));
    expect(r1.status).toBe(201);
    const j1 = await r1.json();
    first = j1.data.id;
    expect(j1.data.status).toBe("ready");
    const r2 = await orders.POST(call("/api/v1/orders/", keyA, { method: "POST", body: order("A-1"), idem: "a1" }));
    expect(r2.headers.get("idempotent-replay")).toBe("true");
    expect((await r2.json()).data.id).toBe(first);
    const n = await db.select().from(schema.orders).where(eq(schema.orders.orgId, A));
    expect(n.length).toBe(1);
  });
  it("needs an Idempotency-Key and refuses a repeated order number", async () => {
    expect((await orders.POST(call("/api/v1/orders/", keyA, { method: "POST", body: order("A-2") }))).status).toBe(400);
    const r = await orders.POST(call("/api/v1/orders/", keyA, { method: "POST", body: order("A-1"), idem: "a1-again" }));
    expect(r.status).toBe(409);
    expect((await r.json()).error.existing_order_id).toBe(first);
  });
  it("refuses an order above the key's max value", async () => {
    const r = await orders.POST(call("/api/v1/orders/", keyA, { method: "POST", body: order("A-big", { declaredValueRupees: 9000 }), idem: "big" }));
    expect(r.status).toBe(422);
    expect((await r.json()).error.code).toBe("limit_exceeded");
  });
  it("auto-books with the cheapest courier and answers with the AWB", async () => {
    const r = await orders.POST(call("/api/v1/orders/", keyA, { method: "POST", body: order("A-auto", { auto_book: "cheapest" }), idem: "auto" }));
    expect(r.status).toBe(201);
    const j = await r.json();
    expect(j.data.booking.booked).toBe(true);
    expect(j.data.booking.awb).toBeTruthy();
    expect(j.data.status).toBe("booked");
  });
  it("stops at the daily order limit", async () => {
    // A-1, the repeated A-1 and A-auto used the 3 slots (the over-value order was refused before counting)
    let last = 0;
    for (let i = 0; i < 3; i++) last = (await orders.POST(call("/api/v1/orders/", keyA, { method: "POST", body: order(`A-lim-${i}`), idem: `lim${i}` }))).status;
    expect(last).toBe(429);
  });
  it("another account cannot see or cancel the order", async () => {
    expect((await one.GET(call(`/api/v1/orders/${first}/`, keyB), params(first))).status).toBe(404);
    expect((await cancel.POST(call(`/api/v1/orders/${first}/cancel/`, keyB, { method: "POST", body: {}, idem: "c-b" }), params(first))).status).toBe(404);
    const own = await one.GET(call("/api/v1/orders/A-1/", keyA), params("A-1"));
    expect(own.status).toBe(200);
    expect((await own.json()).data.id).toBe(first);
  });
  it("cancels its own unbooked order", async () => {
    const r = await cancel.POST(call(`/api/v1/orders/${first}/cancel/`, keyA, { method: "POST", body: { reason: "test" }, idem: "c-a" }), params(first));
    expect(r.status).toBe(200);
    expect((await r.json()).data.status).toBe("cancelled");
  });
  it("a revoked key stops at once", async () => {
    await revokeApiKey(readOnly.split(".")[0], A);
    expect((await me.GET(call("/api/v1/me/", readOnly))).status).toBe(401);
  });
});

describe("API PDF", () => {
  it("builds a multi-page PDF", async () => {
    const pdf = await apiDocsPdf("https://vishwaship.com");
    expect(Buffer.from(pdf.slice(0, 5)).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(5000);
  });
});
