/**
 * Owner 2026-12-11 (final): Velocity keeps its old price (rate + 10% safety uplift, then the 15% default margin) and is
 * promoted by ORDER: its services are listed first everywhere and recommended / auto-picked at booking.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";
import { isFeatured } from "@/lib/featured";
import { byCustomerPrice } from "@/lib/offer-order";
import { recommendOffer } from "@/lib/client-daily";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
const E = await import("@/server/pricing/engine");
const Q = await import("./service");
const P = await import("./present");
const AA = await import("@/server/auto-assign");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
});

const pq = (provider: string, amount: number) => ({
  provider, carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", mode: "B2C" as const,
  components: [{ code: "freight" as const, label: "Freight", amount }], taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: 500,
});
const price = async (provider: string, amount: number) =>
  E.priceQuote(pq(provider, amount), E.withBaseUplift(provider, await Q.effectiveMarkup(provider, "B2C", null), "B2C"), { gstBps: 1800, componentRules: E.ALL_ELIGIBLE_COMPONENT_RULES, componentRulesVersion: 2 });

describe("Velocity price restored (₹100 → ₹110 → ₹126.50 + GST)", () => {
  it("after migrations 0098 + 0100 the Velocity default is 15% again, with the 10% uplift first", async () => {
    expect(await Q.effectiveMarkup("velocity", "B2C", null)).toMatchObject({ bps: 1500, source: "provider_default" });
    expect(E.baseUpliftFor("velocity", "B2C")).toBe(1000);
    const p = await price("velocity", 100_00);
    expect(p.markup).toMatchObject({ bps: 2650, baseUpliftBps: 1000, marginBps: 1500 });
    expect(p.costPreTax).toBe(100_00);
    expect(p.sellingSubtotal).toBe(126_50);
    expect(p.total).toBe(149_27);
  });
  it("other couriers unchanged: Shipmozo ₹100 → ₹110", async () => {
    expect((await price("shipmozo", 100_00)).sellingSubtotal).toBe(110_00);
  });
});

type O = { quoteId: string; carrierCode: string; total: number; provider: string; etaDays?: number };
const offers: O[] = [
  { quoteId: "s1", carrierCode: "xpressbees", total: 4730, provider: "shipmozo" },
  { quoteId: "v2", carrierCode: "ekart", total: 5313, provider: "velocity" },
  { quoteId: "s2", carrierCode: "ekart", total: 5060, provider: "shipmozo" },
  { quoteId: "v1", carrierCode: "amazon", total: 4428, provider: "velocity" },
  { quoteId: "d1", carrierCode: "delhivery", total: 3900, provider: "delhivery_b2c" },
];

describe("Velocity recommended, but lists strictly cheapest first (owner 2026-12-14)", () => {
  it("lists are cheapest first whatever the partner (Velocity no longer pinned to the top)", () => {
    expect([...offers].sort(byCustomerPrice).map((o) => o.quoteId)).toEqual(["d1", "v1", "s1", "s2", "v2"]);
  });
  it("the customer-facing offer carries only featured: true, never the partner's name", () => {
    const shown = P.presentOffer({ ...pq("velocity", 1), quoteId: "q", expiresAt: "", isDemo: false, payer: { sender: 1, receiver: 0 }, paymentMode: "prepaid", lines: [], sellingSubtotal: 1, gst: 0, total: 1 } as never);
    expect(shown).toMatchObject({ featured: true });
    expect(JSON.stringify(shown)).not.toMatch(/velocity/i);
    expect(isFeatured(shown)).toBe(true);
  });
  it("booking recommends our Delhivery B2C (owner 2026-12-26), whatever its price; Auto-Assign is not changed by it", () => {
    const dear = offers.map((o) => (o.quoteId === "d1" ? { ...o, total: 9900 } : o));
    expect(recommendOffer(dear, "cheapest")).toMatchObject({ offer: { quoteId: "d1" }, reason: "Recommended for this parcel." });
    expect(P.presentOffer({ ...pq("delhivery_b2c", 1), quoteId: "q", expiresAt: "", isDemo: false, payer: { sender: 1, receiver: 0 }, paymentMode: "prepaid", lines: [], sellingSubtotal: 1, gst: 0, total: 1 } as never)).toMatchObject({ push: true, featured: false });
  });
  it("without Delhivery B2C booking recommends the best Velocity service; without both, the cheapest; other rules unchanged", () => {
    const other = offers.map((o) => (o.quoteId === "d1" ? { ...o, provider: "shipmozo" } : o));
    expect(recommendOffer(other, "cheapest")).toMatchObject({ offer: { quoteId: "v1" }, reason: "Recommended for this parcel." });
    expect(recommendOffer(other.filter((o) => o.provider !== "velocity"), "cheapest")).toMatchObject({ offer: { quoteId: "d1" }, reason: "Cheapest for this parcel." });
    const timed = offers.map((o, i) => ({ ...o, etaDays: i + 1 }));
    expect(recommendOffer(timed, "fastest")?.offer.quoteId).toBe("s1");
  });
  it("auto-assign without a rule or preference picks the best Velocity service", () => {
    const r = AA.choose(offers as never, [], [], { mode: "B2C", payment: "prepaid", warehouseId: null, pincode: "110001", grams: 500 });
    expect(r?.offer.quoteId).toBe("v1");
    expect(r?.reason).toMatch(/recommended serviceable courier/);
  });
});
