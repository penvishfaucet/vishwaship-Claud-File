import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Owner 2026-12-25: a cancelled + refunded parcel must never keep an open booking, and is never refunded twice.
const db = drizzle(new PGlite(), { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/whatsapp/service", () => ({ queueShipmentEvent: async () => null }));
vi.mock("@/server/tracking/service", () => ({ refreshFromCarrier: async () => ({ ok: true }) }));
vi.mock("@/server/weight/shipmozo-panel", () => ({ PANEL_BASE: "https://x", panelSession: async () => ({ token: "t" }), rowsOf: (x: unknown) => (Array.isArray(x) ? x : []) }));

const yes = { ok: true, value: { acknowledged: true } }, no = { ok: false, error: { category: "validation", message: "Refused", retryable: false } };
let answer: unknown = no, asked: string[] = [], mails: string[] = [];
vi.mock("@/server/providers/registry", () => ({ adapterFor: () => ({ key: "fake", implemented: ["cancel"], cancel: async (_c: unknown, r: { awb: string }) => { asked.push(r.awb); return answer; } }), providerContext: async () => ({}) }));
vi.mock("@/server/support-agent/cancel-mail", () => ({ mailCancel: async (id: string) => { mails.push(`cancel ${id}`); return true; }, mailRefundMissing: async (id: string) => { mails.push(`refund ${id}`); return true; } }));

const { credit, debit } = await import("@/server/ledger/wallet");
const { withLedger } = await import("@/server/ledger/db-store");
const { closeRefundedCancels, namesCancelled } = await import("./refund");
const { cancelOrder, closeCancelledShipment, confirmPartnerCancel, retryCancel } = await import("./cancel");
const { sweepShipmozoCancels } = await import("./partner-cancel");
const { collectInvoiceLines } = await import("@/server/gst/invoicing");

let n = 0;
async function ship(over: Partial<typeof schema.shipments.$inferInsert> = {}) {
  const k = ++n, id = `s${k}`, no = `VSMX${k}AB`, awb = `15329146${1000000 + k}`;
  await db.insert(schema.orders).values({ id: `o${k}`, orgId: "org", orderNumber: no, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1000, consignee: { name: "x" }, status: "booked" });
  await db.insert(schema.shipments).values({ id, orgId: "org", orderId: `o${k}`, providerAccountId: "pa", provider: "shipmozo", carrierCode: "xb", carrierName: "Xpressbees", serviceName: "5Kg", awb, bookingStatus: "confirmed", status: "cancelled", quoteId: "q", sellPaise: 25_240, costPaise: 18_600, chargeableWeightGrams: 5000, createdAt: new Date(Date.now() - 86400_000), ...over });
  return { id, no, awb };
}
const hand = (memo: string, amount = 25_240, dir: "credit" | "debit" = "credit") => withLedger((s) => dir === "credit"
  ? credit(s, { walletId: "w", amount, kind: "adjustment_credit", idempotencyKey: `adj:${++n}`, refType: "staff", refId: "u", memo: `Adjustment: ${memo}` })
  : debit(s, { walletId: "w", amount, kind: "adjustment_debit", idempotencyKey: `adj:${++n}`, refType: "staff", refId: "u", memo: `Adjustment: ${memo}`, allowNegative: true }));
const get = async (id: string) => (await db.select().from(schema.shipments).where(eq(schema.shipments.id, id)))[0];
const refunds = async (id: string) => (await db.select().from(schema.ledgerEntries).where(and(eq(schema.ledgerEntries.kind, "refund_credit"), eq(schema.ledgerEntries.refId, id)))).map((x) => x.amountPaise);
const bells = async (id: string) => (await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.id, id))).length;
const close = async (id: string) => { const s = await get(id); const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, s.orderId)); return closeCancelledShipment(o, s, { orgId: "org", actorUserId: null, notifyBuyer: false }); };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org", name: "A", businessName: "A" });
  await db.insert(schema.wallets).values({ id: "w", orgId: "org" });
  await db.insert(schema.providerAccounts).values({ id: "pa", adapter: "shipmozo", category: "shipping", label: "Shipmozo", status: "enabled" });
}, 120_000);
beforeEach(async () => { answer = no; asked = []; mails = []; await db.update(schema.shipments).set({ bookingStatus: "cancelled" }).where(eq(schema.shipments.bookingStatus, "confirmed")); });

describe("refunded by hand", () => {
  it("the Ekkam case: the booking closes, nothing is paid again, however often it is asked", async () => {
    const a = await ship();
    await hand(`Refund: shipment cancelled, ${a.no}, AWB ${a.awb}`);
    expect((await closeRefundedCancels()).closed).toEqual([a.no]);
    expect(await get(a.id)).toMatchObject({ bookingStatus: "cancelled", status: "cancelled" });
    expect((await db.select().from(schema.orders).where(eq(schema.orders.orderNumber, a.no)))[0].status).toBe("cancelled");
    expect((await closeRefundedCancels()).closed).toEqual([]);
    await close(a.id);
    expect(await refunds(a.id)).toEqual([]);
  });
  it("the staff button and the Shipmozo passbook count it too", async () => {
    const a = await ship(), b = await ship();
    for (const x of [a, b]) await hand(`Refund: shipment cancelled, ${x.no}, AWB ${x.awb}`);
    expect((await confirmPartnerCancel(a.id, "u", "panel")).message).toMatch(/already refunded/);
    const f = (async () => ({ json: async () => ({ data: [{ awb_number: b.awb, narration: "Order Cancel amount Received" }] }) })) as unknown as typeof fetch;
    expect((await sweepShipmozoCancels({ fetchImpl: f })).cancelled).toEqual([`${b.no} (${b.awb})`]);
    expect((await get(b.id)).bookingStatus).toBe("cancelled");
    expect([...(await refunds(a.id)), ...(await refunds(b.id))]).toEqual([]);
  });
  it("a part refund is filled up; one that was taken back does not count", async () => {
    const a = await ship(), b = await ship();
    await hand(`cancelled ${a.awb}`, 10_000);
    await hand(`cancelled ${b.awb}`); await hand(`cancelled ${b.awb} posted by mistake`, 25_240, "debit");
    await close(a.id); await close(b.id);
    expect([await refunds(a.id), await refunds(b.id)]).toEqual([[15_240], [25_240]]);
  });
  it("only a note about this cancelled parcel counts", () => {
    expect(namesCancelled("Refund: shipment cancelled, VSMXU164NN, AWB 153291464168812", "153291464168812", "VSMXU164NN")).toBe(true);
    expect(namesCancelled("Order VSMXU164NN cancelled", "153291464168812", "VSMXU164NN")).toBe(true);
    expect(namesCancelled("Order VSMXU164NN cancelled, AWB 999999999999", "153291464168812", "VSMXU164NN")).toBe(false);
    expect(namesCancelled("Weight refund AWB 153291464168812", "153291464168812", "VSMXU164NN")).toBe(false);
    expect(namesCancelled("cancelled 1532914641688123", "153291464168812", "VSMXU164NN")).toBe(false);
  });
});

const alerts = async () => (await db.select().from(schema.staffAlerts)).length;
const job = async (id: string) => (await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, `shipment.cancel:${id}`)))[0];
const passbook = (awb: string, narration: string) => (async () => ({ json: async () => ({ data: [{ awb_number: awb, narration }] }) })) as unknown as typeof fetch;

describe("fully automatic: no work for the team (owner 2026-12-25)", () => {
  it("the courier shows it cancelled: we press Cancel there, the refund follows, once", async () => {
    const a = await ship(); answer = yes;
    const before = await alerts();
    for (let i = 0; i < 2; i++) await closeRefundedCancels();
    expect(asked).toEqual([a.awb]);
    expect((await get(a.id)).bookingStatus).toBe("cancelled");
    expect(await refunds(a.id)).toEqual([25_240]);
    expect(await alerts()).toBe(before);
  });
  it("customer cancels, the partner refuses: told so, asked again, partner mailed, refunded when it goes through", async () => {
    const a = await ship({ status: "pickup_pending" }), o = (await get(a.id)).orderId, before = await alerts();
    const r = await cancelOrder({ orgId: "org", orderId: o, actorUserId: "c", actorKind: "customer", keepTrying: true });
    expect(r).toMatchObject({ ok: false, state: "requested", message: expect.stringMatching(/Not cancelled yet.*As soon as the courier cancels it, your refund comes/) });
    const p = (await job(a.id)).payload as Parameters<typeof retryCancel>[0];
    await retryCancel(p, 1); await retryCancel(p, 3);
    expect(mails).toEqual([`cancel ${a.id}`]);
    expect(await refunds(a.id)).toEqual([]);
    expect(await alerts()).toBe(before); // nothing for the staff
    answer = yes;
    await retryCancel(p, 4);
    expect(await refunds(a.id)).toEqual([25_240]);
    expect((await get(a.id)).bookingStatus).toBe("cancelled");
  });
  it("the partner's own refund line closes it and refunds the customer, once", async () => {
    const a = await ship();
    const f = passbook(a.awb, "Order Cancel amount Received");
    for (let i = 0; i < 2; i++) await sweepShipmozoCancels({ fetchImpl: f });
    expect(await refunds(a.id)).toEqual([25_240]);
  });
  it("our money did not come back: the partner is mailed by itself, once", async () => {
    const a = await ship({ bookingStatus: "cancelled" }), before = await alerts();
    for (let i = 0; i < 2; i++) await sweepShipmozoCancels({ fetchImpl: passbook(a.awb, "Order Shipping amount Deducted") });
    expect(mails).toEqual([`refund ${a.id}`]);
    expect(await alerts()).toBe(before);
  });
  it("refunded by hand, booking still open: cancelled at the courier; one already collected only tells the owner", async () => {
    const a = await ship({ status: "pickup_pending" }), b = await ship({ status: "in_transit" }); answer = yes;
    for (const x of [a, b]) await hand(`cancelled ${x.awb}`);
    for (let i = 0; i < 2; i++) await closeRefundedCancels();
    expect(asked).toEqual([a.awb]);
    expect([(await get(a.id)).bookingStatus, (await get(b.id)).bookingStatus]).toEqual(["cancelled", "confirmed"]);
    expect(await refunds(a.id)).toEqual([]);
    expect(await bells(`handrefund_${b.id}`)).toBe(1);
  });
  it("a cancelled parcel is never on the GST invoice, a live one is", async () => {
    const a = await ship(), b = await ship({ status: "in_transit" });
    const { lines } = await collectInvoiceLines("org", new Date(Date.now() - 3 * 86400_000), new Date(), 1800);
    const ids = lines.map((l) => l.shipmentId);
    expect([ids.includes(a.id), ids.includes(b.id)]).toEqual([false, true]);
  });
});
