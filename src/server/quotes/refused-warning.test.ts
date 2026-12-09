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

const req = { mode: "B2C" as const, originPincode: "122001", destinationPincode: "795134", paymentType: "prepaid" as const, codAmount: 0, declaredValue: 100000, packages: [{ count: 1, lengthMm: 220, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] };
const quote = async (r = req) => (await getQuotes(r, "org_a", { persist: false })).offers;

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org_a", name: "A", businessName: "A Co" });
  await db.insert(schema.providerAccounts).values({ id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} });
});

describe("a courier that refused a PIN at booking (owner 2026-12-08: show it, with a warning)", () => {
  it("is still offered, with a warning, and listed after the others", async () => {
    const before = await quote();
    expect(before.length).toBeGreaterThan(1);
    expect(before.every((o) => !o.warning)).toBe(true);
    const refusedCode = before[0].carrierCode;
    await rememberUnserviceable("demo", refusedCode, "d", "795134");
    const after = await quote();
    expect(after.map((o) => o.carrierCode).sort()).toEqual(before.map((o) => o.carrierCode).sort()); // nothing hidden
    const warned = after.filter((o) => o.warning);
    expect(warned.length).toBeGreaterThan(0);
    expect(warned.every((o) => o.carrierCode === refusedCode)).toBe(true);
    expect(warned[0].warning).toMatch(/refused by this courier/);
    // another PIN: no warning
    expect((await quote({ ...req, destinationPincode: "110001" })).every((o) => !o.warning)).toBe(true);
  });

  it("an NSZ PIN keeps every rate of that integration, each with a warning", async () => {
    await rememberNsz("demo", "795135");
    const offers = await quote({ ...req, destinationPincode: "795135" });
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((o) => /non-serviceable zone/.test(o.warning ?? ""))).toBe(true);
  });
});

describe("Velocity / Shipora X B2C accounts on a B2B order (owner 2026-12-08)", () => {
  it("take a one-box B2B order, not a multi-box one; Shipmozo keeps its own rule", async () => {
    const { accountServes } = await import("./service");
    const one = { packages: [{ count: 1, lengthMm: 250, breadthMm: 250, heightMm: 150, actualWeightGrams: 16_000 }] };
    const two = { packages: [{ count: 2, lengthMm: 250, breadthMm: 250, heightMm: 150, actualWeightGrams: 8_000 }] };
    const acct = (adapter: string, cfg: Record<string, unknown> = {}) => ({ adapter, configPublic: { service: "B2C", ...cfg } }) as never;
    for (const a of ["velocity", "shiporax"]) {
      expect(accountServes(acct(a), "B2B", one)).toBe(true);
      expect(accountServes(acct(a), "B2B", two)).toBe(false);
      expect(accountServes(acct(a, { maxWeightGrams: 10_000 }), "B2B", one)).toBe(false);
    }
    expect(accountServes(acct("demo"), "B2B", one)).toBe(false);
  });
});
