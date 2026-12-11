import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";
import { B2B_ABOVE_KG, LANDING_MARGIN, checkPackages, defaultBox, modeForKg } from "@/lib/landing-rates";
import { chargeableKg } from "@/lib/payment";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { getQuotes } = await import("./service");
const req = { mode: "B2C" as const, originPincode: "122001", destinationPincode: "110001", paymentType: "prepaid" as const, codAmount: 0, declaredValue: 100000, packages: [{ count: 1, lengthMm: 220, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] };
const subtotal = async (opts: Parameters<typeof getQuotes>[2]) => (await getQuotes(req, null, { persist: false, ...opts })).offers[0].sellingSubtotal;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.providerAccounts).values({ id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} });
});

describe("Check Shipping Rates margins (owner 2026-12-05)", () => {
  it("10% on every courier, 15% on the adapters named (Velocity) — on the courier's own rate", async () => {
    const cost = await subtotal({ markupBps: 0 });
    expect(Math.abs(await subtotal({ adapterMarginBps: LANDING_MARGIN }) - cost * 1.1)).toBeLessThanOrEqual(2); // paise, per-line rounding
    expect(Math.abs(await subtotal({ adapterMarginBps: { default: 1000, byAdapter: { demo: 1500 } } }) - cost * 1.15)).toBeLessThanOrEqual(2);
    expect(LANDING_MARGIN.byAdapter.velocity).toBe(1500);
  });

  it("COD: the courier's COD charge is in the cost, and the margin is exactly 10% of it all", async () => {
    const codReq = { ...req, paymentType: "cod" as const, codAmount: 149900 };
    const run = async (o: Parameters<typeof getQuotes>[2]) => (await getQuotes(codReq, null, { persist: false, ...o })).offers[0];
    const cost = await run({ markupBps: 0 });
    const sold = await run({ adapterMarginBps: LANDING_MARGIN });
    expect(cost.sellingSubtotal).toBeGreaterThan(await subtotal({ markupBps: 0 })); // COD costs more than prepaid
    expect(Math.abs(sold.sellingSubtotal - cost.sellingSubtotal * 1.1)).toBeLessThanOrEqual(3);
    expect(Math.abs(sold.total - (sold.sellingSubtotal + sold.gst))).toBeLessThanOrEqual(1);
  });

  it("over 15 kg is B2B, 15 kg and below B2C; the default box never adds volumetric weight", () => {
    expect(modeForKg(B2B_ABOVE_KG)).toBe("B2C");
    expect(modeForKg(15.01)).toBe("B2B");
    for (const kg of [0.1, 0.5, 2, 15, 16, 100, 1000]) {
      const b = defaultBox(kg);
      const cm3 = b.lengthCm * b.breadthCm * b.heightCm;
      expect(cm3 / 5000).toBeLessThanOrEqual(Math.max(kg, 0.2));
      expect((cm3 / 28317) * 6).toBeLessThanOrEqual(Math.max(kg, 0.22));
    }
  });
});

describe("calculator boxes (owner 2026-12-12): quantity, weight and size, several box sizes", () => {
  it("each size keeps its L × B × H; volumetric weight counts; a size left blank keeps the weight typed", () => {
    const pk = checkPackages({ boxes: [{ count: 3, weightKg: 2, lengthCm: 40, breadthCm: 30, heightCm: 30 }, { count: 2, weightKg: 1.5 }] });
    expect(pk[0]).toEqual({ count: 3, lengthCm: 40, breadthCm: 30, heightCm: 30, weightKg: 2 });
    expect(pk[1].count).toBe(2);
    // actual 3×2 + 2×1.5 = 9 kg; volumetric 3 × 7.2 = 21.6 kg (+ the blank box's cube, below its weight) → chargeable > 21.6 → B2B
    const kg = chargeableKg(pk);
    expect(kg).toBeGreaterThan(21.6);
    expect(kg).toBeLessThan(21.6 + 2 * 1.5);
    expect(modeForKg(kg)).toBe("B2B");
    // the older one-weight form: one default box
    expect(checkPackages({ weightKg: 4 })).toEqual([defaultBox(4)]);
    expect(chargeableKg(checkPackages({ boxes: [{ count: 1, weightKg: 4 }] }))).toBe(4);
  });
});
