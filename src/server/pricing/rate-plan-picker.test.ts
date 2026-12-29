import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
const session = { orgId: "org_own", userId: "u", impersonatorId: null as string | null, impersonatorKind: null as string | null };
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/auth/session", () => ({ apiCustomer: async () => session }));
vi.mock("@/server/security/rate-limit", () => ({ rateLimit: async () => ({ ok: true }), clientIp: () => "1.1.1.1" }));
vi.mock("@/server/pincode", () => ({ lookupPincode: async () => ({ status: "found", city: "X", state: "Y" }) }));

const PL = await import("./price-lists");
const { POST } = await import("@/app/api/portal/rates/route");
const body = { originPincode: "249402", destinationPincode: "400001", paymentType: "prepaid", declaredValueRupees: 1000, packages: [{ count: 1, lengthCm: 10, breadthCm: 10, heightCm: 10, weightKg: 0.5 }] };
type O = { carrierCode: string; serviceName: string; mode: string; total: number; cost?: { total: number } };
const rates = async (orgId: string, extra: object = {}) => {
  session.orgId = orgId;
  const r = await POST(new Request("http://x/api/portal/rates/", { method: "POST", body: JSON.stringify({ ...body, ...extra }) }));
  return { status: r.status, j: await r.json() };
};
const prices = (offers: O[]) => Object.fromEntries(offers.map((o) => [`${o.mode}|${o.carrierCode}|${o.serviceName}`, o.total]));
const ids: Record<string, string> = {};

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.providerAccounts).values({ id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} }).onConflictDoNothing();
  for (const [id, n] of [["org_own", "Penvish Bath Fitting"], ["org_gold", "A"], ["org_plus", "B"], ["org_ent", "C"], ["org_flat", "D"]]) {
    await db.insert(schema.orgs).values({ id, name: n, businessName: n, kycStatus: "approved" });
    await db.insert(schema.warehouses).values({ id: `wh_${id}`, orgId: id, label: "Main", contactName: "R", mobile: "9876543210", mobileVerifiedAt: new Date(), line1: "P", pincode: "249402", city: "Haridwar", state: "Uttarakhand", code: `W${id}`, isDefault: true });
  }
  await db.insert(schema.featureOverrides).values({ id: "fo", orgId: "org_own", module: "rate_plan_picker", enabled: true });
  const m = (bps: number) => Object.fromEntries(PL.LIST_KEYS.map(({ key }) => [key, bps]));
  for (const [org, name, bps, kind] of [["org_gold", "Gold", 2000, "zone"], ["org_plus", "Gold Plus", 1200, "zone"], ["org_ent", "Enterprise", 500, "zone"], ["org_flat", "Flat Gold", 2000, "flat"]] as const) {
    ids[org] = await PL.createPriceList(name, m(bps), "u", kind);
    await PL.activatePriceList(org, ids[org], "u");
  }
}, 180_000);

describe("Rate Calculator plan choice (owner 2026-12-17)", () => {
  it("each plan shows exactly what an account on that plan pays", async () => {
    const own = prices((await rates("org_own")).j.offers);
    const seen: number[] = [];
    for (const org of ["org_gold", "org_plus", "org_ent"]) {
      const real = prices((await rates(org)).j.offers);
      const { status, j } = await rates("org_own", { ratePlanId: ids[org] });
      expect(status).toBe(200);
      expect(Object.keys(real).length).toBeGreaterThan(0);
      expect(prices(j.offers)).toEqual(real);
      expect(j.ratePlan.id).toBe(ids[org]);
      expect(j.plans).toBeNull();
      seen.push(Math.min(...Object.values(real)));
    }
    expect(seen[0]).toBeGreaterThan(seen[1]);
    expect(seen[1]).toBeGreaterThan(seen[2]);
    expect(prices((await rates("org_own")).j.offers)).toEqual(own); // the account's own rates did not move
  }, 120_000);

  it("the Sales360 calculator (owner 2026-12-26) shows what an account on the plan pays, never cost or margin; zone plans only", async () => {
    vi.doMock("@/server/sales360/actor", () => ({ apiActor: async () => ({ userId: "st", role: "sales", s360: "executive", name: "Ravi" }) }));
    const { POST } = await import("@/app/api/admin/sales360/rates/route");
    const ask = async (ratePlanId: string) => { const r = await POST(new Request("http://x/", { method: "POST", body: JSON.stringify({ ...body, ratePlanId }) })); return { status: r.status, text: await r.text() }; };
    for (const org of ["org_gold", "org_plus", "org_ent"]) {
      const r = await ask(ids[org]);
      expect(r.status).toBe(200);
      expect(prices(JSON.parse(r.text).offers)).toEqual(prices((await rates(org)).j.offers));
      expect(r.text).not.toMatch(/cost|margin|markup|bps/i);
    }
    expect((await ask(ids.org_flat)).status).toBe(422);
  }, 120_000);

  it("the public plan comparison (owner 2026-12-29): each plan as an account on it pays, each courier asked once, nothing internal shown", async () => {
    const { demoAdapter } = await import("@/server/providers/demo");
    const { POST } = await import("@/app/api/public/plan-rates/route");
    const spy = vi.spyOn(demoAdapter, "quote");
    const r = await POST(new Request("http://x/", { method: "POST", body: JSON.stringify(body) }));
    const asked = spy.mock.calls.map((c) => JSON.stringify(c[1]));
    spy.mockRestore();
    const text = await r.text();
    expect(r.status).toBe(200);
    expect(asked.length).toBeGreaterThan(0);
    expect(new Set(asked).size).toBe(asked.length);
    const { offers } = JSON.parse(text) as { offers: Array<O & { prices: Array<{ name: string; total: number }> }> };
    for (const [org, name] of [["org_gold", "Gold"], ["org_plus", "Gold Plus"]]) {
      expect(prices(offers.map((o) => ({ ...o, total: o.prices.find((p) => p.name === name)!.total })))).toEqual(prices((await rates(org)).j.offers));
    }
    expect(text).not.toMatch(/cost|margin|markup|bps|Enterprise/i);
  }, 120_000);

  it("a Flat plan: asked to wait while its chart is built, then the Flat price of an account on it", async () => {
    const first = await rates("org_own", { ratePlanId: ids.org_flat });
    expect(first.status).toBe(503);
    expect(first.j.error.message).toContain("being prepared");
    const { loadSnapshot } = await import("@/server/rate-studio");
    await loadSnapshot("B2C", "249402", null);
    const b2c = (x: { j: { offers: O[] } }) => prices(x.j.offers.filter((o) => o.mode === "B2C"));
    const got = b2c(await rates("org_own", { ratePlanId: ids.org_flat }));
    expect(Object.keys(got).length).toBeGreaterThan(0);
    expect(got).toEqual(b2c(await rates("org_flat")));
  }, 120_000);

  it("courier cost only in Admin view; nothing saved; the choice is ignored without the switch", async () => {
    const n = async () => (await db.select().from(schema.quotes)).length;
    const before = await n();
    expect((await rates("org_own", { ratePlanId: ids.org_gold })).j.offers[0].cost).toBeUndefined();
    expect(await n()).toBe(before);
    Object.assign(session, { impersonatorId: "st", impersonatorKind: "staff" });
    expect((await rates("org_own", { ratePlanId: ids.org_gold })).j.offers[0].cost.total).toBeGreaterThan(0);
    Object.assign(session, { impersonatorId: null, impersonatorKind: null });
    const other = await rates("org_gold", { ratePlanId: ids.org_ent });
    expect(other.j.ratePlan).toBeNull();
    expect(prices(other.j.offers)).toEqual(prices((await rates("org_gold")).j.offers));
    expect((await rates("org_own", { ratePlanId: "pl_none" })).status).toBe(422);
  }, 120_000);

  it("the migration switches it on for Penvish Bath Fitting only", async () => {
    await db.delete(schema.featureOverrides);
    await db.execute(sql.raw(readFileSync("migrations/0120_rate_plan_picker.sql", "utf8").split("--> statement-breakpoint")[0]));
    const on = await db.select().from(schema.featureOverrides).where(eq(schema.featureOverrides.module, "rate_plan_picker"));
    expect(on.map((r) => r.orgId)).toEqual(["org_own"]);
  });
});

describe("Flat All-in in the plan picker (owner 2026-12-18)", () => {
  it("listed once its card exists; shows the card price per courier, nothing saved", async () => {
    const R = await import("./rate-plan-picker");
    const A = await import("./allin");
    expect((await R.ratePlanOptions()).some((o) => o.kind === "allin")).toBe(false);
    await A.recalcAllinCard({}, "staff1");
    const opts = await R.ratePlanOptions();
    expect(opts.find((o) => o.kind === "allin")).toEqual(R.ALLIN_OPTION);
    const before = (await db.select({ n: sql<number>`count(*)::int` }).from(schema.quotes))[0].n;
    const { status, j } = await rates("org_own", { ratePlanId: "allin" });
    expect(status).toBe(200);
    expect(j.ratePlan).toEqual(R.ALLIN_OPTION);
    const card = await A.allinCard();
    const { preTax } = await import("@/lib/allin");
    const want = card.cells["500"]!.surface!.pricePaise;
    expect((j.offers as O[]).every((o) => o.mode === "B2C")).toBe(true); // B2B prices would hide the Flat All-in price
    const offers = j.offers as O[];
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.some((o) => o.total === want)).toBe(true);
    expect((await db.select({ n: sql<number>`count(*)::int` }).from(schema.quotes))[0].n).toBe(before);
  });
});
