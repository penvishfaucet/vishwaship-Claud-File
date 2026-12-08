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
    const link = await L.createCustomerRateLink("org_cr", "Custom Brand");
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
});
