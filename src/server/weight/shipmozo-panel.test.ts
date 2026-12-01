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
    expect(d).toMatchObject({ carrierGrams: 21_500, courierExtraPaise: 1_500, status: "charged" }); // ₹17.70 incl. GST → ₹15.00; prepaid: debited at once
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
