import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { callDueAt, pickupDueAt } from "@/lib/pickup-guarantee";

// Pickup Guarantee + Call me (owner 2026-12-17) on real Postgres (PGlite + project migrations) and the demo courier.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const mails: Array<{ event: string; vars: Record<string, string> }> = [];
vi.mock("@/server/email/service", () => ({ sendEmail: async (a: { event: string; vars: Record<string, string> }) => { mails.push(a); return { status: "sent" }; } }));

vi.mock("next/cache", () => ({ revalidatePath: () => undefined }));
vi.mock("@/server/auth/session", () => ({ requireStaff: async () => ({ userId: "s", role: "owner" }) }));

const PG = await import("./pickup-guarantee");
const CB = await import("./callbacks");
const { demoAdapter } = await import("./providers/demo");
const { bookOrder } = await import("./booking/service");
const { getQuotes } = await import("./quotes/service");
const { withLedger } = await import("./ledger/db-store");
const { credit } = await import("./ledger/wallet");

const ON = "org_on", OFF = "org_off", U = "usr_on";
const track = vi.spyOn(demoAdapter, "track"), cancel = vi.spyOn(demoAdapter, "cancel");
const evening = new Date("2026-12-16T19:00:00+05:30");
let n = 0;

async function booked(org: string, carrier = "xpressbees") {
  const id = `ord_${++n}`;
  await db.insert(schema.orders).values({ id, orgId: org, orderNumber: `VS-${n}`, status: "ready", mode: "B2C", paymentType: "prepaid", declaredValuePaise: 100000, warehouseId: `wh_${org}`,
    consignee: { name: "Buyer", mobile: "9812345678", line1: "House 1", city: "Delhi", state: "Delhi", pincode: "110001" }, products: [{ name: "Tap", qty: 1, pricePaise: 100000 }] });
  await db.insert(schema.packages).values({ id: `pk_${n}`, orderId: id, count: 1, lengthMm: 200, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 });
  const { offers } = await getQuotes({ mode: "B2C", originPincode: "249401", destinationPincode: "110001", paymentType: "prepaid", codAmount: 0, declaredValue: 100000, direction: "forward", packages: [{ count: 1, lengthMm: 200, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] }, org);
  const q = offers.find((o) => o.carrierCode === carrier)!;
  const r = await bookOrder({ orgId: org, orderId: id, quoteId: q.quoteId, actorUserId: U });
  if (!r.ok) throw new Error(r.message);
  await db.update(schema.shipments).set({ createdAt: new Date("2026-12-16T09:00:00+05:30"), pickupDate: new Date("2026-12-16T00:00:00+05:30") }).where(eq(schema.shipments.id, r.shipmentId));
  return { orderId: id, shipmentId: r.shipmentId };
}
const ship = async (id: string) => (await db.select().from(schema.shipments).where(eq(schema.shipments.id, id)))[0];
const row = async (id: string) => (await db.select().from(schema.pickupGuarantees).where(eq(schema.pickupGuarantees.shipmentId, id)))[0];
const live = async (orderId: string) => (await db.select().from(schema.shipments).where(and(eq(schema.shipments.orderId, orderId), eq(schema.shipments.bookingStatus, "confirmed"))));
const balance = async (org = ON) => (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, org)))[0].postedPaise;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const org of [ON, OFF]) {
    await db.insert(schema.orgs).values({ id: org, name: org, businessName: org, kycStatus: "approved", profileCompletedAt: new Date() });
    await db.insert(schema.wallets).values({ id: `wal_${org}`, orgId: org });
    await withLedger((s) => credit(s, { walletId: `wal_${org}`, amount: 10_000_00, kind: "adjustment_credit", idempotencyKey: `seed_${org}`, refType: "staff", refId: "s", memo: "seed" }));
    await db.insert(schema.warehouses).values({ id: `wh_${org}`, orgId: org, label: "Main", contactName: "Ravi", mobile: "9876543210", mobileVerifiedAt: new Date(), line1: "Plot 1", pincode: "249401", city: "Haridwar", state: "Uttarakhand", code: `W_${org}` });
  }
  await db.insert(schema.users).values({ id: U, kind: "customer", orgId: ON, name: "Ravi", email: "ravi@example.test", mobile: "9876543210", emailVerifiedAt: new Date() });
  await db.insert(schema.providerAccounts).values({ id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} });
  await db.insert(schema.featureOverrides).values([{ id: "f1", orgId: ON, module: "pickup_guarantee", enabled: true }, { id: "f2", orgId: ON, module: "call_me", enabled: true }]);
}, 120_000);
beforeEach(() => {
  mails.length = 0;
  track.mockResolvedValue({ ok: true, value: { status: "booked", events: [] } } as never);
  cancel.mockResolvedValue({ ok: true, value: { acknowledged: true } } as never);
});

describe("times", () => {
  it("a pickup is missed from 6 PM IST of its day", () => expect(pickupDueAt("2026-12-16").toISOString()).toBe("2026-12-16T12:30:00.000Z"));
  it("a call is due after 2 working hours; evenings and Sundays do not count", () => {
    const due = (s: string) => callDueAt(new Date(s)).toISOString();
    expect(due("2026-12-17T11:00:00+05:30")).toBe(new Date("2026-12-17T13:00:00+05:30").toISOString());
    expect(due("2026-12-17T07:00:00+05:30")).toBe(new Date("2026-12-17T12:00:00+05:30").toISOString());
    expect(due("2026-12-17T18:00:00+05:30")).toBe(new Date("2026-12-18T11:00:00+05:30").toISOString());
    expect(due("2026-12-19T21:00:00+05:30")).toBe(new Date("2026-12-21T12:00:00+05:30").toISOString()); // Saturday night → Monday
  });
});

describe("pickup guarantee", () => {
  it("asks only accounts that have it, only after 6 PM, once a day, and emails the customer", async () => {
    const a = await booked(ON), b = await booked(OFF);
    await PG.sweepPickups(new Date("2026-12-16T17:00:00+05:30"));
    expect(await row(a.shipmentId)).toBeUndefined();
    expect((await PG.sweepPickups(evening)).asked).toBe(1);
    expect((await PG.sweepPickups(evening)).asked).toBe(0);
    expect(await row(a.shipmentId)).toMatchObject({ status: "asked", asks: 1 });
    expect(await row(b.shipmentId)).toBeUndefined();
    expect(await PG.guaranteeFor(OFF, b.orderId, evening)).toBeNull();
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ event: "pickup_check" });
    expect((await PG.openQuestions(ON, evening)).map((x) => x.orderId)).toEqual([a.orderId]);
    // another account cannot answer for it
    expect(await PG.answerPickup({ orgId: OFF, orderId: a.orderId, picked: false, userId: "x" }, evening)).toMatchObject({ ok: false, code: "not_found" });
    expect(await PG.answerPickup({ orgId: ON, orderId: a.orderId, picked: true, userId: U }, evening)).toMatchObject({ ok: true, state: "picked" });
    expect((await ship(a.shipmentId)).bookingStatus).toBe("confirmed");
    // says collected but no scan for over a day → the team is told once
    const t = new Date("2026-12-18T11:00:00+05:30");
    expect((await PG.sweepPickups(t)).team).toBe(1);
    expect((await PG.sweepPickups(t)).team).toBe(0);
  });

  it("no + backup chosen before: old booking refunded, backup booked, the wallet pays only the difference", async () => {
    const a = await booked(ON);
    const before = await balance(), old = await ship(a.shipmentId);
    const offers = (await PG.backupOffers(ON, a.orderId))!;
    expect(offers.every((o) => o.carrierCode !== "xpressbees")).toBe(true);
    const bk = offers.find((o) => o.carrierCode === "dtdc")!;
    expect(await PG.saveBackup({ orgId: ON, orderId: a.orderId, quoteId: bk.quoteId, userId: U })).toMatchObject({ ok: true, state: "saved" });
    expect(await balance()).toBe(before); // nothing charged by choosing
    expect(await PG.answerPickup({ orgId: ON, orderId: a.orderId, picked: false, userId: U }, new Date("2026-12-16T15:00:00+05:30"))).toMatchObject({ ok: false, code: "not_yet" });
    const r = await PG.answerPickup({ orgId: ON, orderId: a.orderId, picked: false, userId: U }, evening);
    expect(r).toMatchObject({ ok: true, state: "switched" });
    const now = await live(a.orderId);
    expect(now).toHaveLength(1);
    expect(now[0]).toMatchObject({ carrierCode: "dtdc", sellPaise: bk.total });
    expect((await ship(a.shipmentId)).bookingStatus).toBe("cancelled");
    expect(await balance()).toBe(before + old.sellPaise - bk.total);
    expect(await row(a.shipmentId)).toMatchObject({ status: "switched", newShipmentId: now[0].id });
    expect(await row(now[0].id)).toMatchObject({ attempt: 2 });
    expect((await PG.pickupScores("249401")).xpressbees.due).toBeGreaterThan(0);
  });

  it("dearer than approved, or wallet too low: nothing is cancelled", async () => {
    const a = await booked(ON);
    const bk = (await PG.backupOffers(ON, a.orderId))!.find((o) => o.carrierCode === "blue-dart")!;
    cancel.mockClear();
    expect(await PG.switchCourier({ orgId: ON, orderId: a.orderId, quoteId: bk.quoteId, maxPaise: bk.total - 100, userId: U }, evening)).toMatchObject({ ok: false, code: "price_changed", newTotal: bk.total });
    const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ON));
    await db.update(schema.wallets).set({ postedPaise: w.reservedPaise }).where(eq(schema.wallets.id, w.id));
    const paid = (await ship(a.shipmentId)).sellPaise;
    expect(await PG.switchCourier({ orgId: ON, orderId: a.orderId, quoteId: bk.quoteId, maxPaise: bk.total, userId: U }, evening)).toMatchObject({ ok: false, code: "balance", needPaise: bk.total - paid });
    await db.update(schema.wallets).set({ postedPaise: w.postedPaise }).where(eq(schema.wallets.id, w.id));
    expect(cancel).not.toHaveBeenCalled();
    expect((await ship(a.shipmentId)).bookingStatus).toBe("confirmed");
  });

  it("agreement not signed: asked before the old booking is cancelled (owner 2026-12-23)", async () => {
    const a = await booked(ON);
    const bk = (await PG.backupOffers(ON, a.orderId))!.find((o) => o.carrierCode === "blue-dart")!;
    cancel.mockClear();
    await db.insert(schema.pricingSettings).values({ key: "client_agreement", value: { mode: "all", since: null } });
    try {
      expect(await PG.switchCourier({ orgId: ON, orderId: a.orderId, quoteId: bk.quoteId, maxPaise: bk.total, userId: U }, evening)).toMatchObject({ ok: false, code: "agreement_required" });
    } finally { await db.delete(schema.pricingSettings).where(eq(schema.pricingSettings.key, "client_agreement")); }
    expect(cancel).not.toHaveBeenCalled();
    expect((await ship(a.shipmentId)).bookingStatus).toBe("confirmed");
  });

  it("courier refuses to cancel: booking and wallet unchanged, team told", async () => {
    const a = await booked(ON);
    const bk = (await PG.backupOffers(ON, a.orderId))!.find((o) => o.carrierCode === "dtdc")!;
    const before = await balance();
    cancel.mockResolvedValue({ ok: false, error: { category: "provider", message: "no", retryable: false } } as never);
    expect(await PG.switchCourier({ orgId: ON, orderId: a.orderId, quoteId: bk.quoteId, maxPaise: bk.total, userId: U }, evening)).toMatchObject({ ok: false, code: "team" });
    expect(await balance()).toBe(before);
    expect((await live(a.orderId)).map((s) => s.id)).toEqual([a.shipmentId]);
    expect(await row(a.shipmentId)).toMatchObject({ status: "needs_team" });
    expect((await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, "pickup_missed"))).some((x) => x.title.includes("did not cancel"))).toBe(true);
  });

  it("two clicks at once change the courier once", async () => {
    const a = await booked(ON);
    const bk = (await PG.backupOffers(ON, a.orderId))!.find((o) => o.carrierCode === "dtdc")!;
    const go = () => PG.switchCourier({ orgId: ON, orderId: a.orderId, quoteId: bk.quoteId, maxPaise: bk.total, userId: U }, evening);
    const r = await Promise.all([go(), go()]);
    expect(r.filter((x) => x.ok && x.state === "switched")).toHaveLength(1);
    expect(await live(a.orderId)).toHaveLength(1);
  });

  it("a late pickup scan wins: the courier is not changed", async () => {
    const a = await booked(ON);
    const bk = (await PG.backupOffers(ON, a.orderId))!.find((o) => o.carrierCode === "dtdc")!;
    track.mockResolvedValue({ ok: true, value: { status: "picked_up", events: [] } } as never);
    cancel.mockClear();
    expect(await PG.switchCourier({ orgId: ON, orderId: a.orderId, quoteId: bk.quoteId, maxPaise: bk.total, userId: U }, evening)).toMatchObject({ ok: true, state: "picked" });
    expect(cancel).not.toHaveBeenCalled();
  });
});

describe("call me", () => {
  it("one open request per account, late ones raised once, closed by staff", async () => {
    const at = new Date("2026-12-17T11:00:00+05:30");
    expect(await CB.requestCallback({ orgId: OFF, userId: U, mobile: "9876543210", topic: "pickup" }, at)).toMatchObject({ ok: false });
    expect(await CB.requestCallback({ orgId: ON, userId: U, mobile: "9876543210", topic: "pickup" }, at)).toMatchObject({ ok: true, already: false });
    expect(await CB.requestCallback({ orgId: ON, userId: U, mobile: "9876543210", topic: "other" }, at)).toMatchObject({ ok: true, already: true });
    expect(await CB.sweepLateCallbacks(new Date("2026-12-17T12:59:00+05:30"))).toBe(0);
    expect(await CB.sweepLateCallbacks(new Date("2026-12-17T13:01:00+05:30"))).toBe(1);
    expect(await CB.sweepLateCallbacks(new Date("2026-12-17T14:00:00+05:30"))).toBe(0);
    const { open } = await CB.callbackBoard();
    expect(open).toHaveLength(1);
    await CB.workCallback({ id: open[0].c.id, staffId: "s", action: "no_answer" });
    expect((await CB.callbackBoard()).open[0].c.tries).toBe(1);
    expect(await CB.workCallback({ id: open[0].c.id, staffId: "s", action: "spoke", result: "ok" })).toBe(true);
    expect((await CB.callbackBoard()).open).toHaveLength(0);
  });
});

describe("switched on for two accounts only", () => {
  it("the migration matches the two names, and skips a name that is on two accounts", async () => {
    const { readFileSync } = await import("node:fs");
    const sqlText = readFileSync("migrations/0117_pickup_guarantee.sql", "utf8").split("--> statement-breakpoint").find((s) => s.includes('INSERT INTO "feature_overrides"'))!;
    const mk = (id: string, businessName: string) => db.insert(schema.orgs).values({ id, name: id, businessName });
    await mk("o_p", "Penvish Bath Fitting"); await mk("o_g", "GANGA SUPER COLLECTION"); await mk("o_x", "Ganga Textiles");
    await client.exec(sqlText);
    const got = async () => (await db.select().from(schema.featureOverrides)).filter((f) => f.updatedBy === "system").map((f) => `${f.orgId}:${f.module}`).sort();
    expect(await got()).toEqual(["o_g:call_me", "o_g:pickup_guarantee", "o_p:call_me", "o_p:pickup_guarantee"]);
    await db.delete(schema.featureOverrides).where(eq(schema.featureOverrides.updatedBy, "system"));
    await mk("o_p2", "Penvish Bath Fittings");
    await client.exec(sqlText);
    expect(await got()).toEqual(["o_g:call_me", "o_g:pickup_guarantee"]);
  });
});

describe("pages", () => {
  it("the admin list and the customer's question page show the open work", async () => {
    const { renderToStaticMarkup } = await import("react-dom/server");
    vi.stubGlobal("React", await import("react"));
    const a = await booked(ON);
    await PG.sweepPickups(evening);
    await CB.requestCallback({ orgId: ON, userId: U, mobile: "9876543210", topic: "pickup" }, new Date("2026-12-17T11:00:00+05:30"));
    const admin = renderToStaticMarkup(await (await import("@/app/admin/(console)/callbacks/page")).default());
    expect(admin).toContain("Pickup not done");
    expect(admin).toContain("tel:+919876543210");
    expect(admin).toContain("Waiting for the customer");
    expect(admin).toContain("Courier changed");
    const order = (await db.select().from(schema.orders).where(eq(schema.orders.id, a.orderId)))[0];
    expect((await PG.openQuestions(ON, evening)).map((x) => x.orderNumber)).toContain(order.orderNumber);
  });
});
