import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real SQL on PGlite: every shipment's profit split between Vishwaship and the franchise, and that a franchise only sees its own.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/auth/session", () => ({ revokeAllSessions: async () => {} }));

const pnl = await import("./pnl");
const RANGE = { from: new Date("2026-11-01T00:00:00Z"), to: new Date("2026-11-30T23:59:59Z") };

/** A confirmed shipment: cost (eligible), customer markup bps, optional courier final charge. */
async function ship(id: string, org: string, eligible: number, customerBps: number, opts: { carrier?: number | null; status?: string; at?: Date; pass?: number } = {}) {
  const at = opts.at ?? new Date("2026-11-10T06:00:00Z");
  const pass = opts.pass ?? 0;
  const sellingSubtotal = eligible + Math.round((eligible * customerBps) / 10_000) + pass;
  await db.insert(schema.quotes).values({ id: `q_${id}`, orgId: org, provider: "x", carrierCode: "dl", serviceName: "Surface", mode: "B2C", request: {},
    priced: { eligibleCostPreTax: eligible, passThroughPreTax: pass, costPreTax: eligible + pass, sellingSubtotal, markup: { bps: customerBps } }, totalPaise: 1, expiresAt: at });
  await db.insert(schema.orders).values({ id: `o_${id}`, orgId: org, orderNumber: id, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1, consignee: {} });
  await db.insert(schema.shipments).values({ id, orgId: org, orderId: `o_${id}`, providerAccountId: "pa", provider: "x", carrierCode: "dl", carrierName: "Delhivery", serviceName: "Surface",
    bookingStatus: "confirmed", status: opts.status ?? "delivered", quoteId: `q_${id}`, sellPaise: Math.round(sellingSubtotal * 1.18), costPaise: eligible + pass,
    carrierChargePaise: opts.carrier ?? null, chargeableWeightGrams: 500, deliveredAt: at, createdAt: at });
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  const fr = (id: string, code: string, base: number | null) => db.insert(schema.franchises).values({ id, code, businessName: `${code} Co`, ownerName: "O", mobile: "9876500000", email: `${id}@example.test`, status: "active", baseMarkupBps: base });
  await fr("fr_a", "VSF-0001", 2000); // Vishwaship sells to franchise A at cost + 20%
  await fr("fr_b", "VSF-0002", 1500);
  const org = (id: string, franchiseId: string | null, linkedAt?: Date) => db.insert(schema.orgs).values({ id, name: id, businessName: id, franchiseId, franchiseLinkedAt: linkedAt ?? null, createdAt: new Date("2026-01-01T00:00:00Z") });
  await org("org_a1", "fr_a", new Date("2026-11-05T00:00:00Z"));
  await org("org_b1", "fr_b", new Date("2026-01-01T00:00:00Z"));
  await org("org_d1", null);
  // the owner's example: cost ₹100, franchise buy ₹120, customer ₹150 → Vishwaship ₹20, franchise ₹30
  await ship("s_a_ok", "org_a1", 10_000, 5000, { carrier: 10_000 });
  // courier charged ₹30 more than quoted (weight): Vishwaship loses on it, the franchise keeps its margin
  await ship("s_a_weight", "org_a1", 10_000, 5000, { carrier: 13_500 });
  // the franchise set its customer below its own buy rate (flat plan / old price): franchise loss
  await ship("s_a_under", "org_a1", 10_000, 1000);
  // booked before the customer joined franchise A: all Vishwaship's
  await ship("s_a_before", "org_a1", 10_000, 3000, { at: new Date("2026-11-02T06:00:00Z") });
  // booked while the customer was still direct: the owner stamped at booking is none
  await db.update(schema.shipments).set({ franchiseId: null }).where(eq(schema.shipments.id, "s_a_before"));
  await ship("s_b1", "org_b1", 20_000, 4000);
  await ship("s_d1", "org_d1", 10_000, 3000, { carrier: 9_000 });
  await ship("s_cancel", "org_a1", 10_000, 5000, { status: "cancelled" });
});

describe("split of one shipment", () => {
  it("₹100 cost, ₹120 franchise buy, ₹150 customer: Vishwaship ₹20, franchise ₹30", () => {
    const s = pnl.splitShipment({ sellingSubtotal: 15_000, eligibleCostPreTax: 10_000, passThroughPreTax: 0, costPreTax: 10_000 }, { costPaise: 10_000, carrierChargePaise: 10_000 }, 2000);
    expect(s).toMatchObject({ revenuePaise: 15_000, buyPaise: 12_000, carrierCostPaise: 10_000, franchiseMarginPaise: 3000, vishwashipMarginPaise: 2000, provisional: false });
    // pass-through charges (e.g. COD fee at cost) are in the buy price without markup
    expect(pnl.splitShipment({ sellingSubtotal: 15_500, eligibleCostPreTax: 10_000, passThroughPreTax: 500, costPreTax: 10_500 }, { costPaise: 10_500, carrierChargePaise: null }, 2000))
      .toMatchObject({ buyPaise: 12_500, franchiseMarginPaise: 3000, vishwashipMarginPaise: 2000, provisional: true });
    // no franchise (direct customer): all margin is Vishwaship's
    expect(pnl.splitShipment({ sellingSubtotal: 13_000, eligibleCostPreTax: 10_000, costPreTax: 10_000 }, { costPaise: 10_000, carrierChargePaise: null }, null))
      .toMatchObject({ franchiseMarginPaise: 0, vishwashipMarginPaise: 3000 });
  });
});

describe("franchise view", () => {
  it("shows only its own shipments from after the customer joined, never cancelled ones, with no carrier cost", async () => {
    const r = await pnl.franchisePnl("fr_a", RANGE);
    expect(r.ships.map((s) => s.shipmentId).sort()).toEqual(["s_a_ok", "s_a_under", "s_a_weight"]);
    expect(r.ships[0]).not.toHaveProperty("carrierCostPaise");
    expect(r.ships[0]).not.toHaveProperty("vishwashipMarginPaise");
    expect(r.totals.marginPaise).toBe(3000 + 3000 + (11_000 - 12_000));
    expect(r.totals.lossShipments).toBe(1);
    const b = await pnl.franchisePnl("fr_b", RANGE);
    expect(b.ships.map((s) => s.shipmentId)).toEqual(["s_b1"]);
  });

  it("expenses lower the net profit; another franchise cannot delete them", async () => {
    const id = await pnl.addExpense("u_fr_a", "fr_a", { category: "rent", spentOn: "2026-11-15", amountRupees: 25, note: "Shop" });
    expect(await pnl.deleteExpense("u_fr_b", "fr_b", id)).toBe(false);
    const r = await pnl.franchisePnl("fr_a", RANGE);
    expect(r.totals.expensePaise).toBe(2500);
    expect(r.totals.netPaise).toBe(r.totals.earnedPaise - 2500);
    expect(await pnl.deleteExpense("u_fr_a", "fr_a", id)).toBe(true);
    expect((await pnl.franchisePnl("fr_a", RANGE)).totals.expensePaise).toBe(0);
    expect(() => pnl.ExpenseInput.parse({ category: "rent", spentOn: "2026-11-15", amountRupees: -1 })).toThrow();
  });
});

describe("admin network view", () => {
  it("direct, franchise and combined add up; loss-making shipments are listed with both sides", async () => {
    const n = await pnl.networkPnl(RANGE);
    expect(n.combined.shipments).toBe(n.direct.shipments + n.franchise.shipments);
    expect(n.direct.shipments).toBe(2); // s_d1 + s_a_before (booked before the link)
    expect(n.combined.vishwashipMarginPaise).toBe(n.direct.vishwashipMarginPaise + n.franchise.vishwashipMarginPaise);
    const a = n.per.find((f) => f.id === "fr_a")!;
    expect(a).toMatchObject({ shipments: 3, customers: 1, activeShippers: 1, franchiseMarginPaise: 5000 });
    expect(a.vishwashipMarginPaise).toBe(2000 + (12_000 - 13_500) + (12_000 - 10_000));
    expect(n.loss.map((s) => s.shipmentId).sort()).toEqual(["s_a_under", "s_a_weight"]);
    // shipments untouched (the report only reads)
    expect((await db.select().from(schema.shipments).where(eq(schema.shipments.id, "s_cancel")))[0].status).toBe("cancelled");
  });
});
