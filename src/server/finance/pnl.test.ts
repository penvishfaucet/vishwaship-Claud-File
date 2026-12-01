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
const { pnlByOrg, pnlShipments } = await import("./pnl");

let k = 0;
const led = (wallet: string, kind: string, amount: number, ref: { refType?: string; refId?: string } = {}) =>
  db.insert(schema.ledgerEntries).values({ id: `le${++k}`, walletId: wallet, kind, amountPaise: amount, idempotencyKey: `k${k}`, balanceAfterPaise: 0, reservedAfterPaise: 0, ...ref });
async function ship(org: string, i: number, sell: number, cost: number, extra: Partial<typeof schema.shipments.$inferInsert> = {}) {
  await db.insert(schema.orders).values({ id: `o_${org}_${i}`, orgId: org, orderNumber: `N${org}${i}`, mode: "B2C", paymentType: "cod", declaredValuePaise: 1000, consignee: { name: "x" }, status: "booked" });
  await db.insert(schema.shipments).values({ id: `s_${org}_${i}`, orgId: org, orderId: `o_${org}_${i}`, providerAccountId: "pa", provider: "demo", carrierCode: "demo", carrierName: "Demo", serviceName: "S",
    awb: `A${org}${i}`, bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: sell, costPaise: cost, chargeableWeightGrams: 500, ...extra });
}
let w = 0;
const wa = (a: { org?: string; order?: string | null; shipment?: string | null; status?: string; credits?: number; demo?: boolean }) =>
  db.insert(schema.whatsappMessages).values({ id: `wa${++w}`, orgId: a.org ?? "good", orderId: a.order ?? null, shipmentId: a.shipment ?? null, event: "cod_confirmation", recipientMasked: "98xxxx", dedupeKey: `d${w}`, status: a.status ?? "sent", creditsCharged: a.credits ?? 1, isDemo: a.demo ?? false });
let c = 0;
const ce = (kind: string, credits: number, refId: string) => db.insert(schema.creditEntries).values({ id: `ce${++c}`, orgId: "good", kind, credits, idempotencyKey: `ce${c}`, refType: "ndr_ai_call", refId });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values([{ id: "good", name: "Good Co", businessName: "Good Co" }, { id: "bad", name: "Bad Co", businessName: "Bad Co" }, { id: "ex", name: "Example", businessName: "Example" }]);
  await db.insert(schema.wallets).values([{ id: "wg", orgId: "good", postedPaise: 40_000 }, { id: "wb", orgId: "bad", postedPaise: 0 }, { id: "we", orgId: "ex", postedPaise: 16_599 }]);
  await db.insert(schema.providerAccounts).values({ id: "pa", adapter: "demo", category: "shipping", label: "Demo", status: "enabled" });
  await db.insert(schema.pricingSettings).values({ key: "pnl_provider_costs", value: { whatsappMsgPaise: 80, aiCallMinutePaise: 400 } });

  // Good Co — ship 1: ₹118 incl. GST (₹100 net), quoted ₹70; weight discrepancy charged ₹23.60 (courier billed ₹15 extra);
  // 3 WhatsApp messages (2 COD confirmations before booking + 1 update) at ₹0.25 incl. GST; AI calls using 20 credits (₹5)
  await ship("good", 1, 11_800, 7_000);
  await db.insert(schema.weightDisputes).values({ id: "wd1", orgId: "good", shipmentId: "s_good_1", declaredGrams: 500, carrierGrams: 900, revisedChargeableGrams: 1000, chargePaise: 2_360, deadlineAt: new Date(), status: "charged", courierExtraPaise: 1_500 });
  await wa({ order: "o_good_1" }); await wa({ order: "o_good_1", status: "read" }); await wa({ order: "o_good_1", shipment: "s_good_1", status: "delivered" });
  await wa({ order: "o_good_1", demo: true }); await wa({ order: "o_good_1", credits: 0 }); await wa({ order: "o_good_1", status: "failed" }); // not counted
  await db.insert(schema.ndrCases).values({ id: "n1", orgId: "good", shipmentId: "s_good_1", kind: "ndr", requestPayload: { aiCall: { state: "completed", credits: 20, durationSec: 90, attempts: 2 } } });
  await ce("settle", -20, "n1:1"); await ce("settle", -20, "n1:2"); await ce("release", 20, "n1:2"); // second call not connected → given back
  // ship 2: on the courier's bill — forward ₹78 + RTO ₹20, less a ₹3 courier credit note; RTO ₹23.60 charged to the wallet
  await ship("good", 2, 11_800, 7_000, { carrierChargePaise: 8_000 });
  const bill = (id: string, kind: string) => ({ id, kind, supplierName: "Demo Courier", number: id, docDate: new Date(), taxablePaise: 0, totalPaise: 0, taxPeriod: "2026-11" });
  await db.insert(schema.courierBills).values([bill("cb1", "invoice"), bill("cn1", "credit_note")]);
  await db.insert(schema.courierBillLines).values([
    { id: "bl1", billId: "cb1", awb: "Agood2", shipmentId: "s_good_2", orgId: "good", chargeType: "forward", taxablePaise: 7_800, totalPaise: 9_204 },
    { id: "bl2", billId: "cb1", awb: "Agood2", shipmentId: "s_good_2", orgId: "good", chargeType: "rto", taxablePaise: 2_000, totalPaise: 2_360 },
    { id: "bl3", billId: "cn1", awb: "Agood2", shipmentId: "s_good_2", orgId: "good", chargeType: "forward", taxablePaise: 300, totalPaise: 354 },
  ]);
  await db.insert(schema.rtoCharges).values({ id: "rt1", orgId: "good", shipmentId: "s_good_2", chargedPaise: 2_360 });
  await ship("good", 3, 11_800, 7_000, { status: "cancelled" }); // refunded — left out
  // outside shipments: wallet money (not profit), Online Store plan ₹118 incl. GST, ₹2.50 manual discount, ₹10 credit note
  await led("wg", "recharge_credit", 100_000);
  await db.insert(schema.recharges).values({ id: "rc1", orgId: "good", amountPaise: 50_000, method: "manual", status: "credited", discountBps: 50, discountPaise: 250, payablePaise: 49_750 });
  await led("wg", "recharge_credit", 50_000, { refType: "recharge", refId: "rc1" });
  await led("wg", "adjustment_credit", 70_000, { refType: "staff", refId: "staff1" });
  await led("wg", "adjustment_credit", 1_000, { refType: "billing_document", refId: "CN1" });
  await led("wg", "store_plan", -11_800, { refType: "store_subscription", refId: "sub1" });

  // Bad Co: sold at ₹59 incl. GST (₹50 net) but the courier cost ₹80
  await ship("bad", 1, 5_900, 8_000);
  // The dashboard example: ₹700 paid manually, ₹534.01 used on shipping costing ₹431 → profit is only the shipment margin
  await led("we", "adjustment_credit", 70_000, { refType: "staff", refId: "staff1" });
  await ship("ex", 1, 53_401, 43_100);
});

describe("profit & loss (per shipment)", () => {
  it("shipment 1: freight, weight discrepancy, messages and AI calls charged vs their costs; GST apart", async () => {
    const s = (await pnlShipments(null, "good")).rows.find((x) => x.id === "s_good_1")!;
    expect([s.chFreight, s.chWeight, s.chMessages, s.chAiCalls]).toEqual([10_000, 2_000, 64, 424]);
    expect(s.messages).toBe(3);
    expect(s.aiCredits).toBe(20);
    expect([s.coCourier, s.coWeight, s.coMessages, s.coAiCalls]).toEqual([7_000, 1_500, 240, 600]);
    expect(s.charged).toBe(12_488);
    expect(s.cost).toBe(9_340);
    expect(s.profit).toBe(3_148);
    expect(s.gst).toBe(1_800 + 360 + 11 + 76);
  });
  it("shipment 2: the courier bill gives the actual cost (forward less credit note, RTO separate)", async () => {
    const s = (await pnlShipments(null, "good")).rows.find((x) => x.id === "s_good_2")!;
    expect(s.billed).toBe(true);
    expect([s.chFreight, s.chRto]).toEqual([10_000, 2_000]);
    expect([s.coCourier, s.coRto, s.coWeight]).toEqual([7_500, 2_000, 0]);
    expect(s.profit).toBe(12_000 - 9_500);
  });
  it("customer totals add the shipments; wallet money is never profit", async () => {
    const g = (await pnlByOrg(null, "good")).rows[0];
    expect(g.shipments).toBe(2); // cancelled one left out
    expect(g.charged).toBe(24_488);
    expect(g.cost).toBe(18_840);
    expect(g.profit).toBe(5_648);
    expect([g.storeIncome, g.manualDiscounts, g.creditNotes]).toEqual([10_000, 250, 1_000]);
    expect(g.netProfit).toBe(5_648 + 10_000 - 250 - 1_000);
    expect(g.gstTotal).toBe(2_247 + 2_160 + 1_800);
    expect(g.walletBalance).toBe(40_000);
  });
  it("the ₹700 example: profit is the shipment margin, not the wallet money", async () => {
    const e = (await pnlByOrg(null, "ex")).rows[0];
    expect(e.charged).toBe(45_255);
    expect(e.cost).toBe(43_100);
    expect(e.netProfit).toBe(2_155); // ₹21.55
    expect(e.gstTotal).toBe(8_146); // ₹81.46, shown separately
  });
  it("overall: losses show, totals add up, most profitable first", async () => {
    const { rows, total } = await pnlByOrg(null);
    const b = rows.find((r) => r.orgId === "bad")!;
    expect(b.netProfit).toBe(-3_000);
    expect(b.lossShipments).toBe(1);
    expect(total.netProfit).toBe(rows.reduce((t, r) => t + r.netProfit, 0));
    expect(rows[0].orgId).toBe("good");
  });
  it("own accounts are left out of the overall P&L but still have their own P&L", async () => {
    await db.insert(schema.pricingSettings).values({ key: "own_accounts", value: ["bad"] });
    const { rows, own, total } = await pnlByOrg(null);
    expect(rows.map((r) => r.orgId).sort()).toEqual(["ex", "good"]);
    expect(own.map((r) => r.orgId)).toEqual(["bad"]);
    expect(total.netProfit).toBe(rows.reduce((t, r) => t + r.netProfit, 0));
    expect((await pnlByOrg(null, "bad")).total.netProfit).toBe(-3_000);
    await db.delete(schema.pricingSettings).where(eq(schema.pricingSettings.key, "own_accounts"));
  });
});
