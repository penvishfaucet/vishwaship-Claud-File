import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Every case here was found by comparing the live site with the couriers' own websites on 2026-12-25.
const client = new PGlite();
const db = drizzle(client, { schema });
const jobs: Array<{ queue: string; payload: Record<string, unknown> }> = [];
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async (queue: string, payload: Record<string, unknown>) => { jobs.push({ queue, payload }); }, registerHandler: () => null }));
let trackReply: unknown = null, asked = 0;
vi.mock("@/server/providers/registry", () => ({
  adapterFor: () => ({ key: "fake", implemented: ["track"], track: async () => { asked++; return trackReply; } }),
  providerContext: async () => ({}),
}));
vi.mock("@/server/carriers/verification", () => ({ noteCapability: async () => null }));

const { mapShipmozoStatus } = await import("@/server/providers/shipmozo");
const { mapVelocityStatus } = await import("@/server/providers/velocity");
const { parseQuickpostTrack } = await import("@/server/providers/quickpost");
const { ingestEvents, refreshFromCarrier } = await import("./service");
const { fillMissingEta } = await import("./eta");
const { refreshOnView } = await import("./on-view");
const { trackingOverview } = await import("./health");
const { buildMilestones, buildScans, readScans } = await import("@/lib/tracking-timeline");

async function ship(id: string, over: Partial<typeof schema.shipments.$inferInsert> = {}) {
  await db.insert(schema.orders).values({ id: `o_${id}`, orgId: "orgA", orderNumber: `N${id}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1000, consignee: { name: "x" }, status: "booked" });
  await db.insert(schema.shipments).values({ id, orgId: "orgA", orderId: `o_${id}`, providerAccountId: "pa_smz", provider: "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "S",
    awb: `AWB${id}`, providerOrderRef: `R${id}`, bookingStatus: "confirmed", status: "pickup_pending", quoteId: "q", sellPaise: 100, costPaise: 50, chargeableWeightGrams: 500, ...over });
}
const get = async (id: string) => (await db.select().from(schema.shipments).where(eq(schema.shipments.id, id)))[0];
const lines = (id: string) => db.select().from(schema.shipmentEvents).where(eq(schema.shipmentEvents.shipmentId, id));
type L = [raw: string, at: string, place?: string];
/** A Shipmozo-like reply: scan texts are read by the real mapper. */
const reply = (current: string, scans: L[]) => ({ ok: true, value: { awb: "x", carrierName: "C", status: mapShipmozoStatus(current), events: scans.map(([rawStatus, at, location]) => ({ status: mapShipmozoStatus(rawStatus), rawStatus, occurredAt: `2026-12-${at}:00.000Z`, location })) } });
const poll = async (id: string, r: unknown) => { trackReply = r; await refreshFromCarrier(id); return (await get(id)).status; };
const diffs = async (id: string) => (await db.select().from(schema.staffAlerts)).filter((a) => a.id.startsWith(`trkdiff_${id}_`)).length;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "orgA", name: "A", businessName: "A" });
  await db.insert(schema.providerAccounts).values({ id: "pa_smz", adapter: "shipmozo", category: "shipping", label: "Shipmozo B2C", status: "enabled" });
}, 60_000);

describe("estimated delivery date", () => {
  it("our estimate fills an empty date and is marked as ours; the courier's date replaces it and stays", async () => {
    await ship("e1", { createdAt: new Date("2026-12-21T06:00:00Z") });
    await ship("e2", { status: "delivered" });
    await ship("e3", { etaDate: new Date("2026-12-27T10:00:00Z") });
    expect(await fillMissingEta()).toBe(1);
    expect(await get("e1")).toMatchObject({ etaDate: new Date("2026-12-26T06:00:00Z"), etaByCourier: false });
    expect((await get("e2")).etaDate).toBeNull();
    expect((await get("e3")).etaDate).toEqual(new Date("2026-12-27T10:00:00Z"));
    await ingestEvents("e1", [], "poll", "2026-12-30T18:29:59.999Z");
    await ingestEvents("e1", [], "poll", undefined);
    expect(await fillMissingEta()).toBe(0);
    expect(await get("e1")).toMatchObject({ etaDate: new Date("2026-12-30T18:29:59.999Z"), etaByCourier: true });
  });
});

describe("every new scan is shown", () => {
  it("QuickPost writes 'In Transit' on each scan: none is dropped, none is added twice", async () => {
    await ship("q", { provider: "quickpost" });
    const scan = (dateTime: string, instructions: string) => ({ status: "In Transit", location: "Delhi", dateTime, instructions });
    const first = parseQuickpostTrack({ data: { status: "In Transit", tracking: [scan("2026-12-25T03:36:00Z", "Bag Added To Trip")] } }, "1", { ist: true });
    const all = parseQuickpostTrack({ data: { status: "In Transit", tracking: [scan("2026-12-25T03:36:00Z", "Bag Added To Trip"), scan("2026-12-25T05:49:00Z", "Vehicle Departed"), scan("2026-12-25T05:49:00Z", "Trip Closed")] } }, "1", { ist: true });
    for (const v of [first, all, all]) await ingestEvents("q", v.events, "poll", undefined, v.status);
    expect((await lines("q")).map((e) => e.remark).sort()).toEqual(["Bag Added To Trip", "Trip Closed", "Vehicle Departed"]);
  });
  it("the same words at a later time are a new scan (35693021211620, 'Vehicle delayed' again a day later)", async () => {
    await ship("v");
    await poll("v", reply("In-Transit", [["Vehicle delayed - Controllable", "24T08:14", "Agra"]]));
    await poll("v", reply("In-Transit", [["Vehicle delayed - Controllable", "24T08:14", "Agra"], ["Vehicle delayed - Controllable", "25T12:17", "Agra"]]));
    expect(await lines("v")).toHaveLength(2);
  });
  it("a courier without scan times does not add the same line at every check", async () => {
    await ship("t");
    for (const at of ["2026-12-25T10:00:00.000Z", "2026-12-25T10:10:00.000Z"]) await ingestEvents("t", [{ status: "in_transit", rawStatus: "LEFT_ORIGIN", occurredAt: at, noTime: true }], "poll");
    expect(await lines("t")).toHaveLength(1);
  });
  it("a scan read wrongly before is corrected at the next check, not added again", async () => {
    await ship("h", { status: "picked_up" });
    await db.insert(schema.shipmentEvents).values({ id: "h1", shipmentId: "h", dedupeKey: "h:booked:Shipment Recieved at Origin Center:2026-12-25T04:31:00.000Z", status: "booked", rawStatus: "Shipment Recieved at Origin Center", occurredAt: new Date("2026-12-25T04:31:00Z"), source: "poll" });
    expect(await poll("h", reply("Pickup Completed", [["Shipment Recieved at Origin Center", "25T04:31"]]))).toBe("in_transit");
    expect((await lines("h")).map((e) => e.status)).toEqual(["in_transit"]);
  });
});

describe("the word 'cancel' in a scan", () => {
  it("is a cancelled shipment only when the shipment is meant", () => {
    expect(["Cancelled", "Order got cancelled", "Seller cancelled the order", "Item cancelled by seller at HRD_Sidcul"].map(mapShipmozoStatus)).toEqual(Array(4).fill("cancelled"));
    expect(["Code verified cancellation", "Pickup cancelled", "COMM FLIGHT,VEH/TRAIN; DELAYED/CANCELLED", "Consignee cancelled"].map(mapShipmozoStatus)).not.toContain("cancelled");
    expect(["COMM FLIGHT,VEH/TRAIN; DELAYED/CANCELLED", "PickupCancelled"].map(mapVelocityStatus)).not.toContain("cancelled");
    expect(mapVelocityStatus("cancelled")).toBe("cancelled");
  });
  it("never closes a parcel the courier still has (Xpressbees 'Order got cancelled' = missed pickup)", async () => {
    await ship("c1");
    expect(await poll("c1", reply("Pickup Pending", [["Out For Pickup", "24T10:00"], ["Order got cancelled", "24T16:07"]]))).toBe("pickup_pending");
    expect((await lines("c1")).some((e) => e.status === "cancelled")).toBe(false);
    expect(await poll("c1", reply("Cancelled", [["Cancelled", "24T18:00"]]))).toBe("cancelled");
  });
  it("a parcel closed by mistake opens again once the courier moved it (31293318922594 is on its way back)", async () => {
    await ship("c2", { status: "cancelled" });
    await db.insert(schema.shipmentEvents).values({ id: "c2x", shipmentId: "c2", dedupeKey: "c2x", status: "cancelled", rawStatus: "Code verified cancellation", occurredAt: new Date("2026-12-23T05:19:00Z"), source: "poll" });
    expect(await poll("c2", reply("Return To Origin", [["Code verified cancellation", "23T05:19"], ["Return To Origin", "23T05:19"], ["Trip Arrived", "25T14:47"]]))).toBe("rto_in_transit");
  });
  it("the partner writes 'In-Transit' again on the way back: still a return, also when it was already opened as in transit", async () => {
    const scans: L[] = [["Out for delivery", "23T03:52", "Hathras"], ["Code verified cancellation", "23T05:19", "Hathras"], ["Return To Origin", "23T05:19"], ["Trip Arrived", "25T14:47", "Indore"], ["In-Transit", "25T14:47"]];
    await ship("c5", { status: "cancelled" });
    expect(await poll("c5", reply("In-Transit", scans))).toBe("rto_in_transit");
    await db.update(schema.shipments).set({ status: "in_transit" }).where(eq(schema.shipments.id, "c5"));
    for (let i = 0; i < 2; i++) expect(await poll("c5", reply("In-Transit", scans))).toBe("rto_in_transit");
  });
  it("never opens a booking that was really cancelled, nor one that only waits for pickup (already refunded by hand)", async () => {
    await ship("c3", { status: "cancelled", bookingStatus: "cancelled" });
    expect(await poll("c3", reply("In-Transit", [["Trip Arrived", "25T14:47"]]))).toBe("cancelled");
    await ship("c4", { status: "cancelled" });
    expect(await poll("c4", reply("Pickup Pending", [["Order got cancelled", "24T16:07"], ["Pickup Pending", "24T16:08"]]))).toBe("cancelled");
    expect(await diffs("c4")).toBe(0);
  });
});

describe("returns", () => {
  const before: L[] = [["Picked", "15T10:00", "Delhi_Okhla"], ["Out for delivery", "22T04:00", "Hyderabad_Khanammet_D"], ["Undelivered", "22T12:00"], ["Return To Origin", "23T17:16"]];
  it("called off: a new attempt at the same place counts, and stays (23953315836283)", async () => {
    await ship("r1");
    expect(await poll("r1", reply("Return To Origin", before))).toBe("rto_in_transit");
    await db.insert(schema.rtoCharges).values({ id: "rc1", orgId: "orgA", shipmentId: "r1", state: "reconciled", estimatePaise: 5000, estimateBasis: "x", chargedPaise: 5000 });
    const again: L[] = [...before, ["Trip Arrived", "25T01:31", "Hyderabad_Khanammet_D"], ["Out for delivery", "25T03:28", "Hyderabad_Khanammet_D"], ["Undelivered", "25T12:56"]];
    expect(await poll("r1", reply("Undelivered", again))).toBe("ndr");
    const alerts = (await db.select().from(schema.inAppAlerts)).length;
    expect(await poll("r1", reply("Undelivered", again))).toBe("ndr");
    expect((await db.select().from(schema.inAppAlerts)).length).toBe(alerts);
    // the return charge already taken is not moved by itself: staff are told, once
    expect((await db.select().from(schema.staffAlerts)).filter((x) => x.id === "rtooff_r1")).toHaveLength(1);
    const ev = await lines("r1");
    expect(buildMilestones(ev, "ndr").map((m) => m.key)).not.toContain("rto_initiated");
    expect(await poll("r1", reply("Delivered", [...again, ["Delivered", "26T06:00", "Hyderabad_Khanammet_D"]]))).toBe("delivered");
  });
  it("while the courier still says return, it stays a return", async () => {
    await ship("r2");
    const again: L[] = [...before, ["Out for delivery", "25T03:28", "Hyderabad_Khanammet_D"]];
    for (let i = 0; i < 2; i++) expect(await poll("r2", reply("Return To Origin", again))).toBe("rto_in_transit");
  });
  it("back with the sender is never 'Delivered' to the buyer", async () => {
    await ship("r3");
    expect(await poll("r3", reply("Delivered", [...before, ["Out for delivery", "25T03:28", "Delhi_Okhla"], ["Delivered", "25T08:00", "Delhi_Okhla"]]))).toBe("rto_delivered");
  });
  it("'RTO out for delivery' is still on the way (Velocity closed it hours too early)", () => {
    expect([mapVelocityStatus("rto_out_for_delivery"), mapShipmozoStatus("RTO Out For Delivery"), mapVelocityStatus("Dispatched for RTO")]).toEqual(Array(3).fill("rto_in_transit"));
    expect([mapVelocityStatus("rto_delivered"), mapShipmozoStatus("RTO Delivered")]).toEqual(["rto_delivered", "rto_delivered"]);
    expect(mapVelocityStatus("return_out_for_delivery")).not.toBe("out_for_delivery");
  });
});

describe("courier words seen on 2026-12-25", () => {
  it("map to the right step", () => {
    const m = mapShipmozoStatus;
    expect(["Shipment Recieved at Origin Center", "weight captured", "Bag Removed", "NETWORK DELAY, WILL IMPACT DELIVERY ", "SHIPMENT INSCAN"].map(m)).toEqual(Array(5).fill("in_transit"));
    expect(["Inscan Pending", "Data Received", "Shipment not to be delivered"].map(m)).toEqual(Array(3).fill("booked"));
    expect(["PickDone", "PickupDone", "Pickup Not Done", "Pickup not attempted", "Assigned For Pickup"].map(m)).toEqual(["picked_up", "picked_up", "pickup_pending", "pickup_pending", "pickup_pending"]);
    expect(["OutForDelivery", "Assigned For Delivery"].map(m)).toEqual(["out_for_delivery", "at_delivery_center"]);
    expect([mapVelocityStatus("Bag Received at Facility"), mapVelocityStatus("Reached at Destination"), mapVelocityStatus("Shipment was delivered with onetime passcode.")]).toEqual(["in_transit", "at_delivery_center", "booked"]);
  });
});

describe("what the customer reads", () => {
  const e = (status: string, rawStatus: string, at: string) => ({ status, rawStatus, occurredAt: `2026-12-25T${at}:00.000Z` });
  it("an unknown scan keeps the step the parcel had reached; a scan stored twice shows once", () => {
    const got = readScans([e("booked", "Manifest uploaded", "01:00"), e("booked", "Picked", "02:00"), e("picked_up", "Picked", "02:00"), e("out_for_delivery", "Out for delivery", "03:00"), e("booked", "Call placed to consignee", "04:00")]);
    expect(got.map((x) => [x.rawStatus, x.status])).toEqual([["Manifest uploaded", "booked"], ["Picked", "picked_up"], ["Out for delivery", "out_for_delivery"], ["Call placed to consignee", "out_for_delivery"]]);
    expect(buildScans([e("ndr", "Undelivered", "05:00"), e("booked", "Consignee Unavailable", "05:00")]).at(-1)?.status).toBe("ndr");
  });
  it("an open tracking link asks the courier when the last check is older than 3 minutes, once", async () => {
    await ship("o", { lastSyncAt: new Date(Date.now() - 5 * 60_000) });
    trackReply = reply("In-Transit", [["Trip Arrived", "25T14:47"]]);
    asked = 0;
    const s = await get("o");
    expect(await refreshOnView(s)).toBe(true);
    expect(await refreshOnView(s)).toBe(false);
    expect(await refreshOnView(await get("o"))).toBe(false);
    expect(await refreshOnView({ ...s, id: "zz", status: "delivered" })).toBe(false);
    expect(asked).toBe(1);
  });
});

describe("staff see it before the customer", () => {
  it("lists every account with late, failing and quiet parcels", async () => {
    await ship("s1", { status: "in_transit", lastSyncAt: new Date(Date.now() - 2 * 3600_000), lastEventAt: new Date(Date.now() - 80 * 3600_000), syncFailures: 2 });
    const o = await trackingOverview();
    expect(o.accounts[0]).toMatchObject({ label: "Shipmozo B2C" });
    expect(o.accounts[0].late).toBeGreaterThan(0);
    expect(o.accounts[0].failing).toBe(1);
    expect(o.still.map((x) => x.id)).toContain("s1");
  });
  it("one bell when the courier says finished and we do not, never again for the same", async () => {
    await ship("s2", { status: "delivered" });
    for (let i = 0; i < 2; i++) await poll("s2", reply("Return To Origin", [["Return To Origin", "25T10:00"]]));
    expect(await diffs("s2")).toBe(1);
  });
  it("cancelled on the courier's word: asked again every 6 hours; our own cancels are not", async () => {
    const { scheduleTrackingPolls } = await import("@/server/jobs/handlers");
    const oldSync = { status: "cancelled", lastSyncAt: new Date(Date.now() - 7 * 3600_000) };
    await ship("p1", oldSync);
    await ship("p2", { ...oldSync, bookingStatus: "cancelled" });
    await ship("p3", { status: "cancelled", lastSyncAt: new Date() });
    jobs.length = 0;
    await scheduleTrackingPolls();
    const ids = jobs.filter((j) => j.queue === "tracking.poll").map((j) => j.payload.shipmentId);
    expect([ids.includes("p1"), ids.includes("p2"), ids.includes("p3")]).toEqual([true, false, false]);
  });
});
