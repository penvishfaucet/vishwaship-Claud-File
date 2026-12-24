import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
// QuickPost's API: what the panel sent on 2026-12-23 for AWB 52710410705445
const NOW = new Date("2026-12-23T17:00:00Z");
const row = (o: object = {}) => ({ _id: "x", awbNumber: "52710410705445", courierServiceName: "Delhivery Surface 1KG", enteredWeight: { applicableWeight: "1", deadWeight: "1" }, chargedWeight: { applicableWeight: "2", deadWeight: "1.0526" },
  excessWeightCharges: { excessWeight: "1", excessCharges: "35.4", pendingAmount: "35.4", priceBreakup: { freight: 30, gst: 5.4 } }, status: "new", adminStatus: "pending", disputeDeadline: "2026-12-24T16:00:52.931Z", createdAt: "2026-12-23T16:00:53.144Z", ...o });
let list: object[] = [], cargo: object[] = [], apiTokenWorks = true, twoFactor = false, calls: string[] = [];
const res = (json: unknown, status = 200) => new Response(JSON.stringify(json), { status, headers: { "content-type": "application/json" } });
const fetchMock = async (url: string, init: { headers?: Record<string, string> }) => {
  const p = new URL(url).pathname; calls.push(p);
  if (p.endsWith("/generateToken")) return res({ data: { token: "api" } });
  if (p.endsWith("/external/login")) return twoFactor ? res({ success: true, twoFactorRequired: true, challengeToken: "c" }) : res({ success: true, data: "panel" });
  if (init.headers?.authorization === "Bearer api" && !apiTokenWorks) return res({ success: false, message: "Invalid token" }, 401);
  if (p.endsWith("/getUserDetails")) return res({ user: { _id: "u1" } });
  const rows = init.headers?.["x-shipping-mode"] === "cargo" ? cargo : list;
  return res({ total: rows.length, page: 1, results: rows });
};
vi.mock("@/server/providers/registry", () => ({ providerContext: async () => ({ accountId: "pa", mode: "live", config: {}, secrets: { email: "a@b.in", password: "secret" }, fetch: fetchMock }) }));

const { syncQuickpostWeights, quickpostSyncStatus, quickpostClientDeadline } = await import("./quickpost-sync");
const { parseQuickpostDiscrepancy, _resetQuickPost } = await import("@/server/providers/quickpost");
const svc = await import("./service");
const ORG = "org_qp";
const bal = async () => (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise;
const disputes = () => db.select().from(schema.weightDisputes);
async function ship(id: string, awb: string, provider = "quickpost") {
  const priced = { lines: [{ code: "freight", label: "Freight", costPreTax: 4_000, markupEligible: true }], costPreTax: 4_000, markup: { bps: 2000 }, gstBps: 1800 };
  await db.insert(schema.quotes).values({ id: `q_${id}`, orgId: ORG, provider, carrierCode: "qp", serviceName: "x", mode: "B2C", request: {}, priced, totalPaise: 5_664, expiresAt: new Date() });
  await db.insert(schema.orders).values({ id: `o_${id}`, orgId: ORG, orderNumber: id, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1, consignee: {} });
  await db.insert(schema.shipments).values({ id, orgId: ORG, orderId: `o_${id}`, providerAccountId: "pa", provider, carrierCode: "qp", carrierName: "Delhivery", serviceName: "x", bookingStatus: "confirmed", status: "in_transit", quoteId: `q_${id}`, sellPaise: 5_664, costPaise: 4_000, chargeableWeightGrams: 1000, awb });
}
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: ORG, businessName: "Medi Shop" });
  await db.insert(schema.wallets).values({ id: "w_qp", orgId: ORG });
  await db.insert(schema.providerAccounts).values({ id: "pa", adapter: "quickpost", label: "QuickPost", category: "shipping", mode: "live", status: "enabled", secretsEnc: "x" } as typeof schema.providerAccounts.$inferInsert);
  await ship("s1", "52710410705445"); await ship("s2", "CARGO1", "quickpost_b2b"); await ship("s3", "OTHERPARTNER", "shipmozo");
}, 120_000);
beforeEach(() => { _resetQuickPost(); calls = []; });

describe("QuickPost weight discrepancies", () => {
  it("reads kg, the pre-GST extra and QuickPost's own deadline", () => {
    expect(parseQuickpostDiscrepancy(row())).toMatchObject({ awb: "52710410705445", chargedGrams: 2000, deadGrams: 1053, extraPreTaxPaise: 3000, status: "pending" });
    expect(parseQuickpostDiscrepancy(row({ excessWeightCharges: { excessCharges: "35.4", priceBreakup: { freight: 99, gst: 5 } } }))!.extraPreTaxPaise).toBe(3000); // breakup does not add up
    expect(parseQuickpostDiscrepancy(row({ excessWeightCharges: { excessCharges: "0" } }))).toBeNull();
    expect(quickpostClientDeadline(new Date("2026-12-24T16:00:00Z"), NOW)!.toISOString()).toBe("2026-12-24T13:00:00.000Z");
    expect(quickpostClientDeadline(new Date("2026-12-23T18:00:00Z"), NOW)!.getTime()).toBe(NOW.getTime() + 24 * 3600_000);
  });

  it("raises it once and debits our cost + margin + GST at once", async () => {
    list = [row(), row({ awbNumber: "NOTOURS" }), row({ awbNumber: "OTHERPARTNER" })];
    expect((await syncQuickpostWeights({ now: NOW })).message).toMatch(/1 new raised.*2 not Vishwaship/);
    await syncQuickpostWeights({ now: NOW });
    const all = await disputes();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ shipmentId: "s1", status: "charged", carrierGrams: 2000, courierExtraPaise: 3000, chargePaise: 4_248 }); // 30 × 1.2 × 1.18
    expect(all[0].deadlineAt.toISOString()).toBe("2026-12-24T13:00:52.931Z");
    expect(JSON.stringify(all[0].evidence)).not.toMatch(/quickpost|₹/i);
    expect((await svc.chargeDueDisputes(new Date("2026-12-24T14:01:00Z"))).charged).toBe(0);
    expect(await bal()).toBe(-4_248);
  });

  it("Cargo list too; a disputed one is not debited twice ; QuickPost's refusal leaves it debited, its acceptance refunds it", async () => {
    list = []; cargo = [row({ awbNumber: "CARGO1" })];
    await syncQuickpostWeights({ now: NOW });
    const [d] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "s2"));
    await db.update(schema.weightDisputes).set({ status: "disputed" }).where(eq(schema.weightDisputes.id, d.id));
    expect((await svc.chargeDueDisputes(new Date("2026-12-30T00:00:00Z"))).charged).toBe(0);
    cargo = [row({ awbNumber: "CARGO1", adminStatus: "Discrepancy Declined" })];
    await syncQuickpostWeights({ now: NOW }); await syncQuickpostWeights({ now: NOW });
    expect((await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.id, d.id)))[0].status).toBe("charged");
    expect(await bal()).toBe(-8_496); // both charged once
    await db.update(schema.weightDisputes).set({ status: "disputed" }).where(eq(schema.weightDisputes.id, d.id));
    cargo = [row({ awbNumber: "CARGO1", adminStatus: "Discrepancy Accepted" })]; // after a second dispute
    await syncQuickpostWeights({ now: NOW }); await syncQuickpostWeights({ now: NOW });
    expect(await bal()).toBe(-4_248);
  });

  it("falls back to the panel login; an OTP request stops the schedule until staff syncs", async () => {
    list = []; cargo = []; apiTokenWorks = false;
    expect((await syncQuickpostWeights({ now: NOW })).ok).toBe(true);
    twoFactor = true;
    expect(await syncQuickpostWeights({ scheduled: true, now: NOW })).toMatchObject({ ok: false, loginRefused: true, message: expect.stringMatching(/OTP/) });
    calls = [];
    await syncQuickpostWeights({ scheduled: true, now: NOW });
    expect(calls).toEqual([]);
    twoFactor = false;
    await syncQuickpostWeights({ now: NOW });
    expect((await quickpostSyncStatus())!.loginRefused).toBeUndefined();
  });
});
