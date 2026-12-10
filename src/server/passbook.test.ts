import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { passbookHistory, explain } = await import("./passbook");
const { withLedger } = await import("@/server/ledger/db-store");
const W = await import("@/server/ledger/wallet");
const ORG = "org_pb", OTHER = "org_pb2";
const range = { from: new Date("2020-01-01"), to: new Date(Date.now() + 86400_000) };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values([{ id: ORG, name: "P", businessName: "P Co" }, { id: OTHER, name: "O", businessName: "O Co" }]);
  await db.insert(schema.wallets).values([{ id: "w_pb", orgId: ORG }, { id: "w_pb2", orgId: OTHER }]);
  await db.insert(schema.orders).values({ id: "o_pb", orgId: ORG, orderNumber: "VS-PB1", mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1000, status: "booked", consignee: { name: "x" } });
  await db.insert(schema.shipments).values({ id: "s_pb", orgId: ORG, orderId: "o_pb", providerAccountId: "pa", provider: "demo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", awb: "AWBPB1", bookingStatus: "confirmed", pickupStatus: "scheduled", status: "booked", quoteId: "q", sellPaise: 24500, costPaise: 1, chargeableWeightGrams: 500 });
  // a credited Razorpay recharge, a shipment charge, a refund, an adjustment
  await db.insert(schema.recharges).values([
    { id: "rc_ok", orgId: ORG, amountPaise: 100000, method: "razorpay", status: "credited", razorpayPaymentId: "pay_OK1", razorpayOrderId: "order_1" },
    { id: "rc_pending", orgId: ORG, amountPaise: 50000, method: "razorpay", status: "payment_pending", razorpayOrderId: "order_2" },
    { id: "rc_failed", orgId: ORG, amountPaise: 70000, method: "razorpay", status: "failed", razorpayOrderId: "order_3" },
    { id: "rc_cancel", orgId: ORG, amountPaise: 80000, method: "razorpay", status: "cancelled", razorpayOrderId: "order_4" },
    { id: "rc_other", orgId: OTHER, amountPaise: 90000, method: "razorpay", status: "payment_pending" },
  ]);
  await withLedger((st) => W.credit(st, { walletId: "w_pb", amount: 100000, kind: "recharge_credit", idempotencyKey: "recharge:rc_ok", refType: "recharge", refId: "rc_ok", memo: "Wallet recharge (Razorpay) · pay_OK1" }));
  await withLedger(async (st) => {
    await W.reserve(st, { walletId: "w_pb", amount: 24500, idempotencyKey: "res:1", reservationId: "r1", refType: "shipment", refId: "s_pb", memo: "hold" });
    await W.settle(st, { walletId: "w_pb", reservationId: "r1", idempotencyKey: "set:1", refType: "shipment", refId: "s_pb", memo: "Shipping charge VS-PB1 · AWBPB1" });
  });
  await withLedger((st) => W.credit(st, { walletId: "w_pb", amount: 5000, kind: "refund_credit", idempotencyKey: "ref:1", refType: "shipment", refId: "s_pb", memo: "Refund" }));
  await withLedger((st) => W.debit(st, { walletId: "w_pb", amount: 1000, kind: "adjustment_debit", idempotencyKey: "adj:1", refType: "staff", refId: "usr_x", memo: "Adjustment: correction" }));
});

describe("wallet passbook", () => {
  it("one chronological history: recharge, shipment charge, refund, adjustment — with signs, references and balance after", async () => {
    const items = await passbookHistory(ORG, range);
    const by = (t: string) => items.filter((i) => i.title === t);
    const rec = by("Wallet Recharge").find((i) => i.direction === "credit")!;
    expect(rec).toMatchObject({ amountPaise: 100000, reference: "pay_OK1", rechargeId: "rc_ok", balanceAfterPaise: 100000, status: "Successful" });
    expect(by("Shipment Charge")[0]).toMatchObject({ direction: "debit", amountPaise: 24500, orderNumber: "VS-PB1", awb: "AWBPB1", balanceAfterPaise: 75500 });
    expect(by("Refund")[0]).toMatchObject({ direction: "credit", amountPaise: 5000 });
    expect(by("Adjustment (debit)")[0]).toMatchObject({ direction: "debit", amountPaise: 1000 });
    expect(items.some((i) => i.title === "reserve" || (i.direction !== "none" && i.amountPaise === 0))).toBe(false); // holds are not money movements
    for (let k = 1; k < items.length; k++) expect(+items[k - 1].at).toBeGreaterThanOrEqual(+items[k].at);
  });

  it("pending, failed and cancelled recharges show their status and are never shown as credited money", async () => {
    const items = await passbookHistory(ORG, range);
    const open = items.filter((i) => i.rechargeId && i.rechargeId !== "rc_ok");
    expect(open.map((i) => i.status).sort()).toEqual(["Cancelled", "Failed", "Payment Pending"]);
    for (const i of open) { expect(i.direction).toBe("none"); expect(i.balanceAfterPaise).toBeNull(); expect(i.description).toMatch(/not credited/); }
    expect(items.some((i) => i.rechargeId === "rc_other")).toBe(false); // another customer's recharge never appears
  });

  it("type filter", async () => {
    expect((await passbookHistory(ORG, { ...range, type: "shipment" })).map((i) => i.title)).toEqual(["Shipment Charge"]);
    expect((await passbookHistory(ORG, { ...range, type: "recharge" })).length).toBe(4);
    expect((await passbookHistory(ORG, { ...range, type: "adjustment" })).map((i) => i.direction)).toEqual(["debit"]);
  });
});

describe("every entry says why the wallet moved and how the amount is made up", () => {
  it("each entry has a reason; a staff adjustment never shows the staff user's id", async () => {
    const items = await passbookHistory(ORG, range);
    for (const i of items) expect(i.reason.length).toBeGreaterThan(10);
    const adj = items.find((i) => i.title === "Adjustment (debit)")!;
    expect(adj.reference).toBe(adj.id); // the wallet entry's own number, never the staff user's id
    expect(JSON.stringify(adj)).not.toContain("usr_x");
    expect(adj.reason).toBe("Deducted by the Vishwaship team: correction.");
    expect(items.find((i) => i.title === "Shipment Charge")!.reason).toContain("order VS-PB1 (AWB AWBPB1): Delhivery Surface, chargeable weight 0.5 kg.");
  });

  const sh = { awb: "22785511053743", lr: null, orderNumber: "VSMWW48ZOX", carrier: "Delhivery", service: "Surface 10kg", grams: 18_000 };
  it("shipment charge: the price saved at booking, lines + GST = exactly the amount charged", () => {
    const priced = { lines: [{ label: "Freight", sellPreTax: 33_465 }, { label: "COD charge", sellPreTax: 4_600 }, { label: "Fuel", sellPreTax: 0 }], gstBps: 1800, gst: 6_852, total: 44_917 } as never;
    const r = explain("reserve_settle", 44_917, null, { sh, priced });
    expect(r.breakdown).toEqual([{ label: "Freight", paise: 33_465 }, { label: "COD charge", paise: 4_600 }, { label: "GST 18%", paise: 6_852 }, { label: "Total", paise: 44_917 }]);
    // a different amount (e.g. reconciled later) never shows a breakdown that does not add up
    expect(explain("reserve_settle", 45_000, null, { sh, priced }).breakdown).toEqual([]);
  });

  it("weight charge (VSMWW48ZOX revision): booked vs courier weight, before GST + GST = amount", () => {
    const wd = { carrierGrams: 30_510, bookedChargeableGrams: 18_000, declaredGrams: 18_000 } as never;
    const r = explain("weight_charge", 17_098, "Weight discrepancy revised by the courier · AWB 22785511053743", { sh, wd });
    expect(r.reason).toContain("revised the weight again at 30.51 kg; you booked 18 kg for order VSMWW48ZOX (AWB 22785511053743)");
    expect(r.reason).toMatch(/only the difference/);
    const [pre, gst, total] = r.breakdown;
    expect(pre.paise + gst.paise).toBe(17_098);
    expect(total).toEqual({ label: "Total", paise: 17_098 });
    expect(pre.paise).toBe(14_490);
  });
});

describe("new passbook (owner 2026-12-10): narration, admin credit as a recharge, weight charge as old amount returned + new amount deducted", () => {
  it("narration on every line; money added by the Vishwaship team is a wallet recharge with its own transaction ID", async () => {
    await withLedger((st) => W.credit(st, { walletId: "w_pb", amount: 30000, kind: "adjustment_credit", idempotencyKey: "adj:c1", refType: "staff", refId: "usr_secret", memo: "Adjustment: goodwill" }));
    const items = await passbookHistory(ORG, range);
    for (const i of items) expect(i.narration.length).toBeGreaterThan(5);
    expect(items.find((i) => i.title === "Shipment Charge")!.narration).toBe("Order Shipping amount Deducted");
    expect(items.find((i) => i.title === "Refund")!.narration).toBe("Order Cancel amount Received");
    const add = items.find((i) => i.title === "Wallet Recharge (added by Vishwaship)")!;
    expect(add).toMatchObject({ type: "recharge", direction: "credit", amountPaise: 30000 });
    expect(add.reference).toMatch(/^[a-z]+_/); expect(add.reference).not.toBe("usr_secret");
    expect(add.reason).toBe("Added to your wallet by the Vishwaship team: goodwill.");
    expect((await passbookHistory(ORG, { ...range, type: "recharge" })).some((i) => i.id === add.id)).toBe(true);
  });

  it("weight charge: charged-so-far returned in full, new amount deducted; the two add up to the real debit and the balances chain to the paisa", async () => {
    await db.insert(schema.orders).values({ id: "o_w", orgId: ORG, orderNumber: "VS-W1", mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1000, status: "booked", consignee: { name: "x" } });
    const [base] = await db.select().from(schema.shipments).where((await import("drizzle-orm")).eq(schema.shipments.id, "s_pb"));
    await db.insert(schema.shipments).values({ ...base, id: "s_w", orderId: "o_w", awb: "AWBW1", sellPaise: 15316 });
    await db.insert(schema.weightDisputes).values({ id: "wd_w", orgId: ORG, shipmentId: "s_w", declaredGrams: 500, carrierGrams: 1500, revisedChargeableGrams: 1500, bookedChargeableGrams: 500, chargePaise: 7198, deadlineAt: new Date(Date.now() + 86400_000), status: "charged" });
    const wait = () => new Promise((r) => setTimeout(r, 15));
    await withLedger(async (st) => {
      await W.reserve(st, { walletId: "w_pb", amount: 15316, idempotencyKey: "res:w", reservationId: "rw", refType: "shipment", refId: "s_w", memo: "hold" });
      await W.settle(st, { walletId: "w_pb", reservationId: "rw", idempotencyKey: "set:w", refType: "shipment", refId: "s_w", memo: "Shipping charge VS-W1" });
    });
    await wait();
    const [wBefore] = await db.select().from(schema.wallets).where((await import("drizzle-orm")).eq(schema.wallets.id, "w_pb"));
    await withLedger((st) => W.debit(st, { walletId: "w_pb", amount: 7198, kind: "weight_charge", idempotencyKey: "wd-charge:wd_w", refType: "weight_dispute", refId: "wd_w", allowNegative: true, memo: "Weight discrepancy · AWB AWBW1" }));
    await wait();
    // the courier revises it again: 23.61 more
    await withLedger((st) => W.debit(st, { walletId: "w_pb", amount: 2361, kind: "weight_charge", idempotencyKey: "wd-revise:wd_w:9559", refType: "weight_dispute", refId: "wd_w", allowNegative: true, memo: "Weight discrepancy revised by the courier · AWB AWBW1" }));
    const [wAfter] = await db.select().from(schema.wallets).where((await import("drizzle-orm")).eq(schema.wallets.id, "w_pb"));

    const all = await passbookHistory(ORG, range);
    const lines = all.filter((i) => i.orderNumber === "VS-W1");
    // newest first: revision (new, old), first charge (new, old), booking
    expect(lines.map((i) => [i.direction, i.amountPaise, i.pair?.role ?? "-"])).toEqual([
      ["debit", 15316 + 7198 + 2361, "new_charged"], ["credit", 15316 + 7198, "old_returned"],
      ["debit", 15316 + 7198, "new_charged"], ["credit", 15316, "old_returned"],
      ["debit", 15316, "-"],
    ]);
    expect(lines.map((i) => i.pair?.netPaise ?? 0)).toEqual([2361, 2361, 7198, 7198, 0]);
    expect(lines[2].narration).toBe("Courier Weight shipping amount Deducted");
    expect(lines[3].narration).toBe("Order Shipping amount Received back (weight revised)");
    // each pair's breakdown adds up to its amount
    for (const i of lines.filter((x) => x.pair?.role === "new_charged")) { const t = i.breakdown.at(-1)!; expect(t).toEqual({ label: "Total", paise: i.amountPaise }); expect(i.breakdown.slice(0, -1).reduce((a, b) => a + b.paise, 0)).toBe(i.amountPaise); }
    // balances: every line = the line before it ± its own amount; the last one is the wallet's real balance
    const chrono = [...lines].reverse();
    let bal = wBefore.postedPaise + 15316; // before the booking was charged
    for (const i of chrono) { bal += i.direction === "credit" ? i.amountPaise : -i.amountPaise; expect(i.balanceAfterPaise).toBe(bal); }
    expect(bal).toBe(wAfter.postedPaise);
    // the whole passbook still sums to exactly what the ledger moved
    const signed = (i: (typeof all)[number]) => (i.direction === "credit" ? i.amountPaise : i.direction === "debit" ? -i.amountPaise : 0);
    expect(all.reduce((t, i) => t + signed(i), 0)).toBe(wAfter.postedPaise);
    // search by AWB or order number keeps both lines of a pair
    expect((await passbookHistory(ORG, { ...range, q: "awbw1" })).length).toBe(5);
    expect((await passbookHistory(ORG, { ...range, q: "VS-PB1" })).every((i) => i.orderNumber === "VS-PB1")).toBe(true);
    expect((await passbookHistory(ORG, { ...range, type: "shipment" })).filter((i) => i.orderNumber === "VS-W1").length).toBe(5);
  });

  it("a weight charge whose booking charge is not on record stays one plain line (nothing is invented)", async () => {
    await db.insert(schema.orders).values({ id: "o_x", orgId: ORG, orderNumber: "VS-X1", mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1000, status: "booked", consignee: { name: "x" } });
    const [base] = await db.select().from(schema.shipments).where((await import("drizzle-orm")).eq(schema.shipments.id, "s_pb"));
    await db.insert(schema.shipments).values({ ...base, id: "s_x", orderId: "o_x", awb: "AWBX1" });
    await db.insert(schema.weightDisputes).values({ id: "wd_x", orgId: ORG, shipmentId: "s_x", declaredGrams: 500, carrierGrams: 900, revisedChargeableGrams: 900, chargePaise: 1180, deadlineAt: new Date(Date.now() + 86400_000), status: "charged" });
    await withLedger((st) => W.debit(st, { walletId: "w_pb", amount: 1180, kind: "weight_charge", idempotencyKey: "wd-charge:wd_x", refType: "weight_dispute", refId: "wd_x", allowNegative: true, memo: "Weight discrepancy · AWB AWBX1" }));
    const lines = (await passbookHistory(ORG, range)).filter((i) => i.orderNumber === "VS-X1");
    expect(lines.map((i) => [i.direction, i.amountPaise, i.pair])).toEqual([["debit", 1180, undefined]]);
  });
});
