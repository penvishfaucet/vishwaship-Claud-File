import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Owner 2026-12-24: B2B (LTL) services are shown and booked on a light B2C order.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
let refuse = true;
const pushed: Array<Record<string, unknown>> = [];
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: RequestInit) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    const json = (x: unknown) => new Response(JSON.stringify(x), { status: 200, headers: { "content-type": "application/json" } });
    const ok = (data: unknown) => json({ result: "1", data });
    const row = (courier_id: number, name: string, t: number) => ({ courier_id, name, before_tax_total_charges: t, gst: t * 0.18, total_charges: t * 1.18, estimated_delivery: "2 days", pickups_automatically_scheduled: "YES" });
    if (url.endsWith("/rate-calculator")) return ok(body.type_of_package === "B2B" ? [row(90, "Movin B2B LTL Air", 393)] : [row(11, "XpressBees 5Kg", 138)]);
    if (url.endsWith("/create-warehouse")) return ok({ warehouse_id: "501" });
    if (url.endsWith("/push-order")) { if (refuse) return json({ result: "0", message: "Order refused" }); pushed.push(body); return ok({ order_id: "61041AP1" }); }
    if (url.endsWith("/assign-courier")) return ok({ order_id: "61041AP1", courier: "Movin", awb_number: "MOV123456" });
    return ok({});
  },
}));
vi.mock("@/server/pincode", () => ({ lookupPincode: async () => ({ status: "found", city: "Delhi", state: "Delhi" }) }));
const { bookingQuotes } = await import("./booking-quotes");
const { getQuotes } = await import("./service");
const { publicRates } = await import("./public-rates");
const { bookOrder } = await import("@/server/booking/service");
const { encryptJson } = await import("@/server/security/crypto");
const { withLedger } = await import("@/server/ledger/db-store");
const { credit } = await import("@/server/ledger/wallet");

const ORG = "org_bq";
const pkg = { count: 1, lengthMm: 300, breadthMm: 180, heightMm: 120, actualWeightGrams: 5_000 };
const req = { mode: "B2C" as const, originPincode: "110086", destinationPincode: "560061", paymentType: "prepaid" as const, codAmount: 0, declaredValue: 500_00, direction: "forward" as const, packages: [pkg] };
const mode = async () => (await db.select().from(schema.orders).where(eq(schema.orders.id, "ord_bq")))[0].mode;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "E", businessName: "E", kycStatus: "approved", profileCompletedAt: new Date() });
  await db.insert(schema.users).values({ id: "usr_bq", kind: "customer", orgId: ORG, name: "E", email: "e@bq.test", emailVerifiedAt: new Date() });
  await db.insert(schema.wallets).values({ id: "wal_bq", orgId: ORG });
  await withLedger((s) => credit(s, { walletId: "wal_bq", amount: 5_000_00, kind: "adjustment_credit", idempotencyKey: "seed_bq", refType: "staff", refId: "usr_staff", memo: "seed" }));
  const secretsEnc = encryptJson({ live: { publicKey: "pk_test_value", privateKey: "sk_test_value" } });
  const capabilities = Object.fromEntries(["authenticate", "quote", "book", "label", "track"].map((c) => [c, { state: "live_verified" }]));
  await db.insert(schema.providerAccounts).values((["B2C", "B2B"] as const).map((service) => ({ id: `pa_${service}`, adapter: "shipmozo", category: "shipping" as const, label: service, mode: "live" as const, status: "enabled" as const, secretsEnc, capabilities, configPublic: { service } })));
  await db.insert(schema.warehouses).values({ id: "wh_bq", orgId: ORG, label: "Main", contactName: "Ravi", mobile: "9876543210", mobileVerifiedAt: new Date(), line1: "Plot 1", pincode: "110086", city: "Delhi", state: "Delhi", code: "WBQ1" });
  await db.insert(schema.orders).values({ id: "ord_bq", orgId: ORG, orderNumber: "BQ1", status: "ready", mode: "B2C", direction: "forward", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 500_00, warehouseId: "wh_bq",
    consignee: { name: "Asha", mobile: "9876500000", line1: "House 1", pincode: "560061", city: "Bangalore", state: "Karnataka" }, products: [{ name: "Box", qty: 1, unitPrice: 500_00 }] } as typeof schema.orders.$inferInsert);
  await db.insert(schema.packages).values({ id: "pk_bq", orderId: "ord_bq", ...pkg });
}, 60_000);

describe("one system for calculator and booking", () => {
  it("a saved order, bulk booking and the calculator list the same rates, whatever type the order was saved as", async () => {
    const { offersForOrder } = await import("@/server/auto-assign");
    const line = (o: { serviceName: string; mode: string; total: number }) => `${o.serviceName} ${o.mode} ${o.total}`;
    const weigh = async (g: number, m: "B2C" | "B2B") => {
      await db.update(schema.packages).set({ actualWeightGrams: g }).where(eq(schema.packages.orderId, "ord_bq"));
      await db.update(schema.orders).set({ mode: m }).where(eq(schema.orders.id, "ord_bq"));
    };
    for (const g of [5_000, 20_000]) for (const m of ["B2C", "B2B"] as const) {
      await weigh(g, m);
      const calc = await publicRates({ originPincode: "110086", destinationPincode: "560061", paymentType: "prepaid", codAmountRupees: 0, declaredValueRupees: 500, packages: [{ count: 1, lengthCm: 30, breadthCm: 18, heightCm: 12, weightKg: g / 1000 }] } as Parameters<typeof publicRates>[0], { orgId: ORG });
      const bulk = await offersForOrder(ORG, "ord_bq");
      if (!calc.ok || !bulk.ok) throw new Error("no rates");
      expect(bulk.offers.length).toBeGreaterThan(1);
      expect(bulk.offers.map(line).sort()).toEqual(calc.offers.map(line).sort());
      // the shown rate is the one booked: no "price changed" and no "no longer available"
      const r = await bookOrder({ orgId: ORG, orderId: "ord_bq", quoteId: bulk.offers[0].quoteId, actorUserId: "usr_bq" });
      expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/refused/i) }); // the fake courier refuses for now
    }
    await weigh(5_000, "B2C");
  });
});

describe("B2B services on a light parcel", () => {
  it("lists them next to the B2C couriers, whose price stays the same", async () => {
    const plain = await getQuotes(req, ORG);
    const all = await bookingQuotes(req, ORG);
    expect(plain.offers.map((o) => o.serviceName)).toEqual(["XpressBees 5Kg"]);
    expect(all.offers.map((o) => o.serviceName)).toEqual(["XpressBees 5Kg", "Movin B2B LTL Air"]);
    expect(all.offers[0].total).toBe(plain.offers[0].total);
  });
  it("the Rate Calculator shows exactly the booking list: by weight, no courier twice", async () => {
    const ask = async (weightKg: number, direction: "forward" | "reverse" = "forward") => {
      const r = await publicRates({ originPincode: "110086", destinationPincode: "560061", paymentType: "prepaid", codAmountRupees: 0, declaredValueRupees: 500, direction, packages: [{ count: 1, lengthCm: 30, breadthCm: 18, heightCm: 12, weightKg }] } as Parameters<typeof publicRates>[0], { orgId: ORG });
      if (!r.ok) throw new Error(JSON.stringify(r.fieldErrors));
      return r.offers.map((o) => [o.serviceName, o.mode, o.total]);
    };
    const booking = (await bookingQuotes(req, ORG)).offers.map((o) => [o.serviceName, o.mode, o.total]);
    expect(await ask(5)).toEqual(booking);
    expect((await ask(14.9)).filter((o) => o[0] === "XpressBees 5Kg")).toEqual([["XpressBees 5Kg", "B2C", expect.any(Number)]]);
    expect(new Set((await ask(15)).map((o) => o[1]))).toEqual(new Set(["B2B"]));
    expect(new Set((await ask(5, "reverse")).map((o) => o[1]))).toEqual(new Set(["B2C"]));
  });
  it("a refused booking leaves a B2C order; the next one books it as B2B cargo and charges the shown price", async () => {
    const pick = async () => (await bookingQuotes(req, ORG)).offers.find((o) => o.serviceName === "Movin B2B LTL Air")!;
    expect(await bookOrder({ orgId: ORG, orderId: "ord_bq", quoteId: (await pick()).quoteId, actorUserId: "usr_bq" })).toMatchObject({ ok: false });
    expect(await mode()).toBe("B2C");
    refuse = false;
    const o = await pick();
    const r = await bookOrder({ orgId: ORG, orderId: "ord_bq", quoteId: o.quoteId, actorUserId: "usr_bq" });
    expect(r).toMatchObject({ ok: true });
    expect(pushed[0]).toMatchObject({ type_of_package: "B2B", no_of_box: 1 });
    expect(await mode()).toBe("B2B");
    const [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.orderId, "ord_bq"));
    expect(s).toMatchObject({ providerAccountId: "pa_B2B", sellPaise: o.total });
  });
});
