import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Flat All-in plan (owner 2026-12-18) on real Postgres (PGlite + migrations) and the demo courier.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));

const A = await import("./allin");
const Q = await import("@/server/quotes/service");
const RTO = await import("@/server/rto/charges");
const { preTax, allinCost, allinPriceFor, allinCourierKey } = await import("@/lib/allin");

const ORG = "org_allin";
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "All-in", businessName: "All-in Client", kycStatus: "approved" });
  await db.insert(schema.wallets).values({ id: "w_allin", orgId: ORG, postedPaise: 1_000_000 });
  await db.insert(schema.providerAccounts).values({ id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} });
});

const req = (dest: string, pay: "prepaid" | "cod" = "prepaid", grams = 900, cod = 0) => ({ mode: "B2C" as const, direction: "forward" as const, originPincode: "249403", destinationPincode: dest, paymentType: pay, codAmount: cod, declaredValue: 100_000, packages: [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: grams }] });

describe("Flat All-in plan", () => {
  it("card from live costs, switched on per account, one price per slab and speed, COD and RTO included, never a loss", async () => {
    await expect(A.setAllinPlan(ORG, true, "staff1")).rejects.toThrow(/Work out/);
    const card = await A.recalcAllinCard({}, "staff1");
    const cell = card.cells["1000"]?.surface;
    expect(cell).toBeTruthy();
    expect(cell!.pricePaise % 100).toBe(0);
    expect(preTax(cell!.pricePaise, 1800) / cell!.basisCostPaise).toBeGreaterThanOrEqual(1.15);
    // every courier its own one price for all of India (owner 2026-12-18), +15% over its own average cost
    const dl = card.byCourier?.delhivery?.cells["1000"]?.surface, xb = card.byCourier?.xpressbees?.cells["1000"]?.surface;
    expect(dl && xb).toBeTruthy();
    expect(dl!.pricePaise).not.toBe(xb!.pricePaise);
    for (const cc of [dl!, xb!]) expect(preTax(cc.pricePaise, 1800) / cc.basisCostPaise).toBeGreaterThanOrEqual(1.15);
    for (const co of Object.values(card.byCourier!)) for (const sp of ["surface", "express"] as const) {
      const ps = ["500", "1000", "2000", "3000", "5000", "10000"].map((g) => co.cells[g]?.[sp]?.pricePaise).filter((x): x is number => x != null);
      expect([...ps].sort((a, b) => a - b)).toEqual(ps); // heavier never cheaper
    }

    // off: normal prices
    expect((await Q.getQuotes(req("302001"), ORG, { persist: false })).offers.every((o) => !o.allin)).toBe(true);
    await A.setAllinPlan(ORG, true, "staff1");
    const all = [...(await Q.getQuotes(req("302001"), ORG, { persist: false })).offers, ...(await Q.getQuotes(req("110001", "cod", 900, 100_000), ORG, { persist: false })).offers];
    expect(all.length).toBeGreaterThan(0);
    // one offer per courier and speed (the cheapest partner behind it)
    const seen = all.filter((o) => o.paymentMode !== "cod").map((o) => `${allinCourierKey(o.carrierName)}|${o.allin!.speed}`);
    expect(new Set(seen).size).toBe(seen.length);
    for (const o of all) {
      expect(o.allin).toBeTruthy();
      expect(o.allin!.slabGrams).toBe(1000);
      if (!o.allin!.remote) expect(o.total).toBe(allinPriceFor(card, o.carrierName, 1000, o.allin!.speed)!);
      expect(o.sellingSubtotal).toBeGreaterThanOrEqual(allinCost(o, card.config)); // never below forward + COD + RTO share
      expect(o.plans).toBeUndefined();
    }
    // a COD above the included amount pays only the extra
    const big = (await Q.getQuotes(req("110001", "cod", 900, 500_000), ORG, { persist: false })).offers.filter((o) => !o.allin?.remote);
    const small = all.filter((o) => o.paymentMode === "cod" && !o.allin?.remote);
    if (big.length && small.length) expect(big[0].sellingSubtotal - small[0].sellingSubtotal).toBe(Math.ceil((500_000 - card.config.codCapPaise) * card.config.codExtraBps / 10_000));
    // above the last slab: the normal price
    expect((await Q.getQuotes(req("302001", "prepaid", 12_000), ORG, { persist: false })).offers.every((o) => !o.allin)).toBe(true);
    // a hand-typed price is used at once; an empty box = not offered
    const card2 = await A.saveAllinCard({ "1000": { surface: 999, express: null } }, {}, "staff1", { xpressbees: { "1000": { surface: 888 } } });
    const o2 = (await Q.getQuotes(req("302001"), ORG, { persist: false })).offers;
    expect(o2.filter((o) => !o.allin?.remote).every((o) => o.allin!.speed === "surface" && o.total === allinPriceFor(card2, o.carrierName, 1000, "surface")!)).toBe(true);
    const x2 = o2.find((o) => o.carrierName === "Xpressbees");
    if (x2 && !x2.allin?.remote) expect(x2.total).toBe(88_800);
    expect(o2.some((o) => o.allin?.speed === "express")).toBe(false);
  });

  it("a return on the plan is never charged to the wallet", async () => {
    const priced = { gstBps: 1800, gst: 0, lines: [{ code: "freight", label: "Flat All-in", costPreTax: 9_000, markupEligible: true, sellPreTax: 12_000 }],
      allin: { slabGrams: 1000, speed: "surface", pricePaise: 14_200, codExtraPrePaise: 0, rtoReservePrePaise: 1_800, rtoCostPrePaise: 9_000 } };
    await db.insert(schema.quotes).values({ id: "q_ai1", orgId: ORG, provider: "demo", carrierCode: "demo", serviceName: "S", mode: "B2C", request: {}, priced, totalPaise: 14_200, expiresAt: new Date("2027-01-01") });
    await db.insert(schema.orders).values({ id: "o_ai1", orgId: ORG, orderNumber: "AI1", mode: "B2C", paymentType: "cod", codAmountPaise: 50_000, declaredValuePaise: 50_000, status: "booked",
      consignee: { name: "B", mobile: "9876543210", line1: "x", city: "Delhi", state: "DL", pincode: "110001" } });
    await db.insert(schema.shipments).values({ id: "s_ai1", orgId: ORG, orderId: "o_ai1", providerAccountId: "pa_demo", provider: "demo", carrierCode: "demo", carrierName: "Delhivery", serviceName: "S", awb: "AWBAI1",
      bookingStatus: "confirmed", status: "rto_delivered", quoteId: "q_ai1", sellPaise: 14_200, costPaise: 9_000, carrierChargePaise: 9_000, chargeableWeightGrams: 1000 });
    await RTO.sweepRtoCharges();
    const [rc] = await db.select().from(schema.rtoCharges).where(eq(schema.rtoCharges.shipmentId, "s_ai1"));
    expect(rc.estimatePaise).toBe(0);
    expect(rc.estimateBasis).toMatch(/Flat All-in/);
    const before = (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise;
    expect((await RTO.confirmRtoCharge("staff1", { shipmentId: "s_ai1", finalPaise: 11_000, source: "carrier_invoice", reference: "INV-AI" })).walletDeltaPaise).toBe(0);
    expect((await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise).toBe(before);
    // a Flat All-in return does not use a Forward + RTO cover pool
    expect((await RTO.rtoCoverPool(ORG)).usedPaise).toBe(0);
  });
});

describe("Named Flat plans (owner 2026-12-18): own profit %, COD / RTO included or separate", () => {
  it("a 10% plan with COD and RTO separate: courier price + flat COD charge, RTO charged on return; switch per account", async () => {
    const ORG2 = "org_plan2";
    await db.insert(schema.orgs).values({ id: ORG2, name: "P2", businessName: "Plan Two", kycStatus: "approved" });
    await db.insert(schema.wallets).values({ id: "w_p2", orgId: ORG2, postedPaise: 1_000_000 });
    const plan = await A.createAllinPlan("Flat 10 - separate", { marginBps: 1000, includeCod: false, includeRto: false }, "staff1");
    await expect(A.createAllinPlan("flat 10 - SEPARATE", {}, "staff1")).rejects.toThrow(/already exists/);
    expect(plan.config).toMatchObject({ marginBps: 1000, includeCod: false, includeRto: false });
    const first = await A.allinCard("allin");
    // same courier and slab: no COD and no RTO reserve in the price, and 10% not 15% → cheaper than the first plan
    const k = allinCourierKey("Xpressbees");
    const p10 = plan.byCourier![k].cells["1000"]!.surface!, p15 = first.byCourier![k].cells["1000"]!.surface!;
    expect(p10.pricePaise).toBeLessThan(p15.pricePaise);
    expect(p10.rtoPaise).toBeGreaterThan(0);
    expect(plan.byCourier![k].codPaise).toBeGreaterThan(0);
    expect((await A.allinPlans()).map((x) => x.name)).toEqual(["Flat All-in", "Flat 10 - separate"]);

    await A.setAllinPlan(ORG2, true, "staff1", plan.id);
    expect((await A.allinFor(ORG2))?.id).toBe(plan.id);
    const pre = (await Q.getQuotes(req("248001"), ORG2, { persist: false })).offers.filter((o) => !o.allin?.remote);
    const cod = (await Q.getQuotes(req("248001", "cod", 900, 100_000), ORG2, { persist: false })).offers.filter((o) => !o.allin?.remote);
    expect(pre.length).toBeGreaterThan(0);
    for (const o of pre) {
      expect(o.total).toBe(allinPriceFor(plan, o.carrierName, 1000, o.allin!.speed)); // exact price, nothing for COD
      expect(o.allin).toMatchObject({ planId: plan.id, rtoIncluded: false });
      expect(o.allin!.rtoSellPaise).toBeGreaterThan(0);
      expect(o.allin!.rtoReservePrePaise).toBe(0);
    }
    for (const o of cod) {
      const co = plan.byCourier![allinCourierKey(o.carrierName)];
      expect(o.total).toBe(allinPriceFor(plan, o.carrierName, 1000, o.allin!.speed)! + (co?.codPaise ?? 0));
      expect(o.sellingSubtotal).toBeGreaterThanOrEqual(allinCost(o, plan.config)); // never a loss
    }
    // the first plan's customer is unchanged; a plan with customers cannot be deleted
    await expect(A.deleteAllinPlan(plan.id!, "staff1")).rejects.toThrow(/customer/);
    await expect(A.deleteAllinPlan("allin", "staff1")).rejects.toThrow(/cannot be deleted/);

    // a return on the RTO-separate plan is charged at the plan's RTO price fixed at booking
    const o = pre[0];
    await db.insert(schema.quotes).values({ id: "q_p2", orgId: ORG2, provider: "demo", carrierCode: "demo", serviceName: "S", mode: "B2C", request: {}, priced: o, totalPaise: o.total, expiresAt: new Date("2027-01-01") });
    await db.insert(schema.orders).values({ id: "o_p2", orgId: ORG2, orderNumber: "P2", mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 50_000, status: "booked",
      consignee: { name: "B", mobile: "9876543210", line1: "x", city: "Jaipur", state: "RJ", pincode: "302001" } });
    await db.insert(schema.shipments).values({ id: "s_p2", orgId: ORG2, orderId: "o_p2", providerAccountId: "pa_demo", provider: "demo", carrierCode: "demo", carrierName: o.carrierName, serviceName: "S", awb: "AWBP2",
      bookingStatus: "confirmed", status: "rto_delivered", quoteId: "q_p2", sellPaise: o.total, costPaise: o.costPreTax, carrierChargePaise: o.costPreTax, chargeableWeightGrams: 1000 });
    await RTO.sweepRtoCharges();
    const [rc] = await db.select().from(schema.rtoCharges).where(eq(schema.rtoCharges.shipmentId, "s_p2"));
    expect(rc.estimatePaise).toBe(o.allin!.rtoSellPaise);
    expect(rc.coverPaise).toBe(0);
    expect(rc.estimateBasis).toMatch(/Flat 10 - separate/);

    // switch off, rename, then delete once nobody is on it
    await A.setAllinPlan(ORG2, false, "staff1");
    await A.renameAllinPlan(plan.id!, "Flat Ten", "staff1");
    expect((await A.allinCard(plan.id)).name).toBe("Flat Ten");
    await A.deleteAllinPlan(plan.id!, "staff1");
    expect((await A.allinPlans()).length).toBe(1);
  });
});
