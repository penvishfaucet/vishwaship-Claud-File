/** Owner 2026-12-28 (Ekkam): the most-profitable-partner pick never hides our own courier account, prepaid or COD. */
import { beforeAll, expect, it, vi } from "vitest";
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
vi.mock("@/server/carriers/verification", () => ({ canTakeBookings: () => true }));

/** As live on 2026-12-28, 110086 to 800008, 368 kg: the partner's service has another name on prepaid and on COD. */
const RATES: Record<string, (pay: string) => Array<[service: string, rupees: number]>> = {
  delhivery_b2b: () => [["Delhivery B2B Surface (LTL)", 4000]],
  shipmozo: (pay) => [[pay === "cod" ? "Delhivery B2B LTL" : "Delhivery B2B LTL II", 5300]],
  shipmozo_plus: (pay) => [[pay === "cod" ? "Delhivery B2B LTL" : "Delhivery B2B LTL II", 5200]],
};
vi.mock("@/server/providers/registry", () => ({
  providerContext: async () => ({}),
  adapterFor: (a: { adapter: string }) => (RATES[a.adapter] ? {
    key: a.adapter, implemented: ["quote", "book"], paymentModes: ["prepaid", "cod"],
    quote: async (_c: unknown, req: { paymentType: string }) => ({ ok: true, value: RATES[a.adapter](req.paymentType).map(([serviceName, r]) => ({
      provider: a.adapter, carrierCode: "delhivery", carrierName: "Delhivery", serviceName, mode: "B2B", components: [{ code: "freight", label: "Freight", amount: r * 100 }],
      taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: 368_000,
    })) }),
  } : null),
}));

const Q = await import("./service");
const { bookingQuotes } = await import("./booking-quotes");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.providerAccounts).values(Object.keys(RATES).map((adapter) => (
    { id: `pa_${adapter}`, adapter, category: "shipping" as const, label: adapter, mode: "live" as const, status: "enabled" as const, configPublic: { service: "B2B" } })));
  await db.update(schema.pricingSettings).set({ value: { all: true, orgIds: [] } }).where(eq(schema.pricingSettings.key, Q.PARTNER_PICK_KEY));
});

it.each(["prepaid", "cod"] as const)("%s: our own Delhivery B2B is offered, and the partners are still merged to one", async (paymentType) => {
  const { offers } = await bookingQuotes({ originPincode: "110086", destinationPincode: "800008", paymentType, codAmount: paymentType === "cod" ? 45_000_00 : 0, declaredValue: 45_000_00,
    packages: [{ count: 10, lengthMm: 600, breadthMm: 500, heightMm: 400, actualWeightGrams: 36_800 }] }, null, { persist: false });
  expect(offers.map((o) => o.provider)).toContain("delhivery_b2b");
  expect(offers[0].provider).toBe("delhivery_b2b"); // the cheapest, so it stands first
  expect(offers.filter((o) => o.provider !== "delhivery_b2b")).toHaveLength(1);
});
