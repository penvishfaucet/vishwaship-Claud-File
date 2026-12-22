import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
let charges: Array<Record<string, unknown>> = [];
vi.mock("@/server/providers/registry", () => ({ providerContext: async () => ({}) }));
vi.mock("@/server/providers/velocity", () => ({ velocityShippingCharges: async () => ({ ok: true, value: charges }) }));

const auto = await import("./auto");
const { confirmRtoCharge } = await import("./charges");
const { rtoLedger } = await import("./ledger");

const ORG = "org_ra";
let n = 0;
async function ship(o: { cost?: number; sell?: number; bps?: number; allin?: unknown; status?: string } = {}) {
  const id = `s_ra${++n}`, cost = o.cost ?? 3_600, sub = o.sell ?? 4_554;
  const total = sub + Math.round(sub * 0.18);
  await db.insert(schema.quotes).values({ id: `q_ra${n}`, orgId: ORG, provider: "velocity", carrierCode: "a", serviceName: "S", mode: "B2C", request: {}, totalPaise: total, expiresAt: new Date("2027-01-01"),
    priced: { gstBps: 1800, gst: 820, markup: { bps: o.bps ?? 2_650 }, lines: [{ code: "freight", label: "Freight", costPreTax: cost, sellPreTax: sub, markupEligible: true }], ...(o.allin ? { allin: o.allin } : {}) } });
  await db.insert(schema.orders).values({ id: `o_ra${n}`, orgId: ORG, orderNumber: `RA${n}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 50_000, status: "booked", consignee: { name: "B" } });
  await db.insert(schema.shipments).values({ id, orgId: ORG, orderId: `o_ra${n}`, providerAccountId: "pa_vel", provider: "velocity", carrierCode: "a", carrierName: "Amazon Shipping", serviceName: "S", awb: `37621059945${n}`,
    bookingStatus: "confirmed", status: o.status ?? "rto_delivered", quoteId: `q_ra${n}`, sellPaise: total, costPaise: cost, chargeableWeightGrams: 500 });
  return { id, awb: `37621059945${n}` };
}
const vel = (awb: string, rto: Array<[string, number]>) => ({ awb, debitPreTaxPaise: 0, creditPreTaxPaise: 0, events: [], rto: rto.map(([event, prePaise]) => ({ event, prePaise, at: null })) });
const bal = async () => (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise;
const rec = async (id: string) => (await db.select().from(schema.rtoCharges).where(eq(schema.rtoCharges.shipmentId, id)))[0];

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "AK", businessName: "AK" });
  await db.insert(schema.wallets).values({ id: "w_ra", orgId: ORG, postedPaise: 100_000 });
  await db.insert(schema.providerAccounts).values({ id: "pa_vel", label: "Velocity", adapter: "velocity", category: "shipping" } as never);
});
beforeEach(() => { charges = []; });

describe("automatic RTO charge", () => {
  it("AWB 376210599451: courier took ₹34.22 → customer pays ₹53.74 once, the order turns from a loss into a profit", async () => {
    const s = await ship();
    const b0 = await bal();
    await auto.runRtoAuto();
    expect(await bal()).toBe(b0); // no courier charge = no debit
    charges = [vel(s.awb, [["shipment_rto_debit", 2_900]])];
    expect(await auto.runRtoAuto()).toMatchObject({ debited: 1, debitedPaise: 5_374, errors: [] });
    await auto.runRtoAuto(); await auto.runRtoAuto();
    expect(await bal()).toBe(b0 - 5_374);
    const row = (await rtoLedger({ q: s.awb })).rows[0];
    expect(row).toMatchObject({ courierRtoPaise: 3_422, takenPaise: 5_374, view: "charged", mismatch: false, totalChargedPaise: 10_748, totalCostPaise: 7_670 });
    expect(row.moves).toHaveLength(1);
    expect(row.profitPaise).toBe(2_608);
    expect((await rec(s.id)).gstPaise).toBe(820);
  });
  it("a dearer return: real cost + the order's margin, never a loss", async () => {
    const s = await ship();
    charges = [vel(s.awb, [["shipment_rto_debit", 5_000]])];
    await auto.runRtoAuto();
    expect((await rec(s.id)).chargedPaise).toBe(7_464); // 50.00 × 1.265 = 63.25 + GST
  });
  it("the courier gives the RTO back → the customer gets it back; an empty read changes nothing", async () => {
    const s = await ship(); const b0 = await bal();
    charges = [vel(s.awb, [["shipment_rto_debit", 2_900]])]; await auto.runRtoAuto();
    charges = []; await auto.runRtoAuto();
    expect(await bal()).toBe(b0 - 5_374);
    charges = [vel(s.awb, [["shipment_rto_debit", 2_900], ["shipment_rto_credit", -2_900]])]; await auto.runRtoAuto(); await auto.runRtoAuto();
    expect(await bal()).toBe(b0);
    expect((await rtoLedger({ q: s.awb })).rows[0].moves).toHaveLength(2);
  });
  it("much more than the forward cost waits for a person, with one bell", async () => {
    const s = await ship(); const b0 = await bal();
    charges = [vel(s.awb, [["shipment_rto_debit", 9_000]])];
    await auto.runRtoAuto(); await auto.runRtoAuto();
    expect(await bal()).toBe(b0);
    expect((await rec(s.id)).holdReason).toMatch(/106\.20/);
    expect(await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, "rto_charge_high"))).toHaveLength(1);
    await confirmRtoCharge("staff1", { shipmentId: s.id, finalPaise: 12_000, source: "staff_adjustment", reason: "checked" });
    await auto.runRtoAuto();
    expect((await rec(s.id))).toMatchObject({ chargedPaise: 12_000, holdReason: null }); // a person's charge stays
  });
  it("RTO included in the plan: cost recorded, wallet untouched; Flat plan with an RTO price: exactly that price", async () => {
    const inc = await ship({ allin: { rtoIncluded: true, rtoCostPrePaise: 3_000 } }), fix = await ship({ allin: { rtoIncluded: false, rtoSellPaise: 4_000, planName: "Flat" } });
    const b0 = await bal();
    charges = [vel(inc.awb, [["shipment_rto_debit", 2_900]]), vel(fix.awb, [["shipment_rto_debit", 3_900]])];
    await auto.runRtoAuto(); await auto.runRtoAuto();
    expect(await bal()).toBe(b0 - 4_000);
    expect((await rec(inc.id))).toMatchObject({ chargedPaise: 0, courierPrePaise: 2_900 });
    expect((await rec(fix.id)).chargedPaise).toBe(4_000);
  });
  it("reads only RTO lines of the Shipmozo passbook", () => {
    const row = (id: number, narration: string, type: string, amount: string) => ({ id, awb_number: "SPBC1", narration, type, amount, created_at: "22 Dec 2026, 01:53 PM" });
    const m = auto.shipmozoRtoLines([row(1, "Order Shipping amount Deducted", "DEBIT", "110.92"), row(2, "Order RTO amount Deducted", "DEBIT", "82.6"), row(3, "Order Rto Amount Refund", "CREDIT", "11.8"),
      row(4, "COD was processed but order got RTO", "DEBIT", "499"), row(5, "Order Cancel amount Received", "CREDIT", "50"), row(6, "Order RTO amount Deducted", "", "10")]);
    expect(m.get("SPBC1")?.map((l) => [l.id, l.prePaise, l.gstPaise])).toEqual([["smz:2", 7_000, 1_260], ["smz:3", -1_000, -180]]);
    expect(m.get("SPBC1")?.[0].at).toBe("2026-12-22T08:23:00.000Z");
  });
});
