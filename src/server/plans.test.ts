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
});

const P = await import("./plans");
const Q = await import("@/server/quotes/service");
const E = await import("@/server/pricing/engine");

describe("customer plans: Bronze / Silver / Gold margins", () => {
  it("Gold is the owner's per-provider margins; Silver = Gold + 10 points; Bronze = Silver + 10 points", async () => {
    const cfg = (await P.plansConfig()).value;
    expect(P.planMargins(cfg, "gold")).toMatchObject({ shipmozo: 500, velocity: 2500, delhivery_b2b: 1000, delhivery_b2c: 1000, shiporax: 3000, shiprocket: 1000, "*": 500 });
    expect(P.planMargins(cfg, "silver")).toMatchObject({ shipmozo: 1500, velocity: 3500, delhivery_b2b: 2000, shiporax: 4000, "*": 1500 });
    expect(P.planMargins(cfg, "bronze")).toMatchObject({ shipmozo: 2500, velocity: 4500, delhivery_b2c: 3000, shiporax: 5000, shiprocket: 3000, "*": 2500 });
  });
  it("accounts approved before plans keep the provider defaults (Standard); everyone else starts on Bronze", async () => {
    expect((await P.orgPlan(OLD)).plan).toBe("standard");
    expect((await P.orgPlan(PEND)).plan).toBe("bronze");
    expect(await Q.effectiveMarkup("shipmozo", "B2C", OLD)).toMatchObject({ bps: 1000, source: "provider_default" });
    expect(await Q.effectiveMarkup("velocity", "B2C", PEND)).toMatchObject({ bps: 4500, source: "plan" });
    // the website calculator (no account) is not on a plan
    expect(await Q.effectiveMarkup("shipmozo", "B2C", null)).toMatchObject({ bps: 1000, source: "provider_default" });
  });
  it("a new sign-up is on Bronze; Admin moves it to Gold; the client's own % still beats the plan", async () => {
    await db.insert(schema.orgs).values({ id: "o_new", name: "N", businessName: "New Co", kycStatus: "approved" });
    expect(await Q.effectiveMarkup("delhivery_b2c", "B2C", "o_new")).toMatchObject({ bps: 3000, source: "plan", ruleId: "plan:bronze" });
    await P.setOrgPlan("o_new", "gold", "usr_owner");
    expect(await Q.effectiveMarkup("delhivery_b2c", "B2C", "o_new")).toMatchObject({ bps: 1000, source: "plan", ruleId: "plan:gold" });
    expect(await Q.effectiveMarkup("ekart", "B2C", "o_new")).toMatchObject({ bps: 500, source: "plan" }); // any other provider: Gold "*"
    await db.insert(schema.markupRules).values({ id: "mr_own", provider: "velocity", orgId: "o_new", bps: 2000, version: 1, effectiveFrom: new Date(0) });
    expect(await Q.effectiveMarkup("velocity", "B2C", "o_new")).toMatchObject({ bps: 2000, source: "customer_override" });
  });
  it("pickMarkup: own % → plan → provider default", () => {
    const plan = { plan: "silver", margins: { shipmozo: 1500, "*": 1500 }, version: 1 };
    const rows = [{ id: "d", provider: "shipmozo:B2C", orgId: null, bps: 1000, version: 1, effectiveFrom: new Date(0) }];
    expect(E.pickMarkup(rows, "shipmozo", "B2C", "o_x", new Date(), plan)).toMatchObject({ bps: 1500, source: "plan" });
    expect(E.pickMarkup(rows, "shipmozo", "B2C", "o_x", new Date(), null)).toMatchObject({ bps: 1000, source: "provider_default" });
  });
});

describe("trial shipments and activation by recharge", () => {
  const O = "o_trial";
  let n = 0;
  const ship = async (count: number) => {
    for (let i = 0; i < count; i++) {
      n++;
      await db.insert(schema.orders).values({ id: `ord_t${n}`, orgId: O, orderNumber: `T${n}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 10_000, status: "booked", consignee: { name: "A" } });
      await db.insert(schema.shipments).values({ id: `shp_t${n}`, orgId: O, orderId: `ord_t${n}`, providerAccountId: "pa", provider: "demo", carrierCode: "x", carrierName: "X", serviceName: "X", bookingStatus: "confirmed", quoteId: "q", sellPaise: 5_000, costPaise: 4_000, chargeableWeightGrams: 500 });
    }
  };
  const recharge = async (rupees: number, at = new Date()) => {
    await db.insert(schema.ledgerEntries).values({ id: `le_${rupees}_${at.getTime()}`, walletId: `w_${O}`, kind: "recharge_credit", amountPaise: rupees * 100, idempotencyKey: `rc:${rupees}:${at.getTime()}`, balanceAfterPaise: 0, reservedAfterPaise: 0, createdAt: at });
  };
  beforeAll(async () => {
    await db.insert(schema.orgs).values({ id: O, name: "T", businessName: "Trial Co", kycStatus: "approved" });
    await db.insert(schema.wallets).values({ id: `w_${O}`, orgId: O, postedPaise: 0 });
  });

  it("Bronze: 30 trial shipments, then one recharge of ₹5,000 (any time) activates it", async () => {
    await ship(29);
    expect(await P.planBookingGate(O)).toEqual({ ok: true });
    await ship(1);
    const g = await P.planBookingGate(O);
    expect(g.ok).toBe(false);
    expect(!g.ok && g.message).toContain("₹5,000");
    await recharge(4_999);
    expect((await P.planBookingGate(O)).ok).toBe(false); // not enough in one recharge
    await recharge(5_000);
    expect(await P.planBookingGate(O)).toEqual({ ok: true });
    expect(await P.planStatus(O)).toMatchObject({ plan: "bronze", activated: true, shipmentsOnPlan: 30 });
  });
  it("Gold: trial and activation start again; only a ₹10,000 recharge made after the move counts", async () => {
    await P.setOrgPlan(O, "gold", "usr_owner");
    expect(await P.planStatus(O)).toMatchObject({ plan: "gold", trialLeft: 10, activated: false, canBook: true });
    await recharge(20_000, new Date(Date.now() - 86_400_000)); // before the move: does not count for Gold
    await ship(10);
    const g = await P.planBookingGate(O);
    expect(!g.ok && g.message).toContain("₹10,000");
    await recharge(10_000);
    expect(await P.planBookingGate(O)).toEqual({ ok: true });
  });
  it("Admin can activate a plan without the recharge", async () => {
    await P.setOrgPlan(O, "silver", "usr_owner");
    await ship(10);
    expect((await P.planBookingGate(O)).ok).toBe(false);
    await P.setPlanActivated(O, true, "usr_owner");
    expect(await P.planBookingGate(O)).toEqual({ ok: true });
  });
  it("cancelled or failed bookings do not use a trial shipment", async () => {
    await P.setOrgPlan(O, "gold", "usr_owner");
    await ship(10);
    await db.update(schema.shipments).set({ bookingStatus: "cancelled" }).where(eq(schema.shipments.id, `shp_t${n}`));
    expect(await P.planStatus(O)).toMatchObject({ trialLeft: 1, canBook: true });
  });
  it("Admin edits the plans: Gold %, the steps, trial and recharge", async () => {
    const cur = (await P.plansConfig()).value;
    await P.savePlansConfig({ ...cur, gold: { ...cur.gold, velocity: 2000 }, silverAddBps: 500, rules: { ...cur.rules, bronze: { trialShipments: 5, minRechargePaise: 2_000_00 } } }, "usr_owner");
    const next = await P.plansConfig();
    expect(next.version).toBeGreaterThan(0);
    expect(P.planMargins(next.value, "silver").velocity).toBe(2500);
    expect(P.planMargins(next.value, "bronze").velocity).toBe(3500);
    expect(await Q.effectiveMarkup("velocity", "B2C", PEND)).toMatchObject({ bps: 3500, source: "plan" });
  });
});

describe("customer chooses and activates a plan (My Plan / Recharge)", () => {
  const O = "o_self";
  let n = 0;
  const ship = async (count: number) => {
    for (let i = 0; i < count; i++) {
      n++;
      await db.insert(schema.orders).values({ id: `ord_s${n}`, orgId: O, orderNumber: `S${n}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 10_000, status: "booked", consignee: { name: "A" } });
      await db.insert(schema.shipments).values({ id: `shp_s${n}`, orgId: O, orderId: `ord_s${n}`, providerAccountId: "pa", provider: "demo", carrierCode: "x", carrierName: "X", serviceName: "X", bookingStatus: "confirmed", quoteId: "q", sellPaise: 5_000, costPaise: 4_000, chargeableWeightGrams: 500 });
    }
  };
  beforeAll(async () => {
    await db.insert(schema.orgs).values({ id: O, name: "S", businessName: "Self Co", kycStatus: "approved" });
    await db.insert(schema.wallets).values({ id: `w_${O}`, orgId: O, postedPaise: 0 });
  });

  it("a Bronze customer who used the Bronze trial can choose Gold and gets Gold's own trial", async () => {
    const bronzeTrial = (await P.plansConfig()).value.rules.bronze.trialShipments;
    await ship(bronzeTrial);
    expect((await P.planBookingGate(O)).ok).toBe(false);
    const choices = await P.planChoices(O);
    expect(choices.gold).toMatchObject({ plan: "gold", trialLeft: 10, activated: false });
    const st = await P.choosePlan(O, "gold", "usr_c");
    expect(st).toMatchObject({ plan: "gold", trialLeft: 10, canBook: true });
    expect(await Q.effectiveMarkup("shipmozo", "B2C", O)).toMatchObject({ source: "plan", ruleId: "plan:gold" });
  });
  it("switching back and forth never gives the same trial twice", async () => {
    await ship(10);
    expect((await P.planBookingGate(O)).ok).toBe(false);
    await P.choosePlan(O, "bronze", "usr_c"); // Bronze trial was used before
    expect((await P.planBookingGate(O)).ok).toBe(false);
    await P.choosePlan(O, "gold", "usr_c"); // Gold's trial continues from its first start
    expect(await P.planStatus(O)).toMatchObject({ plan: "gold", trialLeft: 0, canBook: false });
    expect((await P.planChoices(O)).silver).toMatchObject({ trialLeft: 10 }); // Silver never tried
  });
  it("a recharge of the plan's minimum after choosing it activates it", async () => {
    await db.insert(schema.ledgerEntries).values({ id: "le_self", walletId: `w_${O}`, kind: "recharge_credit", amountPaise: 10_000_00, idempotencyKey: "rc:self", balanceAfterPaise: 0, reservedAfterPaise: 0 });
    expect(await P.planStatus(O)).toMatchObject({ plan: "gold", activated: true, canBook: true });
  });
});
