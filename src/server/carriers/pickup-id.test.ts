import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Courier pickup request ID (Delhivery "PUR"): saved, fetched again, or raised by "Get pickup ID".
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/whatsapp/service", () => ({ pickupBlockedByCod: async () => null, queueShipmentEvent: async () => null }));

let calls: Array<{ url: string; body: unknown }> = [];
let reply: (body: unknown) => Response = () => json(200, {});
const json = (status: number, j: unknown) => new Response(JSON.stringify(j), { status, headers: { "content-type": "application/json" } });
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: RequestInit) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    return reply(body);
  },
}));

const { pickupRequestId, pickupReply } = await import("@/server/providers/delhivery-common");
const { fetchPickupId, nextPickupDate } = await import("./automation");
const { encryptJson } = await import("@/server/security/crypto");

const ORG = "org_p", ACCT = "pa_dl", WH = "wh_p";
let n = 0;
async function shipment(o: { status?: string; pickupRef?: string | null; pickupDate?: string; prId?: string } = {}) {
  n++;
  await db.insert(schema.orders).values({ id: `o_p${n}`, orgId: ORG, orderNumber: `P${n}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 50_000, status: "booked", warehouseId: WH,
    consignee: { name: `Buyer ${n}`, mobile: "9876543210", line1: "x", city: "Haridwar", state: "Uttarakhand", pincode: "249401" } });
  await db.insert(schema.shipments).values({ id: `s_p${n}`, orgId: ORG, orderId: `o_p${n}`, providerAccountId: ACCT, provider: "delhivery_b2c", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface",
    awb: `1490${String(n).padStart(8, "0")}`, bookingStatus: "confirmed", status: o.status ?? "booked", quoteId: "q", sellPaise: 10_000, costPaise: 8_000, chargeableWeightGrams: 500,
    pickupRef: o.pickupRef ?? null, pickupRequestId: o.prId ?? null, pickupStatus: o.prId ? "scheduled" : "not_scheduled", pickupDate: o.pickupDate ? new Date(`${o.pickupDate}T12:00:00+05:30`) : null });
  return `s_p${n}`;
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "P", businessName: "P Traders", kycStatus: "approved", profileCompletedAt: new Date() });
  await db.insert(schema.warehouses).values({ id: WH, orgId: ORG, label: "Main", contactName: "Ravi", mobile: "9876543210", mobileVerifiedAt: new Date(), line1: "Plot 1", pincode: "249401", city: "Haridwar", state: "Uttarakhand", code: "W2001" });
  await db.insert(schema.providerAccounts).values({ id: ACCT, adapter: "delhivery_b2c", category: "shipping", label: "Delhivery B2C", mode: "live", status: "enabled", secretsEnc: encryptJson({ live: { apiToken: "test-token-value" } }), configPublic: {} });
  await db.insert(schema.warehouseProviderSync).values({ id: "wps_p", warehouseId: WH, providerAccountId: ACCT, providerWarehouseRef: "VS-P-MAIN", status: "registered" });
});
beforeEach(() => { calls = []; });

describe("reading the PUR ID from Delhivery replies", () => {
  it("a new request: pickup_id (number or string)", () => {
    expect(pickupRequestId({ pickup_id: 123456789, pickup_location_name: "VS-P-MAIN" })).toEqual({ id: "123456789", existing: false });
    expect(pickupRequestId({ data: { pickup_id: "234567891" } })?.id).toBe("234567891");
  });
  it("one request per location + date: the 'already exists' refusal still gives the existing ID", () => {
    expect(pickupRequestId({ pr_exist: true, error: { message: "Pickup request already exists for given pickup location and date. PR ID : 345678912" } })).toEqual({ id: "345678912", existing: true });
    expect(pickupRequestId({ prepaid: null, error: { message: "A pickup request has already been raised for VS-ORG-12345678 on 2026-12-14 (pickup_id 456789123)" } })?.id).toBe("456789123");
    expect(pickupRequestId({ error: "Pickup already scheduled: 567891234" })?.id).toBe("567891234");
  });
  it("no ID and no 'already exists' → nothing (never a pincode, date or warehouse number)", () => {
    expect(pickupRequestId({ error: { message: "Invalid pickup_location VS-ORG-123456789 for pin 249401 on 2026-12-14" } })).toBeNull();
    expect(pickupRequestId({ error: { message: "ClientWarehouse matching query does not exist." } })).toBeNull();
    expect(pickupReply({ ok: true, value: { status: 400, json: { error: { message: "pickup_date is in the past" } } } }, "2026-12-14", "Delhivery B2C"))
      .toMatchObject({ ok: false, error: { message: expect.stringContaining("pickup_date is in the past") } });
  });
});

describe("Get pickup ID", () => {
  it("no request yet: raises one and saves the PUR ID on the request and the shipment", async () => {
    reply = () => json(200, { pickup_id: 111222333, pickup_location_name: "VS-P-MAIN" });
    const id = await shipment();
    const r = await fetchPickupId(id, { kind: "customer" });
    expect(r).toMatchObject({ ok: true, pickupRef: "111222333", date: nextPickupDate(), created: true });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain("/fm/request/new/");
    expect(calls[0].body).toMatchObject({ pickup_location: "VS-P-MAIN", pickup_date: nextPickupDate() });
    const [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, id));
    expect(s).toMatchObject({ pickupRef: "111222333", pickupStatus: "scheduled", status: "pickup_pending" });
    const [pr] = await db.select().from(schema.pickupRequests).where(eq(schema.pickupRequests.id, s.pickupRequestId!));
    expect(pr.providerRef).toBe("111222333");
  });

  it("a second shipment at the same address joins today's request: no second courier call", async () => {
    const id = await shipment();
    const r = await fetchPickupId(id, { kind: "customer" });
    expect(r).toMatchObject({ ok: true, pickupRef: "111222333" });
    expect(calls).toHaveLength(0);
    const prs = await db.select().from(schema.pickupRequests);
    expect(prs).toHaveLength(1);
    expect(prs[0].shipmentIds).toHaveLength(2);
  });

  it("a saved ID is returned without calling the courier", async () => {
    const [first] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, "s_p1"));
    const r = await fetchPickupId(first.id, { kind: "customer" });
    expect(r).toMatchObject({ ok: true, pickupRef: "111222333", created: false });
    expect(calls).toHaveLength(0);
  });

  it("a request whose ID never came back: asks Delhivery again and reads the 'already exists' reply", async () => {
    const date = nextPickupDate();
    await db.insert(schema.pickupRequests).values({ id: "pr_noid", orgId: ORG, warehouseId: WH, providerAccountId: ACCT, pickupDate: date, providerRef: null, status: "requested", shipmentIds: [], packageCount: 2 });
    const id = await shipment({ prId: "pr_noid", pickupDate: date });
    await db.update(schema.pickupRequests).set({ shipmentIds: [id] }).where(eq(schema.pickupRequests.id, "pr_noid"));
    reply = () => json(400, { pr_exist: true, error: { message: "Pickup request already exists for this location and date. PR ID: 999888777" } });
    const r = await fetchPickupId(id, { kind: "customer" });
    expect(r).toMatchObject({ ok: true, pickupRef: "999888777", created: false });
    expect(calls).toHaveLength(1);
    const [pr] = await db.select().from(schema.pickupRequests).where(eq(schema.pickupRequests.id, "pr_noid"));
    expect(pr.providerRef).toBe("999888777");
    const [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, id));
    expect(s.pickupRef).toBe("999888777");
  });

  it("a shipment already picked up gets no new request", async () => {
    const id = await shipment({ status: "in_transit" });
    const r = await fetchPickupId(id, { kind: "customer" });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("in transit") });
    expect(calls).toHaveLength(0);
  });
});

describe("only a real pickup ID is shown as PUR (owner 2026-12-13)", async () => {
  const { realPickupId, canGetPickupId } = await import("@/lib/pickup-id");
  it("placeholders and AWB echoes are hidden; a Delhivery PUR is shown", () => {
    expect(realPickupId("scheduled", "77353334144")).toBeNull(); // Velocity / Shiprocket auto pickup
    expect(realPickupId("31293318827265", "31293318827265")).toBeNull(); // AWB echoed by an aggregator
    expect(realPickupId(" 31293318827265", "3129331882726")).toBeNull(); // AWB-length number
    expect(realPickupId("123456789", "31293318827265")).toBe("123456789");
    expect(realPickupId("Reference No: 4521", "X1")).toBe("4521");
  });
  it("no button for a pickup the courier partner scheduled by itself", () => {
    const base = { bookingStatus: "confirmed", status: "pickup_pending", awb: "77353334144" };
    expect(canGetPickupId({ ...base, pickupStatus: "scheduled", pickupRequestId: null })).toBe(false);
    expect(canGetPickupId({ ...base, pickupStatus: "scheduled", pickupRequestId: "pr_1" })).toBe(true);
    expect(canGetPickupId({ ...base, status: "booked", pickupStatus: "not_scheduled" })).toBe(true);
  });
  it("Get pickup ID never raises a second pickup for an auto-scheduled one", async () => {
    const id = await shipment();
    await db.update(schema.shipments).set({ pickupStatus: "scheduled", pickupRef: "scheduled", status: "pickup_pending" }).where(eq(schema.shipments.id, id));
    calls = [];
    const r = await fetchPickupId(id, { kind: "customer" });
    expect(r).toMatchObject({ ok: false, message: expect.stringContaining("automatically") });
    expect(calls).toHaveLength(0);
  });
});
