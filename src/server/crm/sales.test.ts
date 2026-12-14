import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real SQL on in-memory PGlite.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/jobs/runner", () => ({ enqueue: async () => {} }));

const sales = await import("./sales");
const leads = await import("./leads");
const { pnlByOrg } = await import("@/server/finance/pnl");

const NOW = new Date("2026-12-20T06:00:00Z");
const day = (n: number) => new Date(NOW.getTime() - n * 86400_000);
async function ship(org: string, i: number, sell: number, cost: number, extra: Partial<typeof schema.shipments.$inferInsert> = {}) {
  await db.insert(schema.orders).values({ id: `o_${org}_${i}`, orgId: org, orderNumber: `N${org}${i}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1000, consignee: { name: "x" }, status: "booked" });
  await db.insert(schema.shipments).values({ id: `s_${org}_${i}`, orgId: org, orderId: `o_${org}_${i}`, providerAccountId: "pa", provider: "demo", carrierCode: "demo", carrierName: "Demo", serviceName: "S",
    awb: `A${org}${i}`, bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: sell, costPaise: cost, chargeableWeightGrams: 500, createdAt: day(12), deliveredAt: day(9), ...extra });
}
const staff = (id: string, name: string, role: "sales" | "owner") => db.insert(schema.users).values({ id, kind: "staff", name, email: `${id}@example.test`, staffRole: role });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.providerAccounts).values({ id: "pa", adapter: "demo", category: "shipping", label: "Demo", status: "enabled" });
  await staff("u_owner", "Owner", "owner"); await staff("u_ravi", "Ravi", "sales"); await staff("u_sonu", "Sonu", "sales");
  await db.insert(schema.orgs).values([{ id: "c1", name: "Asha Sarees", businessName: "Asha Sarees" }, { id: "c2", name: "Walk In", businessName: "Walk In" }]);
  await db.insert(schema.wallets).values([{ id: "w1", orgId: "c1" }, { id: "w2", orgId: "c2" }]);
});

describe("sales commission", () => {
  it("share of profit, never on a loss", () => {
    expect(sales.shareFor(1_000, 1_000)).toBe(100);
    expect(sales.shareFor(-500, 1_000)).toBe(0);
    expect(sales.shareFor(1_000, 0)).toBe(0);
    // owner 2026-12-11: % of freight (executive 0.5%, manager 1%) + optional profit share, never more than the profit
    expect(sales.SALES_DEFAULT).toMatchObject({ freightBps: 50, mgrFreightBps: 100 });
    expect(sales.commissionFor(40_000, 4_000, 50, 0)).toBe(200); // ₹400 freight, ₹40 profit → ₹2
    expect(sales.commissionFor(40_000, 4_000, 100, 0)).toBe(400); // manager 1% → ₹4
    expect(sales.commissionFor(40_000, 100, 100, 0)).toBe(100); // capped at the ₹1 profit
    expect(sales.commissionFor(40_000, 0, 100, 0)).toBe(0); // no profit, nothing
    expect(sales.commissionFor(40_000, -500, 100, 0)).toBe(0); // loss, nothing
    expect(sales.commissionFor(40_000, 4_000, 50, 1_000)).toBe(600); // + 10% of profit
    expect(sales.termsFor({ shareBps: 2_000, bonusPaise: null, months: null }, { ...sales.SALES_DEFAULT, shareBps: 1_000, bonusPaise: 5_000 })).toEqual({ shareBps: 2_000, bonusPaise: 5_000, months: 3 });
  });

  it("new leads go to the sales team in turn only when Sales360's assignment rules are on", async () => {
    const a = await leads.createLead({ name: "No auto", mobile: "9000000101", source: "whatsapp" }, null);
    expect((await leads.getLead(a.id))!.assignedTo).toBeNull();
    // the old CRM switch alone no longer assigns (owner 2026-12-14: manual until the Sales360 rules are switched on)
    await sales.saveSalesSettings("u_owner", { sharePct: "10", freightPct: "0", mgrFreightPct: "0", bonusRupees: "50", months: "3", holdDays: "7", minPayoutRupees: "10", autoAssign: "on" });
    const b = await leads.createLead({ name: "Still manual", mobile: "9000000106", source: "whatsapp" }, null);
    expect((await leads.getLead(b.id))!.assignedTo).toBeNull();
    const s360 = await import("@/server/sales360/core");
    await s360.saveS360Settings({ userId: "u_owner", role: "owner", s360: "owner" }, { assignMode: "round_robin", slaMinutes: 30 });
    const got: string[] = [];
    for (const m of ["9000000102", "9000000103", "9000000104"]) got.push((await leads.getLead((await leads.createLead({ name: m, mobile: m, source: "meta_form" }, null)).id))!.assignedTo!);
    expect(new Set(got.slice(0, 2))).toEqual(new Set(["u_ravi", "u_sonu"])); // one each before anyone gets a second
    // a lead staff add by hand is not re-assigned
    const manual = await leads.createLead({ name: "Manual", mobile: "9000000105" }, "u_owner");
    expect((await leads.getLead(manual.id))!.assignedTo).toBeNull();
  });

  it("a signed-up lead ties the customer to its salesman; delivered shipments earn after the hold", async () => {
    const l = await leads.createLead({ name: "Asha", mobile: "9000000201", assignedTo: "u_ravi" }, "u_owner");
    await db.update(schema.crmLeads).set({ status: "signed_up", orgId: "c1" }).where(eq(schema.crmLeads.id, l.id));
    expect(await sales.linkSalesOwners(day(30))).toBe(1);
    const [o] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, "c1"));
    expect(o.salesUserId).toBe("u_ravi");

    await ship("c1", 1, 11_800, 7_000);                               // profit ₹30 → 10% = ₹3
    await ship("c1", 2, 5_900, 7_000);                                // sold below cost → nothing
    await ship("c1", 3, 11_800, 7_000, { deliveredAt: day(2) });      // delivered 2 days ago → still on hold
    await ship("c1", 4, 11_800, 7_000, { status: "rto_delivered" });  // returned → nothing
    await ship("c2", 1, 11_800, 7_000);                               // nobody's customer
    expect(await sales.accrueSalesCommissions(NOW)).toBe(3);          // two share lines (one ₹0) + the bonus
    expect(await sales.accrueSalesCommissions(NOW)).toBe(0);          // idempotent
    const m = (await sales.repMoney(["u_ravi"], NOW)).get("u_ravi")!;
    expect(m).toMatchObject({ earned: 300 + 5_000, bonus: 5_000, paid: 0, requested: 0, balance: 5_300 });
    expect((await sales.repLines("u_ravi")).map((x) => x.kind).sort()).toEqual(["bonus", "share"]);
    expect((await sales.repCustomers("u_ravi"))[0]).toMatchObject({ orgId: "c1", shipments: 2, earned: 5_300 });
    expect((await sales.repLeads(["u_ravi"])).get("u_ravi")).toMatchObject({ customers: 1, shipping: 1 });
  });

  it("commission is a cost in Profit & Loss", async () => {
    const { rows } = await pnlByOrg(null);
    const c1 = rows.find((r) => r.orgId === "c1")!;
    expect(c1.salesCommission).toBe(5_300);
    expect(c1.netProfit).toBe(c1.profit - 5_300);
    expect(rows.find((r) => r.orgId === "c2")!.salesCommission).toBe(0);
  });

  it("payout: UPI first, within the balance, one request at a time; rejected money comes back", async () => {
    await expect(sales.requestPayout("u_ravi", "50")).rejects.toThrow(/UPI/);
    await expect(sales.savePayoutDetails("u_ravi", "not a upi", "Ravi")).rejects.toThrow(/UPI/);
    await sales.savePayoutDetails("u_ravi", "ravi@okhdfcbank", "Ravi Kumar");
    await expect(sales.requestPayout("u_ravi", "5")).rejects.toThrow(/Minimum/);
    await expect(sales.requestPayout("u_ravi", "500")).rejects.toThrow(/up to/);
    const id = await sales.requestPayout("u_ravi", "40");
    await expect(sales.requestPayout("u_ravi", "10")).rejects.toThrow(/already/);
    expect((await sales.repMoney(["u_ravi"], NOW)).get("u_ravi")!.balance).toBe(1_300);
    await expect(sales.decidePayout("u_owner", id, "paid", "", "")).rejects.toThrow(/UTR/);
    await sales.decidePayout("u_owner", id, "rejected", "", "wrong amount");
    expect((await sales.repMoney(["u_ravi"], NOW)).get("u_ravi")!.balance).toBe(5_300);
    const id2 = await sales.requestPayout("u_ravi", "53");
    await sales.decidePayout("u_owner", id2, "paid", "UTR123456", "");
    await expect(sales.decidePayout("u_owner", id2, "paid", "UTR123456", "")).rejects.toThrow(/already/);
    expect((await sales.repMoney(["u_ravi"], NOW)).get("u_ravi")).toMatchObject({ paid: 5_300, balance: 0 });
  });

  it("a salesman's own terms beat the default; shipments after the months window earn nothing", async () => {
    await sales.saveRepTerms("u_owner", "u_ravi", { sharePct: "20", bonusRupees: "", months: "1", autoAssign: "on" });
    await db.update(schema.orgs).set({ salesFrom: day(40) }).where(eq(schema.orgs.id, "c1"));
    await ship("c1", 5, 11_800, 7_000, { createdAt: day(35), deliveredAt: day(30) }); // inside the first month → 20% of ₹30
    await ship("c1", 6, 11_800, 7_000, { createdAt: day(9), deliveredAt: day(8) });   // booked after the month ended → nothing
    expect(await sales.accrueSalesCommissions(NOW)).toBe(1);
    expect((await sales.repMoney(["u_ravi"], NOW)).get("u_ravi")!.earned).toBe(5_300 + 600);
  });
});
