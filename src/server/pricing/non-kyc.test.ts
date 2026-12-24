import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const Q = await import("@/server/quotes/service");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values([{ id: "o_new", name: "N", businessName: "New Co", kycStatus: "not_started" }, { id: "o_ok", name: "K", businessName: "KYC Co", kycStatus: "approved" }]);
  await db.insert(schema.markupRules).values({ id: "mr_ok", provider: "*", orgId: "o_ok", bps: 1200, version: 1, effectiveFrom: new Date(0) });
});

describe("default margins (owner 2026-12-03) and accounts without approved KYC", () => {
  it("migration 0063 saves the defaults: 10% everywhere, 15% on Velocity, editable rows", async () => {
    const rows = (await db.select().from(schema.markupRules)).filter((r) => r.orgId === null && !r.clearedAt);
    const bps = Object.fromEntries(rows.map((r) => [r.provider, r.bps]));
    expect(bps).toMatchObject({ "*": 1000, "shipmozo:B2C": 1000, "shipmozo:B2B": 1000, "velocity:B2C": 1500, delhivery_b2c: 2000 /* owner 2026-12-24, migration 0134 */, delhivery_b2b: 1000, "shiporax:B2C": 1000, "shiprocket:B2C": 1000 });
  });
  it("the public calculator and new / non-KYC accounts see the defaults (plans off, owner 2026-12-04; no separate non-KYC margin)", async () => {
    expect(await Q.effectiveMarkup("shipmozo", "B2C", null)).toMatchObject({ bps: 1000, source: "provider_default" });
    expect(await Q.effectiveMarkup("delhivery_b2b", "B2B", null)).toMatchObject({ bps: 1000 });
    expect(await Q.effectiveMarkup("velocity", "B2C", null)).toMatchObject({ bps: 1500, source: "provider_default" });
    expect(await Q.effectiveMarkup("shipmozo", "B2C", "o_new")).toMatchObject({ bps: 1000, source: "provider_default" });
    expect(await Q.effectiveMarkup("velocity", "B2C", "o_new")).toMatchObject({ bps: 1500, source: "provider_default" });
    expect(await Q.nonKycRule("o_new")).toBeNull();
    expect(await Q.effectiveMarkup("shipmozo", "B2C", "o_ok")).toMatchObject({ bps: 1200, source: "customer_override" });
  });
  it("a client's own % per provider applies before KYC approval too", async () => {
    await db.insert(schema.markupRules).values({ id: "mr_v", provider: "velocity", orgId: "o_new", bps: 2000, version: 1, effectiveFrom: new Date(0) });
    expect(await Q.effectiveMarkup("velocity", "B2C", "o_new")).toMatchObject({ bps: 2000, source: "customer_override" });
    expect(await Q.effectiveMarkup("shipmozo", "B2C", "o_new")).toMatchObject({ bps: 1000, source: "provider_default" });
  });
  it("Admin can switch the separate non-KYC margin back on; a client's own % still wins; the public calculator is never affected", async () => {
    await db.insert(schema.orgs).values({ id: "o_plain", name: "P", businessName: "Plain Co", kycStatus: "pending" });
    await db.update(schema.pricingSettings).set({ value: { enabled: true, bps: 4000 } }).where(eq(schema.pricingSettings.key, "non_kyc_markup"));
    expect((await Q.nonKycRule("o_plain"))?.bps).toBe(4000);
    expect(await Q.nonKycRule("o_new")).toBeNull(); // has its own % (Velocity)
    expect(await Q.nonKycRule(null)).toBeNull();
    await db.update(schema.orgs).set({ kycStatus: "approved" }).where(eq(schema.orgs.id, "o_plain"));
    expect(await Q.nonKycRule("o_plain")).toBeNull();
  });
});
