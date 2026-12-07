import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { adjustedMargins, applyRtoCover, coverDecision, coverPremium, netRate, validCover } from "@/lib/rate-studio";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
vi.mock("@/server/price-list", async (orig) => ({ ...(await orig<typeof import("@/server/price-list")>()), priceList: async () => ({ error: "test" }) }));

const S = await import("./rate-studio");
const E = await import("@/server/pricing/engine");
const Q = await import("@/server/quotes/service");
const RTO = await import("@/server/rto/charges");

const ORG = "org_studio";
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "Studio", businessName: "Studio Client", kycStatus: "approved" });
  await db.insert(schema.wallets).values({ id: "w_studio", orgId: ORG, postedPaise: 1_000_000 });
});

describe("margin table", () => {
  it("moves every margin by the points typed and never below 0%", () => {
    expect(adjustedMargins({ "*": 1000, velocity: 1500, shipmozo: 300 }, 500)).toEqual({ "*": 1500, velocity: 2000, shipmozo: 800 });
    expect(adjustedMargins({ "*": 1000, velocity: 1500, shipmozo: 300 }, -500)).toEqual({ "*": 500, velocity: 1000, shipmozo: 0 });
  });
});

describe("RTO cover math", () => {
  const c = { coverBps: 2000, marginBps: 1000 };
  it("premium = RTO cost × cover% × (1 + margin), rounded up", () => {
    expect(coverPremium(10_000, c)).toBe(2_200); // ₹100 RTO cost → ₹22
    expect(coverPremium(0, c)).toBe(0);
    expect(netRate(11_800, 10_000, c)).toBe(14_000); // ₹118 + ₹22 → ₹140 (whole rupees up)
  });
  it("cover settings are kept in range", () => {
    expect(validCover({ coverBps: 99_999, marginBps: -5 })).toEqual({ coverBps: 6000, marginBps: 0 });
    expect(validCover(null)).toEqual({ coverBps: 2000, marginBps: 1000 });
  });
  it("adds the premium as its own line; GST once; the lines still add up", () => {
    const p = { gstBps: 1800, sellingSubtotal: 12_000, gst: 2_160, total: 14_160, costPreTax: 10_000,
      lines: [{ code: "freight", label: "Freight", costPreTax: 9_000, sellPreTax: 10_800, markupEligible: true }, { code: "fuel", label: "Fuel", costPreTax: 1_000, sellPreTax: 1_200, markupEligible: true }] };
    const x = applyRtoCover(p, c);
    expect(x.rtoCover).toEqual({ premiumPrePaise: 2_200, rtoCostPrePaise: 10_000, coverBps: 2000, marginBps: 1000 });
    expect(x.sellingSubtotal).toBe(14_200);
    expect(x.lines.reduce((t, l) => t + l.sellPreTax, 0)).toBe(14_200);
    expect(x.total).toBe(14_200 + Math.round(14_200 * 0.18));
    expect(E.sellsBelowCost(x)).toBe(false);
  });
  it("pool rule: whatever the return pattern, waived RTO cost never exceeds the premiums collected", () => {
    let seed = 7;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (const rtoRate of [0.02, 0.15, 0.2, 0.35, 0.8]) {
      let pool = 0, premiums = 0, waived = 0;
      for (let i = 0; i < 5_000; i++) {
        const cost = 4_000 + Math.floor(rnd() * 20_000);
        const prem = coverPremium(cost, c); pool += prem; premiums += prem;
        if (rnd() < rtoRate) { const d = coverDecision(pool, cost); if (d.covered) { pool -= d.usePaise; waived += d.usePaise; } }
        expect(pool).toBeGreaterThanOrEqual(0);
      }
      expect(waived).toBeLessThanOrEqual(premiums);
    }
  });
});

/** A courier cost quote as the studio snapshot keeps it (pre-tax). */
const cq = (adapter: string, freight: number, fuel = 0, mode: "B2C" | "B2B" = "B2C"): import("@/server/pricing/engine").ProviderQuote => ({
  provider: adapter, carrierCode: adapter, carrierName: `${adapter} courier`, serviceName: "Surface", mode, taxInclusive: false, taxRateBps: 0, chargeableWeightGrams: 500,
  components: [{ code: "freight", label: "Freight", amount: freight }, ...(fuel ? [{ code: "fuel" as const, label: "Fuel", amount: fuel }] : [])],
});

function snapshot(): import("./rate-studio").StudioSnapshot {
  const zones = ["A", "B", "C", "D", "E"].map((z) => ({ zone: z, label: z, pin: "110001" }));
  const row = (adapter: string, base: number) => ({
    key: adapter, adapter, carrierCode: adapter, carrierName: `${adapter} courier`, serviceName: "Surface", eta: 3,
    cells: Object.fromEntries(zones.map((z, i) => [z.zone, { 500: cq(adapter, base + i * 1_000, 500), 1000: cq(adapter, 2 * base + i * 1_500, 700) }])),
  });
  return { v: 1, mode: "B2C", origin: "110034", orgId: null, fetchedAt: new Date().toISOString(), gstBps: 1800, zones, slabs: [500, 1000],
    mix: { A: 10, B: 20, C: 20, D: 40, E: 10 }, mixFromOrders: false, rows: [row("shipmozo", 3_000), row("velocity", 2_800), row("delhivery_b2c", 3_500), row("shiprocket", 3_200)] };
}

describe("studio prices = booking prices after activation", () => {
  it("every cell is above cost; flat never below average cost + safety margin", async () => {
    for (const adj of [-100, -5, 0, 5]) {
      const chart = S.priceSnapshot(snapshot(), adjustedMargins(await S.defaultMarginTable(), adj * 100), { coverBps: 2000, marginBps: 1000 });
      expect(chart.check.belowCost).toBe(0);
      expect(chart.check.minFwdProfit).toBeGreaterThanOrEqual(0);
      expect(chart.check.minFlatProfit).toBeGreaterThanOrEqual(0);
      for (const r of chart.rows) for (const z of Object.values(r.cells)) for (const c of Object.values(z)) expect(c.net).toBeGreaterThanOrEqual(c.fwd);
    }
  });

  it("activation saves the chart's margins: the client's quotes match the PDF cell for cell", async () => {
    const adj = 300;
    const snap = snapshot();
    const chart = S.priceSnapshot(snap, adjustedMargins(await S.defaultMarginTable(), adj), { coverBps: 2000, marginBps: 1000 });
    await S.activateStudioRates(ORG, { adjBps: adj, flat: false, cover: { coverBps: 2000, marginBps: 1000 }, origin: "110034" }, "usr_owner");
    for (const [ri, r] of snap.rows.entries()) {
      const mk = E.withBaseUplift(r.adapter, await Q.effectiveMarkup(r.adapter, "B2C", ORG), "B2C");
      expect(mk.source === "customer_override" || mk.marginBps != null).toBe(true);
      for (const [zone, bySlab] of Object.entries(r.cells)) for (const [g, q] of Object.entries(bySlab)) {
        const booked = E.priceQuote(q, mk, { gstBps: 1800, componentRules: E.ALL_ELIGIBLE_COMPONENT_RULES });
        expect(booked.total).toBe(chart.rows[ri].cells[zone][Number(g)].fwd);
      }
    }
    // the Forward + RTO plan is on for the client
    expect(await Q.rtoCoverFor(ORG)).toEqual({ coverBps: 2000, marginBps: 1000 });
    // a second activation at another margin replaces the first
    await S.activateStudioRates(ORG, { adjBps: -200, flat: true, cover: null, origin: "110034" }, "usr_owner");
    expect(await Q.rtoCoverFor(ORG)).toBeNull();
    expect((await S.clientRateState(ORG)).flat).toBe(true);
    // the account now prices at exactly this chart, and the studio reopens this client at the same rates
    expect((await S.accountMatch(ORG, -200)).match).toBe(true);
    expect((await S.accountMatch(ORG, 0)).match).toBe(false);
    expect((await S.parseStudioParams({ org: ORG })).adjBps).toBe(-200);
  });
});

describe("RTO cover at return time", () => {
  let n = 0;
  async function ship(status: string, cover: { premium: number; cost: number } | null, booking = "confirmed") {
    n++;
    const priced = { gstBps: 1800, gst: 0, lines: [{ code: "freight", label: "Freight", costPreTax: 9_000, markupEligible: true, sellPreTax: 10_000 }],
      ...(cover ? { rtoCover: { premiumPrePaise: cover.premium, rtoCostPrePaise: cover.cost, coverBps: 2000, marginBps: 1000 } } : {}) };
    await db.insert(schema.quotes).values({ id: `q_st${n}`, orgId: ORG, provider: "demo", carrierCode: "demo", serviceName: "S", mode: "B2C", request: {}, priced, totalPaise: 11_800, expiresAt: new Date("2027-01-01") });
    await db.insert(schema.orders).values({ id: `o_st${n}`, orgId: ORG, orderNumber: `ST${n}`, mode: "B2C", paymentType: "cod", codAmountPaise: 50_000, declaredValuePaise: 50_000, status: "booked",
      consignee: { name: "B", mobile: "9876543210", line1: "x", city: "Delhi", state: "DL", pincode: "110001" } });
    await db.insert(schema.shipments).values({ id: `s_st${n}`, orgId: ORG, orderId: `o_st${n}`, providerAccountId: "pa", provider: "demo", carrierCode: "demo", carrierName: "Delhivery", serviceName: "S", awb: `AWBST${n}`,
      bookingStatus: booking, status, quoteId: `q_st${n}`, sellPaise: 11_800, costPaise: 9_000, carrierChargePaise: 9_500, chargeableWeightGrams: 500 });
    return `s_st${n}`;
  }

  it("a return is free while the pool holds its cost, charged normally when it does not; never negative", async () => {
    // 10 delivered parcels on the cover: pool = 10 × ₹22 = ₹220; a cancelled booking's premium does not count
    for (let i = 0; i < 10; i++) await ship("delivered", { premium: 2_200, cost: 10_000 });
    await ship("cancelled", { premium: 2_200, cost: 10_000 }, "cancelled");
    expect((await RTO.rtoCoverPool(ORG)).poolPaise).toBe(22_000);
    const r1 = await ship("rto_delivered", { premium: 2_200, cost: 10_000 }); // pool ₹242 → covers ₹100
    const r2 = await ship("rto_delivered", { premium: 2_200, cost: 10_000 }); // pool ₹164 → covers ₹100
    const r3 = await ship("rto_delivered", { premium: 2_200, cost: 10_000 }); // pool ₹86 → short: normal RTO
    await RTO.sweepRtoCharges();
    const rows = await db.select().from(schema.rtoCharges).where(eq(schema.rtoCharges.orgId, ORG));
    const by = (id: string) => rows.find((r) => r.shipmentId === id)!;
    expect([by(r1).coverPaise, by(r2).coverPaise, by(r3).coverPaise]).toEqual([10_000, 10_000, 0]);
    expect(by(r1).estimatePaise).toBe(0);
    expect(by(r3).estimatePaise).toBeGreaterThan(0);
    expect(by(r3).estimateBasis).toMatch(/cover balance too low/);
    const pool = await RTO.rtoCoverPool(ORG);
    expect(pool.poolPaise).toBe(13 * 2_200 - 20_000);
    expect(pool.poolPaise).toBeGreaterThanOrEqual(0);
    // confirming a covered return never charges the wallet, even with the courier's final amount
    const before = (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise;
    expect(await RTO.confirmRtoCharge("staff1", { shipmentId: r1, finalPaise: 12_000, source: "carrier_invoice", reference: "INV-1" })).toMatchObject({ walletDeltaPaise: 0, state: "reconciled" });
    expect((await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise).toBe(before);
    // the uncovered one is charged as usual
    expect((await RTO.confirmRtoCharge("staff1", { shipmentId: r3, finalPaise: 12_000, source: "carrier_invoice", reference: "INV-3" })).walletDeltaPaise).toBe(12_000);
    expect((await RTO.rtoReport(ORG, { awb: "AWBST" + r1.replace("s_st", "") }))[0]).toMatchObject({ covered: true, finalChargePaise: 0 });
  });
});
