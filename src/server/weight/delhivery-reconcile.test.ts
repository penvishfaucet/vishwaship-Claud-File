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
vi.mock("@/server/providers/registry", () => ({ providerContext: async () => ({}) }));
// what Delhivery's freight breakup returns per LR (pre-tax freight, charged weight); changed per test
let actual: Array<{ lrn: string; totalPaise: number; preTaxPaise: number; gstPaise: number; chargedGrams: number }> = [];
vi.mock("@/server/providers/delhivery-b2b", () => ({ freightBreakup: async () => ({ ok: true, value: actual }) }));
const { reconcileDelhiveryB2b } = await import("./delhivery-reconcile");

const ORG = "org_dr";
const priced = { lines: [{ code: "freight", costPreTax: 256_363, markupEligible: true }], markup: { bps: 1500 }, gstBps: 1800 };
const wallet = async () => (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise;

async function ship(id: string, lrn: string, kg: number, fod = false) {
  await db.insert(schema.quotes).values({ id: `q_${id}`, orgId: ORG, provider: "delhivery_b2b", carrierCode: "delhivery", serviceName: "B2B Surface", mode: "B2B", request: {}, priced, totalPaise: 342_402, expiresAt: new Date() });
  await db.insert(schema.orders).values({ id: `o_${id}`, orgId: ORG, orderNumber: `N${id}`, mode: "B2B", paymentType: fod ? "fod" : "prepaid", declaredValuePaise: 1000, consignee: { name: "x" }, status: "booked" });
  await db.insert(schema.shipments).values({ id, orgId: ORG, orderId: `o_${id}`, providerAccountId: "pa_dlv", provider: "delhivery_b2b", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "B2B Surface (LTL)",
    awb: lrn, lrNumber: lrn, bookingStatus: "confirmed", status: "delivered", quoteId: `q_${id}`, sellPaise: 342_402, costPaise: 256_363, chargeableWeightGrams: kg * 1000, freightPayer: fod ? "receiver" : "sender", receiverFreightPaise: fod ? 302_508 : 0 }); // FoD: receiver pays the courier freight + GST (256,363 × 1.18)
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "Ganga", businessName: "GANGA SUPER COLLECTION" });
  await db.insert(schema.wallets).values({ id: "w_dr", orgId: ORG, postedPaise: 0 });
  await db.insert(schema.providerAccounts).values({ id: "pa_dlv", adapter: "delhivery_b2b", category: "shipping", label: "Delhivery B2B", status: "enabled" });
  await ship("s1", "323298570", 259);       // prepaid, re-weighed with no mail
  await ship("s2", "323348651", 40);        // Delhivery charged less
  await ship("s3", "323687389", 126, true); // FoD
});

describe("Delhivery B2B revised freight", () => {
  it("a re-weigh that raised the freight becomes a discrepancy, debited at once (prepaid); FoD only informed; lower ignored", async () => {
    actual = [
      { lrn: "323298570", totalPaise: 460_000, preTaxPaise: 389_830, gstPaise: 70_170, chargedGrams: 390_040 },
      { lrn: "323348651", totalPaise: 78_451, preTaxPaise: 50_000, gstPaise: 0, chargedGrams: 42_720 },
      { lrn: "323687389", totalPaise: 400_000, preTaxPaise: 338_983, gstPaise: 0, chargedGrams: 224_000 },
    ];
    const r = await reconcileDelhiveryB2b();
    expect(r).toMatchObject({ checked: 3, raised: 2, toppedUp: 0, lower: 1 });
    const [d1] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "s1"));
    expect(d1).toMatchObject({ status: "charged", carrierGrams: 390_040, courierExtraPaise: 389_830 - 256_363 });
    expect(await wallet()).toBe(-d1.chargePaise); // prepaid: debited (wallet may go negative)
    const [d3] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "s3"));
    expect(d3.chargePaise).toBe(0); // FoD: receiver pays
    const [s3] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, "s3"));
    expect(s3.receiverFreightPaise).toBe(400_000); // exactly Delhivery's total
    expect((await reconcileDelhiveryB2b()).raised).toBe(0); // once
  });

  it("Delhivery revises the same LR again (454.72 kg, ₹4,349.78): only the difference is debited, once", async () => {
    const before = await wallet();
    const [d] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "s1"));
    actual = [{ lrn: "323298570", totalPaise: 513_274, preTaxPaise: 434_978, gstPaise: 78_296, chargedGrams: 454_720 }];
    expect((await reconcileDelhiveryB2b()).toppedUp).toBe(1);
    const [d2] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "s1"));
    expect(d2).toMatchObject({ carrierGrams: 454_720, courierExtraPaise: 434_978 - 256_363 });
    expect(await wallet()).toBe(before - (d2.chargePaise - d.chargePaise));
    expect((await reconcileDelhiveryB2b()).toppedUp).toBe(0); // same revision: never twice
    // Delhivery accepts the dispute: its freight is back at the booked cost → the client gets everything back, once
    actual = [{ lrn: "323298570", totalPaise: 302_508, preTaxPaise: 256_363, gstPaise: 46_145, chargedGrams: 259_000 }];
    expect((await reconcileDelhiveryB2b()).refunded).toBe(1);
    expect(await wallet()).toBe(0);
    expect((await reconcileDelhiveryB2b()).refunded).toBe(0);
  });

  it("FoD: Delhivery's later, higher freight (LR 323687389, 224 kg, ₹6,761.38) becomes the receiver's freight — no wallet charge, once", async () => {
    const before = await wallet();
    actual = [{ lrn: "323687389", totalPaise: 676_138, preTaxPaise: 573_000, gstPaise: 103_138, chargedGrams: 224_000 }];
    const r = await reconcileDelhiveryB2b();
    expect(r).toMatchObject({ raised: 0, toppedUp: 0, fodSynced: 1 });
    const [s3] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, "s3"));
    expect(s3.receiverFreightPaise).toBe(676_138);
    const [d3] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "s3"));
    expect(d3.chargePaise).toBe(0);
    expect(d3.calc).toMatchObject({ fod: true, receiverBeforePaise: 302_508, receiverAfterPaise: 676_138, receiverExtraPaise: 676_138 - 302_508 });
    expect(await wallet()).toBe(before); // FoD is never a wallet charge
    expect((await reconcileDelhiveryB2b()).fodSynced).toBe(0); // already identical: nothing more
    // order page: the total is what the receiver pays Delhivery + what the wallet paid, and it names both
    const { orderSummary } = await import("@/server/orders/summary");
    const sum = (await orderSummary("o_s3", { customerSafe: true }))!;
    expect(sum.transactions.total).toBe(342_402 + 676_138);
    expect(sum.transactions.partnerCode).toMatch(/^[A-Z0-9]+B2B$/); // the code, never the partner's name
    expect(sum.transactions.lines.find((l) => /FoD, receiver pays/.test(l.label))).toMatchObject({ amount: 676_138 - 302_508 });
    expect(sum.transactions.split.map((l) => l.amount)).toEqual([676_138, 342_402]);
  });

  it("FoD: a freight that differs without a weight discrepancy (here Delhivery charged less) is matched too", async () => {
    await ship("s4", "323700001", 50, true);
    actual = [{ lrn: "323700001", totalPaise: 283_200, preTaxPaise: 240_000, gstPaise: 43_200, chargedGrams: 50_000 }];
    const r = await reconcileDelhiveryB2b();
    expect(r).toMatchObject({ raised: 0, fodSynced: 1, lower: 1 });
    const [s4] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, "s4"));
    expect(s4.receiverFreightPaise).toBe(283_200);
    expect(await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "s4"))).toHaveLength(0);
  });
});
