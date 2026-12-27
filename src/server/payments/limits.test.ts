import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
// no plan minimum here: this file tests the first-recharges rule on its own
const planMin = { minPaise: 0, plan: null as string | null, message: null as string | null };
vi.mock("@/server/plans", () => ({ accountMinRecharge: async () => planMin }));

const { PAYMENT_DEFAULTS } = await import("@/lib/recharge");
const L = await import("./limits");

const ORG = "org_new";
let n = 0;
const add = (status: string, method = "razorpay", orgId = ORG) =>
  db.insert(schema.recharges).values({ id: `rch_${++n}`, orgId, amountPaise: 100_00, method, status, payablePaise: 100_00 });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values([{ id: ORG, name: "N", businessName: "New Traders" }, { id: "org_x", name: "X", businessName: "X Traders" }]);
});

describe("first recharges can be any amount, then ₹500 minimum", () => {
  it("a new account can recharge any amount online (from ₹1)", async () => {
    const l = await L.rechargeLimits(ORG, PAYMENT_DEFAULTS);
    expect(l.freeLeft).toBe(2);
    expect(l.online.minPaise).toBe(1_00);
    expect(l.note).toContain("first 2");
  });

  it("failed, pending and other accounts' recharges do not use up the allowance", async () => {
    await add("failed"); await add("payment_pending"); await add("cancelled"); await add("credited", "razorpay", "org_x");
    expect((await L.rechargeLimits(ORG, PAYMENT_DEFAULTS)).freeLeft).toBe(2);
  });

  it("after one credited recharge one any-amount recharge is left", async () => {
    await add("credited");
    const l = await L.rechargeLimits(ORG, PAYMENT_DEFAULTS);
    expect(l.freeLeft).toBe(1);
    expect(l.online.minPaise).toBe(1_00);
  });

  it("after two credited recharges the minimum is ₹500", async () => {
    await add("credited", "manual");
    const l = await L.rechargeLimits(ORG, PAYMENT_DEFAULTS);
    expect(l.freeLeft).toBe(0);
    expect(l.online.minPaise).toBe(500_00);
    expect(l.note).toContain("500");
  });

  it("a higher plan minimum wins after the first recharges, and is waived during them", async () => {
    planMin.minPaise = 2000_00; planMin.message = "plan says ₹2,000";
    expect((await L.rechargeLimits(ORG, PAYMENT_DEFAULTS)).online.minPaise).toBe(2000_00);
    expect((await L.rechargeLimits("org_x", { ...PAYMENT_DEFAULTS, freeRecharges: 3 })).online.minPaise).toBe(1_00);
    planMin.minPaise = 0; planMin.message = null;
  });

  it("an account with any_amount_recharge has no minimum, online or Manual UPI; others keep theirs", async () => {
    planMin.minPaise = 5000_00;
    await db.insert(schema.featureOverrides).values({ id: "fo_any", orgId: ORG, module: "any_amount_recharge", enabled: true });
    const l = await L.rechargeLimits(ORG, PAYMENT_DEFAULTS);
    expect([l.online.minPaise, l.manual.minPaise]).toEqual([1_00, 1_00]);
    expect((await L.rechargeLimits("org_x", { ...PAYMENT_DEFAULTS, freeRecharges: 0 })).manual.minPaise).toBe(5000_00);
    planMin.minPaise = 0;
  });

  it("Admin can switch the allowance off", async () => {
    expect((await L.rechargeLimits("org_x", { ...PAYMENT_DEFAULTS, freeRecharges: 0 })).online.minPaise).toBe(500_00);
  });
});
