import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real Postgres (PGlite + project migrations) with a scripted Shipmozo API behind safeFetch.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

type Call = { url: string; body: unknown };
let calls: Call[] = [];
let script: (url: string, body: unknown) => Promise<unknown> | unknown = () => ({ result: "1", data: {} });
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: RequestInit & { allowedHosts?: string[] }) => {
    const host = new URL(url).hostname;
    if (init.allowedHosts?.length && !init.allowedHosts.some((h) => host === h || host.endsWith(`.${h}`))) throw new Error(`blocked host ${host}`);
    const body = typeof init.body === "string" ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    const out = await script(url, body);
    if (out instanceof Response) return out;
    return new Response(JSON.stringify(out), { status: 200, headers: { "content-type": "application/json" } });
  },
}));

const { ALL_ELIGIBLE_COMPONENT_RULES, pickMarkup, priceQuote } = await import("@/server/pricing/engine");
const { mapShipmozoStatus, parseRateRow, shipmozoAdapter } = await import("@/server/providers/shipmozo");
const { encryptJson } = await import("@/server/security/crypto");
const { getQuotes } = await import("@/server/quotes/service");
const { bookOrder } = await import("@/server/booking/service");
const { setMarkup } = await import("@/server/pricing/rules");
const { setupState, recordCapability, missingRequired } = await import("./verification");
const { validateBaseUrl, CARRIER_SPECS } = await import("./specs");
const { withLedger } = await import("@/server/ledger/db-store");
const { credit } = await import("@/server/ledger/wallet");

const ORG = "org_a", OTHER = "org_b", STAFF = "usr_staff";
const SM_B2C = "pa_sm_b2c", SM_B2B = "pa_sm_b2b", DEMO = "pa_demo";
const RATE_ROW = { courier_id: 12, name: "Delhivery Surface", before_tax_total_charges: 1000, gst: 180, total_charges: 1180, estimated_delivery: "4 days", pickups_automatically_scheduled: "YES" };
const req = (mode: "B2C" | "B2B" = "B2C") => ({ mode, originPincode: "122001", destinationPincode: "110001", paymentType: "prepaid" as const, codAmount: 0, declaredValue: 100000, packages: [{ count: 1, lengthMm: 220, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] });
const shipmozoHappy = (url: string, body?: unknown) => {
  if (url.endsWith("/pincode-serviceability")) return { result: "1", data: { serviceable: true } };
  if (url.endsWith("/rate-calculator")) return { result: "1", data: [RATE_ROW] };
  if (url.endsWith("/create-warehouse")) return { result: "1", data: { warehouse_id: "9001" } };
  // live behaviour: Shipmozo returns its own order id; ours comes back as refrence_id
  if (url.endsWith("/push-order")) { const ref = String((body as { order_id?: string } | null)?.order_id ?? ""); return { result: "1", data: { order_id: `61041AP${ref}`, refrence_id: ref } }; }
  if (url.endsWith("/assign-courier")) return { result: "1", data: { courier: "Delhivery" } };
  if (url.includes("/get-order-detail/")) { const id = url.split("/").pop()!; return { result: "1", data: { order_id: id, awb_number: id === "61041APord1" ? "SMAWB123" : `SM${id}`, courier: "Delhivery" } }; }
  return { result: "1", data: {} };
};

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values([{ id: ORG, name: "A", businessName: "A Traders", kycStatus: "approved", profileCompletedAt: new Date() }, { id: OTHER, name: "B", businessName: "B Traders", kycStatus: "approved", profileCompletedAt: new Date() }]);
  await db.insert(schema.users).values({ id: "usr_c", kind: "customer", orgId: ORG, name: "Owner A", email: "owner@atraders.test", emailVerifiedAt: new Date() });
  await db.insert(schema.wallets).values([{ id: "wal_a", orgId: ORG }, { id: "wal_b", orgId: OTHER }]);
  await withLedger((s) => credit(s, { walletId: "wal_a", amount: 20_000_00, kind: "adjustment_credit", idempotencyKey: "seed", refType: "staff", refId: STAFF, memo: "seed" }));
  const secrets = encryptJson({ live: { publicKey: "pk_test_value", privateKey: "sk_test_value" } });
  await db.insert(schema.providerAccounts).values([
    { id: SM_B2C, adapter: "shipmozo", category: "shipping", label: "Shipmozo B2C", mode: "live", status: "enabled", secretsEnc: secrets, configPublic: { service: "B2C", payments: { prepaid: true, cod: true } } },
    { id: SM_B2B, adapter: "shipmozo", category: "shipping", label: "Shipmozo B2B", mode: "live", status: "disabled", secretsEnc: secrets, configPublic: { service: "B2B", pilotOrgIds: [ORG] } },
    { id: DEMO, adapter: "demo", category: "shipping", label: "Demo", mode: "test", status: "enabled", configPublic: {} },
  ]);
  const verified = Object.fromEntries(["authenticate", "quote", "book", "label", "track"].map((c) => [c, { state: "live_verified" }]));
  await db.update(schema.providerAccounts).set({ capabilities: verified }).where(eq(schema.providerAccounts.id, SM_B2C));
  await db.insert(schema.warehouses).values({ id: "wh_a", orgId: ORG, label: "Main", contactName: "Ravi", mobile: "9876543210", mobileVerifiedAt: new Date(), line1: "Plot 1", pincode: "122001", city: "Gurgaon", state: "Haryana", code: "W1001" });
});
beforeEach(() => { calls = []; script = shipmozoHappy; });

describe("markup priority", () => {
  const base = { provider: "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", mode: "B2C" as const, components: [{ code: "freight" as const, label: "Freight", amount: 100_000 }], taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: 500 };
  const at = (rows: Parameters<typeof pickMarkup>[0], org: string | null) => priceQuote(base, pickMarkup(rows, "shipmozo", "B2C", org), { gstBps: 1800, componentRules: ALL_ELIGIBLE_COMPONENT_RULES });
  const row = (provider: string, orgId: string | null, bps: number, v = 1) => ({ id: `${provider}-${orgId}-${bps}`, provider, orgId, bps, version: v, effectiveFrom: new Date(Date.now() - 1000), clearedAt: null });

  it("₹1,000 provider rate → ₹1,100 at the 10% global default (owner 2026-12-03)", () => {
    const p = at([], ORG);
    expect(p.sellingSubtotal).toBe(110_000);
    expect(p.markup.source).toBe("global");
    expect(p.total).toBe(129_800); // GST once on the Vishwaship price
  });
  it("Velocity defaults to 15% until Admin saves another default; every other provider 10%", () => {
    expect(pickMarkup([], "velocity", "B2C", null)).toMatchObject({ bps: 1500, source: "provider_default" });
    expect(pickMarkup([], "shiprocket", "B2C", null)).toMatchObject({ bps: 1000, source: "global" });
    expect(pickMarkup([row("velocity:B2C", null, 1800)], "velocity", "B2C", null).bps).toBe(1800);
  });
  it("a client's own % per provider beats its one-for-all %, which beats the defaults", () => {
    const rows = [row("velocity:B2C", null, 1500), row("*", ORG, 1200), row("velocity", ORG, 800)];
    expect(pickMarkup(rows, "velocity", "B2C", ORG)).toMatchObject({ bps: 800, source: "customer_override" });
    expect(pickMarkup(rows, "shipmozo", "B2C", ORG)).toMatchObject({ bps: 1200, source: "customer_override" });
    expect(pickMarkup(rows, "velocity", "B2C", OTHER)).toMatchObject({ bps: 1500, source: "provider_default" });
    expect(pickMarkup([row("delhivery_b2b", ORG, 700)], "delhivery_b2b", "B2B", ORG).bps).toBe(700);
    expect(pickMarkup([row("delhivery_b2b", ORG, 700)], "delhivery_b2b", "B2B", null).bps).toBe(1000); // never for the public
  });
  it("a customer at 10% gets ₹1,100; an explicit 0% gets ₹1,000", () => {
    expect(at([row("*", ORG, 1000)], ORG).sellingSubtotal).toBe(110_000);
    expect(at([row("*", ORG, 0)], ORG).sellingSubtotal).toBe(100_000);
    expect(at([row("*", ORG, 0)], ORG).markup.source).toBe("customer_override");
  });
  it("customer → provider/service default → global, and public quotes never use a customer rule", () => {
    const rows = [row("*", null, 2500), row("shipmozo:B2C", null, 1500), row("*", ORG, 1000)];
    expect(at(rows, ORG).sellingSubtotal).toBe(110_000);
    expect(at(rows, OTHER).sellingSubtotal).toBe(115_000);
    expect(at(rows, null).sellingSubtotal).toBe(115_000);
    expect(pickMarkup(rows, "shipmozo", "B2B", OTHER).bps).toBe(2500); // B2B has no default of its own
  });
});

describe("Shipmozo mapping", () => {
  it("reads courier_id, pre-tax rate, ETA and the pickup flag", () => {
    const r = parseRateRow({ ...RATE_ROW, pickups_automatically_scheduled: "NO" }, { mode: "B2C", gstTreatment: "auto", actualGrams: 500 });
    if ("error" in r) throw new Error(r.error);
    expect(r.courierId).toBe("12");
    expect(r.quote.components).toEqual([{ code: "freight", label: "Freight & surcharges", amount: 100_000 }]);
    expect(r.quote.taxInclusive).toBe(false);
    expect(r.quote.etaDays).toBe(4);
    expect(r.quote.carrierCode).toBe("delhivery");
    expect(r.quote.providerQuoteRef).toBe("shipmozo_api:12:manual");
  });
  it("reads the live rate-calculator shape (id, before_tax_total_charges, gst_percentage, \"0.5 KG\")", () => {
    // Field names as returned by the live account on 2026-11-18 (amounts illustrative).
    const r = parseRateRow({ id: 402, name: "Bluedart Prime 0.5KG", estimated_delivery: "1 Days", overhead_charges: 0, shipping_charges: 34, before_tax_total_charges: 34, gst: 6.12, total_charges: 40.12, gst_percentage: 18, pickups_automatically_scheduled: "YES", minimum_chargeable_weight: "0.5 KG" }, { mode: "B2C", gstTreatment: "auto", actualGrams: 300 });
    if ("error" in r) throw new Error(r.error);
    expect(r.courierId).toBe("402");
    expect(r.quote).toMatchObject({ carrierCode: "blue-dart", etaDays: 1, chargeableWeightGrams: 500, taxRateBps: 1800, taxInclusive: false, providerQuoteRef: "shipmozo_api:402:auto" });
    expect(r.quote.components.reduce((t, c) => t + c.amount, 0)).toBe(3400);
    const split = parseRateRow({ id: 9, name: "Ekart", shipping_charges: 30, overhead_charges: 5, before_tax_total_charges: 35, gst: 6.3, total_charges: 41.3 }, { mode: "B2C", gstTreatment: "auto", actualGrams: 500 });
    expect("quote" in split && split.quote.components.map((c) => c.amount)).toEqual([3000, 500]);
  });
  it("derives pre-tax from total − GST, and refuses a rate whose GST basis is unknown", () => {
    const r = parseRateRow({ courier_id: 3, name: "Xpressbees", total_charges: 236, gst: 36 }, { mode: "B2C", gstTreatment: "auto", actualGrams: 500 });
    expect("quote" in r && r.quote.components[0].amount).toBe(20_000);
    expect("error" in parseRateRow({ courier_id: 3, name: "X", total_charges: 236 }, { mode: "B2C", gstTreatment: "auto", actualGrams: 500 })).toBe(true);
    const inc = parseRateRow({ courier_id: 3, name: "X", total_charges: 236 }, { mode: "B2C", gstTreatment: "inclusive", actualGrams: 500 });
    expect("quote" in inc && inc.quote.taxInclusive).toBe(true);
  });
  it("never treats a pending pickup as picked up; unknown text does not advance status", () => {
    expect(mapShipmozoStatus("Pickup Pending")).toBe("pickup_pending");
    expect(mapShipmozoStatus("Pickup Scheduled")).toBe("pickup_pending");
    expect(mapShipmozoStatus("Picked Up")).toBe("picked_up");
    expect(mapShipmozoStatus("In Transit")).toBe("in_transit");
    expect(mapShipmozoStatus("Out For Delivery")).toBe("out_for_delivery");
    expect(mapShipmozoStatus("Delivered")).toBe("delivered");
    expect(mapShipmozoStatus("RTO Delivered")).toBe("rto_delivered");
    expect(mapShipmozoStatus("Something new")).toBe("booked");
  });
  it("sends both keys as headers to the approved host only, without a trailing slash", async () => {
    const ctx = { accountId: "x", mode: "live" as const, config: { service: "B2C", baseUrl: { live: "https://shipping-api.com/app/api/v1" } }, secrets: { publicKey: "pk", privateKey: "sk" },
      fetch: async (url: string, init: RequestInit) => { calls.push({ url, body: init.headers }); return new Response(JSON.stringify({ result: "1", data: { Info: "ok" } })); } };
    await shipmozoAdapter.health(ctx as never);
    expect(calls[0].url).toBe("https://shipping-api.com/app/api/v1/info");
    expect(calls[0].body).toMatchObject({ "public-key": "pk", "private-key": "sk" });
    expect(validateBaseUrl(CARRIER_SPECS.shipmozo, "live", "https://evil.example.com/app/api/v1").ok).toBe(false);
    expect(validateBaseUrl(CARRIER_SPECS.shipmozo, "live", "http://shipping-api.com/app/api/v1").ok).toBe(false);
    expect(validateBaseUrl(CARRIER_SPECS.shipmozo, "live", "https://shipping-api.com/app/api/v1/")).toEqual({ ok: true, url: "https://shipping-api.com/app/api/v1" });
  });
});

describe("quotes across providers", () => {
  it("one provider timing out does not hide the other providers' quotes", { timeout: 20_000 }, async () => {
    script = (url) => (url.includes("shipping-api.com") ? new Promise(() => {}) : shipmozoHappy(url)); // Shipmozo never answers
    const r = await getQuotes(req(), ORG, { persist: false });
    expect(r.offers.some((o) => o.provider === "demo")).toBe(true);
    expect(r.offers.some((o) => o.provider === "shipmozo")).toBe(false);
    expect(r.errors.join(" ")).toMatch(/did not respond/);
    expect(r.errors.join(" ")).not.toMatch(/shipmozo/i); // customers see the partner code, never the aggregator
  });
  it("B2C and B2B are separate: the B2B pilot account quotes only for its pilot customer", async () => {
    const twoBoxes = { ...req("B2B"), packages: [{ ...req().packages[0], actualWeightGrams: 80_000 }] }; // over 70 kg: B2B accounts only
    const mine = await getQuotes(twoBoxes, ORG, { persist: false });
    const other = await getQuotes(twoBoxes, OTHER, { persist: false });
    expect(mine.offers.filter((o) => o.providerAccountId === SM_B2B).length).toBe(1);
    expect(mine.offers.find((o) => o.providerAccountId === SM_B2B)?.isPilot).toBe(true);
    expect(other.offers.some((o) => o.providerAccountId === SM_B2B)).toBe(false);
    expect((await getQuotes(req("B2C"), ORG, { persist: false })).offers.some((o) => o.providerAccountId === SM_B2B)).toBe(false);
  });
  it("a heavy one-box (B2B) parcel also gets every courier of the Shipmozo B2C account, as the Shipmozo panel lists them", async () => {
    const rows = [
      { courier_id: 12, name: "Delhivery Heavy MPS", before_tax_total_charges: 900, gst: 162, total_charges: 1062 },
      { courier_id: 21, name: "TCI Express 5kg+", before_tax_total_charges: 800, gst: 144, total_charges: 944 },
      { courier_id: 22, name: "Bluedart 10Kg+", before_tax_total_charges: 1200, gst: 216, total_charges: 1416 },
      { courier_id: 23, name: "Ekart 5Kg", before_tax_total_charges: 700, gst: 126, total_charges: 826 },
      { courier_id: 24, name: "Gati Surface", before_tax_total_charges: 750, gst: 135, total_charges: 885 },
      { courier_id: 25, name: "DTDC Surface 10kg", before_tax_total_charges: 760, gst: 136.8, total_charges: 896.8 },
    ];
    const sent: Array<{ url: string; body: string }> = [];
    script = (url, body) => { if (url.endsWith("/rate-calculator")) { sent.push({ url, body: JSON.stringify(body) }); return { result: "1", data: rows }; } return shipmozoHappy(url, body); };
    const heavy = { ...req("B2B"), packages: [{ count: 1, lengthMm: 410, breadthMm: 500, heightMm: 390, actualWeightGrams: 34_000 }] };
    const r = await getQuotes(heavy, OTHER, { persist: false });
    const fromB2c = r.offers.filter((o) => o.providerAccountId === SM_B2C);
    expect(fromB2c.map((o) => o.carrierName).sort()).toEqual(["Allcargo Gati", "Blue Dart", "DTDC", "Delhivery", "Ekart", "TCI Express"]);
    expect(fromB2c.every((o) => o.mode === "B2B")).toBe(true);
    expect(sent.some((x) => /"type_of_package":"SPS"/.test(x.body))).toBe(true);
    // over 70 kg the B2C account is not asked (it answers "weight must be ≤ 70000"): no notice to the customer
    sent.length = 0;
    const tooHeavy = await getQuotes({ ...heavy, packages: [{ ...heavy.packages[0], actualWeightGrams: 260_000 }] }, OTHER, { persist: false });
    expect(tooHeavy.offers.some((o) => o.providerAccountId === SM_B2C)).toBe(false);
    expect(tooHeavy.errors.join(" ")).not.toMatch(/70000/);
    // several cartons: only once the B2C account's multi-carton booking is verified
    const two = { ...heavy, packages: [{ ...heavy.packages[0], count: 2 }] };
    expect((await getQuotes(two, OTHER, { persist: false })).offers.some((o) => o.providerAccountId === SM_B2C)).toBe(false);
  });
  it("the same courier service from two accounts is shown once, at the lower price", async () => {
    script = (url, body) => (url.endsWith("/rate-calculator") ? { result: "1", data: [RATE_ROW] } : shipmozoHappy(url, body));
    const r = await getQuotes(req("B2B"), ORG, { persist: false }); // both Shipmozo accounts answer "Delhivery Surface"
    expect(r.offers.filter((o) => o.serviceName === "Delhivery Surface").length).toBe(1);
  });
  it("an Active account that is not fully verified never quotes", async () => {
    await db.update(schema.providerAccounts).set({ capabilities: {} }).where(eq(schema.providerAccounts.id, SM_B2C));
    expect((await getQuotes(req(), ORG, { persist: false })).offers.some((o) => o.providerAccountId === SM_B2C)).toBe(false);
    await db.update(schema.providerAccounts).set({ capabilities: Object.fromEntries(["authenticate", "quote", "book", "label", "track"].map((c) => [c, { state: "live_verified" }])) }).where(eq(schema.providerAccounts.id, SM_B2C));
  });
  it("'Activate now' quotes once the keys pass authentication, never before", async () => {
    const quotes = async () => (await getQuotes(req(), OTHER, { persist: false })).offers.some((o) => o.providerAccountId === SM_B2C);
    const saved = (await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, SM_B2C)))[0];
    await db.update(schema.providerAccounts).set({ capabilities: {}, configPublic: { ...(saved.configPublic as object), activatedEarly: { at: "now", by: STAFF } } }).where(eq(schema.providerAccounts.id, SM_B2C));
    expect(await quotes()).toBe(false);
    await db.update(schema.providerAccounts).set({ capabilities: { authenticate: { state: "live_verified" } } }).where(eq(schema.providerAccounts.id, SM_B2C));
    expect(await quotes()).toBe(true);
    await db.update(schema.providerAccounts).set({ capabilities: saved.capabilities, configPublic: saved.configPublic }).where(eq(schema.providerAccounts.id, SM_B2C));
  });
  it("paused accounts stop quoting", async () => {
    await db.update(schema.providerAccounts).set({ status: "paused" }).where(eq(schema.providerAccounts.id, SM_B2C));
    expect((await getQuotes(req(), ORG, { persist: false })).offers.some((o) => o.providerAccountId === SM_B2C)).toBe(false);
    await db.update(schema.providerAccounts).set({ status: "enabled" }).where(eq(schema.providerAccounts.id, SM_B2C));
  });
  it("prices the Shipmozo rate with the customer's markup (₹1,000 → ₹1,100 at 10%)", async () => {
    await setMarkup("*", ORG, 1000, STAFF);
    const r = await getQuotes(req(), ORG, { persist: false });
    const sm = r.offers.find((o) => o.providerAccountId === SM_B2C)!;
    expect(sm.costPreTax).toBe(100_000);
    expect(sm.sellingSubtotal).toBe(110_000);
    expect(sm.partnerCode).toBe("VISW001B2C"); // shows which provider account the rate came from
    await setMarkup("*", ORG, 2500, STAFF);
  });
});

async function newOrder(id: string) {
  await db.insert(schema.orders).values({ id, orgId: ORG, orderNumber: id, status: "ready", mode: "B2C", paymentType: "prepaid", declaredValuePaise: 100000, warehouseId: "wh_a",
    consignee: { name: "Asha", mobile: "9123456780", line1: "Sector 1", pincode: "110001", city: "Delhi", state: "Delhi" }, products: [{ name: "Shoes", qty: 1, unitPrice: 100000 }] });
  await db.insert(schema.packages).values({ id: `pk_${id}`, orderId: id, count: 1, lengthMm: 220, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 });
  const q = await getQuotes(req(), ORG);
  return q.offers.find((o) => o.providerAccountId === SM_B2C)!.quoteId;
}
const debits = async (orderId: string) => (await db.select().from(schema.ledgerEntries).where(eq(schema.ledgerEntries.refType, "shipment"))).filter((e) => e.memo?.includes(orderId)).length;

describe("booking through Shipmozo", () => {
  it("an account without a completed profile cannot book — nothing is sent to the courier and nothing is charged", async () => {
    const quoteId = await newOrder("ord_gate");
    await db.update(schema.orgs).set({ profileCompletedAt: null }).where(eq(schema.orgs.id, ORG));
    const before = calls.length;
    const r = await bookOrder({ orgId: ORG, orderId: "ord_gate", quoteId, actorUserId: "usr_c" });
    await db.update(schema.orgs).set({ profileCompletedAt: new Date() }).where(eq(schema.orgs.id, ORG));
    expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/Complete your profile and KYC/) });
    expect(calls.length).toBe(before);
    expect(await debits("ord_gate")).toBe(0);
  });

  it("KYC not approved: rates can be quoted but the first shipment cannot be booked — nothing sent, nothing charged", async () => {
    const quoteId = await newOrder("ord_kyc");
    for (const kyc of ["not_started", "pending", "changes_requested"] as const) {
      await db.update(schema.orgs).set({ kycStatus: kyc }).where(eq(schema.orgs.id, ORG));
      const before = calls.length;
      const r = await bookOrder({ orgId: ORG, orderId: "ord_kyc", quoteId, actorUserId: "usr_c" });
      expect(r).toMatchObject({ ok: false, message: expect.stringMatching(/KYC/) });
      expect(calls.length).toBe(before);
    }
    await db.update(schema.orgs).set({ kycStatus: "approved" }).where(eq(schema.orgs.id, ORG));
    expect(await debits("ord_kyc")).toBe(0);
  });
  it("agreement not signed: its own code, nothing sent or charged; the same quote books once it is signed (owner 2026-12-23)", async () => {
    const quoteId = await newOrder("ord_agr"), key = "client_agreement", args = { orgId: ORG, orderId: "ord_agr", quoteId, actorUserId: "usr_c" };
    await db.insert(schema.pricingSettings).values({ key, value: { mode: "all", since: null } });
    try {
      const before = calls.length;
      expect(await bookOrder(args)).toMatchObject({ ok: false, code: "agreement_required" });
      expect(calls.length).toBe(before); expect(await debits("ord_agr")).toBe(0);
      await db.insert(schema.clientAgreements).values({ id: "agr_t", number: "VS-AGR-T", orgId: ORG, version: "t", party: {}, declarations: [], agreementText: "t", textSha256: "t", pdfBase64: "t", pdfSha256: "t", signedByUserId: "usr_c", signedName: "T", signedAt: new Date(), ip: "t", userAgent: "t", evidence: {} } as never);
      expect(await bookOrder(args)).not.toMatchObject({ code: "agreement_required" });
    } finally {
      await db.delete(schema.clientAgreements).where(eq(schema.clientAgreements.orgId, ORG));
      await db.delete(schema.pricingSettings).where(eq(schema.pricingSettings.key, key));
    }
  });
  it("₹50,000 or more without a 12-digit E-Way Bill is never booked — nothing sent, nothing charged (owner 2026-12-08)", async () => {
    const quoteId = await newOrder("ord_ewb");
    await db.update(schema.orders).set({ declaredValuePaise: 50_000_00 }).where(eq(schema.orders.id, "ord_ewb"));
    const before = calls.length;
    for (const ewayBill of [null, "12345"]) {
      await db.update(schema.orders).set({ ewayBill }).where(eq(schema.orders.id, "ord_ewb"));
      expect(await bookOrder({ orgId: ORG, orderId: "ord_ewb", quoteId, actorUserId: "usr_c" })).toMatchObject({ ok: false, code: "unsupported", message: expect.stringMatching(/E-Way Bill/) });
    }
    expect(calls.length).toBe(before);
    expect(await debits("ord_ewb")).toBe(0);
    await db.update(schema.orders).set({ ewayBill: "123456789012" }).where(eq(schema.orders.id, "ord_ewb"));
    const r = await bookOrder({ orgId: ORG, orderId: "ord_ewb", quoteId, actorUserId: "usr_c" });
    expect(r.ok ? "" : r.message).not.toMatch(/E-Way Bill/);
    await db.update(schema.orders).set({ status: "cancelled" }).where(eq(schema.orders.id, "ord_ewb"));
  });
  it("books the exact service behind the quote: push-order → assign-courier (courier_id) → AWB, one charge", async () => {
    const quoteId = await newOrder("ord_1");
    const r = await bookOrder({ orgId: ORG, orderId: "ord_1", quoteId, actorUserId: "usr_c" });
    expect(r).toMatchObject({ ok: true, awb: "SMAWB123", state: "confirmed" });
    const push = calls.find((c) => c.url.endsWith("/push-order"))!.body as Record<string, unknown>;
    expect(push).toMatchObject({ order_id: "ord1", payment_type: "PREPAID", weight: 500, length: 22, warehouse_id: "9001", consignee_pin_code: 110001 });
    // no receiver email on the order → the client's account email goes to the courier (it rejects a blank one); the order itself is unchanged
    expect(push.consignee_email).toBe("owner@atraders.test");
    expect(((await db.select().from(schema.orders).where(eq(schema.orders.id, "ord_1")))[0].consignee as { email?: string }).email).toBeUndefined();
    expect(calls.find((c) => c.url.endsWith("/assign-courier"))!.body).toEqual({ order_id: "61041APord1", courier_id: 12 }) // Shipmozo's own id, not ours;
    expect(calls.some((c) => c.url.endsWith("/schedule-pickup"))).toBe(false); // pickups_automatically_scheduled = YES
    const [sh] = await db.select().from(schema.shipments).where(eq(schema.shipments.orderId, "ord_1"));
    expect(sh).toMatchObject({ provider: "shipmozo", providerAccountId: SM_B2C, providerOrderRef: "61041APord1", awb: "SMAWB123", pickupStatus: "scheduled" });
    expect(await debits("ord_1")).toBe(1);
  });
  it("a repeated click never makes a second provider booking or wallet charge", async () => {
    const before = calls.length;
    const [q] = await db.select().from(schema.quotes).where(and(eq(schema.quotes.orgId, ORG), eq(schema.quotes.providerAccountId, SM_B2C)));
    const again = await bookOrder({ orgId: ORG, orderId: "ord_1", quoteId: q.id, actorUserId: "usr_c" });
    expect(again).toMatchObject({ ok: false, code: "already_booked" });
    expect(calls.length).toBe(before);
    expect(await debits("ord_1")).toBe(1);
    expect((await db.select().from(schema.shipments).where(eq(schema.shipments.orderId, "ord_1"))).length).toBe(1);
  });
  it("wallet below zero (owner 2026-12-13): prepaid and FoD orders are held with the reason, nothing sent or charged; credit switch and recharge release them", async () => {
    const wh = await import("@/server/wallet-hold");
    const [w0] = await db.select().from(schema.wallets).where(eq(schema.wallets.id, "wal_a"));
    await db.update(schema.wallets).set({ postedPaise: -700_00 }).where(eq(schema.wallets.id, "wal_a")); // e.g. after a weight-discrepancy debit
    const quoteId = await newOrder("ord_neg");
    const fodQuote = await newOrder("ord_neg_fod");
    await db.update(schema.orders).set({ paymentType: "fod" }).where(eq(schema.orders.id, "ord_neg_fod")); // FoD reserves nothing: must still be stopped
    const before = calls.length;
    for (const [id, q] of [["ord_neg", quoteId], ["ord_neg_fod", fodQuote]]) {
      const r = await bookOrder({ orgId: ORG, orderId: id, quoteId: q, actorUserId: "usr_c" });
      expect(r).toMatchObject({ ok: false, code: "wallet_negative", message: expect.stringMatching(/negative \(−₹700\.00\).*recharge at least ₹700\.00/) });
    }
    expect(calls.length).toBe(before);
    expect(await debits("ord_neg")).toBe(0);
    const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, "ord_neg"));
    expect(o.status).toBe("ready"); // still bookable, just held
    expect((o.meta as { walletHold?: { quoteId: string } }).walletHold?.quoteId).toBe(quoteId);
    const sum = await wh.walletHoldSummary(ORG);
    expect(sum).toMatchObject({ blocked: true, duePaise: 700_00 });
    expect(sum!.held.map((h) => h.orderNumber).sort()).toEqual(["ord_neg", "ord_neg_fod"]);
    expect(sum!.rechargeRupees).toBe(Math.ceil((700_00 + sum!.heldPaise) / 100)); // negative amount + held orders' charges
    expect(sum!.heldPaise).toBeGreaterThan(0);
    expect(await wh.bookHeldOrders(ORG, "usr_c")).toMatchObject({ ok: false, results: [] }); // still negative: nothing booked
    expect((await wh.negativeWalletAccounts()).find((a) => a.orgId === ORG)).toMatchObject({ balancePaise: -700_00, held: 2, credit: false });
    // owner switch: credit for this one account (Admin → Customers → Features), off by default
    await db.insert(schema.featureOverrides).values({ id: "fo_neg", orgId: ORG, module: "negative_wallet_credit", enabled: true });
    expect(await wh.walletGate(ORG)).toMatchObject({ blocked: false, credit: true });
    await db.delete(schema.featureOverrides).where(eq(schema.featureOverrides.id, "fo_neg"));
    expect(await wh.walletGate(OTHER)).toMatchObject({ blocked: false });
    // recharge back above zero → "Book held orders" books the held prepaid order on its saved courier and clears the hold
    await db.update(schema.orders).set({ status: "cancelled" }).where(eq(schema.orders.id, "ord_neg_fod"));
    await db.update(schema.wallets).set({ postedPaise: w0.postedPaise }).where(eq(schema.wallets.id, "wal_a"));
    const res = await wh.bookHeldOrders(ORG, "usr_c");
    expect(res.results).toEqual([expect.objectContaining({ orderNumber: "ord_neg", ok: true })]);
    expect(await debits("ord_neg")).toBe(1);
    const [o2] = await db.select().from(schema.orders).where(eq(schema.orders.id, "ord_neg"));
    expect(o2.status).toBe("booked");
    expect((o2.meta as { walletHold?: unknown }).walletHold).toBeUndefined();
    expect(await wh.heldOrders(ORG)).toEqual([]);
    expect(await wh.walletHoldSummary(ORG)).toBeNull();
  });
  it("courier partner answers a cancel with 504: saved, asked again by itself, refunded once when cancelled (owner 2026-12-23)", async () => {
    const { cancelOrder, confirmPartnerCancel, retryCancel } = await import("@/server/shipments/cancel");
    const cancel = vi.spyOn(shipmozoAdapter, "cancel"), track = vi.spyOn(shipmozoAdapter, "track");
    const err = (category: string, message: string, retryable: boolean) => ({ ok: false, error: { category, message, retryable } }) as never;
    const scan = (status: string) => ({ ok: true, value: { status, events: [{ status, rawStatus: status, occurredAt: new Date().toISOString() }] } }) as never;
    const slow = err("upstream", "Courier partner error HTTP 504", true);
    const posted = async () => (await db.select().from(schema.wallets).where(eq(schema.wallets.id, "wal_a")))[0].postedPaise;
    const walletBefore = await posted();
    const state = async (id: string) => (await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(eq(schema.orders.id, id)))[0];
    const start = async (id: string) => {
      expect(await bookOrder({ orgId: ORG, orderId: id, quoteId: await newOrder(id), actorUserId: "usr_c" })).toMatchObject({ ok: true });
      cancel.mockResolvedValue(slow); track.mockResolvedValue(scan("booked"));
      const paid = await posted(), a = { orgId: ORG, orderId: id, actorUserId: "usr_c", actorKind: "customer" as const, keepTrying: true };
      expect(await cancelOrder(a)).toMatchObject({ ok: false, state: "requested" });
      expect(await cancelOrder(a)).toMatchObject({ ok: false, state: "requested" }); // pressed twice: still one job
      const x = await state(id);
      expect(x.o.meta).toHaveProperty("cancelRequest"); expect(x.s.bookingStatus).toBe("confirmed"); expect(await posted()).toBe(paid);
      const jobs = await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, `shipment.cancel:${x.s.id}`));
      expect(jobs).toHaveLength(1);
      return { x, paid, p: jobs[0].payload as Parameters<typeof retryCancel>[0] };
    };
    const refunded = async (id: string, t: Awaited<ReturnType<typeof start>>) => {
      expect(await state(id)).toMatchObject({ o: { status: "cancelled" }, s: { bookingStatus: "cancelled" } });
      expect((await state(id)).o.meta).not.toHaveProperty("cancelRequest"); expect(await posted()).toBe(t.paid + t.x.s.sellPaise);
    };
    try {
      // the partner is back at the third try
      const a = await start("ord_c1");
      expect(await retryCancel(a.p, 1)).toMatchObject({ retryInSec: 60 });
      expect(await retryCancel(a.p, 2)).toMatchObject({ retryInSec: 180 });
      cancel.mockResolvedValue({ ok: true, value: { acknowledged: true } } as never);
      expect(await retryCancel(a.p, 3)).toEqual({ done: true }); await refunded("ord_c1", a);
      expect(await retryCancel(a.p, 4)).toEqual({ done: true }); await refunded("ord_c1", a); // never twice
      // the first request had gone through after all
      const b = await start("ord_c2"); cancel.mockResolvedValue(err("validation", "Shipment already cancelled", false));
      await retryCancel(b.p, 1); await refunded("ord_c2", b);
      const c = await start("ord_c3"); track.mockResolvedValue(scan("cancelled"));
      const asked = cancel.mock.calls.length; await retryCancel(c.p, 1); await refunded("ord_c3", c); expect(cancel.mock.calls.length).toBe(asked);
      // collected meanwhile: no refund, the customer is told
      const d = await start("ord_c4"); track.mockResolvedValue(scan("picked_up")); await retryCancel(d.p, 1);
      expect((await state("ord_c4")).s).toMatchObject({ bookingStatus: "confirmed", status: "picked_up" }); expect(await posted()).toBe(d.paid);
      // refused, or no answer to the last try: our team gets it, still no refund
      const e = await start("ord_c5"); cancel.mockResolvedValue(err("validation", "Already in transit cannot cancel", false)); 
      expect(await retryCancel(e.p, 1)).toMatchObject({ retryInSec: 60 }); await retryCancel(e.p, 3); await retryCancel(e.p, 4);
      const f = await start("ord_c6"); expect(await retryCancel(f.p, 8)).toEqual({ done: true });
      expect(await posted()).toBe(f.paid);
      expect((await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, "cancel_failed"))).map((x) => /ord_c\d/.exec(x.title)?.[0]).sort()).toEqual(["ord_c5", "ord_c6"]);
      expect((await state("ord_c6")).o.meta).toMatchObject({ cancelRequest: { raised: expect.any(String) } }); // stays "Cancelling", watched slowly
      expect(await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, `shipment.cancel:${f.x.s.id}:watch:1`))).toHaveLength(1);
      // Movin 2026-12-24: only the pickup was cancelled there. No refund on those words, also when asked again
      const g = await start("ord_c7"); cancel.mockResolvedValue(err("validation", "Pick-up Request Canceled Successfully.", false));
      expect(await cancelOrder({ orgId: ORG, orderId: "ord_c7", actorUserId: "usr_c", actorKind: "customer", keepTrying: true })).toMatchObject({ ok: false, state: "requested" });
      cancel.mockResolvedValue(err("validation", "Pickup has been cancelled", false)); await retryCancel(g.p, 1); expect(await posted()).toBe(g.paid);
      // staff saw it cancelled in the panel: refunded once
      expect(await confirmPartnerCancel(g.x.s.id, STAFF, "panel ticket 12")).toMatchObject({ ok: true }); await refunded("ord_c7", g);
      expect(await confirmPartnerCancel(g.x.s.id, STAFF, "panel ticket 12")).toMatchObject({ ok: false }); await refunded("ord_c7", g);
    } finally { cancel.mockRestore(); track.mockRestore(); await db.update(schema.wallets).set({ postedPaise: walletBefore }).where(eq(schema.wallets.id, "wal_a")); }
  });
  it("a web server's error page is read as its title, never as HTML", async () => {
    const { jsonOrNull } = await import("@/server/providers/delhivery-common");
    expect(await jsonOrNull(new Response("<html> <head><title>504 Gateway Time-out</title></head> <body><center><h1>504 Gateway Time-out</h1></center></body> </html>"))).toEqual({ raw: "504 Gateway Time-out" });
    expect(await jsonOrNull(new Response("plain text"))).toEqual({ raw: "plain text" });
  });
  it("the same rate tried again after the courier refused (Ekkam VSMXDBJME1, 7 Dec 2026): a new hold, charged once, order finished", async () => {
    const wallet = async () => (await db.select().from(schema.wallets).where(eq(schema.wallets.id, "wal_a")))[0];
    const quoteId = await newOrder("ord_again");
    const start = await wallet();
    const book = () => bookOrder({ orgId: ORG, orderId: "ord_again", quoteId, actorUserId: "usr_c" });
    script = (url, body) => (url.endsWith("/assign-courier") ? { result: "0", message: "Courier did not accept the order" } : shipmozoHappy(url, body));
    for (let i = 0; i < 2; i++) {
      expect((await book()).ok).toBe(false);
      expect(await wallet()).toMatchObject({ postedPaise: start.postedPaise, reservedPaise: start.reservedPaise });
    }
    script = shipmozoHappy;
    expect(await book()).toMatchObject({ ok: true, state: "confirmed" });
    const [s] = await db.select().from(schema.shipments).where(eq(schema.shipments.orderId, "ord_again"));
    expect(await wallet()).toMatchObject({ postedPaise: start.postedPaise - s.sellPaise, reservedPaise: start.reservedPaise });
    expect(await debits("ord_again")).toBe(1);
    expect((await db.select().from(schema.orders).where(eq(schema.orders.id, "ord_again")))[0].status).toBe("booked");
    // pressed twice at the same moment: one booking, one charge
    const q2 = await newOrder("ord_twice");
    const two = await Promise.all([1, 2].map(() => bookOrder({ orgId: ORG, orderId: "ord_twice", quoteId: q2, actorUserId: "usr_c" })));
    expect(two.filter((r) => r.ok)).toHaveLength(1);
    expect(await debits("ord_twice")).toBe(1);
  });
  it("a booked shipment without its charge is found and charged once, with an alert; never an old or a cancelled one", async () => {
    const C = await import("@/server/booking/charge");
    const { reserve, release } = await import("@/server/ledger/wallet");
    const posted = async () => (await db.select().from(schema.wallets).where(eq(schema.wallets.id, "wal_a")))[0].postedPaise;
    const later = Date.now() + 3600_000;
    await C.checkBookingCharges(later); // whatever other tests left behind
    const quoteId = await newOrder("ord_free");
    await db.update(schema.orders).set({ status: "booking" }).where(eq(schema.orders.id, "ord_free")); // cut off after the shipment was saved
    const row = { id: "shp_free", orgId: ORG, orderId: "ord_free", providerAccountId: SM_B2C, provider: "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", status: "booked", bookingStatus: "confirmed", awb: "FREE1", quoteId,
      sellPaise: 698_43, costPaise: 538_08, chargeableWeightGrams: 5000, reservationId: "res_ord_free_x" };
    await db.insert(schema.shipments).values([row, { ...row, id: "shp_old", awb: "FREE2", reservationId: "res_old", createdAt: new Date("2026-12-07T14:31:33Z") },
      { ...row, id: "shp_canc", awb: "FREE3", reservationId: "res_canc", status: "cancelled", bookingStatus: "cancelled" }]);
    await withLedger((s) => reserve(s, { walletId: "wal_a", amount: 698_43, reservationId: "res_ord_free_x", idempotencyKey: "reserve:res_ord_free_x" }));
    await withLedger((s) => release(s, { walletId: "wal_a", reservationId: "res_ord_free_x", idempotencyKey: "release:res_ord_free_x" }));
    const before = await posted();
    expect((await C.checkBookingCharges()).charged).toEqual([]); // a booking still running is left alone
    expect(await C.checkBookingCharges(later)).toMatchObject({ charged: ["ord_free"], failed: [] });
    expect(await posted()).toBe(before - 698_43);
    expect((await C.checkBookingCharges(later)).charged).toEqual([]);
    expect(await posted()).toBe(before - 698_43);
    expect((await db.select().from(schema.orders).where(eq(schema.orders.id, "ord_free")))[0].status).toBe("booked");
    expect((await db.select().from(schema.staffAlerts).where(eq(schema.staffAlerts.kind, "booking_charge"))).filter((a) => a.id === "bchg_shp_free")).toHaveLength(1);
    // cancelled later: what was paid comes back; what was never paid does not
    const { refundCancelledShipment } = await import("@/server/shipments/refund");
    expect(await refundCancelledShipment(ORG, { ...row, id: "shp_old", createdAt: new Date() }, "ord_free")).toBe(0);
    expect(await refundCancelledShipment(ORG, { ...row, createdAt: new Date() }, "ord_free")).toBe(698_43);
    // cut off while the courier was being asked: money stays on hold, one alert
    await newOrder("ord_cut");
    await db.update(schema.orders).set({ status: "booking" }).where(eq(schema.orders.id, "ord_cut"));
    await withLedger((s) => reserve(s, { walletId: "wal_a", amount: 100_00, reservationId: "res_ord_cut_q_t1", idempotencyKey: "reserve:res_ord_cut_q_t1" }));
    expect((await C.checkBookingCharges(later)).stuck).toEqual(["ord_cut"]);
    await C.checkBookingCharges(later);
    expect((await db.select().from(schema.staffAlerts)).filter((a) => a.id === "bstuck_ord_cut")).toHaveLength(1);
    await withLedger((s) => release(s, { walletId: "wal_a", reservationId: "res_ord_cut_q_t1", idempotencyKey: "release:res_ord_cut_q_t1" }));
    await db.delete(schema.shipments).where(eq(schema.shipments.orderId, "ord_free"));
  });
  it("an order booked again after a cancel is charged again", async () => {
    const { cancelOrder } = await import("@/server/shipments/cancel");
    const quoteId = await newOrder("ord_re");
    const book = () => bookOrder({ orgId: ORG, orderId: "ord_re", quoteId, actorUserId: "usr_c" });
    expect(await book()).toMatchObject({ ok: true });
    expect(await cancelOrder({ orgId: ORG, orderId: "ord_re", actorUserId: "usr_c", actorKind: "customer" })).toMatchObject({ ok: true, state: "cancelled" });
    await db.update(schema.orders).set({ status: "ready" }).where(eq(schema.orders.id, "ord_re"));
    expect(await book()).toMatchObject({ ok: true });
    expect(await debits("ord_re")).toBe(2);
  });
  it("negative wallet (owner 2026-12-29): no booked shipment is cancelled or held; the customer is warned once with 6 hours, then the owner once", async () => {
    const wh = await import("@/server/wallet-hold");
    const wallet = async (postedPaise: number) => { await db.update(schema.wallets).set({ postedPaise }).where(eq(schema.wallets.id, "wal_a")); };
    const keep = (await db.select().from(schema.wallets).where(eq(schema.wallets.id, "wal_a")))[0].postedPaise;
    const ids = ["ord_mc1", "ord_mc2"];
    for (const id of ids) expect(await bookOrder({ orgId: ORG, orderId: id, quoteId: await newOrder(id), actorUserId: "usr_c" })).toMatchObject({ ok: true });
    const others = (await db.select().from(schema.shipments).where(eq(schema.shipments.orgId, ORG))).filter((x) => !ids.includes(x.orderId));
    for (const x of others) await db.update(schema.shipments).set({ status: "delivered" }).where(eq(schema.shipments.id, x.id));
    await db.update(schema.shipments).set({ status: "in_transit" }).where(eq(schema.shipments.orderId, "ord_mc1"));
    const rows = async () => (await db.select().from(schema.shipments).where(eq(schema.shipments.orgId, ORG))).filter((x) => ids.includes(x.orderId)).map((x) => [x.orderId, x.status, x.bookingStatus]).sort();
    const was = await rows(), before = calls.length;
    await wallet(-500_00);
    await wh.sweepNegativeWallets();
    await (await import("@/server/cod/payouts")).createPayoutRun(null, [ORG]);
    expect(await rows()).toEqual(was);
    expect(calls.slice(before).filter((c) => /cancel/.test(c.url))).toEqual([]);
    await db.delete(schema.inAppAlerts).where(like(schema.inAppAlerts.id, "al_wdue%"));
    // at night nothing starts; from 9 AM the bell comes once
    const nine = Date.parse("2026-12-30T09:00:00+05:30"), h = 3600_000;
    const bells = async () => (await db.select().from(schema.inAppAlerts).where(like(schema.inAppAlerts.id, "al_wdue%")));
    await wh.noticeWalletDue(ORG, nine - 6 * h);
    expect(await bells()).toHaveLength(0);
    await wh.noticeWalletDue(ORG, nine); await wh.noticeWalletDue(ORG, nine + 60_000);
    expect(await bells()).toHaveLength(1);
    expect((await bells())[0].title).toMatch(/−₹500\.00.*1 shipment\(s\) on the way may be put on hold/);
    expect(await wh.walletDue(ORG, nine + h)).toMatchObject({ over: false, deadline: new Date(nine + 6 * h).toISOString(), moving: [{ orderNumber: "ord_mc1" }] });
    const alerts = async () => (await db.select().from(schema.staffAlerts)).filter((x) => x.id.startsWith("sal_wdue")).length;
    expect(await alerts()).toBe(0);
    await wh.noticeWalletDue(ORG, nine + 7 * h); await wh.noticeWalletDue(ORG, nine + 8 * h);
    expect(await alerts()).toBe(1);
    expect(await rows()).toEqual(was);
    // recharged: no popup, no notice
    await wallet(keep);
    expect((await wh.walletHoldSummary(ORG))?.due ?? null).toBeNull();
    // a new spell begins at the debit that crossed zero; a part recharge does not start it again
    const t0 = Date.now();
    const E = (id: string, bal: number, min: number) => ({ id, walletId: "wal_b", kind: "adjustment_debit", amountPaise: 1, idempotencyKey: id, balanceAfterPaise: bal, reservedAfterPaise: 0, createdAt: new Date(t0 + min * 60_000) });
    await db.insert(schema.ledgerEntries).values([E("le_1", -5, 1), E("le_2", 10, 2), E("le_3", -90, 3), E("le_4", -40, 4)]);
    expect((await wh.walletDue(OTHER)).spell).toBe("le_3");
    await db.delete(schema.ledgerEntries).where(eq(schema.ledgerEntries.walletId, "wal_b"));
    for (const x of others) await db.update(schema.shipments).set({ status: x.status }).where(eq(schema.shipments.id, x.id));
  });
  it("a timeout keeps the hold and reconciles by order reference instead of re-booking", async () => {
    const quoteId = await newOrder("ord_2");
    script = (url, body) => (url.endsWith("/push-order") ? Promise.reject(new Error("socket hang up")) : shipmozoHappy(url, body));
    const r = await bookOrder({ orgId: ORG, orderId: "ord_2", quoteId, actorUserId: "usr_c" });
    expect(r).toMatchObject({ ok: false, code: "ambiguous" });
    const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, "ord_2"));
    expect(o.status).toBe("needs_reconcile");
    const [job] = await db.select().from(schema.jobs).where(like(schema.jobs.dedupeKey, `reconcile:ord_2:${quoteId}%`));
    expect(job.queue).toBe("booking.reconcile");
    expect(await debits("ord_2")).toBe(0);
  });
  it("asks before charging when the live rate changed since the quote expired", async () => {
    const quoteId = await newOrder("ord_3");
    await db.update(schema.quotes).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.quotes.id, quoteId));
    script = (url, body) => (url.endsWith("/rate-calculator") ? { result: "1", data: [{ ...RATE_ROW, before_tax_total_charges: 1100 }] } : shipmozoHappy(url, body));
    const r = await bookOrder({ orgId: ORG, orderId: "ord_3", quoteId, actorUserId: "usr_c" });
    expect(r).toMatchObject({ ok: false, code: "price_changed" });
    expect(calls.some((c) => c.url.endsWith("/push-order"))).toBe(false);
    if (r.ok || r.code !== "price_changed") return;
    expect(r.newTotal).toBeGreaterThan(r.oldTotal);
    const ok = await bookOrder({ orgId: ORG, orderId: "ord_3", quoteId: r.newQuoteId, actorUserId: "usr_c" });
    expect(ok).toMatchObject({ ok: true });
  });
  it("a paused account takes no new bookings", async () => {
    const quoteId = await newOrder("ord_4");
    await db.update(schema.providerAccounts).set({ status: "paused" }).where(eq(schema.providerAccounts.id, SM_B2C));
    expect(await bookOrder({ orgId: ORG, orderId: "ord_4", quoteId, actorUserId: "usr_c" })).toMatchObject({ ok: false, code: "unsupported" });
    await db.update(schema.providerAccounts).set({ status: "enabled" }).where(eq(schema.providerAccounts.id, SM_B2C));
  });
});

describe("verification states", () => {
  it("a health check alone is Connected; activation needs rates, booking, label and tracking", async () => {
    const id = "pa_v";
    await db.insert(schema.providerAccounts).values({ id, adapter: "shipmozo", category: "shipping", label: "V", mode: "live", status: "disabled", secretsEnc: encryptJson({ live: { publicKey: "a", privateKey: "b" } }), configPublic: { service: "B2C" } });
    const get = async () => (await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, id)))[0];
    expect(setupState(await get())).toBe("not_tested");
    await recordCapability(id, "authenticate", true);
    expect(setupState(await get())).toBe("connected");
    expect(missingRequired(await get())).toEqual(["quote", "book", "label", "track"]);
    for (const c of ["quote", "book", "label", "track"] as const) await recordCapability(id, c, true);
    expect(setupState(await get())).toBe("ready");
    await recordCapability(id, "track", false, { message: "timeout" }); // a later failure does not erase a verified pass
    expect(setupState(await get())).toBe("ready");
  });
  it("providers without an adapter stay in Documentation Required", async () => {
    await db.insert(schema.providerAccounts).values({ id: "pa_bd", adapter: "bluedart", category: "shipping", label: "Blue Dart", mode: "test", status: "disabled", configPublic: { service: "B2C" } });
    const [a] = await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, "pa_bd"));
    expect(setupState(a)).toBe("documentation_required");
  });
});

describe("automatic warehouse sync and pickup request", () => {
  it("next pickup slot: today before 2 pm IST, else tomorrow; Sunday moves to Monday", async () => {
    const { nextPickupDate } = await import("./automation");
    expect(nextPickupDate(new Date("2026-11-18T04:30:00Z"))).toBe("2026-11-18"); // 10:00 IST Wed
    expect(nextPickupDate(new Date("2026-11-18T09:30:00Z"))).toBe("2026-11-19"); // 15:00 IST Wed
    expect(nextPickupDate(new Date("2026-11-21T09:30:00Z"))).toBe("2026-11-23"); // 15:00 IST Sat → Mon
  });
  it("a new pickup address is registered with every courier the customer can book", async () => {
    const { syncWarehouseEverywhere } = await import("./automation");
    await db.insert(schema.warehouses).values({ id: "wh_new", orgId: ORG, label: "Second", contactName: "Ravi", mobile: "9876543210", line1: "Plot 2", pincode: "122002", city: "Gurgaon", state: "Haryana", code: "W1002" });
    const r = await syncWarehouseEverywhere("wh_new");
    expect(r.failed).toEqual([]);
    const rows = await db.select().from(schema.warehouseProviderSync).where(eq(schema.warehouseProviderSync.warehouseId, "wh_new"));
    expect(rows.map((x) => x.providerAccountId).sort()).toEqual([SM_B2B, SM_B2C].sort()); // active B2C + B2B pilot for this customer
    expect(rows.every((x) => x.status === "registered" && x.providerWarehouseRef === "9001")).toBe(true);
    expect(calls.filter((c) => c.url.endsWith("/create-warehouse")).length).toBe(2);
  });
  it("a booking whose courier needs a pickup request queues one automatically", async () => {
    const saved = (await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, SM_B2C)))[0];
    await db.update(schema.providerAccounts).set({ configPublic: { ...(saved.configPublic as object), skipManualPickup: true } }).where(eq(schema.providerAccounts.id, SM_B2C));
    script = (url, body) => (url.endsWith("/rate-calculator") ? { result: "1", data: [{ ...RATE_ROW, pickups_automatically_scheduled: "NO" }] } : shipmozoHappy(url, body));
    const quoteId = await newOrder("ord_5");
    const r = await bookOrder({ orgId: ORG, orderId: "ord_5", quoteId, actorUserId: "usr_c" });
    expect(r).toMatchObject({ ok: true });
    const [sh] = await db.select().from(schema.shipments).where(eq(schema.shipments.orderId, "ord_5"));
    const [job] = await db.select().from(schema.jobs).where(eq(schema.jobs.dedupeKey, `pickup.auto:${sh.id}`));
    expect(job?.queue).toBe("pickup.auto");
    await db.update(schema.providerAccounts).set({ configPublic: saved.configPublic }).where(eq(schema.providerAccounts.id, SM_B2C));
  });
});

describe("unverified surcharges and carrier debits", () => {
  it("a rate pending confirmation (e.g. ODA amount unknown) is never booked or charged", async () => {
    const quoteId = await newOrder("ord_pending");
    const [q] = await db.select().from(schema.quotes).where(eq(schema.quotes.id, quoteId));
    await db.update(schema.quotes).set({ priced: { ...(q.priced as object), pending: "ODA destination: charge not confirmed" } }).where(eq(schema.quotes.id, quoteId));
    const before = calls.length;
    const r = await bookOrder({ orgId: ORG, orderId: "ord_pending", quoteId, actorUserId: "usr_c" });
    expect(r).toMatchObject({ ok: false, code: "unsupported" });
    expect(calls.slice(before).some((c) => c.url.endsWith("/push-order"))).toBe(false);
    expect(await debits("ord_pending")).toBe(0);
    const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, "ord_pending"));
    expect(o.status).toBe("ready");
  });
  it("a higher carrier charge after booking is flagged for Admin; the customer charge stays as approved", async () => {
    const { recordCarrierCharge } = await import("@/server/booking/service");
    const [sh] = await db.select().from(schema.shipments).where(eq(schema.shipments.orderId, "ord_1"));
    await recordCarrierCharge(sh.id, sh.costPaise + 20_000, sh.costPaise);
    const [after] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, sh.id));
    expect(after).toMatchObject({ chargeCheck: "higher", carrierChargePaise: sh.costPaise + 20_000, sellPaise: sh.sellPaise });
    expect(await debits("ord_1")).toBe(1);
    await recordCarrierCharge(sh.id, sh.costPaise, sh.costPaise);
    expect((await db.select().from(schema.shipments).where(eq(schema.shipments.id, sh.id)))[0].chargeCheck).toBe("ok");
  });
});

describe("reconcile checks the right booking attempt (VSMWN3MT67 regression)", () => {
  it("a failed first attempt never releases the second, accepted booking's hold or fails the order", { timeout: 20_000 }, async () => {
    await import("@/server/jobs/handlers");
    const { runDueJobs } = await import("@/server/jobs/runner");
    const { reserve } = await import("@/server/ledger/wallet");
    const q1 = await newOrder("ord_rc");
    const q2 = (await getQuotes(req(), ORG)).offers.find((o) => o.providerAccountId === SM_B2C)!.quoteId;
    const base = { orgId: ORG, orderId: "ord_rc", providerAccountId: SM_B2C, provider: "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", status: "booked", sellPaise: 18_739, costPaise: 100_000, chargeableWeightGrams: 500 };
    await db.insert(schema.shipments).values([
      { ...base, id: "shp_rc_a", quoteId: q1, providerOrderRef: "61041APdeadjob", bookingStatus: "failed", status: "cancelled" },
      { ...base, id: "shp_rc_b", quoteId: q2, providerOrderRef: "61041APord_rc_b", bookingStatus: "pending", reservationId: "res_rc_b" },
    ]);
    await db.update(schema.orders).set({ status: "booked" }).where(eq(schema.orders.id, "ord_rc"));
    await withLedger((s) => reserve(s, { walletId: "wal_a", amount: 18_739, reservationId: "res_rc_b", idempotencyKey: "reserve:res_rc_b", refType: "order", refId: "ord_rc", memo: "Hold for ord_rc" }));
    script = (url, body) => {
      if (url.includes("/get-order-detail/61041APord_rc_b")) return { result: "1", data: { order_id: "61041APord_rc_b", awb_number: "LR777", courier: "Delhivery" } };
      if (url.includes("/get-order-detail/")) return new Response(JSON.stringify({ result: "0", message: "not found" }), { status: 404 });
      return shipmozoHappy(url, body);
    };
    await db.insert(schema.jobs).values({ id: "job_rc", queue: "booking.reconcile", payload: { orderId: "ord_rc", quoteId: q2, reservationId: "res_rc_b", shipmentId: "shp_rc_b" }, dedupeKey: "reconcile:ord_rc:test" });
    await runDueJobs(50);
    const rows = await db.select().from(schema.shipments).where(eq(schema.shipments.orderId, "ord_rc"));
    expect(rows.find((r) => r.id === "shp_rc_b")).toMatchObject({ bookingStatus: "confirmed", awb: "LR777" });
    expect(rows.find((r) => r.id === "shp_rc_a")).toMatchObject({ bookingStatus: "failed" });
    expect(calls.some((c) => c.url.includes("/get-order-detail/61041APdeadjob"))).toBe(false); // the old attempt is not even asked
    const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, "ord_rc"));
    expect(o.status).toBe("booked");
    expect(await debits("ord_rc")).toBe(1); // the approved sender charge was taken once, not released
  });
});

describe("the AWB comes at once (owner 2026-12-21: no waiting for the courier's number)", () => {
  /** The courier takes the booking, names itself, and gives the AWB only from the n-th look. */
  const lateAwb = (from: number, missing = false) => { let looks = 0; script = (url, body) => {
    if (!url.includes("/get-order-detail/")) return shipmozoHappy(url, body);
    const id = url.split("/").pop()!; looks++;
    if (looks < from) return { result: "1", data: missing && looks > 1 ? { order_id: id } : { order_id: id, courier: "Delhivery" } };
    return { result: "1", data: { order_id: id, awb_number: `LATE${id}`, courier: "Delhivery" } };
  }; };
  const shipOf = async (id: string) => (await db.select().from(schema.shipments).where(eq(schema.shipments.orderId, id)))[0];

  it("the booking itself waits a few seconds and answers with the AWB, charged once, pickup and alert once", async () => {
    const R = await import("@/server/booking/reconcile");
    R.AWB_WAIT.stepMs = 20;
    const quoteId = await newOrder("ord_late1");
    lateAwb(4);
    const r = await bookOrder({ orgId: ORG, orderId: "ord_late1", quoteId, actorUserId: "usr_c", awbWaitMs: 5_000 });
    expect(r).toMatchObject({ ok: true, state: "confirmed", awb: "LATE61041APordlate1" });
    expect(await shipOf("ord_late1")).toMatchObject({ bookingStatus: "confirmed", awb: "LATE61041APordlate1", lastSyncError: null });
    expect(await debits("ord_late1")).toBe(1);
    // the job that was queued at booking comes later: nothing happens twice, a cancelled shipment is not brought back
    const s = await shipOf("ord_late1");
    await db.update(schema.shipments).set({ bookingStatus: "cancelled", status: "cancelled" }).where(eq(schema.shipments.id, s.id));
    await db.update(schema.orders).set({ status: "cancelled" }).where(eq(schema.orders.id, "ord_late1"));
    expect(await R.reconcileBooking({ orderId: "ord_late1", quoteId, reservationId: s.reservationId, shipmentId: s.id }, 1)).toEqual({ done: true });
    expect((await db.select().from(schema.orders).where(eq(schema.orders.id, "ord_late1")))[0].status).toBe("cancelled");
    expect(await debits("ord_late1")).toBe(1);
    expect((await db.select().from(schema.inAppAlerts)).filter((a) => a.title.includes("LATE61041APordlate1"))).toHaveLength(1);
  });
  it("still no AWB: the hold stays, the next try is seconds away, and the open screen gets it as soon as it exists", async () => {
    const R = await import("@/server/booking/reconcile");
    const quoteId = await newOrder("ord_late2");
    lateAwb(1000);
    expect(await bookOrder({ orgId: ORG, orderId: "ord_late2", quoteId, actorUserId: "usr_c", awbWaitMs: 60 })).toMatchObject({ ok: true, state: "pending_async", awb: null });
    const s = await shipOf("ord_late2");
    const p = { orderId: "ord_late2", quoteId, reservationId: s.reservationId, shipmentId: s.id };
    expect(await R.reconcileBooking(p, 1)).toMatchObject({ retryInSec: 15 });
    expect(await R.reconcileBooking(p, 7)).toMatchObject({ retryInSec: 60 });
    expect(await R.reconcileBooking(p, 8)).toEqual({ done: true }); // from here the sweep asks every minute
    expect(await debits("ord_late2")).toBe(0);
    expect(await R.awbNow("ord_late2", OTHER)).toBeNull(); // another account's order
    lateAwb(1);
    // two askers at the same moment: one charge, one alert
    await Promise.all([R.awbNow("ord_late2", ORG), R.awbNow("ord_late2", ORG)]);
    expect(await R.awbNow("ord_late2", ORG)).toMatchObject({ awb: "LATE61041APordlate2", bookingStatus: "confirmed" });
    expect(await debits("ord_late2")).toBe(1);
    expect((await db.select().from(schema.inAppAlerts)).filter((a) => a.title.includes("LATE61041APordlate2"))).toHaveLength(1);
  });
  it("'no such booking' in the first two minutes never fails an accepted booking; later it releases the money", async () => {
    const R = await import("@/server/booking/reconcile");
    const quoteId = await newOrder("ord_late3");
    lateAwb(1000, true);
    expect(await bookOrder({ orgId: ORG, orderId: "ord_late3", quoteId, actorUserId: "usr_c", awbWaitMs: 60 })).toMatchObject({ ok: true, state: "pending_async" });
    const s = await shipOf("ord_late3");
    const p = { orderId: "ord_late3", quoteId, reservationId: s.reservationId, shipmentId: s.id };
    expect(s.bookingStatus).toBe("pending");
    await db.update(schema.shipments).set({ createdAt: new Date(Date.now() - 3 * 60_000) }).where(eq(schema.shipments.id, s.id));
    expect(await R.reconcileBooking(p, 2)).toEqual({ done: true });
    expect((await shipOf("ord_late3")).bookingStatus).toBe("failed");
    expect(await debits("ord_late3")).toBe(0);
    R.AWB_WAIT.stepMs = 1_500;
  });
});

describe("Shipmozo B2B: LTL cargo rates are added, the usual rates stay", () => {
  it("a one-box B2B quote asks MPS and B2B (LTL); both lists are offered; an LTL failure leaves the MPS rates", async () => {
    const types: string[] = [];
    const mps = [{ courier_id: 31, name: "Delhivery Heavy MPS", before_tax_total_charges: 600, gst: 108, total_charges: 708 }];
    const ltlRows = [
      { courier_id: 41, name: "TCI Express LTL B2B", before_tax_total_charges: 2800, gst: 504, total_charges: 3304 },
      { courier_id: 42, name: "GATI B2B LTL", before_tax_total_charges: 3000, gst: 540, total_charges: 3540 },
      { courier_id: 31, name: "Delhivery Heavy MPS", before_tax_total_charges: 600, gst: 108, total_charges: 708 },
    ];
    let ltlFails = false;
    script = (url, body) => {
      if (!url.endsWith("/rate-calculator")) return shipmozoHappy(url, body);
      const t = String((body as { type_of_package?: string }).type_of_package); types.push(t);
      if (t === "B2B") return ltlFails ? { result: "0", message: "Error", data: { error: "not available" } } : { result: "1", data: ltlRows };
      return { result: "1", data: mps };
    };
    const one = { ...req("B2B"), packages: [{ count: 1, lengthMm: 1000, breadthMm: 800, heightMm: 800, actualWeightGrams: 260_000 }] };
    const r = await getQuotes(one, ORG, { persist: false });
    expect(types.sort()).toEqual(expect.arrayContaining(["B2B", "MPS"]));
    const b2b = r.offers.filter((o) => o.providerAccountId === SM_B2B).map((o) => o.serviceName).sort();
    expect(b2b).toEqual(["Delhivery Heavy MPS", "GATI B2B LTL", "TCI Express LTL B2B"].sort());
    ltlFails = true;
    const r2 = await getQuotes(one, ORG, { persist: false });
    expect(r2.offers.filter((o) => o.providerAccountId === SM_B2B).map((o) => o.serviceName)).toEqual(["Delhivery Heavy MPS"]);
    // several boxes: no LTL (Shipmozo made a one-package LR for a 7-box push, 2026-11-22) until multi-carton booking is verified
    types.length = 0;
    const seven = { ...one, packages: [{ ...one.packages[0], count: 7, actualWeightGrams: 37_000 }] };
    const r3 = await getQuotes(seven, ORG, { persist: false });
    expect(types).not.toContain("B2B");
    expect(r3.offers.some((o) => o.providerAccountId === SM_B2B)).toBe(false);
    expect(r3.errors.join(" ")).not.toMatch(/no courier/i); // and no confusing notice
  });
  it("a several-box booking through Shipmozo is refused (LTL or not) until multi-carton booking is verified", async () => {
    const ctx = { accountId: "x", mode: "live" as const, config: { service: "B2B", baseUrl: { live: "https://shipping-api.com/app/api/v1" } }, secrets: { publicKey: "pk", privateKey: "sk" }, fetch: (await import("@/server/security/safe-fetch")).safeFetch };
    const base = {
      vishwashipOrderId: "ordltl7", pickup: { providerWarehouseRef: "9001" }, paymentType: "prepaid", codAmount: 0, declaredValue: 2_000_000, ewayBill: null,
      consignee: { name: "Raigarh Buyer", mobile: "9123456780", line1: "Market Road", pincode: "402301", city: "Raigarh", state: "Maharashtra" },
      products: [{ name: "Fittings", qty: 7, unitPrice: 285_714 }],
      packages: [{ count: 7, lengthMm: 300, breadthMm: 300, heightMm: 200, actualWeightGrams: 37_000 }],
    };
    for (const ref of ["shipmozo_api:41:auto:ltl", "shipmozo_api:31:auto"]) expect(await shipmozoAdapter.book(ctx as never, { ...base, quote: { providerQuoteRef: ref } } as never)).toMatchObject({ ok: false, error: { category: "unsupported" } });
  });
});
