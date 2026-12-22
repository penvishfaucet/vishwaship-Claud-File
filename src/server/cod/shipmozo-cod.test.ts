import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
process.env.APP_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

const pm = await import("@/server/weight/shipmozo-panel");
const sc = await import("./shipmozo-cod");
const cc = await import("./center");

const O = "org_smc";
const NOW = new Date("2026-12-02T12:00:00+05:30");
const calls: string[] = [];
let reportReady = false;
/** A fake Shipmozo panel: login, remittance list, export request, Reports Download list. */
const f = (async (url: string) => {
  const u = new URL(url);
  const p = u.pathname.replace("/public/api/customer/", "");
  calls.push(p + (u.searchParams.get("reference_id") ? `#${u.searchParams.get("reference_id")}` : ""));
  const json = (v: unknown) => new Response(JSON.stringify(v), { headers: { "content-type": "application/json" } });
  if (p === "login") return json({ result: "1", data: { auth_key: "tok" } });
  if (p === "cod-remittance") return json({ result: "1", data: u.searchParams.get("page") === "1" ? [
    // the fields Shipmozo really sends (seen live 2026-12-02)
    { id: 353292, generated_date: "2026-12-01", generated_cod: 3500, ecod_charge: 0, ecod_charge_gst: 0, total_ecod_charge: 0, wallet_used: 0, net_payable_cod_amount: 3500, paid_cod: 3500, orders_count: 1, payment_status: "Paid", payment_date: "2026-12-01", bank_transaction_reference: "HDFCH01439112646" },
    { id: 351214, generated_date: "2026-11-27", generated_cod: 2240, ecod_charge: 0, ecod_charge_gst: 0, total_ecod_charge: 0, wallet_used: 0, net_payable_cod_amount: 2240, paid_cod: 0, orders_count: 1, payment_status: "Pending", payment_date: null, bank_transaction_reference: null },
  ] : [] });
  if (p === "cod-remittance/export") return json({ result: "1", message: "Export queued" });
  if (p === "report/download") return json({ result: "1", data: { url: `https://cdn.example.com/r/${u.searchParams.get("file_name")}` } });
  if (p === "report/export") return json({ result: "1", data: reportReady ? [
    { id: 901, title: "Cod remittance order", type: "COD_REMITTANCE", status: "COMPLETED", file_name: "cod_remittance_901.xlsx", created_at: "2026-12-02 13:40" },
    { id: 900, title: "Weight Discrepancy", type: "WEIGHT", status: "COMPLETED", file_name: "weight_900.xlsx", created_at: "2026-12-02 13:00" },
  ] : [] });
  return json({ result: "0", message: "unknown" });
}) as unknown as typeof fetch;
const files: Record<string, string[][]> = {
  "https://cdn.example.com/r/cod_remittance_901.xlsx": [["Ref ID", "Order ID", "AWB Number", "COD Amount", "Delivered Date"], ["353292", "61041AP1", "SPBC1000148596", "3500", "28-11-2026"], ["353292", "61041AP2", "NOTOURS999999", "120", ""]],
};

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: O, name: O, businessName: "Agni auto" });
  await db.insert(schema.wallets).values({ id: `w_${O}`, orgId: O, postedPaise: 0 });
  await db.insert(schema.orders).values({ id: "o_smc1", orgId: O, orderNumber: "VSMX4B0D6T", mode: "B2C", paymentType: "cod", codAmountPaise: 350_000, declaredValuePaise: 350_000, status: "booked", consignee: { name: "md najim", city: "Birbhum", state: "West Bengal" } });
  await db.insert(schema.shipments).values({ id: "s_smc1", orgId: O, orderId: "o_smc1", providerAccountId: "pa", provider: "shipmozo", carrierCode: "ekart", carrierName: "Ekart", serviceName: "S", awb: "SPBC1000148596",
    bookingStatus: "confirmed", status: "delivered", quoteId: "q", sellPaise: 8_000, costPaise: 7_000, chargeableWeightGrams: 500, deliveredAt: new Date("2026-11-28T12:00:00+05:30") });
});

describe("Shipmozo COD from the panel", () => {
  it("reads remittance rows loosely and knows which are paid", () => {
    const r = sc.remitFromRow({ reference_id: 353292, generated_cod: "₹ 3,500", amount_paid: "3500", bank_transaction_id: "HDFC1", status: "Paid", generated_date: "01-12-2026" })!;
    expect(r).toMatchObject({ ref: "353292", codPaise: 350_000, paidPaise: 350_000, utr: "HDFC1" });
    expect(sc.isPaidRemit(r)).toBe(true);
    expect(sc.isPaidRemit(sc.remitFromRow({ reference_id: 1, amount_paid: "0", status: "Pending" })!)).toBe(false);
    expect(sc.reportFromRow({ id: 5, report_type: "COD_REMITTANCE", status: "COMPLETED", file: "https:\/\/x.com\/a.csv" })).toMatchObject({ id: "5", isCod: true, done: true, file: "https://x.com/a.csv" });
  });

  it("without the panel login it says so and records nothing", async () => {
    const r = await sc.syncShipmozoCod({ fetchImpl: f, now: NOW });
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/login not saved/);
  });

  it("asks for the orders report of each paid remittance once, reads the file when ready, and the AWB becomes payable", async () => {
    await pm.savePanelLogin("owner@example.com", "secret-pass", "st");
    const read = async (url: string) => files[url];

    const test = await sc.syncShipmozoCod({ commit: false, fetchImpl: f, now: NOW, fileReader: read });
    expect(test.ok).toBe(true);
    expect(calls.filter((c) => c.startsWith("cod-remittance/export"))).toHaveLength(0); // Test asks Shipmozo for nothing

    const r1 = await sc.syncShipmozoCod({ fetchImpl: f, now: NOW, fileReader: read });
    expect(r1).toMatchObject({ ok: true, remittances: 1, requested: 1, reportsRead: 0 });
    expect(calls.filter((c) => c.startsWith("cod-remittance/export"))).toEqual(["cod-remittance/export#353292"]); // only the paid one
    const again = await sc.syncShipmozoCod({ fetchImpl: f, now: new Date(NOW.getTime() + 2 * 3600_000), fileReader: read });
    expect(again.requested).toBe(0); // not asked again within 12 hours

    reportReady = true;
    const r2 = await sc.syncShipmozoCod({ fetchImpl: f, now: new Date(NOW.getTime() + 4 * 3600_000), fileReader: read });
    expect(r2).toMatchObject({ ok: true, reportsRead: 1, matched: 1, flagged: 0 }); // the AWB not booked through Vishwaship is skipped, not flagged
    expect(r2.message).toMatch(/1 not booked through Vishwaship/);
    expect(await db.select().from(schema.codReceipts)).toHaveLength(1);
    const [rc] = await db.select().from(schema.codReceipts).where((await import("drizzle-orm")).eq(schema.codReceipts.awb, "SPBC1000148596"));
    expect(rc).toMatchObject({ status: "matched", amountPaise: 350_000, utr: "HDFCH01439112646" }); // UTR from the remittance row
    expect(r2.matchedPaise).toBe(350_000);

    // the report is read once; the remittance is not asked for again
    const r3 = await sc.syncShipmozoCod({ fetchImpl: f, now: new Date(NOW.getTime() + 20 * 3600_000), fileReader: read });
    expect(r3).toMatchObject({ reportsRead: 0, requested: 0 });

    await db.update(schema.codReceipts).set({ createdAt: new Date("2026-12-01T12:00:00+05:30") }); // the pay day counts from the day it was recorded
    const lines = await cc.codLines({ orgId: O, now: new Date("2026-12-08T12:00:00+05:30") });
    expect(lines[0].bucket).toBe("ready"); // courier paid → in the next Tuesday / Friday payout
  }, 60_000);
});
