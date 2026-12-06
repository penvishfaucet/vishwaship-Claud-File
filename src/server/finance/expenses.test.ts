import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const ex = await import("./expenses");

beforeAll(async () => { await migrate(db, { migrationsFolder: "./migrations" }); });

describe("business expenses", () => {
  it("adds up by category inside the period only", async () => {
    await ex.addExpense("u", { category: "Meta ads (Facebook / Instagram)", date: "2026-12-01", amountRupees: 300 });
    await ex.addExpense("u", { category: "Meta ads (Facebook / Instagram)", date: "2026-12-02", amountRupees: 300.5 });
    await ex.addExpense("u", { category: "Office rent", date: "2026-11-05", amountRupees: 5000, note: "Nov" });
    const dec = await ex.expensesIn({ from: new Date("2026-12-01T00:00:00+05:30"), to: new Date("2026-12-31T23:59:59+05:30") });
    expect(dec.total).toBe(60_050);
    expect(dec.byCategory).toEqual([{ category: "Meta ads (Facebook / Instagram)", paise: 60_050, gstPaise: 0 }]);
    const all = await ex.expensesIn(null);
    expect(all.total).toBe(5_60_050);
    expect(all.byCategory[0].category).toBe("Office rent");
  });

  it("refuses a bad amount, date or empty category; removing takes it out", async () => {
    await expect(ex.addExpense("u", { category: "Travel", date: "2026-12-01", amountRupees: 0 })).rejects.toBeInstanceOf(ex.ExpenseError);
    await expect(ex.addExpense("u", { category: "Travel", date: "2999-01-01", amountRupees: 10 })).rejects.toBeInstanceOf(ex.ExpenseError);
    await expect(ex.addExpense("u", { category: " ", date: "2026-12-01", amountRupees: 10 })).rejects.toBeInstanceOf(ex.ExpenseError);
    const id = await ex.addExpense("u", { category: "Travel", date: "2026-12-03", amountRupees: 100 });
    await ex.deleteExpense("u", id);
    expect((await ex.expensesIn(null)).total).toBe(5_60_050);
  });
});

describe("Meta ads spend from the ad account", () => {
  const days = [{ spend: "300.00", date_start: "2026-12-04", account_currency: "INR" }, { spend: "250.50", date_start: "2026-12-05", account_currency: "INR" }, { spend: "0", date_start: "2026-12-06", account_currency: "INR" }];
  let credit = "no";
  it("stores spend and 18% GST per day; a second sync replaces the days, never doubles them", async () => {
    vi.doMock("@/server/security/safe-fetch", () => ({ safeFetch: async () => new Response(JSON.stringify({ data: days }), { status: 200 }) }));
    vi.doMock("@/server/integrations/services", () => ({
      activeService: async () => ({ adAccountId: "999", accessToken: "T" }),
      serviceRow: async () => (await db.select().from(schema.providerAccounts)).find((x) => x.adapter === "meta_ads"),
    }));
    await db.insert(schema.providerAccounts).values({ id: "svc_meta_ads", adapter: "meta_ads", category: "marketing", label: "Meta Ads", status: "enabled", configPublic: { values: { adAccountId: "999", gstCredit: credit } } });
    const { syncMetaAds, metaGst } = await import("./meta-ads");
    expect(metaGst(30_000)).toBe(5_400);
    const before = (await ex.expensesIn(null)).total;
    const now = new Date("2026-12-06T10:00:00Z");
    expect(await syncMetaAds(now)).toEqual({ days: 2, spendPaise: 55_050 });
    await syncMetaAds(now);
    const dec = await ex.expensesIn({ from: new Date("2026-12-04T00:00:00+05:30"), to: new Date("2026-12-06T23:59:59+05:30") });
    expect(dec.rows.filter((r) => r.source === "meta")).toHaveLength(2);
    expect(dec.gstPaise).toBe(5_400 + 4_509);
    expect(dec.gstCredit).toBe(false);
    expect((await ex.expensesIn(null)).total).toBe(before + 55_050 + 9_909);
    const st = await ex.metaAdsStatus();
    expect(st.on).toBe(true); expect(st.syncedAt).not.toBeNull();
  });

  it("with the GSTIN on the Meta account the GST is input credit, not a cost; Meta rows cannot be removed by hand", async () => {
    const all0 = await ex.expensesIn(null);
    const [row] = await db.select().from(schema.providerAccounts);
    credit = "yes";
    const { eq } = await import("drizzle-orm");
    await db.update(schema.providerAccounts).set({ configPublic: { ...(row.configPublic as object), values: { adAccountId: "999", gstCredit: "yes" } } }).where(eq(schema.providerAccounts.id, "svc_meta_ads"));
    const all = await ex.expensesIn(null);
    expect(all.gstCredit).toBe(true);
    expect(all.total).toBe(all0.total - 9_909);
    const metaRow = all.rows.find((r) => r.source === "meta")!;
    await ex.deleteExpense("u", metaRow.id);
    expect((await ex.expensesIn(null)).rows.some((r) => r.id === metaRow.id)).toBe(true);
  });
});
