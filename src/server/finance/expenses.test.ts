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

describe("GST on a hand-entered bill", () => {
  it("keeps the GST apart; in our GSTIN it is input credit (not a cost), otherwise a cost", async () => {
    const r = { from: new Date("2026-10-01T00:00:00+05:30"), to: new Date("2026-10-31T23:59:59+05:30") };
    await ex.addExpense("u", { category: "Software & tools", date: "2026-10-10", amountRupees: 1180, gstRupees: 180, gstCredit: true });
    await ex.addExpense("u", { category: "Travel", date: "2026-10-11", amountRupees: 590, gstRupees: 90, gstCredit: false });
    const oct = await ex.expensesIn(r);
    expect(oct.byCategory.find((c) => c.category === "Software & tools")).toEqual({ category: "Software & tools", paise: 1_00_000, gstPaise: 18_000 });
    expect(oct.gstCreditPaise).toBe(18_000);
    expect(oct.gstCostPaise).toBe(9_000);
    expect(oct.total).toBe(1_00_000 + 50_000 + 9_000);
    await expect(ex.addExpense("u", { category: "Travel", date: "2026-10-12", amountRupees: 100, gstRupees: 100 })).rejects.toBeInstanceOf(ex.ExpenseError);
    await expect(ex.addExpense("u", { category: ex.WHATSAPP_CATEGORY, date: "2026-10-12", amountRupees: 100 })).rejects.toBeInstanceOf(ex.ExpenseError);
  });
});

describe("WhatsApp bill from Meta", () => {
  // 2026-12-04 and 05 IST; Meta reports cost per day and message category
  const pts = [
    { start: Math.floor(new Date("2026-12-04T00:00:00+05:30").getTime() / 1000), end: 0, cost: 1.15, volume: 10, pricing_category: "UTILITY" },
    { start: Math.floor(new Date("2026-12-04T00:00:00+05:30").getTime() / 1000), end: 0, cost: 0.86, volume: 1, pricing_category: "MARKETING" },
    { start: Math.floor(new Date("2026-12-05T00:00:00+05:30").getTime() / 1000), end: 0, cost: 2.3, volume: 20, pricing_category: "UTILITY" },
    { start: Math.floor(new Date("2026-12-06T00:00:00+05:30").getTime() / 1000), end: 0, cost: 0, volume: 3, pricing_category: "SERVICE" },
  ];
  it("stores the bill per day before GST with 18% GST apart; a second sync replaces, never doubles; cannot be removed by hand", async () => {
    vi.resetModules();
    vi.doMock("@/server/security/safe-fetch", () => ({ safeFetch: async () => new Response(JSON.stringify({ currency: "INR", pricing_analytics: { data: [{ data_points: pts }] } }), { status: 200 }) }));
    vi.doMock("@/server/integrations/services", () => ({
      activeService: async (a: string) => (a === "meta_whatsapp" ? { wabaId: "247", accessToken: "T", gstCredit: "no" } : null),
      serviceRow: async () => (await db.select().from(schema.providerAccounts)).find((x) => x.adapter === "meta_whatsapp"),
    }));
    await db.insert(schema.providerAccounts).values({ id: "svc_meta_whatsapp", adapter: "meta_whatsapp", category: "messaging", label: "Meta WhatsApp", status: "enabled", configPublic: { values: { wabaId: "247", gstCredit: "no" } } });
    const W = await import("./meta-whatsapp-spend");
    const X = await import("./expenses");
    const now = new Date("2026-12-06T10:00:00Z");
    expect(await W.syncWhatsappSpend(now)).toEqual({ days: 2, costPaise: 201 + 230 });
    await W.syncWhatsappSpend(now);
    const r = { from: new Date("2026-12-04T00:00:00+05:30"), to: new Date("2026-12-06T23:59:59+05:30") };
    const dec = await X.expensesIn(r);
    const wa = dec.rows.filter((x) => x.source === "meta_wa");
    expect(wa).toHaveLength(2);
    expect(wa.find((x) => x.amountPaise === 201)).toMatchObject({ category: X.WHATSAPP_CATEGORY, gstPaise: 36 });
    expect(wa.find((x) => x.amountPaise === 201)?.note).toContain("10 utility");
    expect(dec.gstBySource.find((g) => g.label.includes("WhatsApp"))).toEqual({ label: "GST on the WhatsApp bill (18%)", gstPaise: 36 + 41, credit: false });
    const before = dec.total;
    // owner says the GSTIN is on the WhatsApp billing → that GST becomes input credit, no longer a cost
    const { eq } = await import("drizzle-orm");
    await db.update(schema.providerAccounts).set({ configPublic: { values: { wabaId: "247", gstCredit: "yes" } } }).where(eq(schema.providerAccounts.id, "svc_meta_whatsapp"));
    const after = await X.expensesIn(r);
    expect(after.total).toBe(before - 77);
    expect(after.gstCreditPaise - dec.gstCreditPaise).toBe(77);
    await X.deleteExpense("u", wa[0].id);
    expect((await X.expensesIn(r)).rows.some((x) => x.id === wa[0].id)).toBe(true);
    expect((await W.whatsappSpendStatus()).on).toBe(true);
  });

  it("refuses a bill that is not in rupees", async () => {
    vi.resetModules();
    vi.doMock("@/server/security/safe-fetch", () => ({ safeFetch: async () => new Response(JSON.stringify({ currency: "USD", pricing_analytics: { data: [] } }), { status: 200 }) }));
    const W = await import("./meta-whatsapp-spend");
    await expect(W.syncWhatsappSpend(new Date("2026-12-06T10:00:00Z"))).rejects.toThrow(/USD/);
  });
});
