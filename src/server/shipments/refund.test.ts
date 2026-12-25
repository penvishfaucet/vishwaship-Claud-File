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
const rows: Array<Record<string, unknown>> = [];
vi.mock("@/server/weight/shipmozo-panel", () => ({ PANEL_BASE: "https://x", panelSession: async () => ({ token: "t" }), rowsOf: (x: unknown) => (Array.isArray(x) ? x : []) }));

const { credit, debit } = await import("@/server/ledger/wallet");
const { withLedger } = await import("@/server/ledger/db-store");
const { closeRefundedCancels, namesCancelled } = await import("./refund");
const { closeCancelledShipment, confirmPartnerCancel } = await import("./cancel");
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
beforeEach(() => { rows.length = 0; });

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

describe("not refunded, or not cancelled", () => {
  it("cancelled without proof: no money moves, staff are told once", async () => {
    const a = await ship();
    for (let i = 0; i < 2; i++) expect((await closeRefundedCancels()).waiting).toContain(a.no);
    expect((await get(a.id)).bookingStatus).toBe("confirmed");
    expect(await refunds(a.id)).toEqual([]);
    expect(await bells(`cancelopen_${a.id}`)).toBe(1);
    // the partner's own refund line is the proof: closed and refunded once
    const f = (async () => ({ json: async () => ({ data: [{ awb_number: a.awb, narration: "Order Cancel amount Received" }] }) })) as unknown as typeof fetch;
    await sweepShipmozoCancels({ fetchImpl: f });
    await sweepShipmozoCancels({ fetchImpl: f });
    expect(await refunds(a.id)).toEqual([25_240]);
  });
  it("refunded by hand while the courier still has it: booking stays, staff are told", async () => {
    const a = await ship({ status: "in_transit" });
    await hand(`cancelled ${a.awb}`);
    await closeRefundedCancels();
    expect((await get(a.id)).bookingStatus).toBe("confirmed");
    expect(await bells(`handrefund_${a.id}`)).toBe(1);
  });
  it("a cancelled parcel is never on the GST invoice, a live one is", async () => {
    const a = await ship(), b = await ship({ status: "in_transit" });
    const { lines } = await collectInvoiceLines("org", new Date(Date.now() - 3 * 86400_000), new Date(), 1800);
    const ids = lines.map((l) => l.shipmentId);
    expect([ids.includes(a.id), ids.includes(b.id)]).toEqual([false, true]);
  });
});
