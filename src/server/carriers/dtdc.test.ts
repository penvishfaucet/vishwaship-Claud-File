import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, vi } from "vitest";

// DTDC Direct adapter (API guide of customer.dtdc.in) with every HTTP call faked.
const DIST: Record<string, [string, string]> = { "249402": ["Haridwar", "Uttarakhand"], "249407": ["Haridwar", "Uttarakhand"], "249201": ["Dehradun", "Uttarakhand"], "247667": ["Haridwar", "Uttarakhand"] };
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => { throw new Error("no db in this test"); }, schema: {} }));
vi.mock("@/server/pincode", () => ({ lookupPincode: async (p: string) => (DIST[p] ? { status: "found", city: DIST[p][0], state: DIST[p][1], source: "india_post" } : { status: "not_found" }) }));
vi.mock("@/server/providers/oda-check", () => ({ odaStatus: async () => null, delhiveryB2bServes: async () => null }));

const D = await import("@/server/providers/dtdc");
const C = await import("@/server/providers/dtdc-card");
const { CARRIER_SPECS, partnerCodeFor } = await import("@/server/carriers/specs");
const { getAdapter } = await import("@/server/providers/registry");
const { CARRIER_NATIVE } = await import("@/server/labels/formats");
const { CLIENT_MARGIN_PROVIDERS, pickMarkup, priceQuote, DEFAULT_COMPONENT_RULES } = await import("@/server/pricing/engine");
const { EXPECTED_SERVICES, serviceKey, sourceName } = await import("@/server/quotes/public-rates");
const dt = D.dtdcAdapter;

type Hit = { method: string; path: string; query: URLSearchParams; body: Record<string, unknown> | null; key: string | null };
const FIELDS = { accountFields: { live: { customerCode: "CUST1" } } };
function fakeCtx(handler: (h: Hit) => { status?: number; json?: unknown; pdf?: string }, config: Record<string, unknown> = {}) {
  const hits: Hit[] = [];
  const ctx = {
    accountId: "pa_dt", mode: "live", config: { service: "B2C", ...FIELDS, ...config }, secrets: { apiKey: "key-test-1" },
    fetch: async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      expect(u.host).toBe("pxapi.dtdc.in");
      const h: Hit = { method: init.method ?? "GET", path: u.pathname, query: u.searchParams, body: init.body ? JSON.parse(String(init.body)) : null, key: (init.headers as Record<string, string>)["api-key"] ?? null };
      hits.push(h);
      const r = handler(h);
      return r.pdf ? new Response(r.pdf, { status: 200 }) : new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
    },
  };
  return { ctx: ctx as never, hits };
}
const Q = (from: string, to: string, grams = 500, cm = 10, extra: object = {}) => ({ mode: "B2C" as const, originPincode: from, destinationPincode: to, paymentType: "prepaid" as const, packages: [{ count: 1, lengthMm: cm * 10, breadthMm: cm * 10, heightMm: cm * 10, actualWeightGrams: grams }], ...extra });
/** Premium / Priority / Smart Express in rupees before GST. */
async function rates(from: string, to: string, grams = 500, cm = 10) {
  const r = await dt.quote(fakeCtx(() => ({})).ctx, Q(from, to, grams, cm));
  if (!r.ok) throw new Error(r.error.message);
  const by = (n: string) => (r.value.find((q) => q.serviceName === n)?.components[0].amount ?? 0) / 100;
  return [by("DTDC Premium"), by("DTDC Priority"), by("DTDC Smart Express")].join("/");
}
const BREQ = {
  vishwashipOrderId: "ord_d1", orderNumber: "VS-1", invoiceNumber: "INV-9", quote: { carrierCode: "dtdc", serviceName: "DTDC Smart Express", providerQuoteRef: "dtdc:SMART" },
  mode: "B2C" as const, paymentType: "prepaid" as const, codAmount: 0, declaredValue: 49900,
  pickup: { name: "Ravi", mobile: "9876543210", line1: "Plot #1 & 2", pincode: "249402", city: "Haridwar", state: "Uttarakhand" },
  consignee: { name: "Asha Rani", mobile: "+91 91234 56780", line1: "Flat 4", line2: "Sector 1", pincode: "411001", city: "Pune", state: "Maharashtra" },
  packages: [{ count: 1, lengthMm: 205, breadthMm: 150, heightMm: 100, actualWeightGrams: 750 }], products: [{ name: "Shoes", sku: "SH-1", qty: 1, unitPrice: 49900, hsn: "6403" }],
};

describe("DTDC Direct registration", () => {
  it("is wired everywhere, with a 20% default margin", () => {
    expect(CARRIER_SPECS.dtdc).toMatchObject({ route: "direct", services: ["B2C"], build: "implemented", sandbox: false, hosts: { live: ["pxapi.dtdc.in"] } });
    expect(CARRIER_SPECS.dtdc.fields.filter((f) => f.secret).map((f) => f.key)).toEqual(["apiKey"]);
    expect(partnerCodeFor("dtdc", { service: "B2C" })).toBe("VIDT001B2C");
    expect(getAdapter("dtdc")).toBe(dt);
    expect(CARRIER_NATIVE.dtdc).toEqual(["thermal_4x6"]);
    expect(CLIENT_MARGIN_PROVIDERS.some((p) => p.key === "dtdc")).toBe(true);
    expect(EXPECTED_SERVICES.some((s) => s.key === "dtdc")).toBe(true);
    expect(serviceKey("dtdc", "B2C")).toBe("dtdc");
    expect(sourceName("dtdc", "B2C", {})).toBe("DTDC Direct");
    expect(pickMarkup([], "dtdc", "B2C", null)).toMatchObject({ bps: 2000 });
  });

  it("customer pays cost + 20% + GST", async () => {
    const r = await dt.quote(fakeCtx(() => ({})).ctx, Q("249402", "400001"));
    const q = r.ok ? r.value.find((x) => x.serviceName === "DTDC Smart Express")! : null;
    const p = priceQuote(q!, pickMarkup([], "dtdc", "B2C", null), { gstBps: 1800, componentRules: DEFAULT_COMPONENT_RULES });
    expect(p.costPreTax).toBe(4800);
    expect([p.sellingSubtotal, p.total]).toEqual([5760, 6797]);
  });
});

describe("DTDC contract card, as read in the portal calculator", () => {
  it.each([
    ["249402", "249407", "70/40/33"], ["249402", "249201", "71/42/36"], ["400001", "411001", "71/42/36"],
    ["249402", "110001", "78/45/39"], ["249402", "273001", "78/45/39"], ["400001", "492001", "78/45/39"], ["560001", "403001", "78/45/39"], ["700001", "800001", "78/45/39"], ["190001", "249402", "78/45/39"],
    ["249402", "400001", "112/67/48"], ["110001", "400001", "112/67/48"],
    ["249402", "403001", "125/71/54"], ["302001", "462001", "125/71/54"], ["400001", "302001", "125/71/54"], ["560001", "800001", "125/71/54"], ["700001", "682001", "125/71/54"],
    ["400001", "403001", "129/72/57"], ["560001", "492001", "129/72/57"], ["249402", "400601", "129/72/57"], ["249402", "530001", "129/72/57"], ["781001", "249402", "129/72/57"], ["700001", "781001", "129/72/57"],
    ["249402", "190001", "146/84/61"], ["249402", "737101", "146/84/61"], ["700001", "799001", "146/84/61"], ["249402", "781001", "149/87/61"], ["400001", "781001", "149/87/61"],
  ])("%s → %s at 500 g = %s", async (a, b, want) => { expect(await rates(a, b)).toBe(want); });

  it("weight steps: 500 g to 5 kg, then whole kg, up to 20 kg", async () => {
    expect(await rates("249402", "400001", 501)).toBe("203/118/79");
    expect(await rates("249402", "400001", 20_000)).toBe("3451/1876/882");
    expect(await rates("249402", "400001", 20_001)).toBe("0/0/0");
    expect(C.dtdcChargeableGrams(5001, { lengthMm: 1, breadthMm: 1, heightMm: 1 }, 5000)).toBe(6000);
  });

  it("volumetric weight: ÷5000, and ÷4750 for Smart Express", async () => {
    expect(await rates("249402", "400001", 500, 24)).toBe("567/322/203"); // calculator, 24 cm cube
    expect(await rates("249402", "641001", 500, 29)).toBe("1007/557/423"); // 29 cm cube: 5 kg, Smart Express 6 kg
  });

  it("offers nothing for FOD, reverse, multi-box or B2B; the Andamans get no Smart Express", async () => {
    const { ctx, hits } = fakeCtx(() => ({}));
    const p = Q("249402", "110001");
    for (const x of [{ ...p, paymentType: "fod" as const }, { ...p, direction: "reverse" as const }, { ...p, mode: "B2B" as const }, { ...p, packages: [{ ...p.packages[0], count: 2 }] }]) expect(await dt.quote(ctx, x)).toEqual({ ok: true, value: [] });
    expect(hits).toHaveLength(0);
    expect(await rates("249402", "744101")).toBe("146/84/0");
  });

  it("COD only after DTDC's COD charge is entered; the higher of ₹ and % is the cost", async () => {
    const cod = Q("249402", "110001", 500, 10, { paymentType: "cod", codAmount: 200_000 });
    expect(await dt.quote(fakeCtx(() => ({})).ctx, cod)).toEqual({ ok: true, value: [] });
    const r = await dt.quote(fakeCtx(() => ({}), { dtdcCodFlat: 30, dtdcCodPct: 2, dtdcServices: ["SMART"] }).ctx, cod);
    expect(r.ok && r.value.map((q) => q.components.map((c) => [c.code, c.amount]))).toEqual([[["freight", 3900], ["cod_fee", 4000]]]);
  });
});

describe("DTDC booking, label, tracking, cancel", () => {
  it("books with the API key, customer code and full addresses", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: { success: true, reference_number: "E12345678" } }));
    const r = await dt.book(ctx, BREQ);
    expect(r).toEqual({ ok: true, value: { providerOrderRef: "E12345678", awb: "E12345678", state: "confirmed", labelAvailable: true } });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ method: "POST", path: "/api/customer/integration/consignment/upload/softdata/v2", key: "key-test-1" });
    expect(hits[0].body).toMatchObject({ customer_code: "CUST1", customer_reference_number: "ord_d1", service_type_id: "B2C SMART EXPRESS", load_type: "NON-DOCUMENT", declared_value: 499, weight: 0.75, length: 21, hsn_code: "6403",
      origin_details: { phone: "9876543210", address_line_1: "Plot 1 2", pincode: "249402" }, destination_details: { name: "Asha Rani", phone: "9123456780", address_line_2: "Sector 1", pincode: "411001" }, pieces_detail: [{ weight: 0.75, height: 10 }] });
    expect(hits[0].body).not.toHaveProperty("cod_amount");
  });

  it("a refusal (even with HTTP 200) is never a booking; a timeout or a missing number is ambiguous", async () => {
    const run = async (a: { status?: number; json?: unknown }) => { const r = await dt.book(fakeCtx(() => a).ctx, BREQ); return r.ok ? "booked" : `${r.error.category}: ${r.error.message}`; };
    expect(await run({ json: { success: false, message: "Pincode not serviceable" } })).toBe("validation: Pincode not serviceable");
    expect(await run({ json: { data: [{ success: false, reason: "AUTO_ALLOCATED_HUB_NOT_FOUND" }] } })).toMatch(/^validation: .*hub/);
    expect(await run({ status: 401, json: {} })).toMatch(/^auth/);
    expect(await run({ status: 502, json: {} })).toMatch(/^ambiguous/);
    expect(await run({ json: { success: true } })).toMatch(/^ambiguous/);
    const other = await dt.book(fakeCtx(() => ({})).ctx, { ...BREQ, quote: { ...BREQ.quote, providerQuoteRef: "ekart:SURFACE" } });
    expect(!other.ok && other.error.category).toBe("validation");
    const cod = await dt.book(fakeCtx(() => ({})).ctx, { ...BREQ, paymentType: "cod", codAmount: 49900 });
    expect(!cod.ok && cod.error.message).toMatch(/COD is not switched on/);
  });

  it("label PDF, tracking events and cancel", async () => {
    const { ctx, hits } = fakeCtx((h) => h.path.endsWith("/stream") ? { pdf: "%PDF-1.4 x" }
      : h.path.endsWith("/track") ? { json: { reference_number: "E1", status: "reachedathub", events: [{ type: "reachedathub", event_time: 1765600000000, hub_name: "Delhi" }, { type: "pickup_completed", event_time: 1765500000000, hub_name: "Haridwar" }] } }
      : { json: { status: "OK", success: true, successConsignments: [{ success: true, reference_number: "E1" }] } });
    const l = await dt.label(ctx, { providerOrderRef: "E1", awb: "E1" }, "thermal_4x6");
    expect(l.ok && l.value.pdf?.length).toBeGreaterThan(0);
    expect(hits[0].query.get("reference_number")).toBe("E1");
    const t = await dt.track(ctx, "E1");
    expect(t.ok && [t.value.status, t.value.events.map((e) => e.status), t.value.events[1].location]).toEqual(["in_transit", ["picked_up", "in_transit"], "Delhi"]);
    expect((await dt.cancel(ctx, { providerOrderRef: "E1", awb: "E1" })).ok).toBe(true);
    expect(hits[2].body).toEqual({ AWBNo: ["E1"], customerCode: "CUST1" });
    const no = await dt.cancel(fakeCtx(() => ({ json: { status: "OK", success: true, successConsignments: [] } })).ctx, { providerOrderRef: "E1", awb: "E1" });
    expect(no.ok).toBe(false);
  });

  it("reads statuses; an undelivered or returned parcel is never 'delivered'", () => {
    const m = { pickup_scheduled: "pickup_pending", not_picked_up: "pickup_pending", outfordelivery: "out_for_delivery", delivered: "delivered", undelivered: "ndr", attempted: "ndr", rto: "rto_initiated", rto_intransit: "rto_in_transit", rto_undelivered: "rto_in_transit", rto_delivered: "rto_delivered", "RTO Delivered": "rto_delivered", cancelled: "cancelled", softdata_upload: "booked" };
    for (const [k, v] of Object.entries(m)) expect([k, D.dtdcStatus(k)]).toEqual([k, v]);
  });

  it("the key check tells a refused key from an accepted one", async () => {
    expect((await dt.health(fakeCtx(() => ({ status: 401, json: {} })).ctx)).ok).toBe(false);
    expect((await dt.health(fakeCtx(() => ({ json: { error: { message: "Invalid API key" } } })).ctx)).ok).toBe(false);
    expect((await dt.health(fakeCtx(() => ({ status: 500, json: {} })).ctx)).ok).toBe(false);
    expect((await dt.health(fakeCtx(() => ({ status: 404, json: { message: "Consignment not found" } })).ctx)).ok).toBe(true);
  });
});

describe("migration 0124", () => {
  it("adds DTDC 20% to the defaults, the lists and accounts on a list, and leaves the others alone", async () => {
    const db = new PGlite();
    await db.exec(`CREATE TABLE markup_rules (id text PRIMARY KEY, provider text, org_id text, bps int, version int, effective_from timestamptz, cleared_at timestamptz, created_by text);
      CREATE TABLE price_lists (id text, margins jsonb, is_default boolean); CREATE TABLE org_settings (org_id text, key text, value jsonb);
      INSERT INTO price_lists VALUES ('d','{"*":1000}',true),('g','{"*":800}',false);
      INSERT INTO org_settings VALUES ('gold','price_list','{"id":"g"}'),('dflt','price_list','{"id":"d"}'),('off','price_list','{"id":null}');
      INSERT INTO markup_rules VALUES ('1','velocity','gold',1200,1,now(),null,'u'),('2','*','own',500,1,now(),null,'u'),('3','velocity','off',900,1,now(),null,'u');`);
    const sql = readFileSync("migrations/0124_dtdc_default_margin.sql", "utf8");
    await db.exec(sql); await db.exec(sql); // safe to run twice
    const r = await db.query("SELECT provider, org_id, bps FROM markup_rules WHERE provider LIKE 'dtdc%' ORDER BY org_id NULLS FIRST");
    expect(r.rows).toEqual([{ provider: "dtdc:B2C", org_id: null, bps: 2000 }, { provider: "dtdc", org_id: "gold", bps: 2000 }]);
    expect((await db.query("SELECT margins FROM price_lists ORDER BY id")).rows).toEqual([{ margins: { "*": 1000, dtdc: 2000 } }, { margins: { "*": 800, dtdc: 2000 } }]);
    await db.close();
  });
});
