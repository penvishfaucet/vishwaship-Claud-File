import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { getQuotes } = await import("./service");
const { rememberNsz, rememberUnserviceable } = await import("@/server/carriers/nsz");
const { choose } = await import("@/server/auto-assign");

const req = { mode: "B2C" as const, originPincode: "331022", destinationPincode: "683579", paymentType: "prepaid" as const, codAmount: 0, declaredValue: 399900, packages: [{ count: 1, lengthMm: 430, breadthMm: 490, heightMm: 650, actualWeightGrams: 10_000 }] };
const quote = async (r = req) => (await getQuotes(r, "org_a", { persist: false })).offers;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org_a", name: "A", businessName: "A Co" });
  await db.insert(schema.providerAccounts).values({ id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} });
});

// Owner rule (2026-12-08, again 2026-12-14 for Mahima Handicraft → 683579): every courier a partner returns is shown.
describe("a courier that refused a PIN at an earlier booking", () => {
  it("is still offered with its price, with a warning, listed after the others and never auto-picked", async () => {
    const before = await quote();
    expect(before.length).toBeGreaterThan(1);
    expect(before.every((o) => !o.warning)).toBe(true);
    const refusedCode = before[0].carrierCode;
    await rememberUnserviceable("demo", refusedCode, "d", "683579");
    const after = await quote();
    // nothing hidden, prices unchanged
    expect(after.map((o) => `${o.carrierCode}|${o.serviceName}|${o.total}`).sort()).toEqual(before.map((o) => `${o.carrierCode}|${o.serviceName}|${o.total}`).sort());
    const warned = after.filter((o) => o.warning);
    expect(warned.length).toBeGreaterThan(0);
    expect(warned.every((o) => o.carrierCode === refusedCode)).toBe(true);
    expect(warned[0].warning).toMatch(/refused by this courier/);
    // warned offers come last
    const firstWarned = after.findIndex((o) => o.warning);
    expect(after.slice(firstWarned).every((o) => o.warning)).toBe(true);
    // auto-assign skips it while another courier serves the order, even when it is the customer's preference
    const pick = choose(after, [], [refusedCode], { mode: "B2C", payment: "prepaid", warehouseId: null, pincode: "683579", grams: 10_000 } as never);
    expect(pick?.offer.warning).toBeUndefined();
    // another PIN: no warning
    expect((await quote({ ...req, destinationPincode: "110001" })).every((o) => !o.warning)).toBe(true);
  });

  it("an NSZ PIN keeps every rate of that integration, each with a warning", async () => {
    await rememberNsz("demo", "683580");
    const offers = await quote({ ...req, destinationPincode: "683580" });
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((o) => /non-serviceable zone/.test(o.warning ?? ""))).toBe(true);
  });
});
