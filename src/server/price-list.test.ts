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
  it("B2C: five zones, forward and RTO never below cost, flat never below average cost + safety margin", async () => {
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
      // owner 2026-12-07: average price over the mix, at least average cost + 5% (a costlier lane is charged at cost at booking)
      expect(f.flat).toBeGreaterThanOrEqual(f.floor);
      expect(f.flat).toBeGreaterThanOrEqual(Math.min(...Object.values(r.zones).flatMap((z) => (z[g] ? [z[g].fwdCost] : []))));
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

describe("Flat plan at booking", () => {
  const req = (dest: string, direction: "forward" | "reverse" = "forward") => ({ mode: "B2C" as const, direction, originPincode: "400001", destinationPincode: dest, paymentType: "prepaid" as const, codAmount: 0, declaredValue: 100_000, packages: [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: 900 }] });
  it("charges one all-India price per courier and slab, never below cost; reverse and opted-out quotes stay zone-priced", async () => {
    const { getQuotes } = await import("@/server/quotes/service");
    const { saveOrgSetting } = await import("@/server/couriers");
    const chart = (await priceList(ORG, true, "B2C")) as List;
    await saveOrgSetting(ORG, "flat_plan", { enabled: true });
    const near = (await getQuotes(req("400070"), ORG, { persist: false })).offers;
    const far = (await getQuotes(req("781001"), ORG, { persist: false })).offers;
    expect(near.length).toBeGreaterThan(0);
    for (const o of near) {
      const f = far.find((x) => x.carrierCode === o.carrierCode && x.serviceName === o.serviceName);
      const row = chart.rows.find((r) => r.carrierCode === o.carrierCode && r.serviceName === o.serviceName)!;
      expect(o.flatPlan?.slabGrams).toBe(1000);
      expect(o.total).toBeGreaterThanOrEqual(o.costPreTax); // never below cost
      // far lane: the same flat price, unless its own cost is higher — then its cost (never a loss)
      if (f) {
        expect(f.total).toBeGreaterThanOrEqual(o.total - 1);
        expect(f.sellingSubtotal).toBeGreaterThanOrEqual(f.costPreTax);
        if (f.total > o.total + 1) expect(f.sellingSubtotal).toBe(f.costPreTax);
      }
      expect(Math.abs(o.total - row.flat[1000].flat)).toBeLessThanOrEqual(1);
    }
    const rev = (await getQuotes(req("781001", "reverse"), ORG, { persist: false })).offers;
    expect(rev.every((o) => !o.flatPlan)).toBe(true);
    const zoned = (await getQuotes(req("781001"), ORG, { persist: false, flat: false })).offers;
    expect(zoned.every((o) => !o.flatPlan)).toBe(true);
    await saveOrgSetting(ORG, "flat_plan", { enabled: false });
    expect((await getQuotes(req("781001"), ORG, { persist: false })).offers.every((o) => !o.flatPlan)).toBe(true);
  });
});
