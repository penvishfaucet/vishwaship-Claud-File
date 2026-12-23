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
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const pm = await import("./shipmozo-panel");

const ORG = "org_smp";
const priced = { lines: [{ code: "freight", costPreTax: 33_100, markupEligible: true }], markup: { bps: 2500 }, gstBps: 1800 };

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "Client", businessName: "Client" });
  await db.insert(schema.wallets).values({ id: "w_smp", orgId: ORG, postedPaise: 100_000 });
  await db.insert(schema.providerAccounts).values({ id: "pa_sm", adapter: "shipmozo", category: "shipping", label: "Shipmozo", status: "enabled" });
  await db.insert(schema.quotes).values({ id: "q_sm1", orgId: ORG, provider: "shipmozo", carrierCode: "delhivery", serviceName: "Surface 10kg MPS", mode: "B2C", request: {}, priced, totalPaise: 44_917, expiresAt: new Date() });
  await db.insert(schema.orders).values({ id: "o_sm1", orgId: ORG, orderNumber: "VSMWW48ZOX", mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1000, consignee: { name: "x" }, status: "booked" });
  await db.insert(schema.shipments).values({ id: "s_sm1", orgId: ORG, orderId: "o_sm1", providerAccountId: "pa_sm", provider: "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface 10kg MPS",
    awb: "22785511053743", bookingStatus: "confirmed", status: "delivered", quoteId: "q_sm1", sellPaise: 44_917, costPaise: 33_100, chargeableWeightGrams: 21_000 });
});

// a panel-like reply: amounts incl. GST, weights in kg (as the panel shows them)
const reply = { result: "1", message: "Success", data: { data: [
  { order_id: "61041AP943129488604", awb_number: "22785511053743", applied_weight: "21000", excess_weight: "500", courier_parcel_weight: "18000", entered_weight_charge: "390.58", courier_weight_charge: "408.28", excess_charge: "17.7", weight_dispute_status: "New Discrepancy", disputed_date: "2026-11-30 11:58:00", days_left: 7 },
  { order_id: "X", awb_number: "99999999999", applied_weight: "5", excess_weight: "1", entered_weight_charge: "100", courier_weight_charge: "120", weight_dispute_status: "New Discrepancy", disputed_date: "2026-11-30 10:00:00" },
] } };
// the login must send the email as "username" (Shipmozo rejects it otherwise)
const fakeFetch = (login: object, list: object) => vi.fn(async (url: string, init?: RequestInit) => ({ status: 200, json: async () => (String(url).includes("/login") ? (String(init?.body ?? "").includes("username") ? login : { result: "0", message: "The username field is required." }) : String(url).includes("page=1") ? list : { data: { data: [] } }) })) as unknown as typeof fetch;

describe("Shipmozo panel weight discrepancies", () => {
  it("reads panel rows loosely: AWB, courier weight, old / new charge, status, date", () => {
    // grams (booked 21 kg): applied 21000 + excess 500 = 21.5 kg
    expect(pm.panelRowToCsv(reply.data.data[0], 21_000)).toEqual({ awb: "22785511053743", kg: 21.5, oldC: 390.58, newC: 408.28, status: "New Discrepancy", date: "2026-11-30" });
    // kg (booked 56 kg): 56 + 19.05 = 75.05 kg
    expect(pm.panelRowToCsv({ awb_number: "25449516030636", applied_weight: "56", excess_weight: "19.05" }, 56_000).kg).toBe(75.05);
    // a small parcel in grams is never read as kilograms: 500 g booked, 500 + 470
    expect(pm.panelRowToCsv({ awb_number: "1", applied_weight: "500", excess_weight: "470" }, 500).kg).toBe(0.97);
    expect(pm.panelRowToCsv({ awb_number: "1", applied_weight: "0.5", excess_weight: "0.47" }, 500).kg).toBe(0.97);
  });

  it("needs a saved login; never shows the password", async () => {
    expect((await pm.syncShipmozoPanel({ commit: false })).message).toMatch(/not saved/);
    expect((await pm.savePanelLogin("owner@example.com", "secret-pass", "st")).ok).toBe(true);
    const st = await pm.panelStatus();
    expect(st).toMatchObject({ email: "owner@example.com", configured: true });
    expect(JSON.stringify((await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, "shipmozo_panel_login")))[0].value)).not.toContain("secret-pass");
  });

  it("test reads only; sync raises the discrepancy once (GST removed from the courier's amount), unknown AWBs reported", async () => {
    const f = fakeFetch({ result: "1", data: { auth_key: "tok" } }, reply);
    const t = await pm.syncShipmozoPanel({ commit: false, fetchImpl: f });
    expect(t).toMatchObject({ ok: true, rows: 2 });
    expect(t.message).toMatch(/1 would be raised · 0 already here · 1 not Vishwaship/);
    expect(await db.select().from(schema.weightDisputes)).toHaveLength(0);
    const s = await pm.syncShipmozoPanel({ commit: true, fetchImpl: f });
    expect(s).toMatchObject({ ok: true, created: 1 });
    const [d] = await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "s_sm1"));
    expect(d).toMatchObject({ carrierGrams: 21_500, courierExtraPaise: 1_500, status: "open" }); // ₹17.70 incl. GST → ₹15.00; prepaid: accept or dispute first
    expect((await pm.syncShipmozoPanel({ commit: true, fetchImpl: f })).created).toBe(0); // once
  });

  it("a failed login is reported, not retried", async () => {
    const f = fakeFetch({ result: "0", message: "Invalid credentials" }, reply);
    const r = await pm.syncShipmozoPanel({ commit: true, fetchImpl: f });
    expect(r).toMatchObject({ ok: false });
    expect(r.message).toMatch(/Shipmozo login failed: Invalid credentials/);
    expect((await pm.panelStatus()).last?.ok).toBe(false);
  });
});

// Owner 2026-12-05 (VSMWW48ZOX): Shipmozo later raised the same AWB to 30.51 kg (shipping ₹291 → ₹432); that second
// revision was dropped as "already here", so the client paid less than Shipmozo charged.
describe("Shipmozo revises a discrepancy again", () => {
  const revised = (excess: string, courier: string) => ({ result: "1", message: "Success", data: { data: [
    { order_id: "61041AP943129488604", awb_number: "22785511053743", applied_weight: "21000", excess_weight: excess, entered_weight_charge: "390.58", courier_weight_charge: courier, weight_dispute_status: "New Discrepancy", disputed_date: "2026-12-03 10:00:00" },
  ] } });
  const ok = { result: "1", data: { auth_key: "tok" } };
  const wallet = async () => (await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, ORG)))[0].postedPaise;
  const dispute = async () => (await db.select().from(schema.weightDisputes).where(eq(schema.weightDisputes.shipmentId, "s_sm1")))[0];

  it("the difference is debited at once (same margin + GST), with a debit note and a client alert — once", async () => {
    const { resolveWeightDispute } = await import("@/server/admin/disputes");
    await resolveWeightDispute((await dispute()).id, "charge", null); // already debited
    const before = await dispute(), w0 = await wallet();
    // 21 + 9.51 = 30.51 kg; courier charge ₹556.96 incl. GST → extra (556.96 − 390.58) ÷ 1.18 = ₹141.00
    const f = fakeFetch(ok, revised("9510", "556.96"));
    const t = await pm.syncShipmozoPanel({ commit: false, fetchImpl: f });
    expect(t.message).toMatch(/1 revised by Shipmozo again \(difference would be debited\)/);
    expect(await wallet()).toBe(w0); // preview writes nothing
    const s = await pm.syncShipmozoPanel({ commit: true, fetchImpl: f });
    expect(s.message).toMatch(/1 revised by Shipmozo again \(difference debited\)/);
    const d = await dispute();
    expect(d).toMatchObject({ carrierGrams: 30_510, courierExtraPaise: 14_100, status: "charged" });
    const { computeWeightCharge } = await import("./calc");
    expect(d.chargePaise).toBe(computeWeightCharge({ priced, bookedGrams: 21_000, revisedGrams: 30_510, courierExtraPreTax: 14_100 })!.chargePaise);
    expect(await wallet()).toBe(w0 - (d.chargePaise - before.chargePaise));
    const notes = await db.select().from(schema.billingDocuments).where(eq(schema.billingDocuments.refType, "dispute_topup"));
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ kind: "debit_note", totalPaise: d.chargePaise - before.chargePaise, refId: `${d.id}:${d.chargePaise}` });
    const alerts = await db.select().from(schema.inAppAlerts).where(eq(schema.inAppAlerts.orgId, ORG));
    expect(alerts.some((a) => /revised on AWB 22785511053743: courier weight now 30.51 kg/.test(a.title))).toBe(true);
    // the same report again: nothing more
    await pm.syncShipmozoPanel({ commit: true, fetchImpl: f });
    expect(await wallet()).toBe(w0 - (d.chargePaise - before.chargePaise));
  });

  it("shipments booked before automatic recovery started wait for the owner; approving debits once", async () => {
    // automatic recovery started after this shipment was booked
    await db.insert(schema.pricingSettings).values({ key: "cost_recovery_from", value: new Date(Date.now() + 86_400_000).toISOString() })
      .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: new Date(Date.now() + 86_400_000).toISOString() } });
    const before = await dispute(), w0 = await wallet();
    const f = fakeFetch(ok, revised("12000", "650.00")); // 33 kg, ₹650 incl. GST
    const s = await pm.syncShipmozoPanel({ commit: true, fetchImpl: f });
    expect(s.message).toMatch(/1 revised again — waiting for approval/);
    expect(await wallet()).toBe(w0); // not debited
    const d = await dispute();
    expect(d.chargePaise).toBe(before.chargePaise);
    const p = (d.calc as { pendingRevision?: { chargePaise: number; deltaPaise: number; reason: string; extraCostPreTax: number } }).pendingRevision!;
    expect(p).toMatchObject({ reason: "before_auto", extraCostPreTax: Math.round(((65_000 - 39_058) * 100) / 118) });
    // P&L already counts the courier's higher cost, and shows what is not yet charged
    const { pnlShipments } = await import("@/server/finance/pnl");
    const row = (await pnlShipments(null, ORG)).rows.find((r) => r.id === "s_sm1")!;
    expect(row.pendingRecovery).toBe(p.deltaPaise);
    expect(row.coWeight).toBe(p.extraCostPreTax + Math.round((p.extraCostPreTax * 1800) / 10_000));
    // seen again: no second staff alert
    const alertsBefore = (await db.select().from(schema.staffAlerts)).length;
    await pm.syncShipmozoPanel({ commit: true, fetchImpl: f });
    expect((await db.select().from(schema.staffAlerts)).length).toBe(alertsBefore);
    // owner approves → debited once
    const svc = await import("./service");
    expect((await svc.approveRevision(d.id, "u_owner")).ok).toBe(true);
    expect(await wallet()).toBe(w0 - p.deltaPaise);
    const d2 = await dispute();
    expect(d2.chargePaise).toBe(p.chargePaise);
    expect((d2.calc as { pendingRevision?: unknown }).pendingRevision).toBeUndefined();
    expect((await svc.approveRevision(d.id, "u_owner")).ok).toBe(false);
    expect(await wallet()).toBe(w0 - p.deltaPaise);
  });
});
