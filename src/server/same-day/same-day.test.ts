import { readFileSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";
import { isShortMapLink, parseLocation, pinProblem, priceFor } from "@/lib/same-day";

const client = new PGlite();
const db = drizzle(client, { schema });
/** Fake Porter: answers by path; every request is recorded. */
type Reply = { status: number; body: unknown } | "timeout";
const porter = { calls: [] as Array<{ url: string; method: string; body: Record<string, unknown> | null; key: string }>, quote: null as Reply | null, create: [] as Reply[], track: null as Reply | null, cancel: null as Reply | null };
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/onboarding", () => ({ ACTIVATION_MESSAGE: {}, onboardingState: async () => ({ step: "active" }) }));
vi.mock("@/server/security/rate-limit", () => ({ rateLimit: async () => ({ ok: true }), clientIp: () => "1.1.1.1" }));
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: { method: string; body?: string; headers: Record<string, string> }) => {
    porter.calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : null, key: init.headers["X-API-KEY"] });
    const r = url.includes("get_quote") ? porter.quote : url.endsWith("/create") ? porter.create.shift() ?? null : url.endsWith("/cancel") ? porter.cancel : porter.track;
    if (r === "timeout" || !r) throw Object.assign(new Error("aborted"), { name: "AbortError" });
    return new Response(JSON.stringify(r.body), { status: r.status });
  },
}));

const S = await import("./service");
const C = await import("./settings");
const O = schema.sameDayOrders;
const RULE = { marginBps: 1000, minMarginPaise: 1000, rcmBps: 500, gstBps: 1800 };
const stop = (lat: number, lng: number) => ({ name: "Test", mobile: "9876543210", line1: "12 Test Road", pincode: "110001", lat, lng });
const route = { city: "Delhi NCR", pickup: stop(28.6315, 77.2167), drop: stop(28.5355, 77.391) };
const vehicle = (key: string, fare: number) => ({ type: key === "two_wheeler" ? "2 Wheeler" : key, vehicle_type: key, eta: { value: 7, unit: "mins" }, fare: { currency: "INR", minor_amount: fare }, capacity: { value: 20, unit: "kg" } });
const QUOTED = 9351, PRICE = priceFor(QUOTED, RULE).totalPaise;
let n = 0;
const book = (extra: object = {}, orgId = "org_own") => S.createSameDay({ orgId, userId: "u", clientKey: `key${++n}`, ...route, goods: "Taps", vehicleType: "two_wheeler", expectedTotal: PRICE, ...extra });
const crn = () => `CRN${100000 + n}`;
const created = (): Reply => ({ status: 201, body: { order_id: `CRN${100001 + n}`, tracking_url: "https://porter.in/track", estimated_pickup_time: null } });
const tracked = (id: string, status: string, fare: number | null): Reply => ({ status: 200, body: { order_id: id, status, partner_info: status === "open" ? null : { name: "Anil", vehicle_number: "DL1", mobile: { mobile_number: "9000000001" } }, order_timings: { order_accepted_time: 1798000000 }, fare_details: { actual_fare_details: fare == null ? null : { currency: "INR", minor_amount: fare } } } });
const wallet = async () => { const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, "org_own")); return { posted: w.postedPaise, held: w.reservedPaise }; };
const order = async (id: string) => (await db.select().from(O).where(eq(O.id, id)))[0];
const due = () => db.update(O).set({ nextPollAt: new Date(Date.now() - 1000) }).where(sql`${O.nextPollAt} is not null`);
const idOf = (r: Awaited<ReturnType<typeof book>>) => { if (!r.ok) throw new Error(r.message); return r.id; };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [id, name] of [["org_own", "Penvish Bath Fitting"], ["org_x", "Other Shop"]]) {
    await db.insert(schema.orgs).values({ id, name, businessName: name, kycStatus: "approved" });
    await db.insert(schema.wallets).values({ id: `w_${id}`, orgId: id, postedPaise: 0 });
  }
  // the switch part of the migration, now that accounts exist
  for (const q of readFileSync("migrations/0121_same_day_porter.sql", "utf8").split("--> statement-breakpoint").slice(-2)) await db.execute(sql.raw(q));
}, 180_000);
beforeEach(async () => {
  Object.assign(porter, { calls: [], quote: { status: 200, body: { vehicles: [vehicle("two_wheeler", QUOTED), vehicle("tata_ace", 40000)] } }, create: [], track: null, cancel: null });
  await db.delete(O); await db.delete(schema.staffAlerts);
  await db.update(schema.wallets).set({ postedPaise: 100_000, reservedPaise: 0 });
});

describe("rules", () => {
  it("price: cost + GST we pay + margin + 18%, never below cost", () => {
    expect(priceFor(10000, RULE)).toEqual({ farePaise: 10000, rcmPaise: 500, costPaise: 10500, marginPaise: 1050, gstPaise: 2079, totalPaise: 13629 });
    for (let f = 1; f < 60000; f += 777) { const p = priceFor(f, RULE); expect(p.totalPaise / 1.18).toBeGreaterThan(p.costPaise); }
    expect(priceFor(0, RULE).totalPaise).toBe(0);
  });
  it("reads coordinates and Google Maps links", () => {
    expect(parseLocation("29.945690, 78.164247")).toEqual({ lat: 29.94569, lng: 78.164247 });
    expect(parseLocation("https://www.google.com/maps/place/X/@28.60,77.20,17z/data=!3d28.6129!4d77.2295")).toEqual({ lat: 28.6129, lng: 77.2295 });
    expect(parseLocation("https://maps.google.com/?q=28.6129%2C77.2295")).toEqual({ lat: 28.6129, lng: 77.2295 });
    expect(parseLocation("51.5072, -0.1276")).toBeNull();
    expect(parseLocation("MG Road")).toBeNull();
    expect(isShortMapLink("https://maps.app.goo.gl/abc")).toBe(true);
    expect(isShortMapLink("https://evil.com/maps.app.goo.gl/")).toBe(false);
  });
  it("a pin in another city is refused", () => {
    expect(pinProblem("Delhi NCR", route.pickup, route.drop)).toBeNull();
    expect(pinProblem("Delhi NCR", route.pickup, stop(19.07, 72.87))).toContain("not in Delhi NCR");
    expect(pinProblem("Delhi NCR", route.pickup, route.pickup)).toContain("same place");
  });
});

describe("Same Day via Porter", () => {
  it("the migration switches on Penvish Bath Fitting only", async () => {
    expect((await db.select().from(schema.featureOverrides).where(eq(schema.featureOverrides.module, "same_day_porter"))).map((f) => f.orgId)).toEqual(["org_own"]);
    expect(await book({}, "org_x")).toMatchObject({ ok: false, code: "forbidden" });
  });

  it("without a key nothing is sent and nothing looks booked; it opens only after a passed test", async () => {
    expect(await book()).toMatchObject({ ok: false, code: "off" });
    expect(porter.calls).toHaveLength(0);
    expect((await C.setEnabled(true, "s")).ok).toBe(false);
    expect((await C.saveSettings({ mode: "live", liveKey: "live-key-1234567890", marginPct: 10, minMarginRupees: 10, rcmPct: 5, vehicles: ["two_wheeler"] }, "s")).ok).toBe(true);
    expect((await C.sameDaySettings()).liveKeyEnc).not.toContain("live-key");
    porter.quote = { status: 401, body: { type: "auth_token_invalid", message: "bad" } };
    expect((await C.testConnection("s")).ok).toBe(false);
    porter.quote = { status: 200, body: { vehicles: [vehicle("two_wheeler", 9000)] } };
    expect((await C.testConnection("s")).ok).toBe(true);
    expect((await C.setEnabled(true, "s")).ok).toBe(true);
    expect(porter.calls.at(-1)).toMatchObject({ key: "live-key-1234567890", url: "https://pfe-apigw.porter.in/v1/get_quote" });
  });

  it("price list: only switched-on vehicles; our cost only in Admin view", async () => {
    const q = await S.quoteSameDay({ orgId: "org_own", adminView: false, ...route });
    if (!q.ok) throw new Error(q.message);
    expect(q.offers).toHaveLength(1);
    expect(q.offers[0]).toMatchObject({ vehicleType: "two_wheeler", total: PRICE, etaMins: 7 });
    expect(JSON.stringify(q)).not.toMatch(/fare|cost/i);
    const a = await S.quoteSameDay({ orgId: "org_own", adminView: true, ...route });
    expect(a.ok && a.offers[0]).toMatchObject({ farePaise: QUOTED });
  });

  it("books once, charges once, and never touches normal orders", async () => {
    porter.create = [created()];
    const key = { clientKey: "same" };
    const id = idOf(await book(key));
    expect(idOf(await book(key))).toBe(id);
    expect(porter.calls.filter((c) => c.url.endsWith("/create"))).toHaveLength(1);
    const sent = porter.calls.find((c) => c.url.endsWith("/create"))!.body as { request_id: string; vehicle_type: string; pickup_details: { address: { contact_details: { phone_number: string } } } };
    expect(sent.request_id).toMatch(/^[a-f0-9]{32}$/);
    expect(sent.vehicle_type).toBe("two_wheeler");
    expect(sent.pickup_details.address.contact_details.phone_number).toBe("+919876543210");
    expect(await order(id)).toMatchObject({ status: "open", chargedPaise: PRICE });
    expect(await wallet()).toEqual({ posted: 100_000 - PRICE, held: 0 });
    expect(await db.select().from(schema.orders)).toHaveLength(0);
    expect(await db.select().from(schema.shipments)).toHaveLength(0);
  });

  it("no balance or a higher price: nothing is sent to Porter", async () => {
    await db.update(schema.wallets).set({ postedPaise: PRICE - 1 });
    expect(await book()).toMatchObject({ ok: false, code: "insufficient_balance" });
    expect(await book({ expectedTotal: PRICE - 100 })).toMatchObject({ ok: false, code: "price_changed", newTotal: PRICE });
    expect(porter.calls.some((c) => c.url.endsWith("/create"))).toBe(false);
    expect(await db.select().from(O)).toHaveLength(0);
  });

  it("Porter says no: the hold is released", async () => {
    porter.create = [{ status: 422, body: { type: "insufficient_wallet_balance", message: "Please clear your dues" } }];
    const r = await book();
    expect(r).toMatchObject({ ok: false, code: "rejected" });
    expect(!r.ok && r.message).not.toMatch(/dues/);
    expect(await wallet()).toEqual({ posted: 100_000, held: 0 });
    expect(await db.select().from(schema.staffAlerts)).toHaveLength(1);
  });

  it("no answer, then yes on the same request id: booked once", async () => {
    porter.create = ["timeout", created()];
    expect((await order(idOf(await book()))).status).toBe("open");
    const ids = porter.calls.filter((c) => c.url.endsWith("/create")).map((c) => c.body!.request_id);
    expect(ids).toHaveLength(2); expect(new Set(ids).size).toBe(1);
  });

  it.each([["timeout" as Reply], [{ status: 400, body: { type: "duplicate_request", message: "dup" } } as Reply], [{ status: 422, body: { type: "similar_order_exception", message: "x" } } as Reply]])("unclear answer (%j): money stays on hold until our team decides", async (second) => {
    porter.create = ["timeout", second];
    const id = idOf(await book());
    expect(await order(id)).toMatchObject({ status: "checking" });
    expect(await wallet()).toEqual({ posted: 100_000, held: PRICE });
    expect(await db.select().from(schema.staffAlerts)).toHaveLength(1);
    expect((await S.resolveCheck({ id, crn: null, staffId: "s" })).ok).toBe(true);
    expect(await wallet()).toEqual({ posted: 100_000, held: 0 });
    expect((await S.resolveCheck({ id, crn: null, staffId: "s" })).ok).toBe(false);
  });

  it("our team links the order found in Porter", async () => {
    porter.create = ["timeout", "timeout"];
    const id = idOf(await book());
    porter.track = { status: 404, body: { message: "no" } };
    expect((await S.resolveCheck({ id, crn: "CRN55555", staffId: "s" })).ok).toBe(false);
    porter.track = tracked("CRN55555", "open", null);
    expect((await S.resolveCheck({ id, crn: "crn55555", staffId: "s" })).ok).toBe(true);
    expect(await order(id)).toMatchObject({ status: "open", porterOrderId: "CRN55555" });
    expect(await wallet()).toEqual({ posted: 100_000 - PRICE, held: 0 });
  });

  it.each([[5500], [12000], [QUOTED]])("final fare %i: the wallet ends at exactly that fare's price, once", async (fare) => {
    porter.create = [created()];
    const id = idOf(await book());
    porter.track = tracked(crn(), "accepted", null); await due(); await S.pollSameDay();
    expect(await order(id)).toMatchObject({ status: "accepted", driver: { name: "Anil", mobile: "9000000001" } });
    const calls = porter.calls.length;
    await S.pollSameDay(); // not due again for a minute
    expect(porter.calls.length).toBe(calls);
    porter.track = tracked(crn(), "ended", null); await due(); await S.pollSameDay();
    expect(await order(id)).toMatchObject({ status: "ended", fareFinal: false }); // waits for the fare
    porter.track = tracked(crn(), "ended", fare); await due(); await Promise.all([S.pollSameDay(), S.pollSameDay()]);
    expect(await order(id)).toMatchObject({ status: "ended", fareFinal: true, actualFarePaise: fare, chargedPaise: priceFor(fare, RULE).totalPaise });
    await due(); await S.pollSameDay();
    expect(await wallet()).toEqual({ posted: 100_000 - priceFor(fare, RULE).totalPaise, held: 0 });
  });

  it("an impossible final fare (wrong unit) moves no money; our team enters it", async () => {
    porter.create = [created()];
    const id = idOf(await book());
    porter.track = tracked(crn(), "ended", 77); await due(); await S.pollSameDay();
    expect(await wallet()).toEqual({ posted: 100_000 - PRICE, held: 0 });
    expect((await order(id)).attention).toContain("very different");
    expect((await S.enterFinalFare({ id, rupees: 77, staffId: "s" })).ok).toBe(true);
    expect(await wallet()).toEqual({ posted: 100_000 - priceFor(7700, RULE).totalPaise, held: 0 });
    expect((await S.enterFinalFare({ id, rupees: 77, staffId: "s" })).ok).toBe(false);
  });

  it("cancel: full refund after Porter confirms; not possible once picked up", async () => {
    porter.create = [created()];
    const id = idOf(await book());
    expect(await S.cancelSameDay({ orgId: "org_x", id, userId: "u" })).toMatchObject({ ok: false, code: "not_found" });
    porter.cancel = { status: 422, body: { type: "cannot_process", message: "already started" } };
    expect((await S.cancelSameDay({ orgId: "org_own", id, userId: "u" })).ok).toBe(false);
    expect((await order(id)).status).toBe("open");
    porter.cancel = { status: 200, body: {} };
    expect((await S.cancelSameDay({ orgId: "org_own", id, userId: "u" })).ok).toBe(true);
    porter.track = tracked(crn(), "open", null); await due(); await S.pollSameDay();
    expect(await order(id)).toMatchObject({ status: "cancelled", fareFinal: false }); // Porter's old status does not bring it back
    porter.track = tracked(crn(), "cancelled", null); await due(); await S.pollSameDay();
    expect(await order(id)).toMatchObject({ status: "cancelled", fareFinal: true, chargedPaise: 0 });
    expect(await wallet()).toEqual({ posted: 100_000, held: 0 });
  });

  it("webhook: needs the key, only makes us ask Porter again, and cannot move money by itself", async () => {
    const { POST } = await import("@/app/api/webhooks/porter/route");
    porter.create = [created()];
    const id = idOf(await book());
    const hit = (key: string, b: object) => POST(new Request("http://x/api/webhooks/porter/", { method: "POST", headers: { "x-api-key": key }, body: JSON.stringify(b) }));
    const body = { status: "order_end_job", order_id: crn(), order_details: { actual_trip_fare: 1 } };
    expect((await hit("wrong", body)).status).toBe(401);
    const key = await C.webhookToken();
    expect(await (await hit(key, body)).json()).toEqual({ ok: true, matched: true });
    expect((await hit(key, { status: "order_end_job", order_id: "CRN999999999" })).status).toBe(200);
    expect(await order(id)).toMatchObject({ status: "open", chargedPaise: PRICE });
    expect(+(await order(id)).nextPollAt!).toBeLessThanOrEqual(Date.now());
  });

  it("test mode: Porter's test server, the test key, and no wallet money", async () => {
    await C.saveSettings({ mode: "test", testKey: "test-key-1234567890", marginPct: 10, minMarginRupees: 10, rcmPct: 5, vehicles: ["two_wheeler"] }, "s");
    expect(await book()).toMatchObject({ ok: false, code: "off" }); // a new mode starts switched off
    await C.testConnection("s"); await C.setEnabled(true, "s");
    porter.create = [created()];
    const id = idOf(await book());
    expect(porter.calls.at(-1)).toMatchObject({ key: "test-key-1234567890", url: "https://pfe-apigw-uat.porter.in/v1/orders/create" });
    porter.track = tracked(crn(), "ended", 9000); await due(); await S.pollSameDay();
    expect(await order(id)).toMatchObject({ status: "ended", fareFinal: true, chargedPaise: 0 });
    expect(await wallet()).toEqual({ posted: 100_000, held: 0 });
  });

  it("passbook tells what it was for", async () => {
    const { passbookHistory } = await import("@/server/passbook");
    const items = (await passbookHistory("org_own", { from: new Date(0), to: new Date(Date.now() + 1000) }));
    expect(new Set(items.map((i) => i.title))).toEqual(new Set(["Same Day Delivery", "Same Day Delivery (final fare)", "Same Day Delivery Refund"]));
    expect(items.every((i) => /^SD[0-9A-F]{8}$/.test(i.reference ?? ""))).toBe(true);
  });
});
