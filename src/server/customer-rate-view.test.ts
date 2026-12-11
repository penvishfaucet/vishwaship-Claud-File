import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));

const S = await import("./rate-studio");
beforeAll(async () => { await migrate(db, { migrationsFolder: "./migrations" }); });

describe("customised rate list link (owner 2026-12-08)", () => {
  it("shows the account's own rates — lowest per courier, the activated plan — and the link can be found again", async () => {
    await db.insert(schema.providerAccounts).values({ id: "pa_demo_load", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} }).onConflictDoNothing();
    await db.insert(schema.orgs).values({ id: "org_cr", name: "CR", businessName: "Custom Brand", kycStatus: "approved" }).onConflictDoNothing();
    await db.insert(schema.warehouses).values({ id: "wh_cr", orgId: "org_cr", label: "Main", contactName: "Ravi", mobile: "9876543210", mobileVerifiedAt: new Date(), line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand", code: "W3001", isDefault: true });
    const L = await import("./customer-rate-links");
    // an older link made for an account
    const link = { id: L.customerLinkId("Custom Brand"), orgId: "org_cr", brand: "Custom Brand", createdAt: new Date().toISOString() };
    await db.insert(schema.pricingSettings).values({ key: "customer_rate_links", value: [link] });
    expect(link.id).toMatch(/^custom-brand-[0-9a-f]{12}$/);
    expect((await L.getCustomerRateLink(link.id))?.orgId).toBe("org_cr");
    expect(await L.getCustomerRateLink("custom-brand-000000000000")).toBeNull();
    const V = await import("./customer-rate-view");
    expect((await V.customRateView("org_cr")).loading).toBe(true); // first open: built in the background
    const { priceList } = await import("./price-list");
    const pl = await priceList("org_cr", true, "B2C");
    if ("error" in pl) throw new Error(pl.error);
    const v = await V.customRateView("org_cr");
    expect(v.plan).toBe("zone");
    expect(v.b2c?.zones.map((z) => z.zone)).not.toContain("C"); // Haridwar: no metro-to-metro zone
    const amz = v.b2c!.rows[0];
    const lowest = Math.min(...pl.rows.filter((r) => r.carrierName === amz.carrierName).map((r) => r.zones.D?.[500]?.fwd ?? Infinity));
    expect(amz.fwd.D?.[500]).toBe(lowest);
    await S.activateStudioRates("org_cr", { adjBps: 0, flat: false, cover: { coverBps: 2000, marginBps: 500 }, origin: "249402" }, "usr_owner");
    await priceList("org_cr", true, "B2C");
    const net = await V.customRateView("org_cr");
    expect(net.plan).toBe("net");
    expect(net.b2c!.rows[0].net.D?.[500]).toBeGreaterThanOrEqual(net.b2c!.rows[0].fwd.D?.[500] ?? 0);
  }, 120_000);

  it("a link with no account: the plan and margin chosen — page, calculator and zone search at the same prices", async () => {
    const L = await import("./customer-rate-links");
    await expect(L.createCustomerRateLink({ brand: "P", origin: "249402", plan: "zone", adjBps: 0 })).rejects.toThrow();
    await expect(L.createCustomerRateLink({ brand: "Prospect", origin: "12345", plan: "zone", adjBps: 0 })).rejects.toThrow();
    const flat = await L.createCustomerRateLink({ brand: "Prospect Traders", origin: "249402", plan: "flat", adjBps: -200 }, "usr_owner");
    expect(flat.orgId).toBeUndefined();
    expect((await L.getCustomerRateLink(flat.id))?.plan).toBe("flat");
    expect((await L.listCustomerRateLinks()).length).toBe(2); // the account link stays
    const V = await import("./customer-rate-view");
    const snap = await S.loadSnapshot("B2C", "249402", null);
    if ("error" in snap) throw new Error(snap.error);
    const v = await V.linkRateView(flat);
    expect(v.plan).toBe("flat");
    expect(v.adjBps).toBe(-200);
    const chart = (await S.studioChart("B2C", "249402", null, -200, { coverBps: 2000, marginBps: 500 }))!;
    const first = S.cheapestByCourier(chart.rows, "fwd")[0];
    const row = v.b2c!.rows.find((r) => r.carrierName === first.carrierName)!;
    expect(row.fwd.D?.[500]).toBe(first.cells.D?.[500]?.fwd); // = the Rate Charts PDF at default − 2 points
    expect(row.flat[500]).toBe(first.flat[500]?.flat);
    // lower margin than the default rates
    const def = (await S.studioChart("B2C", "249402", null, 0, { coverBps: 2000, marginBps: 500 }))!;
    expect(row.fwd.D![500]).toBeLessThan(S.cheapestByCourier(def.rows, "fwd").find((r) => r.carrierName === first.carrierName)!.cells.D![500].fwd);
    // calculator: the same Flat price for that service
    const { getQuotes } = await import("./quotes/service");
    const svc = first.flat[500]!.service;
    const q = await getQuotes({ mode: "B2C", originPincode: "249402", destinationPincode: snap.zones.find((z) => z.zone === "D")!.pin, paymentType: "prepaid", declaredValue: 100_000, direction: "forward", packages: [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] }, null, { persist: false, linkPricing: await V.linkPricing(flat) });
    const o = q.offers.find((x) => x.carrierName === first.carrierName && x.serviceName === svc)!;
    expect(o.total).toBe(Math.max(first.flat[500]!.flat, o.total)); // flat, or the lane's cost when that is higher
    expect(o.flatPlan?.flatPaise).toBe(first.flat[500]!.flat);
    // zone-wise link: calculator = the page's zone price (no flat)
    const zone = await L.createCustomerRateLink({ brand: "Zone Prospect", origin: "249402", plan: "zone", adjBps: 300 });
    const zq = await getQuotes({ mode: "B2C", originPincode: "249402", destinationPincode: snap.zones.find((z) => z.zone === "D")!.pin, paymentType: "prepaid", declaredValue: 100_000, direction: "forward", packages: [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] }, null, { persist: false, linkPricing: await V.linkPricing(zone) });
    const zc = (await S.studioChart("B2C", "249402", null, 300, { coverBps: 2000, marginBps: 500 }))!;
    for (const r of zc.rows) {
      const hit = zq.offers.find((x) => x.carrierCode === r.carrierCode && x.serviceName === r.serviceName);
      if (hit && r.cells.D?.[500]) expect(hit.total).toBe(r.cells.D[500].fwd);
    }
    expect((await V.linkRateView(zone)).plan).toBe("zone");
  }, 120_000);

  it("price list on a link (owner 2026-12-12): the page uses the list's margins (Gold, Enterprise…), plus any extra points", async () => {
    const L = await import("./customer-rate-links");
    const PL = await import("./pricing/price-lists");
    const S2 = await import("./rate-studio");
    const defaults = await S2.defaultMarginTable();
    const gold = Object.fromEntries(Object.keys(defaults).map((k) => [k, 300]));
    const goldId = await PL.createPriceList("Gold", gold, "u_owner");
    const list = (await PL.priceLists()).find((l) => l.id === goldId)!;
    const link = await L.createCustomerRateLink({ brand: "Gold Brand", origin: "249402", plan: "zone", adjBps: 100, list });
    expect(link).toMatchObject({ listId: goldId, listName: "Gold", adjBps: 100 });
    const V = await import("./customer-rate-view");
    expect((await V.linkPricing(link)).table).toEqual(Object.fromEntries(Object.keys(defaults).map((k) => [k, 400]))); // 3% + 1 point
    // the default list = the default rates, no list saved on the link
    const def = await L.createCustomerRateLink({ brand: "Plain", origin: "249402", plan: "zone", adjBps: 0, list: (await PL.priceLists()).find((l) => l.isDefault)! });
    expect(def.listId).toBeUndefined();
    expect((await V.linkPricing(def)).table).toEqual(defaults);
    // a deleted list: the link keeps the margins it was made with
    await PL.deletePriceList(goldId, "u_owner");
    expect((await V.linkPricing(link)).table).toEqual(Object.fromEntries(Object.keys(defaults).map((k) => [k, 400])));
  }, 60_000);
});
