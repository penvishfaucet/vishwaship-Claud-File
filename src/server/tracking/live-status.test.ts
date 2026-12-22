import { beforeAll, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { asc, eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => null }));
// a courier whose tracking reply each test sets (current status + scan lines)
let trackReply: unknown = null;
vi.mock("@/server/providers/registry", () => ({
  adapterFor: () => ({ key: "fake", implemented: ["track"], track: async () => trackReply }),
  providerContext: async () => ({}),
}));
vi.mock("@/server/carriers/verification", () => ({ noteCapability: async () => null }));

const { parseTrack, mapShipmozoStatus } = await import("@/server/providers/shipmozo");
const { ingestEvents, refreshFromCarrier, isProgress } = await import("./service");

async function ship(id: string) {
  await db.insert(schema.orders).values({ id: `o_${id}`, orgId: "orgA", orderNumber: `N${id}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1000, consignee: { name: "x" }, status: "booked" });
  await db.insert(schema.shipments).values({ id, orgId: "orgA", orderId: `o_${id}`, providerAccountId: "pa_smz", provider: "shipmozo", carrierCode: "movin", carrierName: "Movin", serviceName: "Movin Air 5 Kg",
    awb: `AWB${id}`, providerOrderRef: `R${id}`, bookingStatus: "confirmed", status: "pickup_pending", quoteId: "q", sellPaise: 100, costPaise: 50, chargeableWeightGrams: 500 });
}

import { alertBrokenTracking } from "./health";
import { mapVelocityStatus } from "@/server/providers/velocity";
import { parseQuickpostTrack, userIdFromToken } from "@/server/providers/quickpost";

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "orgA", name: "A", businessName: "A" });
  await db.insert(schema.providerAccounts).values([
    { id: "pa_smz", adapter: "shipmozo", category: "shipping", label: "Shipmozo B2C", status: "enabled" },
    { id: "pa_qp", adapter: "quickpost", category: "shipping", label: "QUICK POST B2C", status: "enabled" },
  ]);
});
const get = async (id: string) => (await db.select().from(schema.shipments).where(eq(schema.shipments.id, id)))[0];
const cases = async (id: string) => (await db.select().from(schema.ndrCases).where(eq(schema.ndrCases.shipmentId, id))).length;
const reply = (status: string, events: Array<[string, string, string]>) => ({ ok: true, value: { awb: "x", carrierName: "C", status, events: events.map(([s, raw, at]) => ({ status: s, rawStatus: raw, occurredAt: at })) } });

describe("the status on Vishwaship is the courier's current status", () => {
  it("an attempt failed, then the parcel moved on: NDR → in transit, only for a newer scan", async () => {
    await ship("n1");
    const ndr: [string, string, string] = ["ndr", "Undelivered", "2026-12-20T10:00:00.000Z"];
    trackReply = reply("ndr", [ndr]) as never;
    await refreshFromCarrier("n1");
    expect((await get("n1")).status).toBe("ndr");
    expect(await cases("n1")).toBe(1);
    trackReply = reply("in_transit", [ndr, ["in_transit", "Vehicle delayed - Controllable", "2026-12-21T05:00:00.000Z"]]) as never;
    await refreshFromCarrier("n1");
    expect((await get("n1")).status).toBe("in_transit");
  });
  it("scans and current status disagree: the status settles once and never flips on every poll", async () => {
    await ship("n2");
    trackReply = reply("ndr", [["ndr", "Undelivered", "2026-12-20T10:00:00.000Z"], ["in_transit", "In Transit", "2026-12-21T05:00:00.000Z"]]) as never;
    for (let i = 0; i < 3; i++) await refreshFromCarrier("n2");
    expect((await get("n2")).status).toBe("ndr");
    expect(await cases("n2")).toBe(1);
    const n = (await db.select().from(schema.inAppAlerts)).length;
    await refreshFromCarrier("n2");
    expect((await db.select().from(schema.inAppAlerts)).length).toBe(n);
  });
  it("a failed attempt in the scans opens its NDR even when the current status lags behind", async () => {
    await ship("n3");
    for (const [id, said] of [["n3", "in_transit"], ["n3b", "out_for_delivery"], ["n3c", "at_delivery_center"]]) {
      if (id !== "n3") await ship(id);
      trackReply = reply(said, [["ndr", "Undelivered", "2026-12-20T10:00:00.000Z"]]) as never;
      for (let i = 0; i < 3; i++) { await refreshFromCarrier(id); expect([id, (await get(id)).status]).toEqual([id, "ndr"]); }
      expect(await cases(id)).toBe(1);
    }
  });
  it("an unknown newest scan does not hide the known one before it; delivered never reopens", async () => {
    await ship("n4");
    trackReply = reply("booked", [["out_for_delivery", "Out For Delivery", "2026-12-20T10:00:00.000Z"], ["booked", "Cid", "2026-12-20T12:00:00.000Z"]]) as never;
    await refreshFromCarrier("n4");
    expect((await get("n4")).status).toBe("out_for_delivery");
    trackReply = reply("delivered", [["delivered", "Delivered", "2026-12-20T14:00:00.000Z"]]) as never;
    await refreshFromCarrier("n4");
    trackReply = reply("in_transit", [["in_transit", "In Transit", "2026-12-20T15:00:00.000Z"]]) as never;
    await refreshFromCarrier("n4");
    const s = await get("n4");
    expect([s.status, s.deliveredAt?.toISOString()]).toEqual(["delivered", "2026-12-20T14:00:00.000Z"]);
  });
  it("rate limit: asked again without counting a failure; the last try counts", async () => {
    await ship("n5");
    trackReply = { ok: false, error: { category: "rate_limited", message: "limit", retryable: true } } as never;
    expect(await refreshFromCarrier("n5", { willRetry: true })).toMatchObject({ ok: false, retry: true });
    expect((await get("n5")).syncFailures).toBe(0);
    await refreshFromCarrier("n5");
    expect((await get("n5")).syncFailures).toBe(1);
  });
});

describe("courier words seen live on 2026-12-22", () => {
  it("map to the right step", () => {
    const m = mapShipmozoStatus;
    expect(["At Delivery Center", "Out for Pickup", "PickupFailed", "Shipment not ready for pickup", "Picked", "Bag Added To Trip", "Vehicle delayed - Controllable", "Delayed due to weather conditions"].map(m))
      .toEqual(["at_delivery_center", "pickup_pending", "pickup_pending", "pickup_pending", "picked_up", "in_transit", "in_transit", "in_transit"]);
    expect(["PickupFailed", "Added to Bag", "Bag Added To Trip"].map(mapVelocityStatus)).toEqual(["pickup_pending", "in_transit", "in_transit"]);
  });
});

describe("QuickPost", () => {
  const body = (t: string) => ({ data: { status: "In-Transit", tracking: [{ status: "In-Transit", dateTime: t, instructions: "SHIPMENT INSCAN" }] } });
  it("B2C times are Indian time marked as UTC; Cargo only when a scan would be in the future", () => {
    expect(parseQuickpostTrack(body("2026-12-22T20:38:00.000Z"), "1", { ist: true }).events[0].occurredAt).toBe("2026-12-22T15:08:00.000Z");
    expect(parseQuickpostTrack(body("2026-12-01T20:38:00.000Z"), "1").events[0].occurredAt).toBe("2026-12-01T20:38:00.000Z");
    const soon = new Date(Date.now() + 5 * 3600_000).toISOString();
    expect(Date.parse(parseQuickpostTrack(body(soon), "1").events[0].occurredAt)).toBe(Date.parse(soon) - 5.5 * 3600_000);
  });
  it("finds the user id in the login token", () => {
    const jwt = (p: object) => `h.${Buffer.from(JSON.stringify(p)).toString("base64url")}.s`;
    expect([userIdFromToken(jwt({ userId: 123 })), userIdFromToken(jwt({ user: { id: "77" } })), userIdFromToken(jwt({ email: "x" })), userIdFromToken("junk")]).toEqual(["123", "77", "", ""]);
  });
  it("migration 0130 moves stored scans to the real time and the next poll adds no duplicates", async () => {
    await ship("q1");
    await db.update(schema.shipments).set({ provider: "quickpost", providerAccountId: "pa_qp", status: "in_transit", lastEventAt: new Date("2026-12-22T20:38:00Z") }).where(eq(schema.shipments.id, "q1"));
    await db.insert(schema.shipmentEvents).values({ id: "q1e", shipmentId: "q1", dedupeKey: "q1:in_transit:In-Transit:2026-12-22T20:38:00.000Z", status: "in_transit", rawStatus: "In-Transit", occurredAt: new Date("2026-12-22T20:38:00Z"), source: "poll" });
    for (const stmt of readFileSync("migrations/0130_quickpost_scan_times.sql", "utf8").split("--> statement-breakpoint")) await client.exec(stmt);
    expect((await get("q1")).lastEventAt?.toISOString()).toBe("2026-12-22T15:08:00.000Z");
    const r = await ingestEvents("q1", parseQuickpostTrack(body("2026-12-22T20:38:00.000Z"), "1", { ist: true }).events, "poll");
    expect(r.inserted).toBe(0);
  });
  it("staff are told once a day when an account's tracking stops", async () => {
    await db.update(schema.shipments).set({ syncFailures: 6, lastSyncError: "Enter the courier partner user id" }).where(eq(schema.shipments.id, "q1"));
    expect(await alertBrokenTracking()).toBe(1);
    expect(await alertBrokenTracking()).toBe(0);
    await db.update(schema.shipments).set({ lastSyncError: "No tracking data yet" }).where(eq(schema.shipments.id, "q1"));
    expect(await alertBrokenTracking(new Date(Date.now() + 86400_000))).toBe(0);
  });

  it("DTDC through QuickPost: short scan codes are read from their words, and migration 0131 repairs the stored ones", async () => {
    const words: Array<[string, string, string]> = [["DLV", "Delivered", "delivered"], ["OUTDLV", "Out for Delivery", "out_for_delivery"], ["FDMA", "Reached at Delivery Centre", "at_delivery_center"],
      ["CDIN", "In Transit", "in_transit"], ["CDOUT", "In Transit", "in_transit"], ["IBMN", "In Transit", "in_transit"], ["OBMN", "In Transit", "in_transit"], ["INSCAN", "At Processing Center", "in_transit"], ["PCUP", "Picked up", "picked_up"],
      ["PCAW", "Pickup Awaited", "pickup_pending"], ["PCRA", "Pickup Rescheduled", "pickup_pending"], ["PCSC", "Pickup scheduled", "pickup_pending"], ["SPL", "Pickup Requested", "pickup_pending"], ["BKD", "Shipment Booked", "booked"], ["new", "Order created successfully via API", "booked"]];
    const got = words.map(([status, instructions]) => parseQuickpostTrack({ data: { tracking: [{ status, instructions, dateTime: "2026-12-22T10:00:00.000Z" }] } }, "1", { ist: true }).events[0].status);
    expect(words.map((w, i) => [w[0], got[i]])).toEqual(words.map((w) => [w[0], w[2]]));
    // "Scheduled for Delivery" is not a delivery
    expect(["delivered", "out_for_delivery"]).not.toContain(parseQuickpostTrack({ data: { tracking: [{ status: "PREPERD", instructions: "Scheduled for Delivery", dateTime: "2026-12-22T10:00:00.000Z" }] } }, "1").events[0].status);

    await db.delete(schema.shipmentEvents).where(eq(schema.shipmentEvents.shipmentId, "q1"));
    await db.update(schema.shipments).set({ provider: "quickpost", providerAccountId: "pa_qp", status: "delivered", deliveredAt: new Date("2026-12-22T17:25:00Z") }).where(eq(schema.shipments.id, "q1"));
    await db.insert(schema.shipmentEvents).values(words.map(([raw], i) => ({ id: `d${i}`, shipmentId: "q1", dedupeKey: `d${i}`, status: "booked", rawStatus: raw, occurredAt: new Date(Date.UTC(2026, 11, 22, 9, 59 - i)), source: "poll" })));
    for (const stmt of readFileSync("migrations/0131_quickpost_dtdc_codes.sql", "utf8").split("--> statement-breakpoint")) await client.exec(stmt);
    const ev = await db.select().from(schema.shipmentEvents).where(eq(schema.shipmentEvents.shipmentId, "q1"));
    expect(Object.fromEntries(ev.map((e) => [e.rawStatus, e.status]))).toEqual(Object.fromEntries(words.map((w) => [w[0], w[2]])));
    expect(ev.find((e) => e.rawStatus === "DLV")?.dedupeKey).toBe("q1:delivered:DLV:2026-12-22T09:59:00.000Z");
    const [sh] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, "q1"));
    expect(sh.deliveredAt?.toISOString()).toBe("2026-12-22T09:59:00.000Z");
  });
});
