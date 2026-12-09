import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Shypfy adapter with every HTTP call faked; the customer-rate section runs on real Postgres (PGlite + migrations).
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

let script: (url: string, init: RequestInit) => { status?: number; json: unknown } = () => ({ json: {} });
vi.mock("@/server/security/safe-fetch", () => ({
  safeFetch: async (url: string, init: RequestInit & { allowedHosts?: string[] }) => {
    const host = new URL(url).hostname;
    if (!init.allowedHosts?.includes(host)) throw new Error(`blocked host ${host}`);
    const r = script(url, init);
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  },
}));

const PINS: Record<string, { state: string; city: string; partial?: boolean }> = {
  "122001": { state: "Haryana", city: "Gurgaon" }, "411001": { state: "Maharashtra", city: "Pune" }, "400601": { state: "Maharashtra", city: "Thane" },
  "110001": { state: "Delhi", city: "Central Delhi" }, "400001": { state: "Maharashtra", city: "Mumbai" }, "744101": { state: "Andaman and Nicobar Islands", city: "South Andaman" },
  "781001": { state: "Assam", city: "Kamrup Metropolitan" }, "422001": { state: "Maharashtra", city: "", partial: true },
};
vi.mock("@/server/pincode", () => ({ lookupPincode: async (pin: string) => (PINS[pin] ? { status: "found", source: "india_post", ...PINS[pin] } : { status: "not_found" }) }));
const ODA: Record<string, boolean | null> = { "411001": false, "110001": false, "400601": false, "422001": true };
const DLV_SERVES: Record<string, boolean | null> = { "781001": false }; // Delhivery B2B says it does not deliver there (e.g. NSZ)
vi.mock("@/server/providers/oda-check", () => ({ odaStatus: async (pin: string) => (pin in ODA ? ODA[pin] : null), delhiveryB2bServes: async (pin: string) => DLV_SERVES[pin] ?? null }));

const S = await import("@/server/providers/shypfy");
const CARD = await import("@/server/providers/shypfy-b2b-card");
const { hideProviders } = await import("@/server/customer-safe");
const { CARRIER_SPECS, partnerCodeFor } = await import("@/server/carriers/specs");
const { paymentConfig, modeAllowed } = await import("@/server/payment-modes");
const { CARRIER_NATIVE } = await import("@/server/labels/formats");
const { getAdapter } = await import("@/server/providers/registry");
const { CLIENT_MARGIN_PROVIDERS } = await import("@/server/pricing/engine");
const { EXPECTED_SERVICES } = await import("@/server/quotes/public-rates");
const { PARTNERS: RISK_PARTNERS } = await import("@/server/risk/partner-history");
const { PARTNERS: SUPPORT_PARTNERS } = await import("@/lib/support-agent");
const { encryptJson } = await import("@/server/security/crypto");
const { getQuotes } = await import("@/server/quotes/service");
const sf = S.shypfyAdapter;

type Hit = { method: string; path: string; query: string; body: Record<string, unknown> | null; auth: string | null };
function fakeCtx(handler: (h: Hit) => { status?: number; json?: unknown; pdf?: string }, config: Record<string, unknown> = { service: "B2C" }, accountId = "pa_sf") {
  const hits: Hit[] = [];
  const ctx = {
    accountId, mode: "live", config, secrets: { clientId: "CL1", username: "api@x.test", password: "pw-test-1" },
    fetch: async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      expect(u.host).toBe("app.shypfy.com");
      const h: Hit = { method: init.method ?? "GET", path: u.pathname, query: u.search, body: init.body ? JSON.parse(String(init.body)) : null, auth: (init.headers as Record<string, string>)?.authorization ?? null };
      hits.push(h);
      if (h.path.startsWith("/integrations/v2/auth/token/")) return new Response(JSON.stringify({ access_token: "TOK", token_type: "Bearer", expires_in: 86400, scope: "core:all" }), { status: 200 });
      const r = handler(h);
      if (r.pdf) return new Response(r.pdf, { status: 200, headers: { "content-type": "application/pdf" } });
      return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
    },
  };
  return { ctx: ctx as never, hits };
}

const RATES = [
  { courierGroup: "Delhivery Surface", tat: { min: 3, max: 5 }, forwardDeliveredCharges: { forwardFreight: "100", forwardFuelSurcharge: "10", codCharges: "30", deliveredTotalTax: "25.2", totalForwardDeliveredEstimate: "165.2" }, rtoDeliveredCharges: { totalRTODeliveredEstimate: "200" } },
  { courierGroup: "Xpressbees Surface", tat: { min: 2, max: 4 }, forwardDeliveredCharges: { forwardFreight: "80", forwardFuelSurcharge: "0", codCharges: "30", deliveredTotalTax: "19.8", totalForwardDeliveredEstimate: "129.8" } },
  { courierGroup: "", forwardDeliveredCharges: { totalForwardDeliveredEstimate: "50" } },
];
const QREQ = { mode: "B2C" as const, direction: "forward" as const, originPincode: "400001", destinationPincode: "110001", paymentType: "cod" as const, codAmount: 250000, declaredValue: 250000,
  packages: [{ count: 1, lengthMm: 250, breadthMm: 200, heightMm: 150, actualWeightGrams: 750 }] };
const BREQ = {
  vishwashipOrderId: "ord_s1", orderNumber: "VS-1", invoiceNumber: "INV-9", quote: { carrierCode: "sf-auto", serviceName: "Courier chosen at booking", providerQuoteRef: "shypfy:auto" },
  mode: "B2C" as const, paymentType: "cod" as const, codAmount: 49900, declaredValue: 49900,
  pickup: { name: "Ravi", mobile: "9876543210", line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand", providerWarehouseRef: "VS-W1001" },
  consignee: { name: "Asha Rani", mobile: "+91 91234 56780", line1: "Flat 4", line2: "Sector 1", pincode: "411001", city: "Pune", state: "Maharashtra" },
  packages: [{ count: 1, lengthMm: 200, breadthMm: 150, heightMm: 100, actualWeightGrams: 500 }], products: [{ name: "Shoes", sku: "SH-1", qty: 1, unitPrice: 49900 }],
};
const B2B_BREQ = {
  ...BREQ, vishwashipOrderId: "ord_s2", mode: "B2B" as const, paymentType: "prepaid" as const, codAmount: 0, declaredValue: 3_000_000, quote: { carrierCode: "delhivery", serviceName: "Delhivery B2B Surface", providerQuoteRef: "shypfy_b2b:delhivery" },
  packages: [{ count: 3, lengthMm: 400, breadthMm: 300, heightMm: 300, actualWeightGrams: 8000 }], products: [{ name: "Cosmetics", qty: 30, unitPrice: 100_000 }],
};

beforeEach(() => S._resetShypfyAuth());

describe("Shypfy registration", () => {
  it("is a B2C + B2B aggregator on app.shypfy.com, secrets only from Admin, partner codes, hidden from customers", () => {
    expect(CARRIER_SPECS.shypfy).toMatchObject({ adapter: "shypfy", route: "aggregator", services: ["B2C", "B2B"], build: "implemented", sandbox: false, hosts: { live: ["app.shypfy.com"], test: ["app.shypfy.com"] } });
    expect(CARRIER_SPECS.shypfy.fields.map((f) => f.key)).toEqual(["clientId", "username", "password", "webhookToken"]);
    expect(CARRIER_SPECS.shypfy.fields.every((f) => f.secret)).toBe(true);
    expect(partnerCodeFor("shypfy", { service: "B2C" })).toBe("VISF001B2C");
    expect(partnerCodeFor("shypfy", { service: "B2B" })).toBe("VISF002B2B");
    expect(partnerCodeFor("shypfy", { service: "B2B", partnerCode: "MYCODE" })).toBe("MYCODE");
    expect(getAdapter("shypfy")).toBe(sf);
    const pay = paymentConfig({ configPublic: {} } as never, sf);
    expect(modeAllowed(pay, "cod").ok).toBe(true);
    expect(modeAllowed(pay, "fod").ok).toBe(false);
    expect(CARRIER_NATIVE.shypfy).toEqual(["thermal_4x6"]);
    expect(sf.implemented).toEqual(expect.arrayContaining(["authenticate", "quote", "book", "label", "track", "cancel", "ndr", "inbound_events", "warehouse_sync"]));
    expect(hideProviders("Shypfy: pincode not serviceable, see https://api.shypfy.com/track/500999A1")).not.toMatch(/shyp/i);
    expect(CLIENT_MARGIN_PROVIDERS.map((p) => p.key)).toEqual(expect.arrayContaining(["shypfy:B2C", "shypfy:B2B"]));
    expect(EXPECTED_SERVICES.map((s) => s.key)).toEqual(expect.arrayContaining(["shypfy_b2c", "shypfy_b2b"]));
    expect(RISK_PARTNERS).toHaveProperty("shypfy");
    expect(SUPPORT_PARTNERS.map((p) => p.key)).toContain("shypfy");
  });
});

describe("Shypfy login", () => {
  it("fetches a token with Client ID / username / password once, sends it as Bearer, and renews it after a 401", async () => {
    let first = true;
    const { ctx, hits } = fakeCtx((h) => {
      if (h.path === "/api/v2/addresses") { if (first) { first = false; return { status: 401, json: { message: "expired" } }; } return { json: [{ alias: "VS-W1" }] }; }
      return { json: {} };
    });
    const r = await sf.health(ctx);
    expect(r).toMatchObject({ ok: true, value: { message: expect.stringContaining("1 pickup address") } });
    const auths = hits.filter((h) => h.path.startsWith("/integrations"));
    expect(auths[0]).toMatchObject({ method: "POST", path: "/integrations/v2/auth/token/CL1", body: { username: "api@x.test", password: "pw-test-1" } });
    expect(auths.length).toBe(2); // health asks for a fresh one; the 401 fetches one more
    expect(hits.filter((h) => h.path === "/api/v2/addresses").every((h) => h.auth === "Bearer TOK")).toBe(true);
  });
  it("missing or refused credentials are an auth error, never a rate", async () => {
    const { ctx } = fakeCtx(() => ({ json: RATES }));
    (ctx as { secrets: Record<string, string> }).secrets = {};
    expect(await sf.quote(ctx, QREQ)).toMatchObject({ ok: false, error: { category: "auth" } });
    const bad = {
      accountId: "pa_bad", mode: "live", config: { service: "B2C" }, secrets: { clientId: "C", username: "u", password: "p" },
      fetch: async () => new Response(JSON.stringify({ statusCode: 401, message: "Invalid credentials" }), { status: 401 }),
    };
    expect(await sf.quote(bad as never, QREQ)).toMatchObject({ ok: false, error: { category: "auth", message: expect.stringContaining("Invalid credentials") } });
  });
});

describe("Shypfy B2C rates", () => {
  it("asks v3 serviceability in grams / cm / rupees; default = one rate at the dearest courier group (Shypfy picks the courier)", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: RATES }));
    const r = await sf.quote(ctx, QREQ);
    expect(hits.find((h) => h.path === "/data/v3/serviceability")?.body).toEqual({ pickupPincode: "400001", dropPincode: "110001", length: "25", width: "20", height: "15", weight: "750", paymentType: "COD", codAmount: "2500", invoiceAmount: "2500" });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toHaveLength(1);
    expect(r.value[0]).toMatchObject({ provider: "shypfy", carrierCode: "sf-auto", carrierName: "Best available courier", mode: "B2C", taxInclusive: false, etaDays: 5, providerQuoteRef: "shypfy:auto" });
    expect(r.value[0].components).toEqual([{ code: "freight", label: "Freight", amount: 10000 }, { code: "fuel", label: "Fuel surcharge", amount: 1000 }, { code: "cod_fee", label: "COD charge", amount: 3000 }]);
  });
  it("loss guard: in auto mode an allow-list cannot hide the dearest group", async () => {
    const { ctx } = fakeCtx(() => ({ json: RATES }), { service: "B2C", courierGroups: ["xpressbees surface"] });
    const r = await sf.quote(ctx, QREQ);
    expect(r.ok && r.value.map((q) => [q.providerQuoteRef, q.components.reduce((t, c) => t + c.amount, 0)])).toEqual([["shypfy:auto", 14000]]);
  });
  it("with courier selection on: every allowed group separately, booked by name; allow-list honoured", async () => {
    const { ctx } = fakeCtx(() => ({ json: RATES }), { service: "B2C", courierSelection: true, courierGroups: ["xpressbees surface"] });
    const r = await sf.quote(ctx, QREQ);
    expect(r.ok && r.value.map((q) => [q.carrierCode, q.carrierName, q.serviceName, q.providerQuoteRef, q.etaDays])).toEqual([["xpressbees", "Xpressbees", "Xpressbees Surface", "shypfy:Xpressbees Surface", 4]]);
    expect(r.ok && r.value[0].components).toEqual([{ code: "freight", label: "Freight", amount: 8000 }, { code: "cod_fee", label: "COD charge", amount: 3000 }]);
  });
  it("charges the total less tax when the parts do not add up — never less than Shypfy bills", () => {
    const p = S.parseShypfyRate({ courierGroup: "Blue Dart", forwardDeliveredCharges: { forwardFreight: "50", deliveredTotalTax: "18", totalForwardDeliveredEstimate: "118" } }, { cod: false, gstTreatment: "exclusive" });
    expect(p).toMatchObject({ group: "Blue Dart", components: [{ code: "freight", amount: 10000 }], taxInclusive: false });
    const noTax = S.parseShypfyRate({ courierGroup: "DTDC", forwardDeliveredCharges: { forwardFreight: "100" } }, { cod: false, gstTreatment: "exclusive" });
    expect(noTax).toMatchObject({ components: [{ amount: 10000 }], taxInclusive: false });
    expect(S.parseShypfyRate({ courierGroup: "X", forwardDeliveredCharges: {} }, { cod: false, gstTreatment: "exclusive" })).toHaveProperty("error");
  });
  it("stays out of FOD, reverse, multi-box, COD above ₹49,999 and the other service; no courier = not serviceable", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: [] }));
    for (const q of [{ ...QREQ, paymentType: "fod" as const }, { ...QREQ, direction: "reverse" as const }, { ...QREQ, packages: [{ ...QREQ.packages[0], count: 2 }] }, { ...QREQ, codAmount: 50_000_00 }, { ...QREQ, mode: "B2B" as const }]) {
      expect(await sf.quote(ctx, q)).toEqual({ ok: true, value: [] });
    }
    expect(hits.filter((h) => h.path === "/data/v3/serviceability")).toHaveLength(0);
    expect(await sf.quote(ctx, QREQ)).toMatchObject({ ok: false, error: { category: "not_serviceable" } });
  });
});

describe("Shypfy B2B rates (courier-wise contract card)", () => {
  const B2B_Q = { ...QREQ, originPincode: "122001", destinationPincode: "411001", mode: "B2B" as const, paymentType: "prepaid" as const, codAmount: 0, declaredValue: 3_000_000,
    packages: [{ count: 3, lengthMm: 400, breadthMm: 300, heightMm: 300, actualWeightGrams: 8000 }] };
  const total = (q: { components: Array<{ amount: number }> }) => q.components.reduce((t, c) => t + c.amount, 0);
  it("zones from India Post state + district; edge districts and unknown districts give both zones; islands none", () => {
    expect(CARD.zoneCandidates("Haryana", "Gurgaon")).toEqual(["N1"]);
    expect(CARD.zoneCandidates("Uttar Pradesh", "Gautam Buddha Nagar")).toEqual(["N1"]);
    expect(CARD.zoneCandidates("Uttar Pradesh", "Lucknow")).toEqual(["N2"]);
    expect(CARD.zoneCandidates("Maharashtra", "Thane")).toEqual(["W1", "W2"]);
    expect(CARD.zoneCandidates("Maharashtra", "")).toEqual(["W1", "W2"]);
    expect(CARD.zoneCandidates("Karnataka", "Bengaluru Urban")).toEqual(["S1"]);
    expect(CARD.zoneCandidates("Jammu and Kashmir", "Anantnag")).toEqual(["NE2"]);
    expect(CARD.zoneCandidates("Assam", "Kamrup Metropolitan")).toEqual(["NE1"]);
    expect(CARD.zoneCandidates("Andaman and Nicobar Islands", "South Andaman")).toEqual([]);
  });
  it("the card's figures: spot checks against the sheet", () => {
    expect(CARD.ratePerKg("delhivery", "N1", "W1")).toBe(11.6);
    expect(CARD.ratePerKg("xpressbees", "NE2", "N4")).toBe(30.46);
    expect(CARD.ratePerKg("movin", "N1", "S3")).toBe(21.29); // Movin's sheet lists zones in another order
    expect(CARD.ratePerKg("movin", "C1", "N1")).toBe(9.22);
  });
  it("Gurgaon → Pune, 3 × 8 kg, ₹30,000: each courier's charges exactly as the card says", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: {} }), { service: "B2B", courierSelection: true });
    const r = await sf.quote(ctx, B2B_Q);
    expect(hits).toHaveLength(0); // no Shypfy call for B2B rates
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const by = Object.fromEntries(r.value.map((q) => [q.providerQuoteRef, q]));
    // Delhivery: 24 kg × ₹11.6 = 278.40, FSC 15% 41.76, docket 65, FOV 0.3% = 90, green tax 75
    expect(by["shypfy_b2b:delhivery"].components.map((c: { code: string; amount: number }) => [c.code, c.amount])).toEqual([["freight", 27840], ["fuel", 4176], ["docket", 6500], ["fov", 9000], ["other", 7500]]);
    // Xpressbees: 24 kg × ₹7.89 = 189.36 → minimum ₹300, FSC 45, docket 75, FOV min 150
    expect(total(by["shypfy_b2b:xpressbees"])).toBe(30000 + 4500 + 7500 + 15000);
    // Movin: 24 kg × ₹9.79 = 234.96 → minimum ₹250, FSC 37.50, docket 75, FOV min 150, ₹50 × 3 boxes
    expect(total(by["shypfy_b2b:movin"])).toBe(25000 + 3750 + 7500 + 15000 + 15000);
    expect(by["shypfy_b2b:delhivery"]).toMatchObject({ carrierCode: "delhivery", carrierName: "Delhivery", mode: "B2B", taxInclusive: false, chargeableWeightGrams: 24000 });
  });
  it("default (Shypfy allocates): one rate at the dearest courier", async () => {
    const { ctx } = fakeCtx(() => ({ json: {} }), { service: "B2B" });
    const r = await sf.quote(ctx, B2B_Q);
    expect(r.ok && r.value.map((q) => [q.carrierCode, q.providerQuoteRef, total(q)])).toEqual([["sf-b2b", "shypfy_b2b:auto", 66250]]);
  });
  it("loss guard: in auto mode an allow-list cannot hide the dearest courier (Shypfy may still allot it)", async () => {
    const { ctx } = fakeCtx(() => ({ json: {} }), { service: "B2B", courierGroups: ["delhivery"] });
    const r = await sf.quote(ctx, B2B_Q);
    expect(r.ok && r.value.map((q) => [q.carrierCode, q.providerQuoteRef, total(q)])).toEqual([["sf-b2b", "shypfy_b2b:auto", 66250]]);
  });
  it("an edge district is priced at the dearer zone; ODA added when remote or unknown; Delhi green tax for Xpressbees", async () => {
    const { ctx } = fakeCtx(() => ({ json: {} }), { service: "B2B", courierSelection: true, courierGroups: ["xpressbees"] });
    const thane = await sf.quote(ctx, { ...B2B_Q, destinationPincode: "400601" });
    expect(thane.ok && thane.value[0].components[0].label).toContain("₹8.46"); // W2 (8.46) over W1 (7.89)
    const nashik = await sf.quote(ctx, { ...B2B_Q, destinationPincode: "422001" }); // ODA PIN
    expect(nashik.ok && nashik.value[0].components.find((c) => c.code === "oda")?.amount).toBe(75000);
    const guwahati = await sf.quote(ctx, { ...B2B_Q, destinationPincode: "781001" }); // ODA unknown → charged
    expect(guwahati.ok && guwahati.value[0].components.find((c) => c.code === "oda")?.label).toMatch(/unavailable/);
    const delhi = await sf.quote(ctx, { ...B2B_Q, destinationPincode: "110001" });
    expect(delhi.ok && delhi.value[0].components.find((c) => c.label === "Green tax")?.amount).toBe(7500);
  });
  it("Delhivery stays, with a warning, where its own pincode check says it does not deliver (owner 2026-12-08)", async () => {
    const { ctx } = fakeCtx(() => ({ json: {} }), { service: "B2B", courierSelection: true });
    const r = await sf.quote(ctx, { ...B2B_Q, destinationPincode: "781001" });
    expect(r.ok && r.value.map((q) => [q.carrierCode, !!q.warning])).toEqual([["delhivery", true], ["xpressbees", false], ["movin", false]]);
    expect(r.ok && r.value[0].warning).toMatch(/does not deliver to 781001/);
    const pune = await sf.quote(ctx, B2B_Q); // unknown or serviceable: no warning
    expect(pune.ok && pune.value.every((q) => !q.warning)).toBe(true);
  });
  it("no rate for islands, unknown PINs, non-prepaid, Xpressbees boxes over 100 kg", async () => {
    const { ctx } = fakeCtx(() => ({ json: {} }), { service: "B2B", courierSelection: true });
    expect(await sf.quote(ctx, { ...B2B_Q, destinationPincode: "744101" })).toMatchObject({ ok: false, error: { category: "not_serviceable" } });
    expect(await sf.quote(ctx, { ...B2B_Q, destinationPincode: "999999" })).toMatchObject({ ok: false });
    expect(await sf.quote(ctx, { ...B2B_Q, paymentType: "cod", codAmount: 1000 })).toEqual({ ok: true, value: [] });
    const heavy = await sf.quote(ctx, { ...B2B_Q, packages: [{ count: 1, lengthMm: 800, breadthMm: 600, heightMm: 600, actualWeightGrams: 120_000 }] });
    expect(heavy.ok && heavy.value.map((q) => q.carrierCode)).toEqual(["delhivery", "movin"]);
  });
});

describe("Shypfy booking", () => {
  it("B2C: PUT package/create in grams / cm, pickup by alias, COD; AWB = Shypfy tracking id, courier waybill kept as LR", async () => {
    const { ctx, hits } = fakeCtx((h) => h.path === "/api/v1/package/create" ? { json: { status: true, remark: "Successfully created shipment", tracking_id: "500999A3408005", vendor: "DELHIVERY", barcodes: { wbn: "DL123", order: "ord_s1" } } } : { json: {} });
    const r = await sf.book(ctx, BREQ);
    const c = hits.find((h) => h.path === "/api/v1/package/create")!;
    expect(c.method).toBe("PUT");
    expect(c.body).toMatchObject({ order_number: "ord_s1", invoice_number: "INV-9", payment_mode: "COD", cod_amount: 499, total_amount: 499, weight: 500, length: 20, width: 15, height: 10, quantity: 1,
      pickup_location: { name: "VS-W1001" }, return_location: { name: "VS-W1001" }, drop_location: { name: "Asha Rani", phone: 9123456780, pin: 411001, address: "Flat 4, Sector 1", city: "Pune", country: "India" } });
    expect(c.body).not.toHaveProperty("courier_group");
    expect(r).toEqual({ ok: true, value: { providerOrderRef: "B2C:500999A3408005", awb: "500999A3408005", lrNumber: "DL123", state: "confirmed", labelAvailable: true, pickupScheduled: true } });
  });
  it("B2C with courier selection: the chosen group goes as courier_group", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: { status: true, tracking_id: "T1", barcodes: { wbn: "W1" } } }), { service: "B2C", courierSelection: true });
    await sf.book(ctx, { ...BREQ, quote: { ...BREQ.quote, providerQuoteRef: "shypfy:Xpressbees Surface" } });
    expect(hits.find((h) => h.path === "/api/v1/package/create")?.body).toMatchObject({ courier_group: "Xpressbees Surface" });
  });
  it("B2C: a timeout is ambiguous (check the panel before booking again); a refusal is a clear error", async () => {
    const t = { accountId: "pa_t", mode: "live", config: { service: "B2C" }, secrets: { clientId: "C", username: "u", password: "p" },
      fetch: async (url: string) => { if (url.includes("/auth/token/")) return new Response(JSON.stringify({ access_token: "A", expires_in: 100 })); throw new Error("socket hang up"); } };
    expect(await sf.book(t as never, BREQ)).toMatchObject({ ok: false, error: { category: "ambiguous", message: expect.stringContaining("ord_s1") } });
    const { ctx } = fakeCtx(() => ({ json: { status: false, remark: "Pincode not serviceable", tracking_id: "" } }));
    expect(await sf.book(ctx, BREQ)).toMatchObject({ ok: false, error: { category: "validation", message: "Pincode not serviceable" } });
  });
  it("refuses an unregistered pickup, FOD, multi-box B2C, a foreign quote and a bad mobile", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: {} }));
    expect(await sf.book(ctx, { ...BREQ, pickup: { ...BREQ.pickup, providerWarehouseRef: undefined } })).toMatchObject({ ok: false, error: { category: "validation" } });
    expect(await sf.book(ctx, { ...BREQ, paymentType: "fod" })).toMatchObject({ ok: false, error: { category: "validation" } });
    expect(await sf.book(ctx, { ...BREQ, packages: [{ ...BREQ.packages[0], count: 2 }] })).toMatchObject({ ok: false, error: { category: "validation" } });
    expect(await sf.book(ctx, { ...BREQ, quote: { ...BREQ.quote, providerQuoteRef: "velocity:X" } })).toMatchObject({ ok: false, error: { category: "validation" } });
    expect(await sf.book(ctx, { ...BREQ, consignee: { ...BREQ.consignee, mobile: "123" } })).toMatchObject({ ok: false, error: { category: "validation" } });
    expect(hits).toHaveLength(0);
  });
  it("B2B: POST b2b/shipment (CUSTOM consignee, boxes = orders, invoice = order value, grams) → tracking id, LR and box waybills", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: { status: true, tracking_id: "500999B3408005", wbn: "4400123456", wbns: ["4400123456", "4400123457", "4400123458"], vendor: "Delhivery B2B" } }), { service: "B2B", courierSelection: true });
    const r = await sf.book(ctx, { ...B2B_BREQ, ewayBill: "123456789012" });
    const c = hits.find((h) => h.path === "/data/v2/b2b/shipment")!;
    expect(c.body).toMatchObject({ payment_type: "Prepaid", service_type: "SURFACE", courier_group: "Delhivery B2B", total_price: 30000, total_tax: 0, pickup_location: { name: "VS-W1001" },
      drop_location: { name: "Asha Rani", phone: 9123456780, pincode: 411001, address_line1: "Flat 4" }, consignee_details: { name: "Asha Rani" },
      packages: [{ length: 40, width: 30, height: 30, b2b_details: { count: 3 } }],
      b2b: { customerId: "CUSTOM", input_weight: 24000, orders: [{ order_number: "ord_s2", count: 3, order_value: 30000 }], invoices: [{ inv_number: "INV-9", inv_amount: 30000, ewbn: "123456789012" }] } });
    expect(r).toEqual({ ok: true, value: { providerOrderRef: "B2B:500999B3408005", awb: "500999B3408005", lrNumber: "4400123456", pieceIds: ["4400123456", "4400123457", "4400123458"], state: "confirmed", labelAvailable: true, pickupScheduled: true } });
  });
  it("B2B: Prepaid only, and ₹50,000+ needs a 12-digit E-Way Bill before anything is sent", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: {} }), { service: "B2B" });
    expect(await sf.book(ctx, { ...B2B_BREQ, paymentType: "cod", codAmount: 100 })).toMatchObject({ ok: false, error: { category: "validation" } });
    expect(await sf.book(ctx, { ...B2B_BREQ, declaredValue: 50_000_00 })).toMatchObject({ ok: false, error: { message: expect.stringContaining("E-Way Bill") } });
    expect(hits).toHaveLength(0);
  });
  it("registers a pickup address by alias (an existing alias is fine)", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: { status: true, alias: "VS-W1001", remark: "ok" } }));
    const w = { code: "W1001", label: "Main", contactName: "Ravi", mobile: "+91 98765 43210", line1: "Plot 1", line2: null, pincode: "249402", city: "Haridwar", state: "Uttarakhand" };
    expect(await sf.registerWarehouse!(ctx, w)).toEqual({ ok: true, value: { ref: "VS-W1001" } });
    expect(hits.find((h) => h.path === "/api/v2/address")?.body).toEqual({ alias: "VS-W1001", phone: 9876543210, address_line1: "Plot 1", pincode: 249402, city: "Haridwar", state: "Uttarakhand", country: "India" });
    const dup = fakeCtx(() => ({ status: 400, json: { message: "Address alias already exists" } }));
    expect(await sf.registerWarehouse!(dup.ctx, w)).toEqual({ ok: true, value: { ref: "VS-W1001" } });
  });
});

describe("Shypfy loss guard: the allotted courier must be one we priced", () => {
  const cancelHits = (hits: Array<{ method: string; path: string }>) => hits.filter((h) => h.method === "DELETE" && h.path.startsWith("/api/v1/package/cancel"));
  it("B2B auto quote: any card courier is fine (priced at the dearest); a courier not on the card is cancelled at once", async () => {
    const auto = { ...B2B_BREQ, quote: { ...B2B_BREQ.quote, providerQuoteRef: "shypfy_b2b:auto" } };
    const ok = fakeCtx(() => ({ json: { status: true, tracking_id: "B1", wbn: "W1", vendor: "Movin" } }), { service: "B2B" });
    expect((await sf.book(ok.ctx, auto)).ok).toBe(true);
    expect(cancelHits(ok.hits)).toHaveLength(0);
    const bad = fakeCtx((h) => h.method === "DELETE" ? { json: { status: true } } : { json: { status: true, tracking_id: "B2", wbn: "W2", vendor: "Safexpress" } }, { service: "B2B" });
    const r = await sf.book(bad.ctx, auto);
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error.category).toBe("validation"); // funds released, nothing charged
    expect(!r.ok && r.error.message).toMatch(/cancelled at once/);
    expect(cancelHits(bad.hits)).toHaveLength(1);
  });
  it("B2B chosen courier: a different courier is cancelled; if the cancel fails the funds stay on hold", async () => {
    const other = fakeCtx((h) => h.method === "DELETE" ? { status: 500, json: { message: "down" } } : { json: { status: true, tracking_id: "B3", wbn: "W3", vendor: "XPRESSBEES" } }, { service: "B2B", courierSelection: true });
    const r = await sf.book(other.ctx, B2B_BREQ);
    expect(!r.ok && r.error.category).toBe("ambiguous");
    expect(!r.ok && r.error.message).toMatch(/B3/);
    const same = fakeCtx(() => ({ json: { status: true, tracking_id: "B4", wbn: "W4", vendor: "DELHIVERY" } }), { service: "B2B", courierSelection: true });
    expect((await sf.book(same.ctx, B2B_BREQ)).ok).toBe(true);
  });
  it("B2C chosen group: another courier is cancelled; the same courier or no vendor is fine", async () => {
    const xb = { ...BREQ, quote: { ...BREQ.quote, providerQuoteRef: "shypfy:Xpressbees Surface" } };
    const bad = fakeCtx((h) => h.method === "DELETE" ? { json: { status: true } } : { json: { status: true, tracking_id: "C1", vendor: "DELHIVERY", barcodes: { wbn: "W" } } }, { service: "B2C", courierSelection: true });
    expect((await sf.book(bad.ctx, xb)).ok).toBe(false);
    expect(cancelHits(bad.hits)).toHaveLength(1);
    const good = fakeCtx(() => ({ json: { status: true, tracking_id: "C2", vendor: "XpressBees", barcodes: { wbn: "W" } } }), { service: "B2C", courierSelection: true });
    expect((await sf.book(good.ctx, xb)).ok).toBe(true);
    expect(S.b2cVendorOk("Xpressbees Surface", null)).toBe(true);
    expect(S.b2cVendorOk("auto", "BLUEDART")).toBe(true); // auto quotes are priced at the dearest group
  });
  it("the 10% safety buffer sits on Shypfy B2B only, under any margin (a 0% client still never costs us)", async () => {
    const E = await import("@/server/pricing/engine");
    expect(E.baseUpliftFor("shypfy", "B2B")).toBe(1000);
    expect(E.baseUpliftFor("shypfy", "B2C")).toBe(0);
    expect(E.withBaseUplift("shypfy", { bps: 0, source: "customer_override", ruleId: "x", ruleVersion: 1 }, "B2B").bps).toBe(1000);
    expect(E.withBaseUplift("shypfy", { bps: 1000, source: "global", ruleId: "x", ruleVersion: 0 }, "B2B").bps).toBe(2100);
    expect(E.withBaseUplift("velocity", { bps: 1000, source: "global", ruleId: "x", ruleVersion: 0 }, "B2C").bps).toBe(2100);
  });
});

describe("Shypfy label, cancel, NDR", () => {
  it("label PDF from the B2C or B2B label API by tracking id", async () => {
    const { ctx, hits } = fakeCtx(() => ({ pdf: "%PDF-1.4 label" }));
    const a = await sf.label(ctx, { providerOrderRef: "B2C:T1", awb: "T1" }, "thermal_4x6");
    expect(a.ok && Buffer.from(a.value.pdf!).toString()).toBe("%PDF-1.4 label");
    await sf.label(ctx, { providerOrderRef: "B2B:T2", awb: "T2" }, "thermal_4x6");
    expect(hits.map((h) => [h.path, h.body])).toEqual(expect.arrayContaining([["/api/v1/package/label", { ids: ["T1"] }], ["/data/v2/b2b/shipment/label", { ids: ["T2"] }]]));
    expect(await sf.label(ctx, { providerOrderRef: "B2C:T1", awb: "T1" }, "a4")).toEqual({ ok: true, value: { formatsAvailable: ["thermal_4x6"] } });
  });
  it("cancels with DELETE ?tracking_id=; a refusal is reported", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: { status: true, tracking_id: "T1", remark: "cancelled" } }));
    expect(await sf.cancel(ctx, { providerOrderRef: "B2C:T1", awb: "T1" })).toEqual({ ok: true, value: { acknowledged: true } });
    expect(hits.at(-1)).toMatchObject({ method: "DELETE", path: "/api/v1/package/cancel", query: "?tracking_id=T1" });
    const no = fakeCtx(() => ({ json: { status: false, tracking_id: "T1", remark: "Already picked up" } }));
    expect(await sf.cancel(no.ctx, { providerOrderRef: "B2C:T1", awb: "T1" })).toMatchObject({ ok: false, error: { message: "Already picked up" } });
  });
  it("re-attempt (date tomorrow by default, new phone / address) and RTO go to NDR v2", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: { status: true, tracking_id: "T1", remark: "ok" } }));
    expect(await sf.ndrAction(ctx, { awb: "T1" }, { kind: "reattempt", payload: { phone: "+91 99999 88888", address: "House 5", landmark: "Near temple" } })).toEqual({ ok: true, value: { acknowledged: true } });
    const re = hits.at(-1)!.body!;
    expect(re).toMatchObject({ action: "Re-Attempt", wbn: "T1", phone: "9999988888", address: "House 5, Near temple" });
    const days = (Number(re.date) - Date.now()) / 86_400_000;
    expect(days).toBeGreaterThan(0);
    expect(days).toBeLessThan(2);
    await sf.ndrAction(ctx, { awb: "T1" }, { kind: "rto" });
    expect(hits.at(-1)).toMatchObject({ path: "/api/v2/package/ndr", body: { action: "RTO", wbn: "T1" } });
  });
});

describe("Shypfy tracking + webhook", () => {
  const TRACK = { _id: "T1", order_number: "ord_s1", edd: 1767225600000, track: { status: "Out for Delivery", ctime: 1765000000000, desc: "Out for delivery", location: "Pune",
    details: [{ status: "Order Placed", ctime: 1764700000000, desc: "Manifested" }, { status: "Picked Up", ctime: 1764800000000, desc: "Picked", location: "Haridwar" }, { status: "In Transit", ctime: 1764900000000, desc: "Bagged", location: "Delhi Hub" }] } };
  it("open track API (no token) → status, events and EDD", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: TRACK }));
    const r = await sf.track(ctx, "T1");
    expect(hits).toEqual([expect.objectContaining({ method: "GET", path: "/api/v1/track/T1", auth: null })]);
    expect(r.ok && r.value).toMatchObject({ awb: "T1", status: "out_for_delivery", etaDate: new Date(1767225600000).toISOString() });
    expect(r.ok && r.value.events.map((e) => e.status)).toEqual(["booked", "picked_up", "in_transit", "out_for_delivery"]);
  });
  it("every documented status maps; unknown text never moves a shipment forward; a cancelled pickup is not a cancelled shipment", () => {
    const m = S.mapShypfyStatus;
    expect([m("Delivered"), m("Undelivered"), m("RTO Requested"), m("Seller RTO Requested"), m("RTO In Transit"), m("RTO Out for Delivery"), m("RTO Delivered"), m("Lost"), m("Seller Cancelled"), m("Pickup Scheduled"), m("Not Picked"), m("Out for Pickup")])
      .toEqual(["delivered", "ndr", "rto_initiated", "rto_initiated", "rto_in_transit", "rto_in_transit", "rto_delivered", "lost", "cancelled", "pickup_pending", "pickup_pending", "pickup_pending"]);
    expect(m("Pickup Cancelled")).toBe("pickup_pending");
    expect(m("Shipment Delayed")).toBe("in_transit");
    expect(m("Something new")).toBe("booked");
  });
  it("track_updated webhook → update by tracking id; shipment_created is acknowledged and ignored; junk is refused", () => {
    expect(S.parseShypfyWebhook({ ctime: 1657523187604, status: "Delivered", location: "", desc: "Delivered Successfully", attempts: "0", wbn: "318019134877", id: "501346BN6838925", orderNumber: "41839", edd: 1657523187609 }))
      .toEqual({ ok: true, value: [{ awb: "501346BN6838925", events: [{ status: "delivered", rawStatus: "Delivered", occurredAt: new Date(1657523187604).toISOString(), remark: "Delivered Successfully" }], etaDate: new Date(1657523187609).toISOString() }] });
    expect(S.parseShypfyWebhook({ id: "509271DS0153341", wbn: "3496549343", vendor: "BLUEDART", orderNumber: "RAZNE009", channelId: "66111e" })).toEqual({ ok: true, value: [] });
    expect(S.parseShypfyWebhook({ hello: 1 }).ok).toBe(false);
  });
});

describe("Shypfy rates reach customers with the margin and partner code (PGlite)", () => {
  const ORG = "org_sf";
  beforeAll(async () => {
    await migrate(db, { migrationsFolder: "./migrations" });
    await db.insert(schema.orgs).values({ id: ORG, name: "A", businessName: "A Traders", kycStatus: "approved", profileCompletedAt: new Date() });
    const verified = Object.fromEntries(["authenticate", "quote", "book", "label", "track"].map((c) => [c, { state: "live_verified" }]));
    await db.insert(schema.providerAccounts).values([
      { id: "pa_sf_b2c", adapter: "shypfy", category: "shipping", label: "Shypfy B2C", mode: "live", status: "enabled", capabilities: verified,
        secretsEnc: encryptJson({ live: { clientId: "CL1", username: "api@x.test", password: "pw-test-1" } }), configPublic: { service: "B2C", payments: { prepaid: true, cod: true } } },
      { id: "pa_sf_b2b", adapter: "shypfy", category: "shipping", label: "Shypfy B2B", mode: "live", status: "enabled", capabilities: verified,
        secretsEnc: encryptJson({ live: { clientId: "CL1", username: "api@x.test", password: "pw-test-1" } }), configPublic: { service: "B2B", payments: { prepaid: true, cod: false } } },
    ]);
    script = (url) => {
      if (url.includes("/auth/token/")) return { json: { access_token: "TOK", token_type: "Bearer", expires_in: 86400 } };
      if (url.endsWith("/data/v3/serviceability")) return { json: [{ courierGroup: "Xpressbees Surface", tat: { min: 2, max: 4 }, forwardDeliveredCharges: { forwardFreight: "80", forwardFuelSurcharge: "0", codCharges: "0", deliveredTotalTax: "14.4", totalForwardDeliveredEstimate: "94.4" } }] };
      return { json: {} };
    };
  });
  it("B2C: Shypfy cost + 10% default margin, GST once; shown by courier and partner code VISF001B2C, never the Shypfy name", async () => {
    const r = await getQuotes({ ...QREQ, paymentType: "prepaid", codAmount: 0 }, ORG, { persist: false });
    const o = r.offers.filter((x) => x.provider === "shypfy");
    expect(o).toHaveLength(1);
    expect(o[0]).toMatchObject({ carrierName: "Xpressbees", partnerCode: "VISF001B2C", mode: "B2C" });
    expect(o[0].sellingSubtotal).toBe(8800); // ₹80 freight × 1.10
    expect(o[0].total).toBe(10384); // + 18% GST
    expect(`${o[0].carrierName} ${o[0].serviceName} ${o[0].partnerCode}`).not.toMatch(/shyp/i);
  });
  it("B2B: courier-wise card rate (dearest courier) + margin, partner code VISF002B2B", async () => {
    const r = await getQuotes({ ...QREQ, mode: "B2B", paymentType: "prepaid", codAmount: 0, packages: [{ count: 2, lengthMm: 300, breadthMm: 300, heightMm: 300, actualWeightGrams: 5000 }] }, ORG, { persist: false });
    const o = r.offers.filter((x) => x.provider === "shypfy");
    expect(o).toHaveLength(1);
    // Mumbai → Delhi, 2 × 5 kg: Xpressbees is dearest (₹300 min freight + FSC 45 + docket 75 + FOV 150 + Delhi green tax 75 = ₹645)
    expect(o[0]).toMatchObject({ partnerCode: "VISF002B2B", mode: "B2B", carrierCode: "sf-b2b", chargeableWeightGrams: 20000 });
    expect(o[0].sellingSubtotal).toBe(78045); // ₹645 × 1.10 safety buffer × 1.10 margin
  });
  it("switched off (or no keys) = no Shypfy rates", async () => {
    await db.update(schema.providerAccounts).set({ status: "disabled" }).where(eq(schema.providerAccounts.id, "pa_sf_b2c"));
    const r = await getQuotes({ ...QREQ, paymentType: "prepaid", codAmount: 0 }, ORG, { persist: false });
    expect(r.offers.filter((x) => x.provider === "shypfy")).toHaveLength(0);
  });
});
