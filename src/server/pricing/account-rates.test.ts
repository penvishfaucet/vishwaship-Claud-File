import { beforeAll, describe, expect, it, vi } from "vitest";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { ratePlanName, rateTone } from "@/lib/account-rate";
import * as schema from "@/server/db/schema";

// Active-rates badge and the all-time lead totals (owner 2026-12-15) on real SQL.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => {} }));
vi.mock("@/server/price-list", () => ({ priceList: async () => ({}) }));
const L = await import("./price-lists");
const R = await import("./rules");
const { accountRates } = await import("./account-rates");
const { leadTotals } = await import("@/server/sales360/core");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values(["a", "b", "c", "d", "e"].map((id) => ({ id, name: id, businessName: id, kycStatus: id === "e" ? "pending" as const : "approved" as const })));
});

describe("accountRates", () => {
  it("shows the same list as accountPriceList, and own margins / Flat / non-KYC apart", async () => {
    const d = await L.defaultPriceList();
    const gold = await L.createPriceList("Gold plan", { ...d.margins, velocity: 1200 }, "u");
    const flat = await L.createPriceList("Flat Gold", { ...d.margins, velocity: 1300 }, "u", "flat");
    await L.activatePriceList("a", gold, "u");
    await L.activatePriceList("b", flat, "u");
    await L.activatePriceList("c", gold, "u");
    await R.saveClientMargins("c", [{ key: "velocity", bps: 2000 }], "u");
    let m = await accountRates();
    expect(m.size).toBe(5);
    expect(m.get("a")).toMatchObject({ key: gold, kind: "list", label: "Gold plan", extras: [] });
    expect(m.get("a")!.since).toBeTruthy();
    expect(m.get("b")).toMatchObject({ key: flat, kind: "flat", extras: [] });
    expect(m.get("c")).toMatchObject({ key: "own", kind: "own", extras: ['Changed by hand after "Gold plan"'], maxBps: 2000 });
    expect(m.get("d")).toMatchObject({ key: d.id, kind: "default", since: null });
    expect(m.get("e")).toMatchObject({ kind: "default" }); // the non-KYC margin is off unless Admin switches it on
    for (const id of ["a", "b", "c", "d", "e"]) expect((await L.accountPriceList(id))?.id ?? "own").toBe(m.get(id)!.key);
    await db.insert(schema.pricingSettings).values({ key: "non_kyc_markup", value: { enabled: true, bps: 3000 } }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: { enabled: true, bps: 3000 } } });
    m = await accountRates(["e"]);
    expect([...m.keys()]).toEqual(["e"]);
    expect(m.get("e")).toMatchObject({ kind: "non_kyc", minBps: 3000 });
    expect((await accountRates([])).size).toBe(0);
  });
});

describe("a courier partner added after the list was saved", () => {
  it("keeps the account on its list, and later list changes still reach it", async () => {
    const d = await L.defaultPriceList();
    const id = await L.createPriceList("Gold Plus", { ...d.margins, velocity: 1000 }, "u");
    // the list and the account as they were before Ekart Direct and QuickPost existed
    const { ekart: _e, quickpost: _q, ...old } = { ...d.margins, velocity: 1000 } as Record<string, number>;
    await db.update(schema.priceLists).set({ margins: old }).where(eq(schema.priceLists.id, id));
    await L.activatePriceList("d", id, "u");
    expect((await accountRates(["d"])).get("d")).toMatchObject({ key: id, kind: "list", label: "Gold Plus", extras: [] });
    expect((await L.accountPriceList("d"))?.id).toBe(id);
    expect(await L.savePriceList(id, "Gold Plus", { ...d.margins, velocity: 1100 }, "u")).toEqual({ updated: 1, kept: 0 });
    expect((await accountRates(["d"])).get("d")).toMatchObject({ key: id });
    // a different margin typed for the new partner is a real change by hand
    await R.saveClientMargins("d", [{ key: "ekart", bps: 2500 }], "u");
    expect((await accountRates(["d"])).get("d")).toMatchObject({ key: "own", base: "Gold Plus" });
  });
});

describe("plan name and colour", () => {
  it("keeps the plan's name after a change by hand", () => {
    expect(ratePlanName({ kind: "own", label: "Own margins", base: "Gold Plus" })).toBe("Gold Plus · changed");
    expect(["Gold Plus", "Gold", "Enterprises", "Silver plan", "Diwali"].map((label) => rateTone({ kind: "list", label }))).toEqual(["goldplus", "gold", "enterprise", "silver", "std"]);
    expect(rateTone({ kind: "own", label: "Own margins" })).toBe("own");
  });
});

describe("leadTotals", () => {
  it("counts every lead ever, per IST month; an executive gets only his own", async () => {
    await db.insert(schema.users).values({ id: "u1", kind: "staff", name: "Ravi", email: "ravi@example.test", staffRole: "sales" });
    const lead = (id: string, at: string, stage: string, to: string | null = null) => ({ id, name: id, source: "website", createdAt: new Date(at), stage, assignedTo: to, firstContactAt: to ? new Date(at) : null });
    await db.insert(schema.crmLeads).values([
      lead("l1", "2026-10-31T19:00:00Z", "converted", "u1"), // 1 Nov 00:30 IST
      lead("l2", "2026-11-10T06:00:00Z", "closed"),
      lead("l3", "2026-12-14T06:00:00Z", "new"),
      lead("l4", "2026-12-15T06:00:00Z", "follow_up", "u1"),
    ] as never);
    const now = new Date("2026-12-15T08:00:00Z");
    const all = await leadTotals({ userId: "o", role: "owner", s360: "owner" }, now);
    expect(all).toMatchObject({ total: 4, converted: 1, closed: 1, open: 2, contacted: 2, today: 1, yesterday: 1, last7: 2 });
    expect(all.months.map((x) => [x.month, x.total, x.converted])).toEqual([["2026-12", 2, 0], ["2026-11", 2, 1]]);
    expect(await leadTotals({ userId: "u1", role: "sales", s360: "executive" }, now)).toMatchObject({ total: 2, converted: 1 });
  });
});
