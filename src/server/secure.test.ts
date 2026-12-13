import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Vishwaship Secure (B2B carrier's risk): fee, courier filter, carrier-risk request, booking charge, claim + settlement.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

type Call = { url: string; body: unknown };
const calls: Call[] = [];
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: RequestInit) => {
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    const ok = (data: unknown) => new Response(JSON.stringify({ result: "1", data }), { status: 200, headers: { "content-type": "application/json" } });
    if (url.endsWith("/pincode-serviceability")) return ok({ serviceable: true });
    if (url.endsWith("/rate-calculator")) return ok([{ courier_id: 77, name: "Gati Surface", before_tax_total_charges: 2000, gst: 360, total_charges: 2360, estimated_delivery: "5 days", pickups_automatically_scheduled: "YES" }]);
    return ok({});
  },
}));

const S = await import("@/lib/secure");
const { getQuotes } = await import("@/server/quotes/service");
const { bookOrder } = await import("@/server/booking/service");
const { encryptJson } = await import("@/server/security/crypto");
const { withLedger } = await import("@/server/ledger/db-store");
const { credit } = await import("@/server/ledger/wallet");
const { createTicket } = await import("@/server/support/tickets");
const { settleSecureClaim, secureClaimBlock } = await import("@/server/secure-claims");

const ORG = "org_sec";
const req = (over: Record<string, unknown> = {}) => ({
  mode: "B2B" as const, originPincode: "122001", destinationPincode: "110001", paymentType: "prepaid" as const, codAmount: 0, declaredValue: 40_000_00,
  packages: [{ count: 1, lengthMm: 500, breadthMm: 400, heightMm: 400, actualWeightGrams: 25_000 }], ...over,
});

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "S", businessName: "Secure Traders", kycStatus: "approved", profileCompletedAt: new Date() });
  await db.insert(schema.users).values([{ id: "usr_s", kind: "customer", orgId: ORG, name: "Owner S", email: "s@secure.test", emailVerifiedAt: new Date() }]);
  await db.insert(schema.wallets).values({ id: "wal_s", orgId: ORG });
  await withLedger((s) => credit(s, { walletId: "wal_s", amount: 50_000_00, kind: "adjustment_credit", idempotencyKey: "seed_s", refType: "staff", refId: "usr_staff", memo: "seed" }));
  const secrets = encryptJson({ live: { publicKey: "pk_test_value", privateKey: "sk_test_value" } });
  await db.insert(schema.providerAccounts).values([
    { id: "pa_demo_s", adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} },
    { id: "pa_sm_b2b_s", adapter: "shipmozo", category: "shipping", label: "Shipmozo B2B", mode: "live", status: "enabled", secretsEnc: secrets, configPublic: { service: "B2B" } },
  ]);
  const verified = Object.fromEntries(["authenticate", "quote", "book", "label", "track"].map((c) => [c, { state: "live_verified" }]));
  await db.update(schema.providerAccounts).set({ capabilities: verified }).where(eq(schema.providerAccounts.id, "pa_sm_b2b_s"));
  await db.insert(schema.warehouses).values({ id: "wh_s", orgId: ORG, label: "Main", contactName: "Ravi", mobile: "9876543210", mobileVerifiedAt: new Date(), line1: "Plot 1", pincode: "122001", city: "Gurgaon", state: "Haryana", code: "WS01" });
});

describe("Secure fee and payout rules", () => {
  it("2% of the invoice value, minimum ₹300", () => {
    expect(S.secureFeePaise(10_000_00)).toBe(300_00); // 2% = ₹200 → minimum ₹300
    expect(S.secureFeePaise(40_000_00)).toBe(800_00);
    expect(S.secureFeePaise(1_23_456_78)).toBe(2_470_00); // rounded up to the rupee
  });
  it("100% of the loss up to a ₹25,000 invoice, 80% above; never more than the invoice value", () => {
    expect(S.secureMaxPayoutPaise(20_000_00, 25_000_00)).toBe(20_000_00);
    expect(S.secureMaxPayoutPaise(40_000_00, 40_000_00)).toBe(32_000_00);
    expect(S.secureMaxPayoutPaise(90_000_00, 40_000_00)).toBe(32_000_00);
    expect(S.secureAllowed(5_00_000_00)).toBe(true);
    expect(S.secureAllowed(5_00_000_01)).toBe(false);
  });
});

describe("quotes with Vishwaship Secure", () => {
  it("adds the Secure line + GST on top of the courier price and asks the courier for carrier's risk", async () => {
    const owner = await getQuotes(req(), ORG, { persist: false });
    calls.length = 0;
    const sec = await getQuotes(req({ rov: "carrier" }), ORG, { persist: false });
    const o = owner.offers.find((x) => x.provider === "demo")!;
    const s = sec.offers.find((x) => x.provider === "demo" && x.serviceName === o.serviceName)!;
    expect(o.lines.some((l) => l.label === S.SECURE_LABEL)).toBe(false);
    expect(s.lines.find((l) => l.label === S.SECURE_LABEL)).toMatchObject({ costPreTax: 0, sellPreTax: 800_00 });
    expect(s.sellingSubtotal - (s.costPreTax - o.costPreTax) * (o.sellingSubtotal / o.costPreTax)).toBeCloseTo(o.sellingSubtotal + 800_00, -2);
    expect(s.total).toBe(s.sellingSubtotal + Math.round((s.sellingSubtotal * 1800) / 10_000));
    expect(s.costPreTax).toBeGreaterThan(o.costPreTax); // the courier's own carrier-risk FOV passes through at cost; the Secure fee is not a cost
    expect(s.secure).toEqual({ feePrePaise: 800_00, invoicePaise: 40_000_00, rateBps: 200 });
    const { shipmozoQuoteBodies } = await import("@/server/providers/shipmozo");
    const ctx = { accountId: "x", mode: "live" as const, config: { service: "B2B" }, secrets: {}, fetch: fetch } as unknown as Parameters<typeof shipmozoQuoteBodies>[0];
    expect(JSON.stringify(shipmozoQuoteBodies(ctx, req({ rov: "carrier" })))).toContain('"rov_type":"ROV_CARRIER"');
    expect(JSON.stringify(shipmozoQuoteBodies(ctx, req()))).toContain('"rov_type":"ROV_OWNER"');
  });

  it("B2C quotes never get Secure; above ₹5 lakh Secure is refused with a clear message", async () => {
    const b2c = await getQuotes(req({ mode: "B2C", rov: "carrier", packages: [{ count: 1, lengthMm: 200, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] }), ORG, { persist: false });
    expect(b2c.offers.every((o) => !o.secure)).toBe(true);
    const big = await getQuotes(req({ rov: "carrier", declaredValue: 6_00_000_00 }), ORG, { persist: false });
    expect(big.offers).toHaveLength(0);
    expect(big.errors[0]).toMatch(/up to ₹5,00,000/);
  });

  it("a courier that cannot book at carrier's risk is left out", async () => {
    const ok = await getQuotes(req({ rov: "carrier" }), ORG, { persist: false });
    expect(ok.offers.some((o) => o.provider === "shipmozo" && o.secure)).toBe(true);
    await db.update(schema.providerAccounts).set({ configPublic: { service: "B2C" } }).where(eq(schema.providerAccounts.id, "pa_sm_b2b_s"));
    const r = await getQuotes(req({ rov: "carrier" }), ORG, { persist: false });
    await db.update(schema.providerAccounts).set({ configPublic: { service: "B2B" } }).where(eq(schema.providerAccounts.id, "pa_sm_b2b_s"));
    expect(r.offers.some((o) => o.provider === "shipmozo")).toBe(false);
    expect(r.offers.some((o) => o.provider === "demo" && o.secure)).toBe(true);
  });
});

async function newOrder(id: string, rovType: "owner" | "carrier", terms = rovType === "carrier") {
  await db.insert(schema.orders).values({ id, orgId: ORG, orderNumber: id, status: "ready", mode: "B2B", paymentType: "prepaid", declaredValuePaise: 40_000_00, warehouseId: "wh_s",
    consignee: { name: "Asha", mobile: "9123456780", line1: "Sector 1", pincode: "110001", city: "Delhi", state: "Delhi" }, products: [{ name: "Tiles", qty: 1, unitPrice: 40_000_00 }], meta: { rovType, ...(terms ? { secureTerms: { version: S.SECURE_TERMS_VERSION, acceptedAt: new Date().toISOString() } } : {}) } });
  await db.insert(schema.packages).values({ id: `pk_${id}`, orderId: id, count: 1, lengthMm: 500, breadthMm: 400, heightMm: 400, actualWeightGrams: 25_000 });
}
const demoQuote = async (rov?: "carrier") => (await getQuotes(req(rov ? { rov } : {}), ORG)).offers.find((o) => o.provider === "demo")!;

describe("booking and claims", () => {
  let securedShipment = "";
  it("books with Secure: the wallet pays the quoted total including the fee; the quote is stamped", async () => {
    await newOrder("ord_sec1", "carrier");
    const q = await demoQuote("carrier");
    const r = await bookOrder({ orgId: ORG, orderId: "ord_sec1", quoteId: q.quoteId, actorUserId: "usr_s" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    securedShipment = r.shipmentId;
    const [sh] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, r.shipmentId));
    expect(sh.sellPaise).toBe(q.total);
    expect(q.secure?.feePrePaise).toBe(800_00);
  });

  it("a Secure booking is refused until the customer accepts the current terms", async () => {
    await newOrder("ord_sec0", "carrier", false);
    const q = await demoQuote("carrier");
    const r = await bookOrder({ orgId: ORG, orderId: "ord_sec0", quoteId: q.quoteId, actorUserId: "usr_s" });
    expect(r).toMatchObject({ ok: false, code: "unsupported" });
    expect(S.secureTermsAccepted({ secureTerms: { version: S.SECURE_TERMS_VERSION } })).toBe(true);
    expect(S.secureTermsAccepted({ secureTerms: { version: "2020-01-01" } })).toBe(false);
  });

  it("an owner's-risk quote cannot be used to book an order that asks for Secure (re-priced first)", async () => {
    await newOrder("ord_sec2", "carrier");
    const q = await demoQuote(); // quoted without Secure
    const r = await bookOrder({ orgId: ORG, orderId: "ord_sec2", quoteId: q.quoteId, actorUserId: "usr_s" });
    expect(r).toMatchObject({ ok: false, code: "price_changed" });
  });

  it("claims: refused on an owner's-risk shipment, taken on a Secure one, settled once with the cap", async () => {
    await newOrder("ord_own1", "owner");
    const qo = await demoQuote();
    const ro = await bookOrder({ orgId: ORG, orderId: "ord_own1", quoteId: qo.quoteId, actorUserId: "usr_s" });
    expect(ro.ok).toBe(true);
    if (!ro.ok) return;
    expect(await secureClaimBlock(ORG, ro.shipmentId)).toMatch(/Owner's Risk/);
    await expect(createTicket({ orgId: ORG, userId: "usr_s", category: "secure_claim", ref: "ord_own1", comment: "Damaged", idemKey: "idem-sec-own1" })).rejects.toThrow(/Owner's Risk/);

    const t = await createTicket({ orgId: ORG, userId: "usr_s", category: "secure_claim", ref: "ord_sec1", comment: "Two cartons crushed", idemKey: "idem-sec-001" });
    const [row] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, t.id));
    expect(row.shipmentId).toBe(securedShipment);

    const [w0] = await db.select().from(schema.wallets).where(eq(schema.wallets.id, "wal_s"));
    const s1 = await settleSecureClaim({ ticketId: t.id, lossPaise: 10_000_00, staffUserId: "usr_staff" });
    expect(s1).toEqual({ payoutPaise: 8_000_00, replayed: false }); // invoice ₹40,000 > ₹25,000 → 80%
    const s2 = await settleSecureClaim({ ticketId: t.id, lossPaise: 10_000_00, staffUserId: "usr_staff" });
    expect(s2.replayed).toBe(true);
    const [w1] = await db.select().from(schema.wallets).where(eq(schema.wallets.id, "wal_s"));
    expect(Number(w1.postedPaise) - Number(w0.postedPaise)).toBe(8_000_00);
    const [t1] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, t.id));
    expect(t1.status).toBe("resolved");
  });
});

describe("Shipmozo booking at carrier's risk", () => {
  it("re-rates the pushed order with its Shipmozo order id and ROV_CARRIER before assigning the courier", async () => {
    const { shipmozoAdapter } = await import("@/server/providers/shipmozo");
    const seen: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fake = async (url: string, init: RequestInit) => {
      const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
      seen.push({ url, body });
      const ok = (data: unknown) => new Response(JSON.stringify({ result: "1", data }), { status: 200, headers: { "content-type": "application/json" } });
      if (url.endsWith("/push-order")) return ok({ order_id: "61041APX1", refrence_id: body.order_id });
      if (url.endsWith("/rate-calculator")) return ok([{ courier_id: 407, name: "DTDC B2B LTL", before_tax_total_charges: 500, gst: 90, total_charges: 590 }]);
      if (url.endsWith("/assign-courier")) return ok({ awb_number: "110001804396" });
      return ok({});
    };
    const ctx = { accountId: "x", mode: "live" as const, config: { service: "B2B", baseUrl: { live: "https://shipping-api.com/app/api/v1" } }, secrets: { publicKey: "pk", privateKey: "sk" }, fetch: fake } as never;
    const book = (rov?: "carrier") => shipmozoAdapter.book!(ctx, {
      vishwashipOrderId: "ord_x1", orderNumber: "X1", quote: { carrierCode: "dtdc", serviceName: "DTDC B2B LTL", providerQuoteRef: "shipmozo_api:407:auto:ltl" }, mode: "B2B", paymentType: "prepaid", codAmount: 0, declaredValue: 5_000_00,
      pickup: { name: "R", mobile: "9876543210", line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand", providerWarehouseRef: "9001" },
      consignee: { name: "A", mobile: "9123456780", line1: "Sector 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand" },
      packages: [{ count: 1, lengthMm: 200, breadthMm: 150, heightMm: 100, actualWeightGrams: 40_000 }], products: [{ name: "Cloth", qty: 1, unitPrice: 5_000_00 }], ...(rov ? { rov } : {}),
    });
    const r = await book("carrier");
    expect(r.ok).toBe(true);
    expect(seen.map((c) => c.url.split("/").pop())).toEqual(["push-order", "rate-calculator", "assign-courier", ...seen.slice(3).map((c) => c.url.split("/").pop())]);
    expect(seen[1].body).toMatchObject({ order_id: "61041APX1", rov_type: "ROV_CARRIER", type_of_package: "B2B", order_amount: 5000 });
    expect(seen[0].body).toMatchObject({ rov_charge_type: "ROV_CARRIER" }); // push-order, as Shipmozo's panel sends it
    expect(seen[2].body).toMatchObject({ order_id: "61041APX1", courier_id: 407, rov_charge_type: "ROV_CARRIER" }); // assign-courier
    seen.length = 0;
    await book();
    expect(seen.some((c) => c.url.endsWith("/rate-calculator"))).toBe(false); // owner's risk: unchanged flow
    expect(seen.some((c) => "rov_charge_type" in c.body)).toBe(false);
  });
});

describe("Secure terms PDF and fund", () => {
  it("serves the terms as a PDF", async () => {
    const { GET } = await import("@/app/api/public/secure-terms/route");
    const r = await GET();
    expect(r.headers.get("content-type")).toBe("application/pdf");
    expect(new TextDecoder().decode((await r.arrayBuffer()).slice(0, 5))).toBe("%PDF-");
  });

  it("the fund counts Secure fees in and claims out, and the fee is left out of shipment profit", async () => {
    const { secureFund } = await import("@/server/secure-fund");
    const f = await secureFund();
    expect(f.shipments).toBeGreaterThanOrEqual(1);
    expect(f.collectedPaise).toBe(f.rows.reduce((t, r) => t + r.feePaise, 0));
    expect(f.claimsPaidPaise).toBe(8_000_00);
    expect(f.balancePaise).toBe(f.collectedPaise - 8_000_00);
    const { pnlShipments } = await import("@/server/finance/pnl");
    const sec = f.rows[f.rows.length - 1];
    const { rows } = await pnlShipments(null, undefined, undefined, sec.shipmentId);
    expect(rows[0].secureFund).toBe(800_00);
  });
});

describe("courier partner's actual bill", () => {
  it("reads every charge, the ROV type, and the pre-GST total (VSMXMABJL7: ₹365.60 + ₹65.81 = ₹431.41)", async () => {
    const { parseCourierBill } = await import("@/server/providers/shipmozo");
    const b = parseCourierBill([{ order_id: "61041AP240946966248", cod_amount: 0, order_amount: 5000, charges: { shipping_charges: 244, rov_owner_charges: 55, fuel_surcharge: 36.6, awb_charges: 30, gst_charges: 65.81, total_charges: 431.41 } }]);
    expect(b.rov).toBe("owner");
    expect(b.totalPaise).toBe(431_41);
    expect(b.gstPaise).toBe(65_81);
    expect(b.preTaxPaise).toBe(365_60);
    expect(b.lines.map((l) => l.paise)).toEqual([244_00, 55_00, 36_60, 30_00, 65_81, 431_41]);
    expect(parseCourierBill({ rov_charge_type: "ROV_CARRIER", total_charges: 100 }).rov).toBe("carrier");
    // live shape without charges: nothing is read as money
    expect(parseCourierBill({ order_total: 5000, awb_number: "110001804397", child_awb_numbers: "11000180439700", order_status: "Scheduled" }).lines).toEqual([]);
  });
});
