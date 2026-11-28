import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

// Real Postgres (PGlite + migrations) and the demo courier: the Rate Chart built by the same engine as booking.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { priceList } = await import("./price-list");
const { setMarkup } = await import("@/server/pricing/rules");

const ORG = "org_rc";
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "Rate Chart Co", businessName: "Rate Chart Co" });
  await db.insert(schema.providerAccounts).values({ id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} });
  await db.insert(schema.warehouses).values({ id: "wh_rc", orgId: ORG, label: "Main", contactName: "Ravi", mobile: "9876543210", mobileVerifiedAt: new Date(), line1: "Plot 1", pincode: "400001", city: "Mumbai", state: "Maharashtra", code: "W2001", isDefault: true });
});

type List = Exclude<Awaited<ReturnType<typeof priceList>>, { error: string }>;
const cells = (pl: List) => pl.rows.flatMap((r) => Object.values(r.zones).flatMap((z) => Object.values(z)));

describe("Rate Chart", () => {
  it("B2C: five zones, forward and RTO never below cost, flat never below any zone's cost", async () => {
    const pl = (await priceList(ORG, true, "B2C")) as List;
    expect("error" in pl).toBe(false);
    expect(pl.zones.map((z) => z.zone)).toEqual(["A", "B", "C", "D", "E"]);
    expect(pl.zones.find((z) => z.zone === "B")!.pin).toBe("411001"); // within state of Mumbai = Pune
    expect(pl.rows.length).toBeGreaterThan(0);
    for (const c of cells(pl)) {
      expect(c.fwd).toBeGreaterThanOrEqual(c.fwdCost);
      expect(c.rto).toBeGreaterThanOrEqual(c.rtoCost);
      expect(c.rto).toBeLessThanOrEqual(c.fwd);
    }
    for (const r of pl.rows) for (const g of pl.slabs) {
      const f = r.flat[g];
      if (!f) continue;
      for (const z of Object.values(r.zones)) if (z[g]) expect(f.flat).toBeGreaterThanOrEqual(z[g].fwdCost);
    }
  });

  it("follows the client's commission: a higher % gives higher rates on every cell", async () => {
    await setMarkup("*", ORG, 1000, "usr_staff"); // 10%
    const ten = (await priceList(ORG, true, "B2C")) as List;
    await setMarkup("*", ORG, 2000, "usr_staff"); // 20%
    const twenty = (await priceList(ORG, true, "B2C")) as List;
    expect(twenty.markupPct).toBeGreaterThan(ten.markupPct);
    const a = cells(ten), b = cells(twenty);
    expect(a.length).toBe(b.length);
    a.forEach((c, i) => {
      expect(b[i].fwdCost).toBe(c.fwdCost); // our cost does not change
      expect(b[i].fwd).toBeGreaterThan(c.fwd);
    });
  });

  it("B2B has its own (heavy) slabs and is cached per mode", async () => {
    const b2b = (await priceList(ORG, true, "B2B")) as List;
    expect(b2b.mode).toBe("B2B");
    expect(b2b.slabs[0]).toBeGreaterThanOrEqual(20000);
    const b2c = (await priceList(ORG, false, "B2C")) as List;
    expect(b2c.mode).toBe("B2C"); // the B2B build did not replace the B2C cache
  });
});
