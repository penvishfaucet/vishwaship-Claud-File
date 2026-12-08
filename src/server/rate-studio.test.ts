import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";
import { adjustedMargins, applyRtoCover, coverDecision, coverPremium, netRate, suggestCoverBps, validCover } from "@/lib/rate-studio";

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
    expect(validCover(null)).toEqual({ coverBps: 2000, marginBps: 500 });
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
  it("suggested RTO %: own returns blended with the platform's, plus recovery of a shortfall", () => {
    expect(suggestCoverBps({ ownBps: null, n: 0, platformBps: null }).coverBps).toBe(1500); // nothing known: 15%
    expect(suggestCoverBps({ ownBps: 500, n: 0, platformBps: 1200 }).coverBps).toBe(1200);
    expect(suggestCoverBps({ ownBps: 500, n: 900, platformBps: 1500 }).coverBps).toBe(600); // (900×5 + 100×15) / 1000
    expect(suggestCoverBps({ ownBps: 2000, n: 100, platformBps: 1000 }).coverBps).toBe(1500);
    // pool ₹1,000 short on ₹20,000 of monthly RTO cost exposure: +5%
    expect(suggestCoverBps({ ownBps: 1000, n: 10_000, platformBps: 1000, poolPaise: -100_000, premiums30Paise: 50_000, exposure30Paise: 2_000_000 })).toMatchObject({ coverBps: 1500, recoveryBps: 500 });
    // a big surplus lowers it, but never under half the expected returns, and never under 2%
    expect(suggestCoverBps({ ownBps: 1000, n: 10_000, platformBps: 1000, poolPaise: 10_000_000, premiums30Paise: 50_000, exposure30Paise: 2_000_000 }).coverBps).toBe(500);
    expect(suggestCoverBps({ ownBps: 0, n: 100_000, platformBps: 0 }).coverBps).toBe(200);
  });
  it("average system over a year: returns included, open shortfall capped at a month of premiums, premiums pay for the returns", () => {
    let seed = 11;
    const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    for (const trueRate of [0.03, 0.1, 0.2, 0.35]) {
      let pool = 0, premiums = 0, waived = 0, charged = 0, n = 0, returns = 0, maxShort = 0;
      let cover = { coverBps: suggestCoverBps({ ownBps: null, n: 0, platformBps: 1500 }).coverBps, marginBps: 500 };
      const monthPrem: number[] = [];
      const win: Array<[number, number]> = []; // rolling 30 days = the last 300 shipments: [premium, RTO cost]
      let prem30 = 0, exposure30 = 0;
      for (let month = 0; month < 12; month++) {
        for (let i = 0; i < 300; i++) {
          const cost = 4_000 + Math.floor(rnd() * 20_000);
          const prem = coverPremium(cost, cover); pool += prem; premiums += prem;
          win.push([prem, cost]); prem30 += prem; exposure30 += cost;
          if (win.length > 300) { const [op, oc] = win.shift()!; prem30 -= op; exposure30 -= oc; }
          n++;
          if (rnd() < trueRate) {
            returns++;
            const d = coverDecision(pool, cost, prem30);
            if (d.covered) { pool -= d.usePaise; waived += d.usePaise; } else charged += cost;
          }
          maxShort = Math.max(maxShort, -pool);
          expect(-pool).toBeLessThanOrEqual(prem30); // never short by more than the last 30 days' premiums
        }
        monthPrem.push(prem30);
        cover = { ...cover, coverBps: suggestCoverBps({ ownBps: Math.round((returns / n) * 10_000), n, platformBps: 1500, poolPaise: pool, premiums30Paise: prem30, exposure30Paise: exposure30 }).coverBps };
      }
      // over the year the premiums paid for every included return, apart from at most the last month's open shortfall
      expect(waived - premiums).toBeLessThanOrEqual(monthPrem[11]);
      // and at the client's settled rate most returns are included (no RTO bills)
      expect(charged).toBeLessThan(waived);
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

  it("a client with no own margins is on the defaults: it matches the default chart, not a changed one", async () => {
    expect((await S.clientRateState(ORG)).ownMargins).toEqual({});
    expect(await S.accountMatch(ORG, 0)).toEqual({ match: true, differ: [] });
    expect((await S.accountMatch(ORG, 200)).match).toBe(false);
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

  it("returns are included on average: a shortfall up to one month of premiums, then the normal rate; the review recovers it", async () => {
    // 10 delivered + 8 returned parcels on the cover, each paying a ₹22 premium on a ₹100 RTO cost (a cancelled booking's
    // premium does not count): premiums ₹396, also the last 30 days' premiums = the allowed shortfall
    for (let i = 0; i < 10; i++) await ship("delivered", { premium: 2_200, cost: 10_000 });
    await ship("cancelled", { premium: 2_200, cost: 10_000 }, "cancelled");
    const rto: string[] = [];
    for (let i = 0; i < 8; i++) rto.push(await ship("rto_delivered", { premium: 2_200, cost: 10_000 }));
    const p0 = await RTO.rtoCoverPool(ORG);
    expect(p0).toMatchObject({ poolPaise: 39_600, premiums30Paise: 39_600, exposure30Paise: 180_000 });
    await RTO.sweepRtoCharges();
    const rows = await db.select().from(schema.rtoCharges).where(eq(schema.rtoCharges.orgId, ORG));
    const by = (id: string) => rows.find((r) => r.shipmentId === id)!;
    // pool 396 → 296 → 196 → 96 → −4 → −104 → −204 → −304: seven returns included; the eighth would take the
    // shortfall past one month of premiums, so it is charged at the normal RTO rate
    expect(rto.map((id) => by(id).coverPaise)).toEqual([10_000, 10_000, 10_000, 10_000, 10_000, 10_000, 10_000, 0]);
    expect(by(rto[0]).estimatePaise).toBe(0);
    expect(by(rto[7]).estimatePaise).toBeGreaterThan(0);
    expect(by(rto[7]).estimateBasis).toMatch(/far above your usual level/);
    const pool = await RTO.rtoCoverPool(ORG);
    expect(pool.poolPaise).toBe(39_600 - 70_000);
    expect(-pool.poolPaise).toBeLessThanOrEqual(pool.premiums30Paise); // the open shortfall is capped
    // confirming a covered return never charges the wallet; the pool pays the courier's real bill (₹120 incl. GST)
    const before = (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise;
    expect(await RTO.confirmRtoCharge("staff1", { shipmentId: rto[0], finalPaise: 12_000, source: "carrier_invoice", reference: "INV-1" })).toMatchObject({ walletDeltaPaise: 0, state: "reconciled" });
    expect((await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise).toBe(before);
    expect((await db.select().from(schema.rtoCharges).where(eq(schema.rtoCharges.shipmentId, rto[0])))[0].coverPaise).toBe(10_169);
    // a 0 typed for a covered return does not hand its cost back to the pool
    await RTO.confirmRtoCharge("staff1", { shipmentId: rto[1], finalPaise: 0, source: "staff_adjustment", reason: "client pays nothing" });
    expect((await db.select().from(schema.rtoCharges).where(eq(schema.rtoCharges.shipmentId, rto[1])))[0].coverPaise).toBe(10_000);
    // the uncovered one is charged as usual
    expect((await RTO.confirmRtoCharge("staff1", { shipmentId: rto[7], finalPaise: 12_000, source: "carrier_invoice", reference: "INV-8" })).walletDeltaPaise).toBe(12_000);
    expect((await RTO.rtoReport(ORG, { awb: "AWBST" + rto[0].replace("s_st", "") }))[0]).toMatchObject({ covered: true, finalChargePaise: 0 });

    // monthly review: the plan set 31 days ago at 20% is set again from the real returns plus the shortfall
    const { saveOrgSetting, orgSetting } = await import("@/server/couriers");
    await saveOrgSetting(ORG, "rto_cover", { enabled: true, coverBps: 2000, marginBps: 500, at: new Date(Date.now() - 31 * 86400_000).toISOString() });
    const sug = await S.suggestedCover(ORG);
    expect(sug.recoveryBps).toBeGreaterThan(0);
    expect(await S.reviewRtoCovers()).toMatchObject({ checked: 1 });
    const after = await orgSetting<{ coverBps: number; marginBps: number; reviewedAt: string }>(ORG, "rto_cover");
    expect(after!.coverBps).toBe(sug.coverBps);
    expect(after!.coverBps).toBeGreaterThan(2000);
    expect(after!.marginBps).toBe(500);
    // reviewed just now: not again before 30 days
    expect((await S.reviewRtoCovers()).changed).toBe(0);
  });
});

describe("loading live rates", () => {
  it("every zone A-E is a column with its sample PINs, and each courier gets a price in every zone (owner 2026-12-08)", async () => {
    await db.insert(schema.providerAccounts).values({ id: "pa_demo_load", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} }).onConflictDoNothing();
    const snap = await S.loadSnapshot("B2C", "110034", null);
    if ("error" in snap) throw new Error(snap.error);
    expect(snap.zones.map((z) => z.zone)).toEqual(["A", "B", "C", "D", "E"]);
    expect(snap.zones.find((z) => z.zone === "B")?.pin).toBe("132103"); // Delhi: the region around NCR, never a missing column
    for (const z of snap.zones) expect(z.pins?.length).toBeGreaterThan(0);
    expect(snap.rows.length).toBeGreaterThan(0);
    for (const r of snap.rows) for (const z of snap.zones) expect(Object.keys(r.cells[z.zone] ?? {}).length, `${r.serviceName} zone ${z.zone}`).toBeGreaterThan(0);
  }, 60_000);
});

describe("zone search", () => {
  it("shows the booking price of the lane and the zone each courier charges it at (owner 2026-12-08)", async () => {
    await db.insert(schema.providerAccounts).values({ id: "pa_demo_load", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} }).onConflictDoNothing();
    const { zoneCheck } = await import("./zone-check");
    const r = await zoneCheck("B2C", "110034", "400001", ORG);
    if ("error" in r) throw new Error(r.error);
    expect(r.ruleZone).toBe("C");
    expect(r.rows.length).toBeGreaterThan(0);
    const book = await Q.getQuotes({ mode: "B2C", originPincode: "110034", destinationPincode: "400001", paymentType: "prepaid", declaredValue: 100_000, direction: "forward", packages: [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] }, ORG, { persist: false });
    expect(r.rows[0].pricePaise).toBe(Math.min(...book.offers.map((o) => o.total)));
    expect(r.rows.some((x) => x.zone === "C")).toBe(true);
    expect("error" in (await zoneCheck("B2C", "11003", "400001", null))).toBe(true);
  }, 60_000);
});

describe("city zones", () => {
  it("puts every matrix city in the zone the couriers charge it at, and saves it (owner 2026-12-08)", async () => {
    await db.insert(schema.providerAccounts).values({ id: "pa_demo_load", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} }).onConflictDoNothing();
    const Z = await import("./zone-check");
    const cities = await Z.cityZones("B2C", "110034");
    expect(cities.find((c) => c.city === "Guwahati")?.zone).toBe("E");
    expect(cities.find((c) => c.city === "Mumbai")?.zone).toBe("C");
    expect(cities.some((c) => c.byCouriers)).toBe(true);
    expect((await Z.readCityZones("B2C", "110034"))?.length).toBe(cities.length);
    expect(Z.cityZoneLines(cities)[0]).toMatch(/^Zone A/);
  }, 90_000);
});

describe("accounts off the default rates (owner 2026-12-08)", () => {
  it("lists an account with its own margin and puts it back on the defaults", async () => {
    await db.insert(schema.orgs).values({ id: "org_off", name: "Off", businessName: "Off Default", kycStatus: "approved" }).onConflictDoNothing();
    const { saveClientMargins } = await import("@/server/pricing/rules");
    await saveClientMargins("org_off", [{ key: "*", bps: 0 }], "u_admin");
    expect((await S.accountsOffDefault()).find((a) => a.orgId === "org_off")?.activated).toBeNull();
    await S.resetToDefaultRates("org_off", "u_admin");
    expect((await S.accountsOffDefault()).some((a) => a.orgId === "org_off")).toBe(false);
    expect((await S.accountMatch("org_off", 0)).match).toBe(true);
  });
});
