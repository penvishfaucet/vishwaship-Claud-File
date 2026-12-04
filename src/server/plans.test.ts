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
// plans are switched off in production (owner 2026-12-04); these tests keep the dormant plan code working
vi.mock("@/lib/plans", async (orig) => ({ ...(await orig<typeof import("@/lib/plans")>()), PLANS_ON: true }));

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

describe("customer plans: Bronze / Silver / Gold / Platinum margins", () => {
  it("Platinum is the owner's per-provider margins (the old Gold); Gold = +5 points; Silver = +10; Bronze = Silver + 10", async () => {
    const cfg = (await P.plansConfig()).value;
    expect(P.planMargins(cfg, "platinum")).toMatchObject({ shipmozo: 500, velocity: 2500, delhivery_b2b: 1000, delhivery_b2c: 1000, shiporax: 3000, shiprocket: 1000, "*": 500 });
    expect(P.planMargins(cfg, "gold")).toMatchObject({ shipmozo: 1000, velocity: 3000, delhivery_b2b: 1500, shiporax: 3500, "*": 1000 });
    expect(P.planMargins(cfg, "silver")).toMatchObject({ shipmozo: 1500, velocity: 3500, delhivery_b2b: 2000, shiporax: 4000, "*": 1500 });
    expect(P.planMargins(cfg, "bronze")).toMatchObject({ shipmozo: 2500, velocity: 4500, delhivery_b2c: 3000, shiporax: 5000, shiprocket: 3000, "*": 2500 });
  });
  it("rules: Platinum 10 then ₹5,000; Gold 20 then ₹5,000; Silver 30 then ₹5,000; Bronze no condition", async () => {
    expect((await P.plansConfig()).value.rules).toEqual({
      platinum: { trialShipments: 10, minRechargePaise: 5_000_00 }, gold: { trialShipments: 20, minRechargePaise: 5_000_00 }, silver: { trialShipments: 30, minRechargePaise: 5_000_00 }, bronze: { trialShipments: 0, minRechargePaise: 0 },
    });
  });
  it("accounts approved before plans keep the provider defaults (Standard); everyone else gets Bronze by default", async () => {
    expect((await P.orgPlan(OLD)).plan).toBe("standard");
    expect((await P.orgPlan(PEND)).plan).toBe("bronze");
    expect((await P.planBook(OLD)).offered).toBe(false);
    expect(await Q.effectiveMarkup("shipmozo", "B2C", OLD)).toMatchObject({ bps: 1000, source: "provider_default" });
    expect(await Q.effectiveMarkup("velocity", "B2C", PEND)).toMatchObject({ bps: 4500, source: "plan" });
  });
  it("the client's own % beats the plan and turns off the plan choice", async () => {
    await db.insert(schema.orgs).values({ id: "o_own", name: "N", businessName: "Own Co", kycStatus: "approved" });
    await db.insert(schema.markupRules).values({ id: "mr_own", provider: "velocity", orgId: "o_own", bps: 2000, version: 1, effectiveFrom: new Date(0) });
    expect(await Q.effectiveMarkup("velocity", "B2C", "o_own")).toMatchObject({ bps: 2000, source: "customer_override" });
    expect((await P.planBook("o_own")).offered).toBe(false);
  });
  it("pickMarkup: own % → plan → provider default", () => {
    const plan = { plan: "silver", margins: { shipmozo: 1500, "*": 1500 }, version: 1 };
    const rows = [{ id: "d", provider: "shipmozo:B2C", orgId: null, bps: 1000, version: 1, effectiveFrom: new Date(0) }];
    expect(E.pickMarkup(rows, "shipmozo", "B2C", "o_x", new Date(), plan)).toMatchObject({ bps: 1500, source: "plan" });
    expect(E.pickMarkup(rows, "shipmozo", "B2C", "o_x", new Date(), null)).toMatchObject({ bps: 1000, source: "provider_default" });
  });
});

describe("every courier priced at Bronze / Silver / Gold / Platinum", () => {
  it("website calculator (no account): four prices, Platinum lowest, nothing saved for the plan prices", async () => {
    const { offers } = await Q.getQuotes(req, null, { withPlans: true, persist: false });
    expect(offers.length).toBeGreaterThan(0);
    const o = offers[0];
    expect(Object.keys(o.plans ?? {}).sort()).toEqual(["bronze", "gold", "platinum", "silver"]);
    expect(o.plans!.platinum!.total).toBeLessThan(o.plans!.gold!.total);
    expect(o.plans!.gold!.total).toBeLessThan(o.plans!.silver!.total);
    expect(o.plans!.silver!.total).toBeLessThan(o.plans!.bronze!.total);
    expect(o.plans!.gold!.plan).toBe("gold");
    expect(await P.planInfo(null)).toMatchObject({ platinum: { trialShipments: 10, minRechargePaise: 5_000_00 }, gold: { trialShipments: 20, minRechargePaise: 5_000_00 }, bronze: { minRechargePaise: 0 } });
  });
  it("a customer: each plan price is its own saved quote carrying its plan", async () => {
    await db.insert(schema.orgs).values({ id: "o_q", name: "Q", businessName: "Quote Co", kycStatus: "approved" });
    const { offers } = await Q.getQuotes(req, "o_q", { withPlans: true });
    const o = offers[0];
    expect(o.plan).toBe("bronze"); // nothing active yet: the default price is Bronze
    for (const k of ["bronze", "silver", "gold", "platinum"] as const) {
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
  const quoteFor = async (plan: import("@/lib/plans").PlanKey) => (await Q.getQuotes(req, O, { plan })).offers[0].quoteId;
  const ship = async (plan: import("@/lib/plans").PlanKey, count: number) => {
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

  it("Platinum: 10 shipments on any recharge, then recharges of ₹5,000 or more — other plans stay open meanwhile", async () => {
    await recharge(500);
    expect((await P.accountMinRecharge(O)).minPaise).toBe(0); // ₹500 recharges are fine during the trial
    await ship("platinum", 9);
    expect(await P.planBookingGate(O, "platinum")).toEqual({ ok: true });
    expect((await P.planBook(O)).plans.platinum).toMatchObject({ used: 9, trialLeft: 1, activated: false, canBook: true });
    await ship("platinum", 1);
    const g = await P.planBookingGate(O, "platinum");
    expect(!g.ok && g.message).toContain("₹5,000");
    // from now on every recharge on this account must be ₹5,000 or more
    expect(await P.accountMinRecharge(O)).toMatchObject({ minPaise: 5_000_00, plan: "platinum" });
    expect((await P.accountMinRecharge(O)).message).toContain("₹5,000");
    expect(await P.planBookingGate(O, "gold")).toEqual({ ok: true }); // Gold's own 20 untouched
    expect(await P.planBookingGate(O, "silver")).toEqual({ ok: true }); // Silver's own 30 untouched
    expect(await P.planBookingGate(O, "bronze")).toEqual({ ok: true }); // Bronze: no condition
    expect((await P.planBook(O)).plans.silver).toMatchObject({ used: 0, trialLeft: 30 });
    await recharge(4_999);
    expect((await P.planBookingGate(O, "platinum")).ok).toBe(false);
    await recharge(5_000);
    expect(await P.planBookingGate(O, "platinum")).toEqual({ ok: true });
    expect((await P.planBook(O)).plans.platinum).toMatchObject({ activated: true, activatedBy: "recharge" });
  });
  it("the ₹5,000 recharge also meets Gold's and Silver's ₹5,000; the best active plan is the badge and the default", async () => {
    const b = await P.planBook(O);
    expect(b.plans.gold).toMatchObject({ activated: true });
    expect(b.plans.silver).toMatchObject({ activated: true });
    expect(b.defaultPlan).toBe("platinum");
    expect(await P.accountPlanBadge(O)).toBe("platinum");
    expect(await Q.effectiveMarkup("delhivery_b2c", "B2C", O)).toMatchObject({ bps: 1000, source: "plan", ruleId: "plan:platinum" });
  });
  it("Gold (new, between Silver and Platinum): 20 trial shipments, then ₹5,000", async () => {
    const G = "o_gold";
    await db.insert(schema.orgs).values({ id: G, name: "G", businessName: "Gold Co", kycStatus: "approved" });
    const quoteId = (await Q.getQuotes(req, G, { plan: "gold" })).offers[0].quoteId;
    for (let i = 0; i < 20; i++) {
      await db.insert(schema.orders).values({ id: `ord_g${i}`, orgId: G, orderNumber: `G${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 10_000, status: "booked", consignee: { name: "A" } });
      await db.insert(schema.shipments).values({ id: `shp_g${i}`, orgId: G, orderId: `ord_g${i}`, providerAccountId: "pa_demo", provider: "demo", carrierCode: "x", carrierName: "X", serviceName: "X", bookingStatus: "confirmed", quoteId, sellPaise: 5_000, costPaise: 4_000, chargeableWeightGrams: 500 });
    }
    expect((await P.planBook(G)).plans.gold).toMatchObject({ used: 20, trialLeft: 0, canBook: false });
    expect(await P.accountMinRecharge(G)).toMatchObject({ minPaise: 5_000_00, plan: "gold" });
    expect(await P.planBookingGate(G, "platinum")).toEqual({ ok: true });
  });
  it("Admin sets an account's plan: open without the recharge, shown as the badge; Bronze clears it", async () => {
    const A = "o_admin_set";
    await db.insert(schema.orgs).values({ id: A, name: "A", businessName: "Admin Set Co", kycStatus: "approved" });
    expect(await P.accountPlanBadge(A)).toBe("bronze");
    await P.setStaffPlan(A, "gold", "usr_owner");
    let b = await P.planBook(A);
    expect(b).toMatchObject({ defaultPlan: "gold", staffPlan: "gold" });
    expect(b.plans.gold).toMatchObject({ activated: true, activatedBy: "staff" });
    expect(b.plans.platinum.activated).toBe(false);
    expect(await Q.effectiveMarkup("velocity", "B2C", A)).toMatchObject({ bps: 3000, source: "plan" }); // Platinum 25% + 5
    await P.setStaffPlan(A, "platinum", "usr_owner"); // replaces Gold
    b = await P.planBook(A);
    expect(b).toMatchObject({ defaultPlan: "platinum", staffPlan: "platinum" });
    expect(b.plans.gold.activatedBy).toBe(null);
    await P.setStaffPlan(A, "bronze", "usr_owner");
    expect(await P.planBook(A)).toMatchObject({ defaultPlan: "bronze", staffPlan: null });
    // a Standard account is put back on the plans
    await P.setOrgPlanMode(A, "standard", "usr_owner");
    expect(await P.accountPlanBadge(A)).toBe(null);
    await P.setStaffPlan(A, "silver", "usr_owner");
    expect(await P.accountPlanBadge(A)).toBe("silver");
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
    const quoteId = (await Q.getQuotes(req, C, { plan: "platinum" })).offers[0].quoteId;
    await db.insert(schema.orders).values({ id: "ord_c1", orgId: C, orderNumber: "C1", mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 10_000, status: "booked", consignee: { name: "A" } });
    await db.insert(schema.shipments).values({ id: "shp_c1", orgId: C, orderId: "ord_c1", providerAccountId: "pa_demo", provider: "demo", carrierCode: "x", carrierName: "X", serviceName: "X", bookingStatus: "cancelled", quoteId, sellPaise: 5_000, costPaise: 4_000, chargeableWeightGrams: 500 });
    expect((await P.planBook(C)).plans.platinum).toMatchObject({ used: 0, trialLeft: 10 });
  });
  it("first version's settings carry over: an old Gold staff activation is now Platinum", async () => {
    const L = "o_legacy";
    await db.insert(schema.orgs).values({ id: L, name: "L", businessName: "Legacy Co", kycStatus: "approved" });
    await db.insert(schema.orgSettings).values({ orgId: L, key: "plan", value: { plan: "gold", activatedAt: "2026-12-02T10:00:00.000Z" } });
    expect((await P.planBook(L)).plans.platinum).toMatchObject({ activated: true, activatedBy: "staff" });
    await P.setOrgPlanMode(L, "standard", "usr_owner");
    expect((await P.orgPlan(L)).plan).toBe("standard");
  });
  it("Admin edits the plans: Platinum %, the steps, trial and recharge", async () => {
    const cur = (await P.plansConfig()).value;
    await P.savePlansConfig({ ...cur, platinum: { ...cur.platinum, velocity: 2000 }, silverAddBps: 500, rules: { ...cur.rules, silver: { trialShipments: 5, minRechargePaise: 2_000_00 } } }, "usr_owner");
    const next = await P.plansConfig();
    expect(next.version).toBeGreaterThan(0);
    expect(P.planMargins(next.value, "gold").velocity).toBe(2500);
    expect(P.planMargins(next.value, "silver").velocity).toBe(2500);
    expect(P.planMargins(next.value, "bronze").velocity).toBe(3500);
    expect(next.value.rules.silver).toEqual({ trialShipments: 5, minRechargePaise: 2_000_00 });
    expect(await Q.effectiveMarkup("velocity", "B2C", PEND)).toMatchObject({ bps: 3500, source: "plan" });
  });
});

const readSql = async (f: string) => (await import("node:fs")).readFileSync(`./migrations/${f}`, "utf8").replace(/^--.*$/gm, "").replace(/--> statement-breakpoint/g, "");
const storedPlans = async () => (await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, "customer_plans")))[0].value as Record<string, unknown> & { rules: Record<string, unknown> };

describe("migration 0065: saved plan conditions move to the per-shipment rules", () => {
  it("keeps the saved margins and replaces only the conditions (replayed on the three-plan shape it was written for)", async () => {
    const cur = (await P.plansConfig()).value;
    // the shape before the four plans: "gold" held what is now Platinum
    const old = { gold: cur.platinum, silverAddBps: cur.silverAddBps, bronzeAddBps: cur.bronzeAddBps, rules: { gold: cur.rules.platinum, silver: cur.rules.silver, bronze: cur.rules.bronze }, launchedAt: cur.launchedAt };
    await db.update(schema.pricingSettings).set({ value: old }).where(eq(schema.pricingSettings.key, "customer_plans"));
    await client.exec(await readSql("0065_plan_rules_per_shipment.sql"));
    const cfg = (await P.plansConfig()).value; // read through the old-shape fallback
    expect(cfg.platinum.velocity).toBe(2000); // the margin saved above stays
    expect(cfg.rules.platinum).toEqual({ trialShipments: 10, minRechargePaise: 10_000_00 });
    expect(cfg.rules.silver).toEqual({ trialShipments: 30, minRechargePaise: 5_000_00 });
  });
});

describe("migration 0066: every account on the plans; Gold (now Platinum) then ₹5,000", () => {
  it("moves Standard accounts onto the plans (keeping staff activations) and sets the old Gold's minimum to ₹5,000", async () => {
    await db.insert(schema.orgs).values({ id: "o_std2", name: "S2", businessName: "Std Two", kycStatus: "approved" });
    await db.insert(schema.orgSettings).values({ orgId: "o_std2", key: "plan", value: { mode: "standard", activated: { silver: "2026-12-03T00:00:00.000Z" } } });
    expect((await P.orgPlan(OLD)).plan).toBe("standard");
    await client.exec(await readSql("0066_plans_for_all_accounts.sql"));
    expect((await P.planBook(OLD)).offered).toBe(true);
    expect((await P.orgPlan(OLD)).plan).toBe("bronze");
    expect((await P.planBook("o_std2")).plans.silver).toMatchObject({ activated: true, activatedBy: "staff" });
    expect((await P.plansConfig()).value.rules.platinum).toEqual({ trialShipments: 10, minRechargePaise: 5_000_00 });
    const [a] = await db.select().from(schema.auditLog).where(eq(schema.auditLog.orgId, OLD));
    expect(a).toMatchObject({ action: "plan.mode", actorKind: "system" });
  });
});

describe("migration 0067: four plans — the old Gold becomes Platinum, a new Gold in between", () => {
  it("moves the saved margins, rules, staff activations and the plan on past quotes from gold to platinum", async () => {
    const M = "o_mig67";
    await db.insert(schema.orgs).values({ id: M, name: "M", businessName: "Mig Co", kycStatus: "approved" });
    await db.insert(schema.orgSettings).values({ orgId: M, key: "plan", value: { mode: "plans", activated: { gold: "2026-12-03T00:00:00.000Z", silver: "2026-12-03T00:00:00.000Z" } } });
    const quoteId = (await Q.getQuotes(req, M, { plan: "platinum" })).offers[0].quoteId;
    await client.exec(`update quotes set priced = jsonb_set(priced, '{plan}', '"gold"') where id = '${quoteId}'`); // booked before the change
    await db.insert(schema.orders).values({ id: "ord_m1", orgId: M, orderNumber: "M1", mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 10_000, status: "booked", consignee: { name: "A" } });
    await db.insert(schema.shipments).values({ id: "shp_m1", orgId: M, orderId: "ord_m1", providerAccountId: "pa_demo", provider: "demo", carrierCode: "x", carrierName: "X", serviceName: "X", bookingStatus: "confirmed", quoteId, sellPaise: 5_000, costPaise: 4_000, chargeableWeightGrams: 500 });
    expect((await storedPlans()).gold).toBeDefined(); // still the old shape here (from the replays above)
    await client.exec(await readSql("0067_four_plans_platinum.sql"));
    const v = await storedPlans();
    expect(v.gold).toBeUndefined();
    expect(v).toMatchObject({ goldAddBps: 500, platinum: { velocity: 2000 } });
    expect(v.rules).toMatchObject({ platinum: { trialShipments: 10, minRechargePaise: 5_000_00 }, gold: { trialShipments: 20, minRechargePaise: 5_000_00 }, silver: { trialShipments: 30 } });
    const b = await P.planBook(M);
    expect(b.plans.platinum).toMatchObject({ activated: true, activatedBy: "staff", used: 1 });
    expect(b.plans.gold).toMatchObject({ activated: false, used: 0, trialLeft: 20 });
    expect(b.plans.silver.activatedBy).toBe("staff");
    expect(b).toMatchObject({ defaultPlan: "platinum", staffPlan: "platinum" });
  });
});
