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
// our own lines written at booking (real time, 2026-12-07 20:10 / 20:25 IST)
async function bookingLines(id: string) {
  await db.insert(schema.shipmentEvents).values([
    { id: `${id}_b`, shipmentId: id, dedupeKey: `${id}_b`, status: "pickup_pending", rawStatus: "Pickup scheduled automatically by the courier", occurredAt: new Date("2026-12-07T14:40:24Z"), source: "manual" },
    { id: `${id}_p`, shipmentId: id, dedupeKey: `${id}_p`, status: "pickup_pending", rawStatus: "Pickup requested", occurredAt: new Date("2026-12-07T14:55:22Z"), source: "manual" },
  ]);
  await db.update(schema.shipments).set({ lastEventAt: new Date("2026-12-07T14:55:22Z") }).where(eq(schema.shipments.id, id));
}

// Shipmozo track-order as it answers for Movin (times are UTC without a zone)
const reply = {
  result: "1",
  data: {
    awb_number: "D90305277620", courier: "Movin", current_status: "In-Transit", status_time: "2026-12-07 20:07:11",
    scan_detail: [
      { status: "PICKEDUP_FROM_MERCHANT", location: "Delhi - Mundka Centre", date_time: "2026-12-07 15:25:58" },
      { status: "OUTSCANNED_ORIGIN_BRANCH", location: "Delhi - Mundka Centre", date_time: "2026-12-07 15:32:37" },
      { status: "INSCANNED_INTERIM_BRANCH", location: "Bangalore Air Hub", date_time: "2026-12-07 20:07:11" },
    ],
  },
};

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "orgA", name: "A", businessName: "A" });
  await db.insert(schema.providerAccounts).values({ id: "pa_smz", adapter: "shipmozo", category: "shipping", label: "Shipmozo B2C", status: "enabled" });
});

describe("Shipmozo scan times and codes", () => {
  it("reads the courier scan codes", () => {
    expect(mapShipmozoStatus("PICKEDUP_FROM_MERCHANT")).toBe("picked_up");
    expect(mapShipmozoStatus("INSCANNED_ORIGIN_BRANCH")).toBe("in_transit");
    expect(mapShipmozoStatus("OUTSCANNED_ORIGIN_BRANCH")).toBe("in_transit");
    expect(mapShipmozoStatus("INSCANNED_INTERIM_BRANCH")).toBe("in_transit");
    expect(mapShipmozoStatus("INSCANNED_DESTINATION_BRANCH")).toBe("at_delivery_center");
    expect(mapShipmozoStatus("Manifest uploaded")).toBe("booked");
    expect(mapShipmozoStatus("Pickup Pending")).toBe("pickup_pending");
  });

  it("times are UTC: the pickup scan lands after the booking and the status moves on", async () => {
    await ship("s1");
    await bookingLines("s1");
    const t = parseTrack(reply as never, "D90305277620");
    expect(t.events[0].occurredAt).toBe("2026-12-07T15:25:58.000Z"); // 20:55 IST
    const r = await ingestEvents("s1", t.events, "poll");
    expect(r.status).toBe("in_transit");
    const [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, "s1"));
    expect(s.lastLocation).toBe("Bangalore Air Hub");
    expect(s.pickupStatus).toBe("picked_up");
  });

  it("the 0081 fix moves scans stored 5 h 30 min early, and the next poll adds no duplicates", async () => {
    await ship("s2");
    await bookingLines("s2");
    // as the old code stored them: read as IST, scan codes left as "booked"
    const old = [["PICKEDUP_FROM_MERCHANT", "2026-12-07T09:55:58.000Z"], ["OUTSCANNED_ORIGIN_BRANCH", "2026-12-07T10:02:37.000Z"], ["INSCANNED_INTERIM_BRANCH", "2026-12-07T14:37:11.000Z"], ["In-Transit", "2026-12-07T14:37:11.000Z"]];
    await db.insert(schema.shipmentEvents).values(old.map(([raw, at], i) => ({ id: `s2_${i}`, shipmentId: "s2", dedupeKey: `s2:${raw === "In-Transit" ? "in_transit" : "booked"}:${raw}:${at}`, status: raw === "In-Transit" ? "in_transit" : "booked", rawStatus: raw, location: null, occurredAt: new Date(at), source: "poll" })));
    for (const stmt of readFileSync("migrations/0081_shipmozo_scan_times.sql", "utf8").split("--> statement-breakpoint")) await client.exec(stmt);
    const ev = await db.select().from(schema.shipmentEvents).where(eq(schema.shipmentEvents.shipmentId, "s2")).orderBy(asc(schema.shipmentEvents.occurredAt));
    const polled = ev.filter((e) => e.source === "poll");
    expect(polled.map((e) => [e.status, e.occurredAt.toISOString()])).toEqual([
      ["picked_up", "2026-12-07T15:25:58.000Z"], ["in_transit", "2026-12-07T15:32:37.000Z"], ["in_transit", "2026-12-07T20:07:11.000Z"], ["in_transit", "2026-12-07T20:07:11.000Z"],
    ]);
    expect(polled.every((e) => !e.dedupeKey.startsWith("smz-fix:"))).toBe(true);
    // the manual lines are untouched
    expect(ev.filter((e) => e.source === "manual").map((e) => e.occurredAt.toISOString())).toEqual(["2026-12-07T14:40:24.000Z", "2026-12-07T14:55:22.000Z"]);
    const [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, "s2"));
    expect(s.lastEventAt?.toISOString()).toBe("2026-12-07T20:07:11.000Z");
    expect(s.lastSyncAt).toBeNull();
    // next poll with the fixed parser: same lines, nothing new, status catches up
    const scans = parseTrack({ result: "1", data: { ...reply.data, scan_detail: reply.data.scan_detail.filter((x) => x.status !== "INSCANNED_ORIGIN_BRANCH") } } as never, "AWBs2").events;
    const r = await ingestEvents("s2", scans, "poll");
    expect(r.inserted).toBe(0);
    expect(r.status).toBe("in_transit");
  });
  it("any courier: a scan whose clock runs behind our own booking lines still moves the status and location", async () => {
    await ship("s3");
    await bookingLines("s3"); // our lines up to 14:55 UTC
    const r = await ingestEvents("s3", [{ status: "picked_up", rawStatus: "Picked up", location: "Mundka", occurredAt: "2026-12-07T14:00:00.000Z" }], "poll");
    expect(r.status).toBe("picked_up");
    const r2 = await ingestEvents("s3", [{ status: "in_transit", rawStatus: "Bagged", location: "Delhi Hub", occurredAt: "2026-12-07T14:30:00.000Z" }], "webhook");
    expect(r2.status).toBe("in_transit");
    let [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, "s3"));
    expect(s.lastLocation).toBe("Delhi Hub");
    // an older courier line arriving late never rolls the status or location back
    await ingestEvents("s3", [{ status: "picked_up", rawStatus: "Picked up", location: "Mundka", occurredAt: "2026-12-07T14:00:00.000Z" }], "poll");
    [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, "s3"));
    expect([s.status, s.lastLocation]).toEqual(["in_transit", "Delhi Hub"]);
  });
  it("the courier's own current status wins when its scan lines stop short; never backwards", async () => {
    await ship("s4");
    await db.update(schema.shipments).set({ status: "booked" }).where(eq(schema.shipments.id, "s4"));
    trackReply = { ok: true, value: { awb: "AWBs4", carrierName: "Blue Dart", status: "pickup_pending", events: [
      { status: "booked", rawStatus: "SOME NEW SCAN TEXT", occurredAt: "2026-12-07T18:11:00.000Z" },
      { status: "pickup_pending", rawStatus: "Pickup Pending", occurredAt: "2026-12-07T18:10:00.000Z" },
    ] } };
    expect((await refreshFromCarrier("s4")).ok).toBe(true);
    let [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, "s4"));
    expect(s.status).toBe("pickup_pending");
    trackReply = { ok: true, value: { awb: "AWBs4", carrierName: "Blue Dart", status: "booked", events: [] } };
    await refreshFromCarrier("s4");
    [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, "s4"));
    expect(s.status).toBe("pickup_pending");
  });

  it("back at the delivery hub after an attempt matches the courier", () => {
    expect(isProgress("out_for_delivery", "at_delivery_center")).toBe(true);
    expect(isProgress("ndr", "at_delivery_center")).toBe(true);
    expect(isProgress("delivered", "at_delivery_center")).toBe(false);
    expect(isProgress("in_transit", "picked_up")).toBe(false);
    expect(mapShipmozoStatus("PICKUP HAS BEEN REGISTERED")).toBe("pickup_pending");
    expect(mapShipmozoStatus("Received at LKO/BTSLucknow")).toBe("in_transit");
  });
});
