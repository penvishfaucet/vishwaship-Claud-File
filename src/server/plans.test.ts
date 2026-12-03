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
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));

const OLD = "o_old_approved", PEND = "o_old_pending";
beforeAll(async () => {
  // accounts that exist before migration 0064: the approved one keeps its prices ("standard")
  await migrate(db, { migrationsFolder: "./migrations" }); // all migrations; 0064 runs on an empty orgs table here
  await db.insert(schema.orgs).values([
    { id: OLD, name: "Old", businessName: "Old Approved", kycStatus: "approved" },
    { id: PEND, name: "Pend", businessName: "Old Pending", kycStatus: "pending" },
  ]);
  // run 0064's statement again now that the accounts exist (it is idempotent: ON CONFLICT DO NOTHING)
  const sql = (await import("node:fs")).readFileSync("./migrations/0064_customer_plans.sql", "utf8").replace(/^--.*$/gm, "");
  await client.exec(sql);
  await db.insert(schema.providerAccounts).values({ id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} });
});

const P = await import("./plans");
const Q = await import("@/server/quotes/service");
const E = await import("@/server/pricing/engine");

const req = { mode: "B2C" as const, originPincode: "122001", destinationPincode: "110001", paymentType: "prepaid" as const, codAmount: 0, declaredValue: 100000, packages: [{ count: 1, lengthMm: 220, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] };

describe("customer plans: Bronze / Silver / Gold margins", () => {
  it("Gold is the owner's per-provider margins; Silver = Gold + 10 points; Bronze = Silver + 10 points", async () => {
    const cfg = (await P.plansConfig()).value;
    expect(P.planMargins(cfg, "gold")).toMatchObject({ shipmozo: 500, velocity: 2500, delhivery_b2b: 1000, delhivery_b2c: 1000, shiporax: 3000, shiprocket: 1000, "*": 500 });
    expect(P.planMargins(cfg, "silver")).toMatchObject({ shipmozo: 1500, velocity: 3500, delhivery_b2b: 2000, shiporax: 4000, "*": 1500 });
    expect(P.planMargins(cfg, "bronze")).toMatchObject({ shipmozo: 2500, velocity: 4500, delhivery_b2c: 3000, shiporax: 5000, shiprocket: 3000, "*": 2500 });
  });
  it("rules: Gold 10 then ₹5,000; Silver 30 then ₹5,000; Bronze no condition", async () => {
    expect((await P.plansConfig()).value.rules).toEqual({
      gold: { trialShipments: 10, minRechargePaise: 5_000_00 }, silver: { trialShipments: 30, minRechargePaise: 5_000_00 }, bronze: { trialShipments: 0, minRechargePaise: 0 },
    });
  });
  it("accounts approved before plans keep the provider defaults (Standard); everyone else gets Bronze by default", async () => {
    expect((await P.orgPlan(OLD)).plan).toBe("standard");
    expect((await P.orgPlan(PEND)).plan).toBe("bronze");
    expect((await P.planBook(OLD)).offered).toBe(false);
    expect(await Q.effectiveMarkup("shipmozo", "B2C", OLD)).toMatchObject({ bps: 1000, source: "provider_default" });
    expect(await Q.effectiveMarkup("velocity", "B2C", PEND)).toMatchObject({ bps: 4500, source: "plan" });
  });
  it("the client's own % stays their price, and the three plans are offered next to it", async () => {
    await db.insert(schema.orgs).values({ id: "o_own", name: "N", businessName: "Own Co", kycStatus: "approved" });
    await db.insert(schema.markupRules).values({ id: "mr_own", provider: "*", orgId: "o_own", bps: 1200, version: 1, effectiveFrom: new Date(0) });
    expect(await Q.effectiveMarkup("velocity", "B2C", "o_own")).toMatchObject({ bps: 1200, source: "customer_override" });
    const b = await P.planBook("o_own");
    expect(b).toMatchObject({ offered: true, personal: true });
    const { offers } = await Q.getQuotes(req, "o_own", { withPlans: true });
    const o = offers[0];
    expect(o.plan).toBeUndefined(); // main price = their own %
    expect(Object.keys(o.plans ?? {}).sort()).toEqual(["bronze", "gold", "silver"]);
    expect(new Set([o.quoteId, o.plans!.bronze!.quoteId, o.plans!.silver!.quoteId, o.plans!.gold!.quoteId]).size).toBe(4); // each bookable on its own
    expect(o.plans!.gold!.total).toBeLessThan(o.plans!.bronze!.total);
  });
  it("pickMarkup: own % → plan → provider default", () => {
    const plan = { plan: "silver", margins: { shipmozo: 1500, "*": 1500 }, version: 1 };
    const rows = [{ id: "d", provider: "shipmozo:B2C", orgId: null, bps: 1000, version: 1, effectiveFrom: new Date(0) }];
    expect(E.pickMarkup(rows, "shipmozo", "B2C", "o_x", new Date(), plan)).toMatchObject({ bps: 1500, source: "plan" });
    expect(E.pickMarkup(rows, "shipmozo", "B2C", "o_x", new Date(), null)).toMatchObject({ bps: 1000, source: "provider_default" });
  });
});

describe("every courier priced at Bronze / Silver / Gold", () => {
  it("website calculator (no account): three prices, Gold lowest, nothing saved for the plan prices", async () => {
    const { offers } = await Q.getQuotes(req, null, { withPlans: true, persist: false });
    expect(offers.length).toBeGreaterThan(0);
    const o = offers[0];
    expect(Object.keys(o.plans ?? {}).sort()).toEqual(["bronze", "gold", "silver"]);
    expect(o.plans!.gold!.total).toBeLessThan(o.plans!.silver!.total);
    expect(o.plans!.silver!.total).toBeLessThan(o.plans!.bronze!.total);
    expect(o.plans!.gold!.plan).toBe("gold");
    expect(await P.planInfo(null)).toMatchObject({ gold: { trialShipments: 10, minRechargePaise: 5_000_00 }, bronze: { minRechargePaise: 0 } });
  });
  it("a customer: each plan price is its own saved quote carrying its plan", async () => {
    await db.insert(schema.orgs).values({ id: "o_q", name: "Q", businessName: "Quote Co", kycStatus: "approved" });
    const { offers } = await Q.getQuotes(req, "o_q", { withPlans: true });
    const o = offers[0];
    expect(o.plan).toBe("bronze"); // nothing active yet: the default price is Bronze
    for (const k of ["bronze", "silver", "gold"] as const) {
      const [row] = await db.select().from(schema.quotes).where(eq(schema.quotes.id, o.plans![k]!.quoteId));
      expect((row.priced as { plan?: string }).plan).toBe(k);
      expect(row.totalPaise).toBe(o.plans![k]!.total);
    }
  });
  it("Standard accounts get one price, no plan choice", async () => {
    const { offers } = await Q.getQuotes(req, OLD, { withPlans: true, persist: false });
    expect(offers[0].plans).toBeUndefined();
  });
});

describe("countdown per plan, chosen per shipment", () => {
  const O = "o_trial";
  let n = 0;
  const quoteFor = async (plan: "bronze" | "silver" | "gold") => (await Q.getQuotes(req, O, { plan })).offers[0].quoteId;
  const ship = async (plan: "bronze" | "silver" | "gold", count: number) => {
    const quoteId = await quoteFor(plan);
    for (let i = 0; i < count; i++) {
      n++;
      await db.insert(schema.orders).values({ id: `ord_t${n}`, orgId: O, orderNumber: `T${n}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 10_000, status: "booked", consignee: { name: "A" } });
      await db.insert(schema.shipments).values({ id: `shp_t${n}`, orgId: O, orderId: `ord_t${n}`, providerAccountId: "pa_demo", provider: "demo", carrierCode: "x", carrierName: "X", serviceName: "X", bookingStatus: "confirmed", quoteId, sellPaise: 5_000, costPaise: 4_000, chargeableWeightGrams: 500 });
    }
  };
  const recharge = async (rupees: number) => {
    const at = new Date();
    await db.insert(schema.ledgerEntries).values({ id: `le_${rupees}_${at.getTime()}`, walletId: `w_${O}`, kind: "recharge_credit", amountPaise: rupees * 100, idempotencyKey: `rc:${rupees}:${at.getTime()}`, balanceAfterPaise: 0, reservedAfterPaise: 0, createdAt: at });
  };
  beforeAll(async () => {
    await db.insert(schema.orgs).values({ id: O, name: "T", businessName: "Trial Co", kycStatus: "approved" });
    await db.insert(schema.wallets).values({ id: `w_${O}`, orgId: O, postedPaise: 0 });
  });

  it("Gold: 10 shipments on any recharge, then recharges of ₹5,000 or more — other plans stay open meanwhile", async () => {
    await recharge(500);
    expect((await P.accountMinRecharge(O)).minPaise).toBe(0); // ₹500 recharges are fine during the trial
    await ship("gold", 9);
    expect(await P.planBookingGate(O, "gold")).toEqual({ ok: true });
    expect((await P.planBook(O)).plans.gold).toMatchObject({ used: 9, trialLeft: 1, activated: false, canBook: true });
    await ship("gold", 1);
    const g = await P.planBookingGate(O, "gold");
    expect(!g.ok && g.message).toContain("₹5,000");
    // from now on every recharge on this account must be ₹5,000 or more
    expect(await P.accountMinRecharge(O)).toMatchObject({ minPaise: 5_000_00, plan: "gold" });
    expect((await P.accountMinRecharge(O)).message).toContain("₹5,000");
    expect(await P.planBookingGate(O, "silver")).toEqual({ ok: true }); // Silver's own 30 untouched
    expect(await P.planBookingGate(O, "bronze")).toEqual({ ok: true }); // Bronze: no condition
    expect((await P.planBook(O)).plans.silver).toMatchObject({ used: 0, trialLeft: 30 });
    await recharge(4_999);
    expect((await P.planBookingGate(O, "gold")).ok).toBe(false);
    await recharge(5_000);
    expect(await P.planBookingGate(O, "gold")).toEqual({ ok: true });
    expect((await P.planBook(O)).plans.gold).toMatchObject({ activated: true, activatedBy: "recharge" });
  });
  it("the ₹5,000 recharge also meets Silver's ₹5,000; the best active plan is the default for automatic bookings", async () => {
    const b = await P.planBook(O);
    expect(b.plans.silver).toMatchObject({ activated: true });
    expect(b.defaultPlan).toBe("gold");
    expect(await Q.effectiveMarkup("delhivery_b2c", "B2C", O)).toMatchObject({ bps: 1000, source: "plan", ruleId: "plan:gold" });
  });
  it("Silver: 30 shipments, then ₹5,000; Admin can activate without the recharge", async () => {
    const S = "o_silver";
    await db.insert(schema.orgs).values({ id: S, name: "S", businessName: "Silver Co", kycStatus: "approved" });
    const quoteId = (await Q.getQuotes(req, S, { plan: "silver" })).offers[0].quoteId;
    for (let i = 0; i < 30; i++) {
      await db.insert(schema.orders).values({ id: `ord_s${i}`, orgId: S, orderNumber: `S${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 10_000, status: "booked", consignee: { name: "A" } });
      await db.insert(schema.shipments).values({ id: `shp_s${i}`, orgId: S, orderId: `ord_s${i}`, providerAccountId: "pa_demo", provider: "demo", carrierCode: "x", carrierName: "X", serviceName: "X", bookingStatus: "confirmed", quoteId, sellPaise: 5_000, costPaise: 4_000, chargeableWeightGrams: 500 });
    }
    const g = await P.planBookingGate(S, "silver");
    expect(!g.ok && g.message).toContain("₹5,000");
    await P.setPlanActivated(S, "silver", true, "usr_owner");
    expect(await P.planBookingGate(S, "silver")).toEqual({ ok: true });
    expect((await P.planBook(S)).plans.silver.activatedBy).toBe("staff");
    await P.setPlanActivated(S, "silver", false, "usr_owner");
    expect((await P.planBookingGate(S, "silver")).ok).toBe(false);
  });
  it("cancelled or failed bookings do not use a trial shipment", async () => {
    const C = "o_cancel";
    await db.insert(schema.orgs).values({ id: C, name: "C", businessName: "Cancel Co", kycStatus: "approved" });
    const quoteId = (await Q.getQuotes(req, C, { plan: "gold" })).offers[0].quoteId;
    await db.insert(schema.orders).values({ id: "ord_c1", orgId: C, orderNumber: "C1", mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 10_000, status: "booked", consignee: { name: "A" } });
    await db.insert(schema.shipments).values({ id: "shp_c1", orgId: C, orderId: "ord_c1", providerAccountId: "pa_demo", provider: "demo", carrierCode: "x", carrierName: "X", serviceName: "X", bookingStatus: "cancelled", quoteId, sellPaise: 5_000, costPaise: 4_000, chargeableWeightGrams: 500 });
    expect((await P.planBook(C)).plans.gold).toMatchObject({ used: 0, trialLeft: 10 });
  });
  it("first version's settings carry over: an old staff activation stays on that plan", async () => {
    const L = "o_legacy";
    await db.insert(schema.orgs).values({ id: L, name: "L", businessName: "Legacy Co", kycStatus: "approved" });
    await db.insert(schema.orgSettings).values({ orgId: L, key: "plan", value: { plan: "gold", activatedAt: "2026-12-02T10:00:00.000Z" } });
    expect((await P.planBook(L)).plans.gold).toMatchObject({ activated: true, activatedBy: "staff" });
    await P.setOrgPlanMode(L, "standard", "usr_owner");
    expect((await P.orgPlan(L)).plan).toBe("standard");
  });
  it("Admin edits the plans: Gold %, the steps, trial and recharge", async () => {
    const cur = (await P.plansConfig()).value;
    await P.savePlansConfig({ ...cur, gold: { ...cur.gold, velocity: 2000 }, silverAddBps: 500, rules: { ...cur.rules, silver: { trialShipments: 5, minRechargePaise: 2_000_00 } } }, "usr_owner");
    const next = await P.plansConfig();
    expect(next.version).toBeGreaterThan(0);
    expect(P.planMargins(next.value, "silver").velocity).toBe(2500);
    expect(P.planMargins(next.value, "bronze").velocity).toBe(3500);
    expect(next.value.rules.silver).toEqual({ trialShipments: 5, minRechargePaise: 2_000_00 });
    expect(await Q.effectiveMarkup("velocity", "B2C", PEND)).toMatchObject({ bps: 3500, source: "plan" });
  });
});

describe("migration 0065: saved plan conditions move to the per-shipment rules", () => {
  it("keeps the saved margins and replaces only the conditions", async () => {
    const sql = (await import("node:fs")).readFileSync("./migrations/0065_plan_rules_per_shipment.sql", "utf8").replace(/^--.*$/gm, "").replace(/--> statement-breakpoint/g, "");
    await client.exec(sql);
    const cfg = (await P.plansConfig()).value;
    expect(cfg.gold.velocity).toBe(2000); // the margin saved above stays
    expect(cfg.rules).toEqual({ gold: { trialShipments: 10, minRechargePaise: 10_000_00 }, silver: { trialShipments: 30, minRechargePaise: 5_000_00 }, bronze: { trialShipments: 0, minRechargePaise: 0 } });
  });
});

describe("migration 0066: every account on the plans; Gold then ₹5,000", () => {
  it("moves Standard accounts onto the plans (keeping staff activations) and sets Gold's minimum to ₹5,000", async () => {
    await db.insert(schema.orgs).values({ id: "o_std2", name: "S2", businessName: "Std Two", kycStatus: "approved" });
    await db.insert(schema.orgSettings).values({ orgId: "o_std2", key: "plan", value: { mode: "standard", activated: { silver: "2026-12-03T00:00:00.000Z" } } });
    expect((await P.orgPlan(OLD)).plan).toBe("standard");
    const sql = (await import("node:fs")).readFileSync("./migrations/0066_plans_for_all_accounts.sql", "utf8").replace(/^--.*$/gm, "").replace(/--> statement-breakpoint/g, "");
    await client.exec(sql);
    expect((await P.planBook(OLD)).offered).toBe(true);
    expect((await P.orgPlan(OLD)).plan).toBe("bronze");
    expect((await P.planBook("o_std2")).plans.silver).toMatchObject({ activated: true, activatedBy: "staff" });
    expect((await P.plansConfig()).value.rules.gold).toEqual({ trialShipments: 10, minRechargePaise: 5_000_00 });
    const [a] = await db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, OLD));
    expect(a).toMatchObject({ action: "plan.mode", actorKind: "system" });
  });
});
