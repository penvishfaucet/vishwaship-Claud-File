/**
 * Owner 2026-12-11: the same courier service from more than one courier partner → customers see only the offer that
 * gives Vishwaship the most profit. Prices are unchanged; booking goes through the chosen offer's partner.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import { readFileSync } from "node:fs";
import * as schema from "@/server/db/schema";
import { mostProfitableOffer, nameSlab, offerProfit, pickMostProfitable, serviceClass } from "@/lib/partner-pick";
import { recommendOffer } from "@/lib/client-daily";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/carriers/verification", () => ({ canTakeBookings: () => true }));

/** Rates (₹, pre-tax) each fake partner quotes for every request. */
const RATES: Record<string, Array<[carrierCode: string, carrierName: string, serviceName: string, rupees: number]>> = {
  velocity: [
    ["xpressbees", "Xpressbees", "XpressBees Standard", 35], // ₹35 → ₹44.28 (+10% then 15%): profit ₹9.28
    ["xpressbees", "Xpressbees", "XpressBees Air", 40],
    ["delhivery", "Delhivery", "Delhivery Standard", 100], // profit ₹26.50
    ["ekart", "Ekart", "Ekart Standard", 30],
  ],
  shipmozo: [
    ["xpressbees", "Xpressbees", "Xpressbees Surface 0.5KG", 100], // ₹100 → ₹110: profit ₹10 > ₹9.28 → wins
    ["xpressbees", "Xpressbees", "XpressBees 1KG", 60], // another weight plan: kept
    ["delhivery", "Delhivery", "Delhivery Surface 0.5Kg", 265], // profit ₹26.50: tie → Velocity
  ],
};
vi.mock("@/server/providers/registry", () => ({
  providerContext: async () => ({}),
  adapterFor: (a: { adapter: string }) => (RATES[a.adapter] ? {
    key: a.adapter, implemented: ["quote", "book"], paymentModes: ["prepaid", "cod"],
    quote: async () => ({ ok: true, value: RATES[a.adapter].map(([carrierCode, carrierName, serviceName, r]) => ({
      provider: a.adapter, carrierCode, carrierName, serviceName, mode: "B2C", components: [{ code: "freight", label: "Freight", amount: r * 100 }],
      taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: 500,
    })) }),
  } : null),
}));

const Q = await import("./service");
const req = { mode: "B2C" as const, originPincode: "249401", destinationPincode: "110001", paymentType: "prepaid" as const, codAmount: 0, declaredValue: 100000, packages: [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] };
const names = (offers: Array<{ provider: string; serviceName: string }>) => offers.map((o) => `${o.provider}:${o.serviceName}`).sort();

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.providerAccounts).values([
    { id: "pa_vel", adapter: "velocity", category: "shipping", label: "Velocity", mode: "live", status: "enabled", configPublic: { service: "B2C" } },
    { id: "pa_sm", adapter: "shipmozo", category: "shipping", label: "Shipmozo", mode: "live", status: "enabled", configPublic: { service: "B2C" } },
  ]);
  // these tests price for the public calculator (orgId null): switch the pick on for everyone
  await db.update(schema.pricingSettings).set({ value: { all: true, orgIds: [] } }).where(eq(schema.pricingSettings.key, Q.PARTNER_PICK_KEY));
});

describe("same service, two partners: only the most profitable is shown (owner 2026-12-11)", () => {
  it("the higher-profit partner wins even when its price is higher; prices are not changed", async () => {
    const { offers } = await Q.getQuotes(req, null, { persist: false });
    expect(names(offers)).toEqual([
      "shipmozo:XpressBees 1KG", "shipmozo:Xpressbees Surface 0.5KG",
      "velocity:Delhivery Standard", "velocity:Ekart Standard", "velocity:XpressBees Air",
    ]);
    const xb = offers.find((o) => o.serviceName === "Xpressbees Surface 0.5KG")!;
    expect(xb.sellingSubtotal).toBe(110_00);
    expect(offerProfit(xb)).toBe(10_00);
  });

  it("a different service level (air vs surface, 0.5 kg vs 1 kg plan) is not merged", async () => {
    const { offers } = await Q.getQuotes(req, null, { persist: false });
    expect(offers.filter((o) => o.carrierCode === "xpressbees").map((o) => o.serviceName).sort()).toEqual(["XpressBees 1KG", "XpressBees Air", "Xpressbees Surface 0.5KG"]);
  });

  it("equal profit: Velocity is kept", async () => {
    const { offers } = await Q.getQuotes(req, null, { persist: false });
    const d = offers.filter((o) => o.carrierCode === "delhivery");
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ provider: "velocity", sellingSubtotal: 126_50 });
  });

  it("booking goes through the chosen offer's partner, and its re-check on that partner still finds the service", async () => {
    const { offers } = await Q.getQuotes(req, null);
    const xb = offers.find((o) => o.carrierCode === "xpressbees" && /surface/i.test(o.serviceName))!;
    const [row] = await Q.quotesByIds([xb.quoteId]);
    expect(row).toMatchObject({ providerAccountId: "pa_sm", provider: "shipmozo", totalPaise: xb.total });
    // bookOrder re-quotes an expired quote with onlyAccountId: one partner's own services are never merged away
    const again = await Q.getQuotes(req, null, { persist: false, onlyAccountId: "pa_sm" });
    expect(again.offers.some((o) => Q.sameService(xb, o))).toBe(true);
    const vel = await Q.getQuotes(req, null, { persist: false, onlyAccountId: "pa_vel" });
    expect(vel.offers.map((o) => o.serviceName)).toContain("XpressBees Standard");
  });

  it("Recommended = the most profitable offer per rupee (on default margins the cheapest Velocity service)", async () => {
    const { offers } = await Q.getQuotes(req, null, { persist: false });
    const rec = offers.filter((o) => o.recommended);
    expect(rec).toHaveLength(1);
    expect(rec[0]).toMatchObject({ provider: "velocity", serviceName: "Ekart Standard" });
    expect(recommendOffer(offers, "cheapest")?.offer.quoteId).toBe(rec[0].quoteId);
    // listing order is unchanged: Velocity first, then the rest, cheapest first inside each
    expect(offers.map((o) => o.provider)).toEqual(["velocity", "velocity", "velocity", "shipmozo", "shipmozo"]);
  });

  it("Admin switch off → every partner's rate is listed again; cost lookups always see every partner", async () => {
    await Q.savePartnerPick({ all: false }, "usr_admin");
    expect((await Q.getQuotes(req, null, { persist: false })).offers).toHaveLength(7);
    await Q.savePartnerPick({ all: true }, "usr_admin");
    expect((await Q.getQuotes(req, null, { persist: false })).offers).toHaveLength(5);
    expect((await Q.getQuotes(req, null, { persist: false, markupBps: 0, partnerPick: false })).offers).toHaveLength(7);
  });
});

describe("on for one account only (owner 2026-12-11: Maa Sharda first)", () => {
  const runMigration = async () => {
    for (const stmt of readFileSync("./migrations/0101_partner_pick_one_account.sql", "utf8").split("--> statement-breakpoint")) await client.exec(stmt);
  };
  it("migration 0101 switches it on only when exactly one account matches; all accounts and the public calculator stay off", async () => {
    await db.insert(schema.orgs).values([
      { id: "org_ms", name: "MS", businessName: "Maa Sharda Trading Company", kycStatus: "approved" },
      { id: "org_other", name: "O", businessName: "Sharda Traders", kycStatus: "approved" },
    ]);
    await runMigration();
    expect(await Q.partnerPickSetting()).toEqual({ all: false, orgIds: ["org_ms"] });
    expect(await Q.partnerPickOn("org_ms")).toBe(true);
    expect(await Q.partnerPickOn("org_other")).toBe(false);
    expect(await Q.partnerPickOn(null)).toBe(false);
    // public calculator and other accounts: every partner, exactly as before; Maa Sharda: de-duplicated
    expect((await Q.getQuotes(req, null, { persist: false })).offers).toHaveLength(7);
    expect((await Q.getQuotes(req, "org_other", { persist: false })).offers).toHaveLength(7);
    expect((await Q.getQuotes(req, "org_ms", { persist: false })).offers).toHaveLength(5);
    expect((await Q.getQuotes(req, null, { persist: false })).offers.some((o) => o.recommended)).toBe(false); // public: as before
    // two candidates ("Ma Shaarda …" too) → nobody is switched on; the candidates go to the Audit Log
    await db.insert(schema.orgs).values({ id: "org_ms2", name: "MS2", businessName: "Ma Shaarda Enterprises" });
    await runMigration();
    expect(await Q.partnerPickSetting()).toEqual({ all: false, orgIds: [] });
  });
  it("switching one account on / off keeps the others", async () => {
    await Q.savePartnerPick({ orgId: "org_ms", on: true }, "usr_admin");
    await Q.savePartnerPick({ orgId: "org_other", on: true }, "usr_admin");
    await Q.savePartnerPick({ orgId: "org_other", on: false }, "usr_admin");
    expect(await Q.partnerPickSetting()).toEqual({ all: false, orgIds: ["org_ms"] });
  });
});

describe("rate charts / PDFs pick the same partner as booking", () => {
  it("per zone and weight: the more profitable partner's price, then the cheapest of the courier's services", async () => {
    const S = await import("@/server/rate-studio");
    const cell = (fwd: number, fwdCost: number) => ({ fwd, fwdCost, rto: fwd, rtoCost: fwdCost, net: fwd });
    const row = (adapter: string, serviceName: string, fwd: number, fwdCost: number) => ({
      carrierCode: "xpressbees", carrierName: "Xpressbees", serviceName, adapter, marginPct: 10, cells: { A: { 500: cell(fwd, fwdCost) } }, flat: {}, codFee: null, codPct: null,
    });
    const rows = [row("velocity", "XpressBees Standard", 5225, 4130), row("shipmozo", "Xpressbees Surface 0.5KG", 12980, 11800), row("velocity", "XpressBees Air", 9000, 7000)];
    // Surface: Shipmozo earns ₹11.80 vs Velocity ₹10.95 → Shipmozo's ₹129.80; Air (₹20 profit, ₹90) is cheaper → shown
    expect(S.cheapestByCourier(rows, "fwd")[0].cells.A[500]).toMatchObject({ fwd: 9000, service: "XpressBees Air" });
    const noAir = rows.slice(0, 2);
    expect(S.cheapestByCourier(noAir, "fwd")[0].cells.A[500]).toMatchObject({ fwd: 12980, adapter: "shipmozo" });
    expect(S.cheapestByCourier(noAir, "fwd", false)[0].cells.A[500]).toMatchObject({ fwd: 5225, adapter: "velocity" }); // switch off
    expect(S.cheapestByCourier(noAir, "fwdCost")[0].cells.A[500]).toMatchObject({ fwdCost: 4130 }); // admin cost sheet: every partner
  });
});

describe("service matching", () => {
  const o = (serviceName: string, extra: Partial<Parameters<typeof serviceClass>[0]> = {}) => ({
    carrierCode: "xpressbees", carrierName: "Xpressbees", serviceName, mode: "B2C", chargeableWeightGrams: 500, sellingSubtotal: 0, costPreTax: 0, total: 0, ...extra,
  });
  it("names from different partners for the same service match", () => {
    expect(serviceClass(o("XpressBees 0.5 Kg"))).toBe(serviceClass(o("Xpressbees Surface")));
    expect(serviceClass(o("XpressBees Standard 1 Kg"))).toBe(serviceClass(o("XpressBees 1KG", { chargeableWeightGrams: 1000 })));
    const amz = { carrierCode: "amazon-shipping", carrierName: "Amazon Shipping" };
    expect(serviceClass(o("Amazon Transportation", amz))).toBe(serviceClass(o("Amazon Prepaid Surface 500g", amz)));
    expect(serviceClass(o("Amazon ATS", amz))).toBe(serviceClass(o("Amazon Transportation", amz)));
    const bd = { carrierCode: "blue-dart", carrierName: "Blue Dart" };
    expect(serviceClass(o("Bluedart Air", bd))).toBe(serviceClass(o("Blue Dart Air", bd)));
  });
  it("different speed, plan or unknown words never match", () => {
    expect(serviceClass(o("XpressBees Air"))).not.toBe(serviceClass(o("XpressBees Surface")));
    expect(serviceClass(o("Delhivery Express", { carrierCode: "delhivery", carrierName: "Delhivery" }))).not.toBe(serviceClass(o("Delhivery Air", { carrierCode: "delhivery", carrierName: "Delhivery" })));
    expect(serviceClass(o("XpressBees 2KG"))).not.toBe(serviceClass(o("XpressBees 0.5KG")));
    expect(serviceClass(o("Shadowfax SDD/NDD"))).not.toBe(serviceClass(o("Shadowfax 0.5KG")));
    expect(serviceClass(o("Bluedart Prime 0.5KG"))).not.toBe(serviceClass(o("Bluedart Standard")));
    expect(serviceClass(o("Surface 10kg MPS"))).not.toBe(serviceClass(o("Heavy MPS", { chargeableWeightGrams: 10000 })));
    expect(serviceClass(o("XpressBees Surface", { mode: "B2B" }))).not.toBe(serviceClass(o("XpressBees Surface")));
    expect(serviceClass(o("XpressBees Surface", { paymentMode: "cod" }))).not.toBe(serviceClass(o("XpressBees Surface", { paymentMode: "prepaid" })));
    expect(nameSlab("TCI Express 5kg+")).toBe("5000+");
    expect(nameSlab("DTDC Air 500gm")).toBe("500");
  });
  it("a pending (unconfirmed) offer never beats a bookable one; one partner's own services are never merged", () => {
    const a = { ...o("XpressBees Surface"), providerAccountId: "a", provider: "shipmozo", sellingSubtotal: 200, costPreTax: 100, total: 236, pending: "ODA" };
    const b = { ...o("XpressBees 0.5KG"), providerAccountId: "b", provider: "x", sellingSubtotal: 110, costPreTax: 100, total: 130 };
    const b2 = { ...b, serviceName: "Xpressbees Surface 0.5 kg" };
    expect(pickMostProfitable([a, b, b2])).toEqual([b, b2]);
    expect(mostProfitableOffer([a])).toBeNull();
  });
});
