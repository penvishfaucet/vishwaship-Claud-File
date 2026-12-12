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
    { id: "bl1", billId: "cb1", awb: "Agood2", shipmentId: "s_good_2", orgId: "good", chargeType: "forward", taxablePaise: 7_800, gstPaise: 1_404, totalPaise: 9_204 },
    { id: "bl2", billId: "cb1", awb: "Agood2", shipmentId: "s_good_2", orgId: "good", chargeType: "rto", taxablePaise: 2_000, gstPaise: 360, totalPaise: 2_360 },
    { id: "bl3", billId: "cn1", awb: "Agood2", shipmentId: "s_good_2", orgId: "good", chargeType: "forward", taxablePaise: 300, gstPaise: 54, totalPaise: 354 },
  ]);
  await db.insert(schema.rtoCharges).values({ id: "rt1", orgId: "good", shipmentId: "s_good_2", chargedPaise: 2_360 });
  await ship("good", 3, 11_800, 7_000, { status: "cancelled" }); // refunded — left out
  // ship 4: FoD discrepancy (receiver pays the courier) and ship 5: waived (courier accepted the dispute) — no Vishwaship cost
  await db.insert(schema.orgs).values({ id: "fz", name: "FoD Co", businessName: "FoD Co" });
  await db.insert(schema.wallets).values({ id: "wfz", orgId: "fz", postedPaise: 0 });
  await ship("fz", 4, 11_800, 7_000, { freightPayer: "receiver" });
  await ship("fz", 5, 11_800, 7_000);
  await db.insert(schema.weightDisputes).values([
    { id: "wd4", orgId: "fz", shipmentId: "s_fz_4", declaredGrams: 500, carrierGrams: 900, revisedChargeableGrams: 1000, chargePaise: 0, deadlineAt: new Date(), status: "accepted", courierExtraPaise: 5_000, calc: { fod: true } },
    { id: "wd5", orgId: "fz", shipmentId: "s_fz_5", declaredGrams: 500, carrierGrams: 900, revisedChargeableGrams: 1000, chargePaise: 0, deadlineAt: new Date(), status: "waived", courierExtraPaise: 6_000 },
  ]);
  // outside shipments: wallet money (not profit), Online Store plan ₹118 incl. GST, ₹2.50 manual discount, ₹10 credit note
  await led("wg", "recharge_credit", 100_000);
  await db.insert(schema.recharges).values({ id: "rc1", orgId: "good", amountPaise: 50_000, method: "manual", status: "credited", discountBps: 50, discountPaise: 250, payablePaise: 49_750 });
  await led("wg", "recharge_credit", 50_000, { refType: "recharge", refId: "rc1" });
  // paid online: Razorpay ₹1,000 and Cashfree ₹500 — the gateway keeps 2% + 18% GST (₹23.60 + ₹11.80); an unpaid one costs nothing
  await db.insert(schema.recharges).values([
    { id: "rc2", orgId: "good", amountPaise: 100_000, method: "razorpay", status: "credited", paidPaise: 100_000 },
    { id: "rc3", orgId: "good", amountPaise: 50_000, method: "cashfree", status: "credited" },
    { id: "rc4", orgId: "good", amountPaise: 90_000, method: "razorpay", status: "failed" },
  ]);
  await led("wg", "recharge_credit", 100_000, { refType: "recharge", refId: "rc2" });
  await led("wg", "recharge_credit", 50_000, { refType: "recharge", refId: "rc3" });
  await led("wg", "adjustment_credit", 70_000, { refType: "staff", refId: "staff1" });
  await led("wg", "adjustment_credit", 1_000, { refType: "billing_document", refId: "CN1" });
  await led("wg", "store_plan", -11_800, { refType: "store_subscription", refId: "sub1" });

  // Bad Co: sold at ₹59 incl. GST (₹50 net) but the courier cost ₹80
  await ship("bad", 1, 5_900, 8_000);
  // The dashboard example: ₹700 paid manually, ₹534.01 used on shipping costing ₹431 → profit is only the shipment margin
  await led("we", "adjustment_credit", 70_000, { refType: "staff", refId: "staff1" });
  await ship("ex", 1, 53_401, 43_100);
});

describe("profit & loss (per shipment, amounts incl. GST, GST box apart)", () => {
  it("shipment 1: freight, weight discrepancy, messages and AI calls charged vs their costs, all incl. GST", async () => {
    const s = (await pnlShipments(null, "good")).rows.find((x) => x.id === "s_good_1")!;
    expect([s.chFreight, s.chWeight, s.chMessages, s.chAiCalls]).toEqual([11_800, 2_360, 75, 500]);
    expect(s.messages).toBe(3);
    expect(s.aiCredits).toBe(20);
    expect([s.coCourier, s.coWeight, s.coMessages, s.coAiCalls]).toEqual([8_260, 1_770, 283, 708]);
    expect(s.charged).toBe(14_735);
    expect(s.cost).toBe(11_021);
    expect(s.gst).toBe(1_800 + 360 + 11 + 76); // collected
    expect(s.gstIn).toBe(1_260 + 270 + 43 + 108); // paid on the costs
    expect(s.gstNet).toBe(2_247 - 1_681);
    expect(s.profit).toBe(14_735 - 11_021 - 566); // = ₹31.48, the margin before GST
  });
  it("Admin view of a customer's orders: only the shipments asked for, same figures", async () => {
    const all = (await pnlShipments(null, "good")).rows;
    const one = (await pnlShipments(null, "good", undefined, undefined, ["s_good_1"])).rows;
    expect(one.map((x) => x.id)).toEqual(["s_good_1"]);
    expect(one[0]).toEqual(all.find((x) => x.id === "s_good_1"));
    expect((await pnlShipments(null, "good", undefined, undefined, [])).rows).toEqual([]);
    expect((await pnlShipments(null, "bad", undefined, undefined, ["s_good_1"])).rows).toEqual([]); // other customer's shipment: nothing
  });
  it("shipment 2: the courier bill gives the actual cost (forward less credit note, RTO separate)", async () => {
    const s = (await pnlShipments(null, "good")).rows.find((x) => x.id === "s_good_2")!;
    expect(s.billed).toBe(true);
    expect([s.chFreight, s.chRto]).toEqual([11_800, 2_360]);
    expect([s.coCourier, s.coRto, s.coWeight]).toEqual([7_500 + 1_350, 2_000 + 360, 0]); // the bill's own GST
    expect(s.gstIn).toBe(1_350 + 360);
    expect(s.profit).toBe(2_500);
  });
  it("customer totals add the shipments; wallet money is never profit", async () => {
    const g = (await pnlByOrg(null, "good")).rows[0];
    expect(g.shipments).toBe(2); // cancelled one left out
    expect(g.charged).toBe(14_735 + 14_160);
    expect(g.cost).toBe(11_021 + 11_210);
    expect(g.profit).toBe(5_648);
    expect([g.storeIncome, g.storeGst, g.manualDiscounts, g.creditNotes]).toEqual([11_800, 1_800, 250, 1_000]);
    expect(g.gatewayFees).toBe(2_360 + 1_180);
    expect(g.netProfit).toBe(5_648 + 10_000 - 250 - 1_000 - 3_540);
    expect(g.gstTotal).toBe(2_247 + 2_160 + 1_800);
    expect(g.gstInTotal).toBe(1_681 + 1_710);
    expect(g.gstPayable).toBe(6_207 - 3_391);
    expect(g.walletBalance).toBe(40_000);
  });
  it("the ₹700 example: profit is the shipment margin, not the wallet money", async () => {
    const e = (await pnlByOrg(null, "ex")).rows[0];
    expect(e.charged).toBe(53_401); // ₹534.01 incl. GST
    expect(e.cost).toBe(43_100 + 7_758); // ₹508.58 incl. GST
    expect(e.gstTotal).toBe(8_146); // collected ₹81.46
    expect(e.gstInTotal).toBe(7_758); // paid to the courier ₹77.58
    expect(e.gstPayable).toBe(388); // ₹3.88
    expect(e.netProfit).toBe(2_155); // ₹21.55
  });
  it("FoD (receiver pays) and waived (courier accepted the dispute) discrepancies are not a Vishwaship cost", async () => {
    const rows = (await pnlShipments(null, "fz")).rows;
    expect(rows.map((r) => r.coWeight)).toEqual([0, 0]);
    // FoD: the courier's GST on the extra (₹50 × 18% = ₹9) is still claimed as input credit; waived: nothing
    expect(rows.map((r) => r.gstInFod).sort()).toEqual([0, 900]);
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
    expect(rows.map((r) => r.orgId).sort()).toEqual(["ex", "fz", "good"]);
    expect(own.map((r) => r.orgId)).toEqual(["bad"]);
    expect(total.netProfit).toBe(rows.reduce((t, r) => t + r.netProfit, 0));
    expect((await pnlByOrg(null, "bad")).total.netProfit).toBe(-3_000);
    await db.delete(schema.pricingSettings).where(eq(schema.pricingSettings.key, "own_accounts"));
  });
});

describe("courier revision not yet charged to the client (VSMWW48ZOX)", () => {
  it("cost = Shipmozo's real ₹556.96; the shipment shows as a loss of ₹74.10 and what is still to recover", async () => {
    await db.insert(schema.orgs).values({ id: "vs", name: "Ganga", businessName: "GANGA SUPER COLLECTION" });
    await db.insert(schema.wallets).values({ id: "wvs", orgId: "vs", postedPaise: 0 });
    // booked ₹449.17 on Shipmozo's ₹331 quote (shipping ₹291 + COD ₹40); first discrepancy ₹20.35 for Shipmozo's ₹15
    await ship("vs", 1, 44_917, 33_100);
    await db.insert(schema.weightDisputes).values({ id: "wdvs", orgId: "vs", shipmentId: "s_vs_1", declaredGrams: 18_000, carrierGrams: 21_500, revisedChargeableGrams: 21_500, chargePaise: 2_035,
      deadlineAt: new Date(), status: "charged", chargedAt: new Date(), courierExtraPaise: 1_500,
      // Shipmozo later: 30.51 kg, shipping ₹432 → extra ₹141, waiting for the owner's approval (booked before automatic recovery)
      calc: { basis: "courier", extraCostPreTax: 1_500, pendingRevision: { chargePaise: 19_133, deltaPaise: 17_098, carrierGrams: 30_510, courierExtraPaise: 14_100, extraCostPreTax: 14_100, reason: "before_auto" } } });
    const s = (await pnlShipments(null, "vs")).rows[0];
    expect(s.cost).toBe(55_696); // ₹331 × 1.18 + ₹141 × 1.18 = exactly what Shipmozo charged
    expect(s.charged).toBe(46_952); // ₹449.17 + ₹20.35
    expect(s.profit).toBe(-7_410); // loss ₹74.10 (pre-GST), not a profit
    expect(s.pendingRecovery).toBe(17_098);
    const v = (await pnlByOrg(null, "vs")).rows[0];
    expect(v.lossShipments).toBe(1);
    expect(v.pendingRecovery).toBe(17_098);
    // once approved and debited, the margin is back: ₹472 × 15% = ₹70.80
    await db.update(schema.weightDisputes).set({ chargePaise: 19_133, courierExtraPaise: 14_100, calc: { basis: "courier", extraCostPreTax: 14_100 } }).where(eq(schema.weightDisputes.id, "wdvs"));
    const after = (await pnlShipments(null, "vs")).rows[0];
    expect(after.cost).toBe(55_696);
    expect(after.pendingRecovery).toBe(0);
    expect(after.profit).toBe(7_079); // 1 paisa: GST is taken out of each charge separately
  });
});

describe("FoD: the receiver's freight goes straight to the courier", () => {
  it("LR 323687389 (re-weighed 126 → 224 kg, receiver pays ₹6,761.38): the profit is the margin only, not the receiver's extra freight", async () => {
    await db.insert(schema.orgs).values({ id: "fd", name: "FoD Heavy", businessName: "FoD Heavy" });
    await db.insert(schema.wallets).values({ id: "wfd", orgId: "fd", postedPaise: 0 });
    // sender's wallet paid the margin ₹336.34; booked courier cost ₹2,850.37; Delhivery now collects ₹6,761.38 from the receiver
    await ship("fd", 1, 33_634, 285_037, { freightPayer: "receiver", receiverFreightPaise: 676_138 });
    await db.insert(schema.weightDisputes).values({ id: "wdfd", orgId: "fd", shipmentId: "s_fd_1", declaredGrams: 126_000, carrierGrams: 224_000, revisedChargeableGrams: 224_000, chargePaise: 0, deadlineAt: new Date(), status: "accepted", courierExtraPaise: 287_963, calc: { fod: true } });
    const [r] = (await pnlShipments(null, "fd")).rows;
    expect(r.charged).toBe(33_634 + 676_138);
    expect(r.coCourier).toBe(676_138); // the receiver's freight is the courier's, not ours
    expect(r.coWeight).toBe(0);
    expect(Math.abs(r.profit - 28_503)).toBeLessThanOrEqual(2); // ₹336.34 ÷ 1.18 = the pre-GST margin (was ₹3,521.70)
    expect(Math.abs(r.gstNet - (33_634 - 28_503))).toBeLessThanOrEqual(2); // GST payable only on the margin
  });
});
