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

const { computeWeightCharge } = await import("./calc");
const svc = await import("./service");
const { resolveWeightDispute } = await import("@/server/admin/disputes");
const { b2bChargedWeight } = await import("@/server/providers/delhivery-b2b");

// Delhivery B2B booking: 50 kg, ₹10/kg freight (markup 25%), fuel 10% and docket ₹100 at cost, GST 18%.
const B2B = {
  lines: [
    { code: "freight", label: "Base freight", costPreTax: 50_000, markupEligible: true },
    { code: "fuel", label: "Fuel surcharge", costPreTax: 5_000, markupEligible: false },
    { code: "docket", label: "Docket", costPreTax: 10_000, markupEligible: false },
  ],
  costPreTax: 65_000, eligibleCostPreTax: 50_000, passThroughPreTax: 15_000, markup: { bps: 2500 }, gstBps: 1800, sellingSubtotal: 77_500, gst: 13_950, total: 91_450,
};
const ORG = "org_wd", STAFF = "u_staff";

async function shipment(id: string, awb: string, grams: number, priced: object = B2B) {
  await db.insert(schema.quotes).values({ id: `q_${id}`, orgId: ORG, provider: "delhivery_b2b", carrierCode: "delhivery", serviceName: "B2B Surface", mode: "B2B", request: {}, priced, totalPaise: 91_450, expiresAt: new Date() });
  await db.insert(schema.orders).values({ id: `o_${id}`, orgId: ORG, orderNumber: id, mode: "B2B", paymentType: "prepaid", declaredValuePaise: 1, consignee: {} });
  await db.insert(schema.shipments).values({ id, orgId: ORG, orderId: `o_${id}`, providerAccountId: "pa", provider: "delhivery_b2b", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "B2B Surface", bookingStatus: "confirmed", status: "in_transit", quoteId: `q_${id}`, sellPaise: 91_450, costPaise: 65_000, chargeableWeightGrams: grams, awb, lrNumber: awb });
}
const wallet = async () => (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0];

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: ORG, businessName: "Asha Traders" });
  await db.insert(schema.wallets).values({ id: "w_wd", orgId: ORG });
});

describe("computeWeightCharge", () => {
  it("re-rates freight + fuel at the booking rate, same markup, GST on top (owner example: 50 → 70 kg = ₹318.60)", () => {
    const c = computeWeightCharge({ priced: B2B, bookedGrams: 50_000, revisedGrams: 70_000 })!;
    expect(c.before.total).toBe(91_450);
    expect(c.after).toMatchObject({ costPreTax: 87_000, subtotal: 104_500, gst: 18_810, total: 123_310 });
    expect(c.extraCostPreTax).toBe(22_000);
    expect(c.chargePaise).toBe(31_860);
    expect(c.basis).toBe("rerated");
  });

  it("uses the courier's own extra amount when the report states it", () => {
    const c = computeWeightCharge({ priced: B2B, bookedGrams: 50_000, revisedGrams: 70_000, courierExtraPreTax: 33_000 })!;
    expect(c.basis).toBe("courier");
    expect(c.extraCostPreTax).toBe(33_000);
    // freight +30000 (marked up 25% → 37500), fuel +3000 at cost → subtotal +40500, ×1.18
    expect(c.chargePaise).toBe(47_790);
  });

  it("no charge when the courier weight is not above the booked weight (no tolerance)", () => {
    expect(computeWeightCharge({ priced: B2B, bookedGrams: 50_000, revisedGrams: 50_000 })).toBeNull();
    expect(computeWeightCharge({ priced: B2B, bookedGrams: 50_000, revisedGrams: 40_000 })).toBeNull();
    expect(computeWeightCharge({ priced: B2B, bookedGrams: 50_000, revisedGrams: 50_001 })!.chargePaise).toBeGreaterThan(0);
  });

  it("all-eligible (whole-rate markup) snapshot and old snapshots without lines", () => {
    const sm = { lines: [{ code: "freight", costPreTax: 10_000, markupEligible: true }], markup: { bps: 2000 }, gstBps: 1800 };
    expect(computeWeightCharge({ priced: sm, bookedGrams: 500, revisedGrams: 1000 })!.chargePaise).toBe(14_160); // +₹100 ×1.2 ×1.18
    expect(computeWeightCharge({ priced: { costPreTax: 10_000, markup: { bps: 2000 } }, bookedGrams: 500, revisedGrams: 1000 })!.chargePaise).toBe(14_160);
  });
});

describe("b2bChargedWeight", () => {
  it("reads only explicitly named charged-weight fields", () => {
    expect(b2bChargedWeight({ data: { weight: 50, charged_weight: 70 } })).toBe(70_000);
    expect(b2bChargedWeight({ data: [{ billed_weight: "72000" }] })).toBe(72_000);
    expect(b2bChargedWeight({ weight: 50_000, status: "In Transit" })).toBeNull();
  });
});

describe("raise, debit at once, dispute, refund", () => {
  it("raises once per shipment and debits at once (may go negative), passbook line names AWB and client", async () => {
    await shipment("sh1", "LR1001", 50_000);
    const r = await svc.raiseWeightDiscrepancy({ shipmentId: "sh1", carrierGrams: 70_000, source: "api" });
    expect(r).toMatchObject({ status: "created", chargePaise: 31_860 });
    expect((await db.select().from(schema.shipments).where(eq(schema.shipments.id, "sh1")))[0].carrierWeightGrams).toBe(70_000);
    const [d] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "sh1"));
    expect(d).toMatchObject({ status: "charged", chargedAt: expect.any(Date), source: "api", bookedChargeableGrams: 50_000, carrierGrams: 70_000 });
    expect(d.deadlineAt.getTime()).toBeGreaterThan(Date.now() + 6.9 * 86400_000); // 7 days to dispute
    expect((await svc.chargeDueDisputes(new Date(Date.now() + 7.1 * 86400_000))).charged).toBe(0); // the sweep never takes it again
    expect((await wallet()).postedPaise).toBe(-31_860); // wallet was empty: goes below zero
    const led = await db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.refId, d.id));
    expect(led.map((l) => l.memo)).toEqual([expect.stringMatching(/Weight discrepancy · AWB LR1001 · .* · booked 50\.00 kg → courier 70\.00 kg/)]);
    const notes = await db.select().from(schema.billingDocuments).where(eq(schema.billingDocuments.refId, d.id));
    expect(notes.map((n) => n.kind)).toEqual(["debit_note"]);
    const alerts = await db.select().from(schema.inAppAlerts).where(eq(schema.inAppAlerts.orgId, ORG));
    expect(alerts.some((a) => /AWB LR1001.*debited from your wallet\. Dispute by .* if wrong/.test(a.title))).toBe(true);
    // the same courier weight again: nothing more
    expect((await svc.raiseWeightDiscrepancy({ shipmentId: "sh1", carrierGrams: 70_000, source: "api" })).status).toBe("exists");
    // the courier re-weighs it again at 80 kg (owner 2026-12-05): only the difference is debited, once —
    // 80 kg re-rated = ₹477.90 in all, ₹318.60 already debited → ₹159.30 more
    expect(await svc.raiseWeightDiscrepancy({ shipmentId: "sh1", carrierGrams: 80_000, source: "api" })).toMatchObject({ status: "revised", deltaPaise: 15_930 });
    expect((await svc.raiseWeightDiscrepancy({ shipmentId: "sh1", carrierGrams: 80_000, source: "api" })).status).toBe("exists");
    const [d2] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "sh1"));
    expect(d2).toMatchObject({ chargePaise: 47_790, carrierGrams: 80_000, status: "charged" });
    // the scheduled job never debits it twice
    expect((await svc.chargeDueDisputes(new Date(Date.now() + 8 * 86400_000))).charged).toBe(0);
    expect((await wallet()).postedPaise).toBe(-47_790);
  });

  it("client disputes after the debit; courier accepts → refunded; upheld → stays debited", async () => {
    const [d] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "sh1"));
    await db.update(schema.weightDisputes).set({ status: "disputed" }).where(eq(schema.weightDisputes.id, d.id));
    expect((await resolveWeightDispute(d.id, "waive", STAFF)).ok).toBe(true);
    expect((await wallet()).postedPaise).toBe(0);
    await shipment("sh2", "LR1002", 50_000);
    const r = await svc.raiseWeightDiscrepancy({ shipmentId: "sh2", carrierGrams: 60_000, source: "manual" });
    if (r.status !== "created") throw new Error(r.status);
    const after = (await wallet()).postedPaise;
    expect(after).toBe(-r.chargePaise);
    await db.update(schema.weightDisputes).set({ status: "disputed" }).where(eq(schema.weightDisputes.id, r.disputeId));
    expect((await resolveWeightDispute(r.disputeId, "charge", STAFF)).ok).toBe(true); // courier weight upheld
    expect((await wallet()).postedPaise).toBe(after); // not debited again
    expect((await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, r.disputeId)))[0].status).toBe("charged");
    const titles = (await db.select().from(schema.inAppAlerts).where(eq(schema.inAppAlerts.orgId, ORG))).map((a) => a.title);
    expect(titles.some((t) => /refunded to your wallet: the weight charge on AWB LR1001/.test(t))).toBe(true);
    expect(titles.some((t) => /AWB LR1002\): the courier's weight stands.*stays debited/.test(t))).toBe(true);
    await resolveWeightDispute(r.disputeId, "waive", STAFF); // clean up for the next tests
  });

  it("one left open (older rule, or a debit that failed) is debited by the next sweep before its deadline, and the client is told", async () => {
    await shipment("sh2c", "LR1004", 50_000);
    const before = (await wallet()).postedPaise;
    await db.insert(schema.weightDisputes).values({ id: "wd_old", orgId: ORG, shipmentId: "sh2c", declaredGrams: 50_000, bookedChargeableGrams: 50_000, carrierGrams: 60_000, revisedChargeableGrams: 60_000, chargePaise: 5_000, deadlineAt: new Date(Date.now() + 5 * 86400_000), status: "open" });
    expect((await svc.chargeDueDisputes()).charged).toBe(1);
    expect((await svc.chargeDueDisputes()).charged).toBe(0);
    expect((await wallet()).postedPaise).toBe(before - 5_000);
    expect((await db.select().from(schema.inAppAlerts).where(eq(schema.inAppAlerts.orgId, ORG))).filter((a) => /₹50\.00 debited from your wallet: weight discrepancy on AWB LR1004.*Dispute by/.test(a.title))).toHaveLength(1);
    // the courier returns part: a person is told; all of it: refunded, once
    await db.update(schema.weightDisputes).set({ courierExtraPaise: 4_000 }).where(eq(schema.weightDisputes.id, "wd_old"));
    expect(await svc.courierGaveBack("sh2c", 4_000, "t")).toBe("none");
    expect(await svc.courierGaveBack("sh2c", 1_000, "t")).toBe("partly");
    expect(await svc.courierGaveBack("sh2c", 1_000, "t")).toBe("none");
    expect((await wallet()).postedPaise).toBe(before - 5_000);
    expect(await svc.courierGaveBack("sh2c", 0, "t")).toBe("refunded");
    expect(await svc.courierGaveBack("sh2c", 0, "t")).toBe("none");
    expect((await wallet()).postedPaise).toBe(before);
  });

  it("a courier weight over 5× the booked weight is not debited automatically — it waits for Admin", async () => {
    await shipment("sh2b", "LR1003", 10_000);
    const before = (await wallet()).postedPaise;
    const r = await svc.raiseWeightDiscrepancy({ shipmentId: "sh2b", carrierGrams: 60_000, source: "api" });
    if (r.status !== "created") throw new Error(r.status);
    expect((await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, r.disputeId)))[0].status).toBe("open");
    expect((await wallet()).postedPaise).toBe(before);
    expect((await db.select().from(schema.staffAlerts)).some((a) => /NOT debited/.test(a.title))).toBe(true);
    expect((await svc.chargeDueDisputes(new Date(Date.now() + 30 * 86400_000))).charged).toBe(0); // not at the deadline either
    await db.update(schema.weightDisputes).set({ status: "disputed" }).where(eq(schema.weightDisputes.id, r.disputeId));
    expect((await svc.chargeDueDisputes(new Date(Date.now() + 30 * 86400_000))).charged).toBe(0); // disputed: never auto-charged
  });
});

describe("courier report import", () => {
  const csv = [
    "LR Number,Entered Weight (kg),Charged Weight (kg),Extra Charge",
    "LR2001,50,70,",
    "LR2002,20,25,\"1,200.00\"",
    "LR2003,30,30,",
    "NOPE,10,20,",
    "LR2001,50,70,",
  ].join("\n");

  it("preview writes nothing; commit raises the valid rows", async () => {
    await shipment("sh3", "LR2001", 50_000);
    await shipment("sh4", "LR2002", 20_000);
    await shipment("sh5", "LR2003", 30_000);
    const before = (await db.select().from(schema.weightDisputes)).length;
    const p = await svc.importWeightReport(csv, { commit: false, actorUserId: STAFF });
    expect(p.rows.map((r) => r.status)).toEqual(["ok", "ok", "no_extra", "not_found", "exists"]);
    expect(p.rows[1].courierExtraPaise).toBe(120_000);
    expect((await db.select().from(schema.weightDisputes)).length).toBe(before);
    const c = await svc.importWeightReport(csv, { commit: true, actorUserId: STAFF });
    expect(c.created).toBe(2);
    expect(c.totalChargePaise).toBe(31_860 + p.rows[1].chargePaise!);
    const [d] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "sh4"));
    expect(d).toMatchObject({ source: "csv", courierExtraPaise: 120_000, carrierGrams: 25_000 });
    // re-importing the same file raises nothing new
    expect((await svc.importWeightReport(csv, { commit: true, actorUserId: STAFF })).created).toBe(0);
  });

  it("grams header and missing columns", () => {
    expect(svc.parseWeightReport("AWB,Charged Weight (gm)\nX1,1500").rows[0].grams).toBe(1500);
    expect(svc.parseWeightReport("Foo,Bar\n1,2").error).toMatch(/AWB/);
  });
});

describe("courier e-mail paste (Delhivery B2B weight discrepancy mail)", () => {
  const mail = `Dear Client,
LR 323198958 (FoD order) was manifested on 20-11-2026 with an initial charged weight of 30 kg. However, based on a verified and accurate source of weight & dimension capture at our facility, we found that the charged weight of this LR is 41 kg.
As a result, the freight charge of this LR has been increased from INR 739.19 to INR 885.74. Please find the detailed breakup below:
Description Units Invoice Amount
Minimum Charged Weight 20.0Kg/LR
Forward Freight 885.74
Base Charge ₹9.3/Kg 385.16
Pre-tax Freight Charges 750.63
Sub Total 750.63
GST 135.11
Total Rs.885.74

Dear Client,
LR 323196522 (Prepaid order) was manifested on 20-11-2026 with an initial charged weight of 80 kg. ... we found that the charged weight of this LR is 90 kg.
As a result, the freight charge of this LR has been increased from INR 1,500.00 to INR 1,677.00.`;

  it("reads LR, charged weight and the courier's extra (pre-tax) from each mail", () => {
    const rows = svc.parseCourierMails(mail);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ ref: "323198958", grams: 41_000, extraPaise: 75_063 - Math.round(73_919 * 100 / 118) });
    expect(rows[0].extraPaise).toBe(12_420); // ₹750.63 − ₹739.19/1.18
    expect(rows[0].note).toMatch(/30 kg → 41 kg/);
    expect(rows[1]).toMatchObject({ ref: "323196522", grams: 90_000, extraPaise: 15_000 }); // (1677 − 1500)/1.18
    expect(svc.parseWeightReport(mail).rows).toHaveLength(2);
  });

  it("FoD: receiver pays the courier's higher freight; nothing is ever charged to the wallet, client is informed", async () => {
    // FoD booking at 30 kg: freight ₹279 (markup 25%), fuel 15% ₹41.85, other ₹305.58 at cost.
    const fodPriced = { lines: [
      { code: "freight", costPreTax: 27_900, markupEligible: true }, { code: "fuel", costPreTax: 4_185, markupEligible: false }, { code: "other", costPreTax: 30_558, markupEligible: false },
    ], markup: { bps: 2500 }, gstBps: 1800, payer: { basis: "carrier_freight" } };
    await shipment("sh6", "323198958", 30_000, fodPriced);
    const costGst = 62_643 + Math.round(62_643 * 0.18);
    await db.update(schema.shipments).set({ freightPayer: "receiver", receiverFreightPaise: costGst }).where(eq(schema.shipments.id, "sh6"));
    const p = await svc.importWeightReport(mail, { commit: false, actorUserId: STAFF });
    const row = p.rows.find((r) => r.ref === "323198958")!;
    expect(row.status).toBe("ok");
    expect(row.receiverExtraPaise).toBe(14_655); // ₹885.74 − ₹739.19, exactly the courier mail, paid by the receiver
    const c = await svc.importWeightReport(mail, { commit: true, actorUserId: STAFF });
    expect(c.created).toBe(1);
    const [d] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "sh6"));
    const [sh] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, "sh6"));
    expect(sh.receiverFreightPaise).toBe(costGst + row.receiverExtraPaise!);
    expect(row.chargePaise ?? 0).toBe(0);
    expect(d).toMatchObject({ chargePaise: 0, status: "open" }); // client can still dispute (FoD)
    expect((await svc.chargeDueDisputes(new Date())).charged).toBe(0);
    expect((await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, d.id)))[0].status).toBe("open");
    await svc.chargeDueDisputes(new Date(Date.now() + 30 * 86400_000));
    expect((await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, d.id)))[0].status).toBe("accepted");
    expect((d.evidence as Array<{ label: string }>)[0].label).not.toMatch(/₹/); // the client never sees courier amounts
    const alerts = await db.select().from(schema.inAppAlerts).where(eq(schema.inAppAlerts.orgId, ORG));
    expect(alerts.some((a) => /FoD: receiver pays .* nothing debited from you/.test(a.title))).toBe(true);
  });

  it("splitForPayer: sender pays all; FoD at Vishwaship rate charges the wallet nothing", () => {
    const calc = computeWeightCharge({ priced: B2B, bookedGrams: 50_000, revisedGrams: 70_000 })!;
    expect(svc.splitForPayer(calc, "sender", undefined)).toEqual({ walletCharge: 31_860, receiverExtra: 0 });
    expect(svc.splitForPayer(calc, "receiver", "vishwaship_rate")).toEqual({ walletCharge: 0, receiverExtra: 31_860 });
    const cf = svc.splitForPayer(calc, "receiver", "carrier_freight");
    expect(cf.receiverExtra).toBe(22_000 + 3_960);
    expect(cf.walletCharge).toBe(0);
  });
});

describe("FoD dispute outcome", () => {
  it("courier accepts the dispute: receiver freight goes back; upheld: closed without any wallet charge", async () => {
    const { resolveWeightDispute } = await import("@/server/admin/disputes");
    const fodPriced = { lines: [{ code: "freight", costPreTax: 27_900, markupEligible: true }], markup: { bps: 2500 }, gstBps: 1800, payer: { basis: "carrier_freight" } };
    for (const id of ["sh7", "sh8"]) {
      await shipment(id, `LR${id}`, 30_000, fodPriced);
      await db.update(schema.shipments).set({ freightPayer: "receiver", receiverFreightPaise: 32_922 }).where(eq(schema.shipments.id, id));
    }
    const a = await svc.raiseWeightDiscrepancy({ shipmentId: "sh7", carrierGrams: 41_000, source: "manual" });
    const b = await svc.raiseWeightDiscrepancy({ shipmentId: "sh8", carrierGrams: 41_000, source: "manual" });
    if (a.status !== "created" || b.status !== "created") throw new Error("not created");
    expect(a.chargePaise).toBe(0);
    const walletBefore = (await wallet()).postedPaise;
    // sh7: client disputed, courier accepted → receiver pays the original freight
    await db.update(schema.weightDisputes).set({ status: "disputed" }).where(eq(schema.weightDisputes.id, a.disputeId));
    expect((await resolveWeightDispute(a.disputeId, "waive", STAFF)).ok).toBe(true);
    expect((await db.select().from(schema.shipments).where(eq(schema.shipments.id, "sh7")))[0].receiverFreightPaise).toBe(32_922);
    // sh8: courier weight stands
    expect((await resolveWeightDispute(b.disputeId, "charge", STAFF)).ok).toBe(true);
    expect((await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, b.disputeId)))[0].status).toBe("accepted");
    expect((await db.select().from(schema.shipments).where(eq(schema.shipments.id, "sh8")))[0].receiverFreightPaise).toBeGreaterThan(32_922);
    expect((await wallet()).postedPaise).toBe(walletBefore);
  });

  it("an FoD discrepancy that was debited is refunded automatically and goes back to 'receiver pays'", async () => {
    const fodPriced = { lines: [{ code: "freight", costPreTax: 27_900, markupEligible: true }], markup: { bps: 2500 }, gstBps: 1800 };
    await shipment("shf1", "LRshf1", 30_000, fodPriced);
    await db.update(schema.shipments).set({ freightPayer: "receiver", receiverFreightPaise: 32_922 }).where(eq(schema.shipments.id, "shf1"));
    await db.insert(schema.weightDisputes).values({ id: "wdf1", orgId: ORG, shipmentId: "shf1", declaredGrams: 30_000, carrierGrams: 41_000, revisedChargeableGrams: 41_000, chargePaise: 12_000, deadlineAt: new Date(Date.now() + 86400_000), status: "charged", chargedAt: new Date(), calc: { fod: true, fodWalletCharged: true, chargePaise: 12_000 } });
    const { withLedger } = await import("@/server/ledger/db-store");
    const { debit } = await import("@/server/ledger/wallet");
    const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG));
    await withLedger((st) => debit(st, { walletId: w.id, amount: 12_000, kind: "weight_charge", idempotencyKey: "wd-charge:wdf1", refType: "weight_dispute", refId: "wdf1", memo: "x", allowNegative: true }));
    const before = (await wallet()).postedPaise;
    expect(await svc.refundFodCharges()).toBe(1);
    expect((await wallet()).postedPaise).toBe(before + 12_000);
    const [d] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, "wdf1"));
    expect(d).toMatchObject({ status: "open", chargePaise: 0, chargedAt: null });
    expect(await svc.refundFodCharges()).toBe(0); // once
    expect((await db.select().from(schema.inAppAlerts).where(eq(schema.inAppAlerts.orgId, ORG))).some((a) => /refunded to your wallet: AWB LRshf1 is FoD/.test(a.title))).toBe(true);
  });
});

describe("send dispute to the courier, badges, admin alerts", () => {
  it("saves the courier addresses, mails the client's dispute, records it; counts for badges", async () => {
    const cd = await import("./courier-dispute");
    const { devOutbox } = await import("@/server/email/transport");
    await shipment("sh9", "LR9009", 30_000);
    const r = await svc.raiseWeightDiscrepancy({ shipmentId: "sh9", carrierGrams: 41_000, source: "manual" });
    if (r.status !== "created") throw new Error(r.status);
    expect((await db.select().from(schema.staffAlerts)).some((a) => /AWB LR9009: 30\.00 kg → 41\.00 kg · .* debited/.test(a.title))).toBe(true);
    // client disputes
    const [w] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, r.disputeId));
    await db.update(schema.weightDisputes).set({ status: "disputed", evidence: [...(w.evidence as object[]), { label: "Seller dispute", by: "seller", claimedGrams: 30_000, note: "Box is 34x26x11 cm, 30 kg", urls: ["https://example.com/p1.jpg"] }] }).where(eq(schema.weightDisputes.id, r.disputeId));
    expect((await cd.weightCounts(ORG)).disputed).toBeGreaterThan(0);

    expect((await cd.sendDisputeToCourier(r.disputeId, STAFF)).ok).toBe(false); // no address saved yet
    expect((await cd.saveCourierMailSettings({ to: "not-an-email", cc: "" }, STAFF)).ok).toBe(false);
    expect((await cd.saveCourierMailSettings({ to: "ltl.disputes@delhivery.example, b2b@delhivery.example", cc: "owner@example.com" }, STAFF)).ok).toBe(true);
    const { putPrivate } = await import("@/server/storage");
    await putPrivate(`dispute-evidence/${ORG}/${r.disputeId}/abcdef123456.jpg`, Buffer.from("photo"));
    const [w2] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, r.disputeId));
    const ev2 = (w2.evidence as Array<{ by?: string; urls?: string[] }>).map((e) => (e.by === "seller" ? { ...e, urls: [...e.urls!, `/api/portal/disputes/${r.disputeId}/evidence?f=abcdef123456.jpg`] } : e));
    await db.update(schema.weightDisputes).set({ evidence: ev2 }).where(eq(schema.weightDisputes.id, r.disputeId));
    const before = devOutbox.length;
    const sent = await cd.sendDisputeToCourier(r.disputeId, STAFF);
    expect(sent).toMatchObject({ ok: true });
    const mails = devOutbox.slice(0, devOutbox.length - before);
    expect(mails.map((m) => m.to).sort()).toEqual(["b2b@delhivery.example", "ltl.disputes@delhivery.example", "owner@example.com"]);
    expect(mails[0].subject).toBe("Weight dispute — LR LR9009");
    expect(mails[0].text).toMatch(/Revised charged weight \(your re-weigh\): 41\.00 kg/);
    expect(mails[0].text).toMatch(/Correct weight as per the shipper: 30\.00 kg/);
    expect(mails[0].text).toMatch(/https:\/\/example\.com\/p1\.jpg/);
    expect(mails[0].text).toMatch(/1 file\(s\) attached/);
    expect(mails[0].text).not.toMatch(/api\/portal/);
    expect((mails[0] as { attachments?: Array<{ filename: string }> }).attachments?.map((f) => f.filename)).toEqual(["photo-1.jpg"]);
    // another partner without its own address is never mailed at Delhivery's: staff is told
    await db.update(schema.shipments).set({ provider: "ekart" }).where(eq(schema.shipments.id, "sh9"));
    const n = devOutbox.length;
    await cd.forwardDispute(r.disputeId);
    expect(devOutbox.length).toBe(n);
    expect((await db.select().from(schema.staffAlerts)).some((a) => /could not be mailed.*No complaint email/.test(a.title))).toBe(true);
    const [after] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, r.disputeId));
    expect((after.evidence as Array<{ by?: string; to?: string[] }>).some((e) => e.by === "vishwaship" && e.to?.length === 3)).toBe(true);
  });
});

describe("disputed before the debit, and the partner's status words", () => {
  it("is debited while the dispute goes on; 'Dispute Accepted' in the partner's list refunds it once", async () => {
    await shipment("sh2d", "LR1005", 50_000);
    const before = (await wallet()).postedPaise;
    await db.insert(schema.weightDisputes).values({ id: "wd_disp", orgId: ORG, shipmentId: "sh2d", declaredGrams: 50_000, bookedChargeableGrams: 50_000, carrierGrams: 60_000, revisedChargeableGrams: 60_000, chargePaise: 5_062, deadlineAt: new Date(Date.now() + 86400_000), status: "disputed", evidence: [{ by: "seller" }] });
    expect((await svc.chargeDueDisputes()).charged).toBe(1);
    expect((await svc.chargeDueDisputes()).charged).toBe(0);
    expect((await wallet()).postedPaise).toBe(before - 5_062);
    expect((await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, "wd_disp")))[0]).toMatchObject({ status: "disputed", chargedAt: expect.any(Date) });
    const cd = await import("./courier-dispute");
    await cd.sweepUnsentDisputes(); await cd.sweepUnsentDisputes();
    expect((await db.select().from(schema.jobs)).filter((j) => j.dedupeKey === "weight.send_dispute:wd_disp:1")).toHaveLength(1);
    const list = (st: string) => `awb_number,courier_weight (kg),dispute_status\nLR1005,60,${st}`;
    await svc.importWeightReport(list("Accepted"), { commit: true, actorUserId: null });
    expect((await wallet()).postedPaise).toBe(before - 5_062);
    await svc.importWeightReport(list("Dispute Accepted"), { commit: true, actorUserId: null });
    await svc.importWeightReport(list("Dispute Accepted"), { commit: true, actorUserId: null });
    expect((await wallet()).postedPaise).toBe(before);
  });
  it("only words that can mean nothing else count as won", () => {
    for (const s of ["dispute accepted", "Discrepancy Accepted", "Refunded", "charge waived"]) expect(svc.disputeWon(s)).toBe(true);
    for (const s of ["accepted", "dispute not accepted", "discrepancy declined", "refund requested", "partially refunded", "closed"]) expect(svc.disputeWon(s)).toBe(false);
  });
});

describe("aggregator export (entered / courier weight charges)", () => {
  const csv = `order_id,order_date,order_time,updated_date,updated_time,awb_number,courier_tracking_number,courier_service_type_name,order_status,entered_dimensions,"entered_weight (kg)",entered_weight_charges,"courier_weight (kg)",courier_weight_charges,dispute_status,invoice_amount
61041SM1862746393,"5 Nov 2026","08:36 AM","6 Nov 2026","02:15 PM",22785510906091,22785510906091,"Delhivery Surface 10kg MPS",DELIVERED,"38 x 30 x 10",10,295,12.5,369.34,"No Action Taken",500
61041SM1264438668,"14 Nov 2026","12:24 AM","17 Nov 2026","11:17 AM",387272005,387272005,"GATI B2B LTL",IN_TRANSIT,,50,783.99,55,849.41,New,5250
61041AP479387552114,"17 Nov 2026","03:23 PM","18 Nov 2026","04:17 PM",22784714346650,22784714346650,"Delhivery Heavy MPS.",DELIVERED,,40,1144.6,53,1482.08,New,5250
X1,"17 Nov 2026","03:23 PM","18 Nov 2026","04:17 PM",99999999,99999999,"x",DELIVERED,,40,100,53,150,"Dispute Accepted",1
`;
  it("reads AWB, courier weight, extra = courier − entered charge, raised date and settled rows", () => {
    const { rows, error } = svc.parseWeightReport(csv);
    expect(error).toBeUndefined();
    expect(rows[0]).toMatchObject({ ref: "22785510906091", grams: 12_500, extraPaise: 7_434, oldChargePaise: 29_500, newChargePaise: 36_934 });
    expect(rows[2]).toMatchObject({ ref: "22784714346650", grams: 53_000, extraPaise: 33_748 });
    expect(rows[2].raisedAt?.toISOString().slice(0, 10)).toBe("2026-11-18");
    expect(rows[3].skip).toMatch(/Accepted/);
  });

  it("GST basis is read from the shipment's booked cost; client deadline is before the courier's window closes", async () => {
    // booked cost ₹970.00 pre-tax ≈ 1144.60 / 1.18 → the export's amounts include GST
    expect(svc.preTaxExtra({ extraPaise: 33_748, oldChargePaise: 114_460 }, { costPaise: 97_000, carrierChargePaise: null })).toBe(28_600);
    // booked cost ₹783.99 pre-tax = the export's amount → already pre-tax
    expect(svc.preTaxExtra({ extraPaise: 6_542, oldChargePaise: 78_399 }, { costPaise: 78_399, carrierChargePaise: null })).toBe(6_542);
    const now = new Date("2026-11-22T06:00:00Z");
    const d = svc.clientDeadline(new Date("2026-11-18T06:30:00Z"), now)!;
    expect(d.toISOString().slice(0, 10)).toBe("2026-11-24"); // courier window 18 + 8 = 26 Nov; client 2 days earlier
    expect(svc.clientDeadline(new Date("2026-11-06T06:30:00Z"), now)!.getTime()).toBe(now.getTime() + 2 * 86400_000); // courier window over: still 2 days
    expect(svc.clientDeadline(undefined, now)).toBeUndefined();
  });

  it("import end-to-end: charge from the courier's amount (GST removed), deadline set, settled rows skipped", async () => {
    const sm = { lines: [{ code: "freight", costPreTax: 97_000, markupEligible: true }], markup: { bps: 2500 }, gstBps: 1800 };
    await shipment("sh10", "22784714346650", 40_000, sm);
    await db.update(schema.shipments).set({ provider: "shipmozo", costPaise: 97_000 }).where(eq(schema.shipments.id, "sh10"));
    const r = await svc.importWeightReport(csv, { commit: true, actorUserId: STAFF });
    const row = r.rows.find((x) => x.ref === "22784714346650")!;
    expect(row).toMatchObject({ status: "ok", courierExtraPaise: 28_600 });
    expect(row.chargePaise).toBe(42_185); // ₹286.00 × 1.25 × 1.18
    expect(r.rows.find((x) => x.ref === "99999999")?.message).toMatch(/Accepted/);
    const [d] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "sh10"));
    expect(d.deadlineAt.getTime()).toBeLessThan(Date.now() + 7 * 86400_000);
    expect((d.evidence as Array<{ label: string }>)[0].label).toBe("Courier re-weigh: 53 kg");
  });
});
