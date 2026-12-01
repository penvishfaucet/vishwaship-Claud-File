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
const { pnlByOrg } = await import("./pnl");

let k = 0;
const led = (wallet: string, kind: string, amount: number, ref: { refType?: string; refId?: string } = {}) =>
  db.insert(schema.ledgerEntries).values({ id: `le${++k}`, walletId: wallet, kind, amountPaise: amount, idempotencyKey: `k${k}`, balanceAfterPaise: 0, reservedAfterPaise: 0, ...ref });
async function ship(org: string, i: number, sell: number, cost: number, extra: Partial<typeof schema.shipments.$inferInsert> = {}) {
  await db.insert(schema.orders).values({ id: `o_${org}_${i}`, orgId: org, orderNumber: `N${org}${i}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1000, consignee: { name: "x" }, status: "booked" });
  await db.insert(schema.shipments).values({ id: `s_${org}_${i}`, orgId: org, orderId: `o_${org}_${i}`, providerAccountId: "pa", provider: "demo", carrierCode: "demo", carrierName: "Demo", serviceName: "S",
    awb: `A${org}${i}`, bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: sell, costPaise: cost, chargeableWeightGrams: 500, ...extra });
}
let w = 0;
const wa = (org: string, status: string, credits: number, isDemo = false) =>
  db.insert(schema.whatsappMessages).values({ id: `wa${++w}`, orgId: org, event: "out_for_delivery", recipientMasked: "98xxxx", dedupeKey: `d${w}`, status, creditsCharged: credits, isDemo });
const call = (id: string, aiCall: Record<string, unknown>) =>
  db.insert(schema.ndrCases).values({ id, orgId: "good", shipmentId: "s_good_1", kind: "ndr", requestPayload: { aiCall } });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values([{ id: "good", name: "Good Co", businessName: "Good Co" }, { id: "bad", name: "Bad Co", businessName: "Bad Co" }, { id: "ex", name: "Example", businessName: "Example" }]);
  await db.insert(schema.wallets).values([{ id: "wg", orgId: "good", postedPaise: 40_000 }, { id: "wb", orgId: "bad", postedPaise: 0 }, { id: "we", orgId: "ex", postedPaise: 16_599 }]);
  await db.insert(schema.providerAccounts).values({ id: "pa", adapter: "demo", category: "shipping", label: "Demo", status: "enabled" });
  await db.insert(schema.pricingSettings).values({ key: "pnl_provider_costs", value: { whatsappMsgPaise: 80, aiCallMinutePaise: 400 } });

  // Good Co: two shipments sold at ₹118 incl. GST (₹100 net) costing ₹70 quoted; one cancelled (ignored)
  await ship("good", 1, 11_800, 7_000);
  await ship("good", 2, 11_800, 7_000, { carrierChargePaise: 8_000 }); // courier's final bill ₹10 more than quoted
  await ship("good", 3, 11_800, 7_000, { status: "cancelled" });
  // ship 1: the courier billed ₹15 extra for a weight discrepancy → actual ₹85
  await db.insert(schema.weightDisputes).values({ id: "wd1", orgId: "good", shipmentId: "s_good_1", declaredGrams: 500, carrierGrams: 900, revisedChargeableGrams: 1000, chargePaise: 2_360, deadlineAt: new Date(), status: "charged", courierExtraPaise: 1_500 });
  // ship 2: on the courier's bill — forward ₹78 + RTO ₹20, less a ₹3 courier credit note → actual ₹95 (bill wins over the ₹80 confirmed charge)
  const bill = (id: string, kind: string) => ({ id, kind, supplierName: "Demo Courier", number: id, docDate: new Date(), taxablePaise: 0, totalPaise: 0, taxPeriod: "2026-11" });
  await db.insert(schema.courierBills).values([bill("cb1", "invoice"), bill("cn1", "credit_note")]);
  await db.insert(schema.courierBillLines).values([
    { id: "bl1", billId: "cb1", awb: "Agood2", shipmentId: "s_good_2", orgId: "good", chargeType: "forward", taxablePaise: 7_800, totalPaise: 9_204 },
    { id: "bl2", billId: "cb1", awb: "Agood2", shipmentId: "s_good_2", orgId: "good", chargeType: "rto", taxablePaise: 2_000, totalPaise: 2_360 },
    { id: "bl3", billId: "cn1", awb: "Agood2", shipmentId: "s_good_2", orgId: "good", chargeType: "forward", taxablePaise: 300, totalPaise: 354 },
  ]);
  await led("wg", "recharge_credit", 100_000); // online recharge ₹1,000
  await db.insert(schema.recharges).values({ id: "rc1", orgId: "good", amountPaise: 50_000, method: "manual", status: "credited", discountBps: 50, discountPaise: 250, payablePaise: 49_750 });
  await led("wg", "recharge_credit", 50_000, { refType: "recharge", refId: "rc1" }); // manual UPI ₹500 with ₹2.50 discount
  await led("wg", "adjustment_credit", 70_000, { refType: "staff", refId: "staff1" }); // manual payment added by staff ₹700
  await led("wg", "adjustment_debit", -5_000, { refType: "staff", refId: "staff1" }); // staff took back ₹50
  await led("wg", "adjustment_credit", 1_000, { refType: "billing_document", refId: "CN1" }); // credit note ₹10 (given away)
  await led("wg", "reserve_settle", -23_600);
  await led("wg", "weight_charge", -2_360);
  await db.insert(schema.creditEntries).values({ id: "ce1", orgId: "good", kind: "purchase", credits: 400, idempotencyKey: "c1", pricePaise: 8_475, gstPaise: 1_525 });
  // WhatsApp: two sent through Vishwaship (counted), demo / client's own account / failed (not counted)
  await wa("good", "sent", 1); await wa("good", "delivered", 1); await wa("good", "sent", 1, true); await wa("good", "sent", 0); await wa("good", "failed", 1);
  // AI calls: 90 s connected through Vishwaship (counted); client's own Bolna and unanswered (not counted)
  await call("n1", { state: "completed", credits: 4, durationSec: 90, attempts: 1 });
  await call("n2", { state: "completed", credits: 0, durationSec: 60, attempts: 1 });
  await call("n3", { state: "no_answer", credits: 0, durationSec: 5, attempts: 1 });

  // Bad Co: sold at ₹59 incl. GST (₹50 net) but the courier cost ₹80, and nothing paid in
  await ship("bad", 1, 5_900, 8_000);

  // Example from the dashboard: ₹700 paid manually (added by staff), ₹534.01 used on shipping costing ₹431
  await led("we", "adjustment_credit", 70_000, { refType: "staff", refId: "staff1" });
  await ship("ex", 1, 53_401, 43_100);
});

describe("profit & loss (wallet based)", () => {
  it("money received: online + manual recharges + staff credits − staff debits", async () => {
    const g = (await pnlByOrg(null, "good")).rows[0];
    expect(g.gatewayRecharges).toBe(100_000);
    expect(g.manualRecharges).toBe(50_000);
    expect(g.staffCredits).toBe(70_000);
    expect(g.staffDebits).toBe(5_000);
    expect(g.received).toBe(215_000);
  });
  it("expenses: actual courier cost, discounts, credit notes, WhatsApp, AI calls, GST payable", async () => {
    const g = (await pnlByOrg(null, "good")).rows[0];
    expect(g.shipments).toBe(2); // cancelled one left out
    expect(g.courierCost).toBe(8_500 + 9_500); // weight extra on ship 1, courier bill on ship 2
    expect(g.billedShipments).toBe(1);
    expect(g.carrierExtra).toBe(1_500 + 2_500);
    expect(g.manualDiscounts).toBe(250);
    expect(g.creditNotes).toBe(1_000);
    expect(g.whatsappMessages).toBe(2);
    expect(g.whatsappCost).toBe(160);
    expect(g.aiCallSeconds).toBe(90);
    expect(g.aiCallCost).toBe(600);
    expect(g.gstPayable).toBe(3_600 + 360 + 1_525);
    expect(g.expenses).toBe(18_000 + 250 + 1_000 + 160 + 600 + 5_485);
    expect(g.profit).toBe(215_000 - 25_495);
    expect(g.shippingMargin).toBe(20_000 - 18_000);
    expect(g.walletBalance).toBe(40_000);
  });
  it("a manual payment is income, not a loss (the ₹700 example)", async () => {
    const e = (await pnlByOrg(null, "ex")).rows[0];
    expect(e.received).toBe(70_000);
    expect(e.courierCost).toBe(43_100);
    expect(e.gstPayable).toBe(8_146);
    expect(e.profit).toBe(70_000 - 43_100 - 8_146); // ₹187.54, of which ₹165.99 is still unused in the wallet
    expect(e.shippingMargin).toBe(45_255 - 43_100); // ₹21.55 earned on the shipments themselves
  });
  it("overall: a customer who paid nothing shows a loss, and totals add up", async () => {
    const { rows, total } = await pnlByOrg(null);
    const b = rows.find((r) => r.orgId === "bad")!;
    expect(b.profit).toBe(-(8_000 + 900));
    expect(b.lossShipments).toBe(1);
    expect(total.profit).toBe(rows.reduce((t, r) => t + r.profit, 0));
    expect(rows[0].orgId).toBe("good"); // most profitable first
  });
  it("own accounts are left out of the overall P&L but still have their own P&L", async () => {
    await db.insert(schema.pricingSettings).values({ key: "own_accounts", value: ["bad"] });
    const { rows, own, total } = await pnlByOrg(null);
    expect(rows.map((r) => r.orgId).sort()).toEqual(["ex", "good"]);
    expect(own.map((r) => r.orgId)).toEqual(["bad"]);
    expect(total.profit).toBe(rows.reduce((t, r) => t + r.profit, 0));
    expect((await pnlByOrg(null, "bad")).total.profit).toBe(-(8_000 + 900));
    await db.delete(schema.pricingSettings).where(eq(schema.pricingSettings.key, "own_accounts"));
  });
});
