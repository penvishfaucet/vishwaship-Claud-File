/**
 * Owner 2026-12-11: Velocity's customer price = Velocity's courier cost + 18% net margin, the 10% safety uplift removed.
 * Courier cost ₹100 → ₹118 before GST, on the website calculator, the portal calculator, booking and the rate list PDF
 * (all price with withBaseUplift(adapter, pickMarkup(...)) and priceQuote). Other couriers are unchanged.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";
import type { ProviderQuote } from "./engine";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
const E = await import("./engine");
const Q = await import("@/server/quotes/service");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
});

const quote = (provider: string, components: ProviderQuote["components"]): ProviderQuote => ({
  provider, carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Delhivery Surface", mode: "B2C",
  components, taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: 500,
});
/** The same composition getQuotes uses for the public calculator (orgId null). */
const price = async (q: ProviderQuote) =>
  E.priceQuote(q, E.withBaseUplift(q.provider, await Q.effectiveMarkup(q.provider, "B2C", null), "B2C"), { gstBps: 1800, componentRules: E.ALL_ELIGIBLE_COMPONENT_RULES, componentRulesVersion: 2 });

describe("Velocity: 18% net on the courier cost, no safety uplift (owner 2026-12-11)", () => {
  it("₹100 courier cost → ₹118 before GST, + 18% GST = ₹139.24", async () => {
    const p = await price(quote("velocity", [{ code: "freight", label: "Freight", amount: 100_00 }]));
    expect(p.markup).toMatchObject({ bps: 1800, source: "provider_default" });
    expect(p.markup.baseUpliftBps).toBeUndefined();
    expect(p.costPreTax).toBe(100_00);
    expect(p.sellingSubtotal).toBe(118_00);
    expect(p.gst).toBe(21_24);
    expect(p.total).toBe(139_24);
  });

  it("the margin is net over everything Velocity bills (freight + COD + platform fee): never below cost", async () => {
    const p = await price(quote("velocity", [
      { code: "freight", label: "Freight", amount: 85_00 }, { code: "cod_fee", label: "COD", amount: 25_00 }, { code: "other", label: "Platform fee", amount: 5_00 },
    ]));
    expect(p.costPreTax).toBe(115_00);
    expect(p.sellingSubtotal).toBe(135_70); // 115 × 1.18
    expect(E.sellsBelowCost(p)).toBe(false);
  });

  it("built-in default (before any saved row) is 18% too; no provider uplift left on Velocity", () => {
    expect(E.BUILT_IN_PROVIDER_BPS.velocity).toBe(1800);
    expect(E.baseUpliftFor("velocity", "B2C")).toBe(0);
    expect(E.pickMarkup([], "velocity", "B2C", null)).toMatchObject({ bps: 1800 });
  });

  it("other couriers are unchanged: Shipmozo ₹100 → ₹110, Shypfy B2B still gets its 10% buffer first", async () => {
    const p = await price(quote("shipmozo", [{ code: "freight", label: "Freight", amount: 100_00 }]));
    expect(p.markup).toMatchObject({ bps: 1000 });
    expect(p.sellingSubtotal).toBe(110_00);
    expect(E.baseUpliftFor("shypfy", "B2B")).toBe(1000);
  });
});
