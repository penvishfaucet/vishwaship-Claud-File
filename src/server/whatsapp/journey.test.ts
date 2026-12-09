import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real SQL on PGlite: shipment status changes queue the buyer's WhatsApp, the switches decide, review links resolve.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { ingestEvents } = await import("@/server/tracking/service");
const { sendShipmentEvent, reviewLinkFor } = await import("./service");
const { saveOrgSetting } = await import("@/server/couriers");

const ORG = "org_j";
let n = 0;
async function shipment(status = "in_transit", source = "manual") {
  const i = ++n;
  await db.insert(schema.orders).values({ id: `o${i}`, orgId: ORG, orderNumber: `VS-J${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 50000, source,
    consignee: { name: "Ravi Kumar", mobile: "9876543210", line1: "1 MG Road", city: "Bengaluru", state: "KA", pincode: "560001" }, status: "booked" });
  await db.insert(schema.shipments).values({ id: `s${i}`, orgId: ORG, orderId: `o${i}`, providerAccountId: "pa_demo", provider: "demo", carrierCode: "demo", carrierName: "Demo", serviceName: "Surface",
    awb: `AWBJ${i}`, bookingStatus: "confirmed", pickupStatus: "picked_up", status, quoteId: "q", sellPaise: 10000, costPaise: 8000, chargeableWeightGrams: 500 });
  return { sid: `s${i}`, oid: `o${i}` };
}
const jobs = (sid: string) => db.select().from(schema.jobs).where(and(eq(schema.jobs.queue, "whatsapp.event"), like(schema.jobs.dedupeKey, `%:${sid}`)));
const on = async (event: string, enabled = true) => db.insert(schema.notificationSettings).values({ id: `ns_${event}_${enabled}`, orgId: ORG, channel: "whatsapp", event, enabled })
  .onConflictDoUpdate({ target: [schema.notificationSettings.orgId, schema.notificationSettings.channel, schema.notificationSettings.event], set: { enabled } });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "Journey Co", businessName: "Journey Co" });
  await db.insert(schema.providerAccounts).values({ id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", status: "enabled" });
  await db.insert(schema.creditBalances).values({ orgId: ORG, credits: 100 });
});

describe("buyer journey WhatsApp", () => {
  it("delivery queues the Delivered message now and the review request days later", async () => {
    const { sid } = await shipment("out_for_delivery");
    await ingestEvents(sid, [{ status: "delivered", rawStatus: "DELIVERED", occurredAt: new Date().toISOString() }], "webhook");
    const j = await jobs(sid);
    const delivered = j.find((x) => (x.payload as { event: string }).event === "delivered")!;
    const review = j.find((x) => (x.payload as { event: string }).event === "review_request")!;
    expect(delivered).toBeTruthy();
    expect(review.runAt.getTime()).toBeGreaterThan(Date.now() + 24 * 3600_000); // default 2 days later
  });

  it("is sent only when the client switched that message on", async () => {
    const off = await shipment("in_transit");
    expect((await sendShipmentEvent("in_transit", off.sid)).status).toBe("skipped"); // switched off when it happened
    await on("in_transit");
    const { sid } = await shipment("in_transit");
    expect((await sendShipmentEvent("in_transit", sid)).status).toBe("sent"); // demo mode: recorded, nothing leaves
    expect((await sendShipmentEvent("in_transit", sid)).status).toBe("duplicate"); // once per shipment
  });

  it("never sends an out-of-date step, and Online Store orders skip only the store's own cancellation", async () => {
    await on("picked_up"); await on("order_placed"); await on("cancelled");
    const { sid } = await shipment("delivered");
    expect((await sendShipmentEvent("picked_up", sid)).reason).toBe("Shipment moved on");
    const store = await shipment("cancelled", "online_store");
    expect((await sendShipmentEvent("cancelled", store.sid)).reason).toMatch(/Online Store already/);
  });

  it("review request: Google link when set, nothing without one", async () => {
    await on("review_request");
    const { sid, oid } = await shipment("delivered");
    expect(await reviewLinkFor(ORG, oid)).toBeNull();
    expect((await sendShipmentEvent("review_request", sid)).reason).toMatch(/No review link/);
    await saveOrgSetting(ORG, "review_settings", { googleReviewUrl: "https://g.page/r/abc/review", delayDays: 3 });
    expect(await reviewLinkFor(ORG, oid)).toBe("https://g.page/r/abc/review");
    expect((await sendShipmentEvent("review_request", sid)).status).toBe("sent");
    const [m] = await db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.dedupeKey, `wa:review_request:${sid}`));
    expect(m.status).toBe("sent");
  });
});
