import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, sql } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const json = (x: unknown, status = 200) => new Response(JSON.stringify(x), { status, headers: { "content-type": "application/json" } });
let b2c: object[] = [], cargo: object[] = [], charges: object[] = [], asked: string[] = [];
const fetchMock = async (url: string, init: { headers?: Record<string, string> }) => {
  const u = new URL(url);
  if (u.pathname.endsWith("/generateToken")) return json({ data: { token: "t" } });
  if (u.pathname.endsWith("/getUserDetails")) return json({ user: { _id: "me" } });
  asked.push(`${u.pathname} ${u.searchParams.get("userSearch")}`);
  const rows = init.headers?.["x-shipping-mode"] === "cargo" ? cargo : b2c;
  return json({ total: rows.length, results: rows });
};
vi.mock("@/server/providers/registry", () => ({ providerContext: async () => ({ accountId: "pa", mode: "live", config: {}, secrets: { email: "a@b.in", password: "p" }, fetch: fetchMock }) }));
vi.mock("@/server/providers/velocity", () => ({ velocityShippingCharges: async () => ({ ok: true, value: charges }) }));
let sweep: Record<string, unknown> = {};
vi.mock("@/server/shipments/partner-cancel", () => ({ sweepShipmozoCancels: async () => ({ ok: true, message: "ok", refundDue: [], cancelledChecked: 0, ...sweep }) }));
let to: string[] = ["help@partner.in"];
const mails: Array<{ to: string[]; subject: string; text: string }> = [];
vi.mock("@/server/support-agent/agent", () => ({ getAgentSettings: async () => ({ enabled: true, mode: "auto", partnerMails: "each", signature: "Vishwaship" }), recipientsFor: async () => ({ to, cc: [] }), partnerMailbox: async () => ({ email: "me@x.in" }), accountLines: () => null }));
vi.mock("@/server/support-agent/mailbox", () => ({ newMessageId: () => "<m>", sendFromMailbox: async (_b: unknown, m: (typeof mails)[number]) => { mails.push(m); return { ok: true }; } }));

const { checkPartnerRefunds, lastRefundCheck } = await import("./partner-refunds");
const { parseQuickpostPassbook, _resetQuickPost } = await import("@/server/providers/quickpost");
const ago = (d: number) => new Date(Date.now() - d * 86400_000);
async function ship(awb: string, provider: string, o: Partial<typeof schema.shipments.$inferInsert> = {}) {
  const id = `s_${awb}`;
  await db.insert(schema.quotes).values({ id: `q_${awb}`, orgId: "org", provider, carrierCode: "x", serviceName: "x", mode: "B2C", request: {}, priced: {}, totalPaise: 5_000, expiresAt: new Date() });
  await db.insert(schema.orders).values({ id: `o_${awb}`, orgId: "org", orderNumber: `N${awb}`, mode: "B2C", paymentType: "prepaid", declaredValuePaise: 1, consignee: {} });
  await db.insert(schema.shipments).values({ id, orgId: "org", orderId: `o_${awb}`, providerAccountId: "pa", provider, carrierCode: "x", carrierName: "C", serviceName: "x", bookingStatus: "cancelled", status: "cancelled", awb, idempotencyKey: id,
    quoteId: `q_${awb}`, chargeableWeightGrams: 500, costPaise: 4_000, sellPaise: 5_000, freightPayer: "sender", createdAt: ago(6), ...o } as typeof schema.shipments.$inferInsert);
}
const count = async (t: typeof schema.staffAlerts | typeof schema.tickets | typeof schema.inAppAlerts) => (await db.select().from(t)).length;
const line = (awb: string, category: string, amount: number, o: object = {}) => ({ _id: `${awb}${category}`, awb_number: awb, category, amount, ...o });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org", name: "org", businessName: "Shop" });
  await db.insert(schema.providerAccounts).values({ id: "pa", adapter: "quickpost", label: "Q", category: "shipping", mode: "live", status: "enabled", secretsEnc: "x" } as typeof schema.providerAccounts.$inferInsert);
}, 120_000);
beforeEach(async () => {
  _resetQuickPost(); b2c = []; cargo = []; charges = []; asked = []; sweep = {}; mails.length = 0; to = ["help@partner.in"];
  await db.execute(sql`truncate table shipments, orders, quotes, audit_log, staff_alerts, pricing_settings, partner_wallets, courier_bills cascade`);
});

describe("our refund at every partner (owner 2026-12-25)", () => {
  it("Velocity: charged and not returned is asked for, returned is not; one mail, no ticket or message for the customer", async () => {
    await ship("V1", "velocity"); await ship("V2", "velocity"); await ship("V3", "velocity"); await ship("V4", "velocity", { bookingStatus: "confirmed" });
    charges = [{ awb: "V1", debitPreTaxPaise: 10_000, creditPreTaxPaise: 10_000 }, { awb: "V2", debitPreTaxPaise: 10_000, creditPreTaxPaise: 0 }, { awb: "V3", debitPreTaxPaise: 5_000, creditPreTaxPaise: 0 }, { awb: "V4", debitPreTaxPaise: 9, creditPreTaxPaise: 0 }];
    const dry = await checkPartnerRefunds({ commit: false });
    expect(dry.due.map((x) => [x.awb, x.paise]).sort()).toEqual([["V2", 11_800], ["V3", 5_900]]);
    expect([mails.length, await lastRefundCheck()]).toEqual([0, null]);
    for (let i = 0; i < 2; i++) await checkPartnerRefunds();
    expect(mails).toHaveLength(1);
    expect(mails[0].subject).toBe("Refund not received for 2 cancelled shipments");
    expect(mails[0].text).toMatch(/AWB V2[^]*118\.00[^]*Total: ₹177\.00/);
    expect([await count(schema.tickets), await count(schema.inAppAlerts), await count(schema.staffAlerts)]).toEqual([0, 0, 0]);
    expect((await lastRefundCheck())!.due).toHaveLength(2);
  });
  it("asked again every 3 days, three times, then only the owner is told, once", async () => {
    await ship("V5", "velocity"); charges = [{ awb: "V5", debitPreTaxPaise: 10_000, creditPreTaxPaise: 0 }];
    const now = Date.now();
    vi.useFakeTimers({ toFake: ["Date"] });
    try { for (let i = 0; i < 5; i++) { vi.setSystemTime(now + i * 4 * 86400_000); await checkPartnerRefunds(); await checkPartnerRefunds(); } } finally { vi.useRealTimers(); }
    expect(mails.map((m) => m.subject.split(":")[0])).toEqual(["Refund not received for cancelled shipment AWB V5", "Reminder 1", "Reminder 2"]);
    expect((await db.select().from(schema.staffAlerts)).map((a) => a.perm)).toEqual(["staff.manage"]);
  });
  it("cancelled less than 3 days ago: the partner still has time", async () => {
    await ship("V6", "velocity"); charges = [{ awb: "V6", debitPreTaxPaise: 10_000, creditPreTaxPaise: 0 }];
    await db.insert(schema.auditLog).values({ id: "a6", actorKind: "customer", action: "shipment.cancel", targetType: "order", targetId: "o_V6", createdAt: ago(1) } as typeof schema.auditLog.$inferInsert);
    expect((await checkPartnerRefunds()).due).toEqual([]);
  });
  it("QuickPost: reads only our own passbook, both wallets, a refund line may name the order instead of the AWB", async () => {
    await ship("Q1", "quickpost", { providerOrderRef: "QP:991:c" }); await ship("Q2", "quickpost_b2b"); await ship("Q3", "quickpost"); await ship("Q4", "quickpost");
    b2c = [line("Q1", "debit", 45.31), { _id: "r1", orderId: 991, category: "credit", amount: 45.31 }, line("Q3", "debit", 40)];
    cargo = [line("Q2", "debit", 1146.51), line("Q3", "debit", 40)];
    const r = await checkPartnerRefunds();
    expect(r.due.map((x) => [x.awb, x.paise]).sort()).toEqual([["Q2", 114_651], ["Q3", 4_000]]); // Q3 is listed twice, counted once; Q4 is not in the passbook: no claim
    expect(asked.every((x) => x === "/v1/adminBilling/allPassbook me")).toBe(true);
    expect(mails).toHaveLength(2);
  });
  it("QuickPost: an unreadable line or a refused login makes no claim at all", async () => {
    expect(parseQuickpostPassbook(line("A", "Reversal", 5))).toBeNull();
    await ship("Q5", "quickpost"); b2c = [line("Q5", "debit", 40), line("Q5", "refund", 40)];
    const r = await checkPartnerRefunds();
    expect(r.due).toEqual([]); expect(r.sources.find((x) => x.partner === "QuickPost")).toMatchObject({ ok: false });
    asked = []; await db.insert(schema.pricingSettings).values({ key: "quickpost_weight_sync", value: { last: { loginRefused: true } } });
    await checkPartnerRefunds(); expect(asked).toEqual([]); expect(mails).toEqual([]);
  });
  it("partners without an API: an uploaded bill or passbook, less its credits", async () => {
    for (const a of ["D1", "D2", "D3", "D4"]) await ship(a, "delhivery_b2b");
    const bill = async (id: string, kind: string, awb: string, at: Date) => {
      await db.insert(schema.courierBills).values({ id, kind, supplierName: "Delhivery", number: id, docDate: at, taxablePaise: 100, totalPaise: 11_800, taxPeriod: "2026-12" } as typeof schema.courierBills.$inferInsert);
      await db.insert(schema.courierBillLines).values({ id: `l${id}`, billId: id, awb, shipmentId: `s_${awb}`, taxablePaise: 10_000, totalPaise: 11_800 });
    };
    await bill("b1", "invoice", "D1", ago(5)); await bill("b2", "invoice", "D2", ago(5)); await bill("c2", "credit_note", "D2", ago(4)); await bill("b3", "invoice", "D3", ago(1));
    expect((await checkPartnerRefunds()).due.map((x) => [x.awb, x.paise])).toEqual([["D1", 11_800]]);
  });
  it("Shipmozo findings go in the same mail flow; no address: the owner is told", async () => {
    await ship("Z1", "shipmozo_plus"); to = [];
    sweep = { refundDue: [{ shipmentId: "s_Z1", orderId: "o_Z1", orgId: "org", provider: "shipmozo_plus", awb: "Z1", orderNumber: "NZ1", paise: 100 }] };
    await checkPartnerRefunds(); await checkPartnerRefunds();
    expect(mails).toEqual([]);
    expect((await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.perm, "staff.manage"))).map((a) => a.title)).toEqual([expect.stringMatching(/^Shipmozo Plus owes a refund and could not be mailed/)]);
  });
});
