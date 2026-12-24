import { beforeAll, describe, expect, it, vi } from "vitest";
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
vi.mock("@/server/providers/velocity", () => ({ velocityShippingCharges: async () => ({ ok: true, value: charges }), velocityAppliedGrams: async (_c: unknown, awb: string) => applied[awb] ?? null }));
const applied: Record<string, number> = {};
let book: Array<Record<string, unknown>> = [];
vi.mock("@/server/weight/shipmozo-panel", () => ({ panelSession: async () => ({ token: "t" }), PANEL_BASE: "", rowsOf: () => [] }));
vi.mock("@/server/shipments/partner-cancel", () => ({ passbookRows: async () => book }));

const { runRtoAuto } = await import("./auto");
const x = await import("./extra");
const { pnlShipments } = await import("@/server/finance/pnl");
const { collectInvoiceLines } = await import("@/server/gst/invoicing");

const ORG = "org_xc";
let n = 0;
async function ship(o: { provider?: string; status?: string; fod?: boolean } = {}) {
  const id = `s_xc${++n}`, awb = `AWBXC${1000 + n}`, provider = o.provider ?? "velocity";
  await db.insert(schema.quotes).values({ id: `q_xc${n}`, orgId: ORG, provider, carrierCode: "a", serviceName: "S", mode: "B2C", request: {}, totalPaise: 5_900, expiresAt: new Date("2027-06-01"),
    priced: { gstBps: 1800, gst: 900, markup: { bps: 2_500 }, lines: [{ code: "freight", label: "Freight", costPreTax: 4_000, sellPreTax: 5_000, markupEligible: true }] } });
  await db.insert(schema.orders).values({ id: `o_xc${n}`, orgId: ORG, orderNumber: `XC${n}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 50_000, status: "booked", consignee: { name: "B" } });
  await db.insert(schema.shipments).values({ id, orgId: ORG, orderId: `o_xc${n}`, providerAccountId: `pa_${provider}`, provider, carrierCode: "a", carrierName: "Amazon", serviceName: "S", awb, bookingStatus: "confirmed", status: o.status ?? "in_transit", quoteId: `q_xc${n}`,
    sellPaise: 5_900, costPaise: 4_000, chargeableWeightGrams: 500, ...(o.fod ? { freightPayer: "receiver" } : {}) } as never);
  return { id, awb };
}
const vel = (awb: string, ev: Array<[string, number]>) => ({ awb, debitPreTaxPaise: 0, creditPreTaxPaise: 0, events: [], rto: [], extra: ev.map(([event, prePaise]) => ({ event, prePaise, at: null })) });
const smz = (id: number, awb: string, narration: string, type: string, amount: string) => ({ id, awb_number: awb, narration, type, amount, created_at: "22 Dec 2026, 01:53 PM" });
const bal = async () => (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise;
const rows = async (id: string) => db.select().from(schema.courierExtraCharges).where(eq(schema.courierExtraCharges.shipmentId, id));
const run = async () => { const r = await runRtoAuto({ shipmozo: true }); expect(r.errors).toEqual([]); return r; };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "XC", businessName: "XC" });
  await db.insert(schema.wallets).values({ id: "w_xc", orgId: ORG, postedPaise: 100_000 });
  for (const a of ["velocity", "shipmozo"]) await db.insert(schema.providerAccounts).values({ id: `pa_${a}`, label: a, adapter: a, category: "shipping" } as never);
});

describe("other courier charges", () => {
  it("cost + the order's margin + GST, once; freight and COD fee are left alone; P&L and GST invoice carry it", async () => {
    const s = await ship(), b0 = await bal();
    charges = [vel(s.awb, [["shipment_debit", 4_000], ["shipment_cod_debit", 1_500], ["address_change_charge", 1_000], ["rto_risk_service_charge", 200]])];
    expect(await run()).toMatchObject({ debited: 2, debitedPaise: 1_475 + 295 });
    await run(); await run();
    expect(await bal()).toBe(b0 - 1_770);
    const p = (await pnlShipments(null, undefined, undefined, undefined, [s.id])).rows[0];
    expect([p.chOther, p.coOther]).toEqual([1_770, 1_416]);
    expect(p.profit).toBe(1_000 + 300); // 50 − 40 freight + 15 − 12 other, before GST
    const { lines } = await collectInvoiceLines(ORG, new Date(Date.now() - 86400_000), new Date(Date.now() + 86400_000), 1800);
    expect(lines.filter((l) => l.key?.startsWith("extra:")).reduce((t, l) => t + l.taxablePaise + l.gstPaise, 0)).toBe(1_770);
    charges = [];
  });
  it("Shipmozo: an unknown debit is charged, known wordings are not", async () => {
    const s = await ship({ provider: "shipmozo" }), b0 = await bal();
    book = [smz(1, s.awb, "Order Shipping amount Deducted", "DEBIT", "47.2"), smz(2, s.awb, "Courier Weight shipping amount Deducted", "DEBIT", "90"), smz(3, s.awb, "COD was processed but order got RTO", "DEBIT", "499"),
      smz(4, s.awb, "Order Cancel amount Received", "CREDIT", "50"), smz(5, s.awb, "Address correction amount Deducted", "DEBIT", "23.6"), smz(6, "NOTOURS123", "Address correction amount Deducted", "DEBIT", "23.6")];
    await run(); await run();
    expect(await bal()).toBe(b0 - 2_950); // 20.00 × 1.25 + GST
    book = [];
  });
  it("FoD, a very high amount, a weight line and an RTO line without a return wait; staff can charge, close and give back", async () => {
    const fod = await ship({ fod: true }), big = await ship(), wt = await ship(), rto = await ship({ provider: "shipmozo" }), b0 = await bal();
    charges = [vel(fod.awb, [["address_change_charge", 1_000]]), vel(big.awb, [["penalty_charge", 9_000]]), vel(wt.awb, [["weight_discrepancy_debit", 1_000]])];
    book = [smz(20, rto.awb, "Order RTO amount Deducted", "DEBIT", "59")];
    expect((await run()).held).toBe(4);
    await run();
    expect(await bal()).toBe(b0);
    expect(await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, "courier_extra_charge"))).toHaveLength(4);
    const [b] = await rows(big.id);
    expect((await x.decideExtra(b.id, "charge", "staff1")).ok).toBe(true);
    expect((await x.decideExtra(b.id, "charge", "staff1")).ok).toBe(false);
    expect(await bal()).toBe(b0 - 13_275);
    expect((await x.decideExtra(b.id, "refund", "staff1")).ok).toBe(true);
    expect((await x.decideExtra(b.id, "refund", "staff1")).ok).toBe(false);
    expect(await bal()).toBe(b0);
    expect((await x.decideExtra((await rows(fod.id))[0].id, "dismiss", "staff1")).ok).toBe(true);
    // the RTO line cannot be charged here; once the parcel is a return it is charged as RTO, once
    expect((await x.decideExtra((await rows(rto.id))[0].id, "charge", "staff1")).ok).toBe(false);
    await db.update(schema.shipments).set({ status: "rto_in_transit" }).where(eq(schema.shipments.id, rto.id));
    await run(); await run();
    expect((await rows(rto.id))[0].state).toBe("dismissed");
    expect(await bal()).toBe(b0 - 7_375); // 50.00 × 1.25 + GST
  });
  it("a weight charge with a higher courier weight becomes a weight discrepancy, debited at once, never twice; what Velocity gives back is refunded", async () => {
    const s = await ship(), b0 = await bal(); book = [];
    applied[s.awb] = 1_000;
    charges = [vel(s.awb, [["weight_discrepancy_debit", 1_000]])];
    await run(); await run();
    const all = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, s.id));
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ status: "charged", carrierGrams: 1_000, courierExtraPaise: 1_000, chargePaise: 1_475 }); // 10.00 × 1.25 + GST
    expect(await rows(s.id)).toHaveLength(0);
    expect(await bal()).toBe(b0 - 1_475);
    // charged again for the same parcel: the discrepancy grows, nothing is dropped
    charges = [vel(s.awb, [["weight_discrepancy_debit", 1_000], ["weight_discrepancy_debit", 500]])];
    await run();
    expect((await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, s.id)))[0].courierExtraPaise).toBe(1_500);
    // everything given back: refunded once
    charges = [vel(s.awb, [["weight_discrepancy_debit", 1_000], ["weight_discrepancy_debit", 500], ["weight_discrepancy_credit", -1_500]])];
    await run(); await run();
    expect((await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, s.id)))[0].status).toBe("waived");
    expect(await rows(s.id)).toHaveLength(0);
    expect(await bal()).toBe(b0);
  });
  it("Shipmozo gives a weight charge back: refunded; a re-weigh that swaps the amounts is not a refund", async () => {
    const s = await ship({ provider: "shipmozo" }), b0 = await bal(); charges = [];
    const { raiseWeightDiscrepancy } = await import("@/server/weight/service");
    await raiseWeightDiscrepancy({ shipmentId: s.id, carrierGrams: 1_000, courierExtraPaise: 4_000, source: "csv" });
    expect(await bal()).toBe(b0 - 5_900);
    const first = [smz(31, s.awb, "Order Shipping amount Deducted", "DEBIT", "47.2"), smz(32, s.awb, "Courier Weight shipping amount Deducted", "DEBIT", "94.4"), smz(33, s.awb, "Order Shipping amount Received", "CREDIT", "47.2")];
    book = first; await run();
    expect(await bal()).toBe(b0 - 5_900);
    book = [...first, smz(34, s.awb, "Courier Weight shipping amount Received", "CREDIT", "47.2")]; await run(); await run();
    expect(await bal()).toBe(b0);
    expect(x.shipmozoWeightKept(book.slice(1)).size).toBe(0); // the first debit is not in the rows: no proof
    expect(x.shipmozoWeightKept([...book, smz(35, s.awb, "Order Cancel amount Received", "CREDIT", "47.2")]).size).toBe(0);
    book = [];
  });
  it("a courier credit only rings the bell", async () => {
    const s = await ship(), b0 = await bal(); book = [];
    charges = [vel(s.awb, [["platform_fee", -500]])];
    await run();
    expect(await bal()).toBe(b0);
    expect((await rows(s.id))[0]).toMatchObject({ kind: "credit", state: "held", chargePaise: 0 });
  });
});
