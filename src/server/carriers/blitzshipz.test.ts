import { beforeEach, describe, expect, it, vi } from "vitest";

// BlitzShipz adapter (open.blitzshipz.com, Open API documentation read 2026-12-21) with every HTTP call faked.
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => { throw new Error("no db in this test"); }, schema: {} }));

const B = await import("@/server/providers/blitzshipz");
const { CARRIER_SPECS, partnerCodeFor } = await import("@/server/carriers/specs");
const { getAdapter } = await import("@/server/providers/registry");
const { CARRIER_NATIVE } = await import("@/server/labels/formats");
const { CLIENT_MARGIN_PROVIDERS, pickMarkup } = await import("@/server/pricing/engine");
const { EXPECTED_SERVICES } = await import("@/server/quotes/public-rates");
const { hideProviders } = await import("@/server/customer-safe");
const { splitPaymentCharge } = await import("@/server/quotes/service");
const bz = B.blitzshipzAdapter;

type Hit = { method: string; path: string; body: Record<string, unknown> | null; key: string | null };
type Answer = { status?: number; json?: unknown; pdf?: string; boom?: boolean };
function fakeCtx(handler: (h: Hit, n: number) => Answer, config: Record<string, unknown> = { service: "B2C" }) {
  const hits: Hit[] = [];
  const ctx = {
    accountId: "pa_bz", mode: "live", config, secrets: { apiKey: "k-test" },
    fetch: async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      expect(u.host).toBe("open.blitzshipz.com");
      const h: Hit = { method: init.method ?? "GET", path: u.pathname.replace("/api/v1", ""), body: init.body ? JSON.parse(String(init.body)) : null, key: (init.headers as Record<string, string>)["x-api-key"] ?? null };
      hits.push(h);
      const r = handler(h, hits.filter((x) => x.path === h.path && x.method === h.method).length);
      if (r.boom) throw new Error("timed out");
      return new Response(r.pdf ?? JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
    },
  };
  return { ctx: ctx as never, hits };
}

/** The panel's own figures for 249401 → 400001, 0.5 kg, ₹1,000 (2026-12-21). */
const couriers = (cod: boolean) => ({ status: 200, data: { serviceableCount: 3, couriers: [
  { vendorCode: "DT", vendorName: "DTDC Surface", serviceable: true, codAvailable: true, prepaidAvailable: true, tat: 5, rate: { totalAmount: cod ? 89.09 : 54.28 } },
  { vendorCode: "SFP", vendorName: "Shadowfax Prime", serviceable: true, codAvailable: true, prepaidAvailable: true, tat: 7, rate: { totalAmount: 65 } },
  { vendorCode: "BD", vendorName: "Blue Dart Surface", serviceable: true, codAvailable: true, prepaidAvailable: true, tat: null, rate: { totalAmount: cod ? 126.85 : 89.68 } },
  { vendorCode: "XB", vendorName: "XpressBees Surface", serviceable: true, codAvailable: true, prepaidAvailable: true, tat: 1, rate: null },
  { vendorCode: "SMC", vendorName: "Shree Maruti", serviceable: false, codAvailable: false, prepaidAvailable: false, tat: null, rate: { totalAmount: 48.68 }, reason: "Destination pincode not serviceable" },
] } });
const QREQ = { mode: "B2C" as const, direction: "forward" as const, originPincode: "249401", destinationPincode: "400001", paymentType: "prepaid" as const, declaredValue: 1000_00,
  packages: [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] };
const COD = { ...QREQ, paymentType: "cod" as const, codAmount: 1000_00 };
const BREQ = {
  vishwashipOrderId: "ord_b1", orderNumber: "VS-1", quote: { carrierCode: "dtdc", serviceName: "DTDC Surface", providerQuoteRef: "blitzshipz:DT:8909:DTDC Surface" },
  mode: "B2C" as const, paymentType: "cod" as const, codAmount: 1000_00, declaredValue: 1000_00,
  pickup: { name: "Ravi", mobile: "9876543210", line1: "Plot 1", pincode: "249401", city: "Haridwar", state: "Uttarakhand", email: "r@x.test" },
  consignee: { name: "Asha", mobile: "+91 91234 56780", line1: "Flat 4", line2: "Sector 1", pincode: "400001", city: "Mumbai", state: "Maharashtra" },
  packages: QREQ.packages, products: [{ name: "T-Shirt", sku: "TS1", qty: 2, unitPrice: 499_00 }],
};
const WH = B.warehouseName(BREQ.pickup);
const routes = (over: Record<string, (h: Hit, n: number) => Answer> = {}) => (h: Hit, n: number): Answer => {
  const k = `${h.method} ${h.path}`;
  if (over[k]) return over[k](h, n);
  if (k === "POST /warehouses") return { json: { status: 200, data: { warehouse: { name: `USR01742 - ${h.body?.name}` } } } };
  if (k === "GET /warehouses") return { json: { data: { count: 2, warehouses: [{ name: "USR01742 - Panchal Villa" }, { name: `USR01742 - ${WH}` }] } } };
  if (k === "POST /orders") return { json: { success: true, awb: "CX123456", message: "Order created successfully" } };
  if (k === "POST /rates") return { json: { data: { orderId: "CX123456", rates: { basePricing: [{ vendorCode: "DT", vendorName: "DTDC Surface", totalAmount: 89.09 }], advancePricing: [{ vendorCode: "DXF", vendorName: "Delhivery Air Flat", totalAmount: 88.5 }] } } } };
  if (k === "POST /orders/CX123456/generate-awb") return { json: { status: 200, data: { awbs: { CX123456: "7D113288136" }, failed: [] } } };
  if (h.path === "/serviceability-rates") return { json: couriers(h.body?.paymentMode === "COD") };
  return { json: { success: true } };
};
const AWB = "POST /orders/CX123456/generate-awb";

beforeEach(() => B._resetBlitzshipz());

describe("BlitzShipz registration", () => {
  it("is a hidden B2C aggregator, wired everywhere with its own code and 20% margin", () => {
    expect(CARRIER_SPECS.blitzshipz).toMatchObject({ route: "aggregator", services: ["B2C"], build: "implemented", sandbox: false, hosts: { live: ["open.blitzshipz.com"] } });
    expect(CARRIER_SPECS.blitzshipz.fields.map((f) => [f.key, f.secret])).toEqual([["apiKey", true], ["webhookToken", true]]);
    expect(partnerCodeFor("blitzshipz", { service: "B2C" })).toBe("VIBZ001B2C");
    expect(getAdapter("blitzshipz")).toBe(bz);
    expect(CARRIER_NATIVE.blitzshipz).toEqual(["thermal_4x6"]);
    expect(CLIENT_MARGIN_PROVIDERS.some((p) => p.key === "blitzshipz")).toBe(true);
    expect(EXPECTED_SERVICES.some((s) => s.key === "blitzshipz_b2c")).toBe(true);
    expect(pickMarkup([], "blitzshipz", "B2C", null).bps).toBe(2000);
    expect(hideProviders("BlitzShipz: see https://www.app.blitzshipz.com/x, Blitz Shipz")).not.toMatch(/blitz/i);
  });
});

describe("BlitzShipz rates", () => {
  it("matches the panel before GST and leaves out couriers without price or service", async () => {
    const { ctx, hits } = fakeCtx(routes());
    const r = await bz.quote(ctx, QREQ);
    expect(r.ok && r.value.map((q) => [q.serviceName, q.carrierName, q.components[0].amount, q.taxInclusive, q.etaDays])).toEqual([
      ["DTDC Surface", "DTDC", 46_00, false, 5], ["Shadowfax Prime", "Shadowfax", 55_08, false, 7], ["Blue Dart Surface", "Blue Dart", 76_00, false, undefined],
    ]);
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ key: "k-test", body: { originPincode: 249401, destinationPincode: 400001, paymentMode: "Prepaid", weight: 0.5, declaredAmount: 1000, length: 10, breadth: 10, height: 10 } });
  });

  it("COD: the charge is inside the total and shows as its own line", async () => {
    const { ctx } = fakeCtx(routes());
    const [c, p] = [await bz.quote(ctx, COD), await bz.quote(ctx, { ...QREQ })];
    if (!c.ok || !p.ok) throw new Error("no rates");
    expect(c.value[0].components[0].amount).toBe(75_50);
    expect(splitPaymentCharge(c.value[0], p.value[0], COD).components.map((x) => [x.code, x.amount])).toEqual([["freight", 46_00], ["cod_fee", 29_50]]);
  });

  it("uses the higher of dead and volumetric weight in 0.5 kg steps and asks once per step", async () => {
    const { ctx, hits } = fakeCtx(routes());
    const big = { ...QREQ, packages: [{ count: 1, lengthMm: 300, breadthMm: 200, heightMm: 100, actualWeightGrams: 700 }] };
    const r = await bz.quote(ctx, big);
    expect(hits[0].body).toMatchObject({ weight: 1.5 }); // 1.2 kg volumetric
    expect(r.ok && r.value[0].chargeableWeightGrams).toBe(1500);
    await Promise.all([bz.quote(ctx, big), bz.quote(ctx, { ...big, declaredValue: 2000_00 })]);
    expect(hits).toHaveLength(1);
    await bz.quote(ctx, COD);
    await bz.quote(ctx, { ...COD, codAmount: 3000_00 });
    expect(hits).toHaveLength(3); // the COD charge depends on the amount
  });

  it("a failed answer is not cached; Admin can limit the couriers and the GST basis", async () => {
    const a = fakeCtx((h, n) => (n === 1 ? { status: 502, json: { message: "Rate calculation failed" } } : routes()(h, n)), { service: "B2C", courierIds: ["dt"], gstTreatment: "exclusive" });
    const r1 = await bz.quote(a.ctx, QREQ);
    expect(!r1.ok && r1.error).toMatchObject({ category: "upstream", retryable: true });
    const r2 = await bz.quote(a.ctx, QREQ);
    expect(r2.ok && r2.value.map((q) => [q.serviceName, q.components[0].amount])).toEqual([["DTDC Surface", 54_28]]);
  });

  it("offers nothing for FOD, reverse, several boxes, B2B or ₹50,000 and above", async () => {
    const { ctx, hits } = fakeCtx(routes());
    for (const req of [{ ...QREQ, paymentType: "fod" as const }, { ...QREQ, direction: "reverse" as const }, { ...QREQ, mode: "B2B" as const }, { ...QREQ, packages: [{ ...QREQ.packages[0], count: 2 }] }, { ...QREQ, declaredValue: 50_000_00 }]) {
      const r = await bz.quote(ctx, req);
      expect(r.ok && r.value).toEqual([]);
    }
    expect(hits).toHaveLength(0);
  });

  it("no courier on the lane is 'not serviceable'; a refused key is an auth error", async () => {
    const none = await bz.quote(fakeCtx(() => ({ json: { status: 200, data: { serviceableCount: 0, couriers: [] } } })).ctx, QREQ);
    expect(!none.ok && none.error.category).toBe("not_serviceable");
    B._resetBlitzshipz();
    const key = await bz.quote(fakeCtx(() => ({ status: 401, json: { message: "API key inactive" } })).ctx, QREQ);
    expect(!key.ok && key.error.category).toBe("auth");
  });
});

describe("BlitzShipz request budget (100 per 15 minutes)", () => {
  it("rates stop first, then tracking; bookings keep room; the window moves on", () => {
    const t0 = 1_000_000_000_000;
    let n = 0;
    while (B.takeBudget("x", "rates", t0)) n++;
    expect(n).toBe(55);
    while (B.takeBudget("x", "track", t0)) n++;
    expect(n).toBe(70);
    while (B.takeBudget("x", "book", t0)) n++;
    expect(n).toBe(96);
    expect(B.takeBudget("x", "rates", t0 + 15 * 60_000 + 1)).toBe(true);
  });

  it("their 429 pauses rates, not a booking", async () => {
    const { ctx, hits } = fakeCtx(() => ({ status: 429, json: { message: "Too many requests" } }));
    const r = await bz.quote(ctx, QREQ);
    expect(!r.ok && r.error.category).toBe("rate_limited");
    await bz.quote(ctx, { ...QREQ, destinationPincode: "110001" });
    expect(hits).toHaveLength(1);
    expect(B.takeBudget("pa_bz", "book")).toBe(true);
  });
});

describe("BlitzShipz booking", () => {
  it("registers the address once, creates the order, prices it again and books the quoted courier", async () => {
    const { ctx, hits } = fakeCtx(routes());
    const r = await bz.book(ctx, BREQ);
    expect(r.ok && r.value).toEqual({ providerOrderRef: "BZ:CX123456", awb: "7D113288136", carrierChargePaise: 75_50, state: "confirmed", labelAvailable: true });
    expect(hits.map((h) => h.path)).toEqual(["/warehouses", "/orders", "/rates", "/orders/CX123456/generate-awb"]);
    expect(hits[1].body).toMatchObject({ warehouseName: `USR01742 - ${WH}`, dropMobile: "9123456780", dropPincode: 400001, paymentMode: "COD", totalAmount: 1000, shippingCost: 2, discountAmount: 0, referenceNumber: expect.stringMatching(/^ord_b1-[0-9a-f]{6}$/), l: 10, b: 10, h: 10, actualWeight: 0.5, items: [{ quantity: 2, unitPrice: 499 }] });
    expect(hits[3].body).toEqual({ vendorCode: "DT", weight: 0.5, amount: 89.09 });
    await bz.book(ctx, BREQ);
    expect(hits.filter((h) => h.path === "/warehouses")).toHaveLength(1);
  });

  it("finds the order number wherever the create reply puts it, never in a product code", async () => {
    const same = [{ success: true, data: { order: { orderId: "CX123456" } } }, { data: [{ order_id: "CX123456" }] }, { status: 200, data: "CX123456" }, { success: true, message: "Order CX123456 created successfully" }, { data: { awbs: ["CX123456"] } }];
    for (const json of same) {
      B._resetBlitzshipz();
      const { ctx, hits } = fakeCtx(routes({ "POST /orders": () => ({ json }) }));
      expect(await bz.book(ctx, BREQ)).toMatchObject({ ok: true, value: { awb: "7D113288136", providerOrderRef: "BZ:CX123456" } });
      expect(hits.map((h) => h.path)).toEqual(["/warehouses", "/orders", "/rates", "/orders/CX123456/generate-awb"]);
    }
    expect(B.createdOrderId({ success: true, data: { items: [{ sku: "CX999999", name: "CD55555" }], referenceNumber: "CX777777" } })).toBeNull();
  });

  it("no number in the create reply: asks by our own reference, new for each attempt, and still guards the price", async () => {
    const quiet = { "POST /orders": () => ({ json: { success: true, message: "Order created successfully" } }) };
    const byRef = (totalAmount: number) => () => ({ json: { data: { orderId: "CX123456", rates: { basePricing: [{ vendorCode: "DT", totalAmount }] } } } });
    const { ctx, hits } = fakeCtx(routes({ ...quiet, "POST /rates/by-reference": byRef(89.09) }));
    expect(await bz.book(ctx, BREQ)).toMatchObject({ ok: true, value: { awb: "7D113288136", providerOrderRef: "BZ:CX123456" } });
    expect(hits.map((h) => h.path)).toEqual(["/warehouses", "/orders", "/rates/by-reference", "/orders/CX123456/generate-awb"]);
    expect(hits[2].body).toEqual({ referenceNumber: hits[1].body!.referenceNumber });
    await bz.book(ctx, BREQ);
    const refs = hits.filter((h) => h.path === "/orders").map((h) => h.body!.referenceNumber);
    expect(new Set(refs).size).toBe(2);
    for (const answer of [byRef(99), () => ({ status: 404, json: { message: "Order not found for referenceNumber" } }), () => ({ json: { success: true } })]) {
      B._resetBlitzshipz();
      const f = fakeCtx(routes({ ...quiet, "POST /rates/by-reference": answer }));
      expect((await bz.book(f.ctx, BREQ)).ok).toBe(false);
      expect(f.hits.some((h) => h.path.endsWith("/generate-awb"))).toBe(false);
    }
  });

  it("reads the price as their live system sends it (amount, not totalAmount), in every known layout", async () => {
    const dt = { standered: "BUSINESS_PRO", vendorCode: "DT", amount: 89.09, zone: "ZONED", weight: 0.5, rto: 54.28 }, xb = { vendorCode: "XB", amount: 48.38 };
    const layouts = [{ data: { rates: { basePricing: [xb, dt], advancePricing: [] } } }, { data: { basePricing: [xb, dt] } }, { basePricing: [xb], advancePricing: [dt] }, { data: { rates: { vendors: [{ vendorName: "DTDC", vendorCode: "DT", basePricing: { amount: 89.09 }, advancePricing: null }] } } }];
    for (const json of layouts) {
      B._resetBlitzshipz();
      const { ctx, hits } = fakeCtx(routes({ "POST /rates": () => ({ json }) }));
      expect(await bz.book(ctx, BREQ)).toMatchObject({ ok: true, value: { awb: "7D113288136", carrierChargePaise: 75_50 } });
      expect(hits.at(-1)!.body).toEqual({ vendorCode: "DT", weight: 0.5, amount: 89.09 });
    }
    B._resetBlitzshipz();
    const f = fakeCtx(routes({ "POST /rates": () => ({ json: { data: { rates: { basePricing: [xb] } }, name: "Asha" } }) }));
    const r = await bz.book(f.ctx, BREQ);
    expect(!r.ok && r.error).toMatchObject({ message: expect.stringMatching(/no longer offered/), detail: expect.stringContaining("basePricing:[{vendorCode:string,amount:number}]") });
    expect(JSON.stringify(r)).not.toContain("Asha");
  });

  it("reads the AWB in other layouts, never takes the order number for it", () => {
    for (const j of [{ awbs: { CX1234: "7D113" } }, { data: { awbs: { CX1234: { waybill: "7D113" } } } }, { data: { waybill: "7D113", awb: "CX1234" } }]) expect(B.replyAwb(j, "CX1234")).toBe("7D113");
    expect(B.replyAwb({ success: true, awb: "CX1234", data: {} }, "CX1234")).toBeNull();
  });

  it("finds an address that exists already; a full plan is said plainly", async () => {
    const a = fakeCtx(routes({ "POST /warehouses": () => ({ status: 409, json: { message: "Warehouse already exists!" } }) }));
    expect((await bz.book(a.ctx, BREQ)).ok).toBe(true);
    expect(a.hits.find((h) => h.path === "/orders")!.body).toMatchObject({ warehouseName: `USR01742 - ${WH}` });
    B._resetBlitzshipz();
    const f = fakeCtx(routes({ "POST /warehouses": () => ({ status: 429, json: { message: "Warehouse limit exceeded for your plan" } }) }));
    const r = await bz.book(f.ctx, BREQ);
    expect(!r.ok && r.error).toMatchObject({ category: "validation", message: expect.stringMatching(/pickup addresses/) });
    expect(f.hits).toHaveLength(1);
  });

  it("books nothing when it costs more than quoted, is gone, or a step before the AWB fails", async () => {
    const cases: Array<[Record<string, (h: Hit, n: number) => Answer>, RegExp]> = [
      [{ "POST /rates": () => ({ json: { data: { rates: { basePricing: [{ vendorCode: "DT", totalAmount: 99 }] } } } }) }, /costs more than quoted — nothing was booked/],
      [{ "POST /rates": () => ({ json: { data: { rates: { basePricing: [{ vendorCode: "DL", totalAmount: 60 }] } } } }) }, /no longer offered/],
      [{ "POST /rates": () => ({ status: 500, json: { message: "Failed to fetch rates" } }) }, /nothing was booked/],
      [{ "POST /orders": () => ({ boom: true }) }, /nothing was booked/],
    ];
    for (const [over, msg] of cases) {
      B._resetBlitzshipz();
      const { ctx, hits } = fakeCtx(routes(over));
      const r = await bz.book(ctx, BREQ);
      expect(!r.ok && r.error).toMatchObject({ category: "validation", message: expect.stringMatching(msg) }); // validation = the wallet hold is released
      expect(hits.some((h) => h.path.endsWith("/generate-awb"))).toBe(false);
    }
  });

  it("asks again after a 500 and takes the waybill of an order that is already live", async () => {
    const { ctx, hits } = fakeCtx(routes({ [AWB]: (_h, n) => (n === 1 ? { status: 500, json: { message: "Failed to generate AWB" } } : { status: 409, json: { message: "Order already live! Waybill: 7D999888" } }) }));
    const r = await bz.book(ctx, BREQ);
    expect(r.ok && r.value).toMatchObject({ awb: "7D999888", state: "confirmed" });
    expect(hits.filter((h) => h.path.endsWith("/generate-awb"))).toHaveLength(2);
  });

  it("an unclear AWB answer keeps the money on hold; a clear refusal releases it", async () => {
    for (const a of [{ boom: true }, { status: 502, json: { message: "live but no AWB" } }, { json: { data: { awbs: {} } } }] as Answer[]) {
      B._resetBlitzshipz();
      const { ctx, hits } = fakeCtx(routes({ [AWB]: () => a }));
      const r = await bz.book(ctx, BREQ);
      expect(r.ok && r.value).toMatchObject({ providerOrderRef: "BZ:CX123456", awb: null, state: "pending_async" });
      expect(hits.filter((h) => h.path.endsWith("/generate-awb"))).toHaveLength(1);
    }
    B._resetBlitzshipz();
    const poor = await bz.book(fakeCtx(routes({ [AWB]: () => ({ status: 409, json: { message: "Insufficient Balance" } }) })).ctx, BREQ);
    expect(!poor.ok && poor.error).toMatchObject({ category: "validation", message: expect.stringMatching(/too little balance/) });
  });

  it("lookup: AWB found, still unclear, or certainly not booked", async () => {
    const look = (json: unknown) => { B._resetBlitzshipz(); return bz.lookupBooking(fakeCtx(() => ({ json })).ctx, { vishwashipOrderId: "ord_b1", providerOrderRef: "BZ:CX123456" }); };
    const a = await look({ success: true, orderId: "CX123456", waybill: "7D113288136", currentStatus: "Manifested" });
    expect(a.ok && a.value).toMatchObject({ awb: "7D113288136", state: "confirmed" });
    const b = await look({ success: true, awb: "CX123456", currentStatus: "In Transit" }); // our own order id is not an AWB
    expect(b.ok && b.value).toMatchObject({ awb: null, state: "pending_async" });
    const c = await look({ success: true, awb: "CX123456", currentStatus: "Manifest" });
    expect(c.ok && c.value).toBeNull();
  });
});

describe("BlitzShipz label, tracking, webhook, cancel", () => {
  it("label PDF by order id; a missing AWB asks to try later", async () => {
    const { ctx, hits } = fakeCtx(() => ({ pdf: "%PDF-1.4 x" }));
    const l = await bz.label(ctx, { providerOrderRef: "BZ:CX123456", awb: "7D1" }, "thermal_4x6");
    expect(l.ok && l.value.pdf?.length).toBeGreaterThan(5);
    expect(hits[0]).toMatchObject({ method: "POST", path: "/labels/thermal", body: { orderIds: ["CX123456"] } });
    const no = await bz.label(fakeCtx(() => ({ status: 422, json: { message: "AWB has not been generated" } })).ctx, { providerOrderRef: "BZ:CX1", awb: "" }, "thermal_4x6");
    expect(!no.ok && no.error).toMatchObject({ category: "not_found", retryable: true });
  });

  it("statuses in BlitzShipz's own words", () => {
    const m = B.mapBlitzshipzStatus;
    expect(["Manifest", "Manifested", "Not Picked", "Picked Up", "In Transit", "Dispatched", "Pending", "Undelivered", "Delivered", "Cancelled", "LOST"].map((s) => m(s))).toEqual(
      ["booked", "pickup_pending", "pickup_pending", "picked_up", "in_transit", "out_for_delivery", "ndr", "ndr", "delivered", "cancelled", "lost"]);
    expect(["RTO Initiated", "RTO In Transit", "RTO Out for Delivery", "RTO Delivered", "RTO"].map((s) => m(s))).toEqual(["rto_initiated", "rto_in_transit", "rto_in_transit", "rto_delivered", "rto_delivered"]);
    expect([m("In Transit", true), m("Delivered", true), m("Undelivered", true)]).toEqual(["rto_in_transit", "rto_delivered", "rto_in_transit"]);
  });

  it("reads the track reply with and without scans", async () => {
    const t = await bz.track(fakeCtx(() => ({ json: { success: true, orderId: "CX1", waybill: "7D113", currentStatus: "Dispatched", scans: [
      { status: "Dispatched", statusDateTime: "2026-12-23T04:00:00.000Z", statusLocation: "Mumbai", instructions: "Out for delivery" },
      { status: "Manifested", statusDateTime: "2026-12-21 18:00:00", instructions: "NULL" },
    ] } })).ctx, "7D113");
    expect(t.ok && t.value).toMatchObject({ awb: "7D113", status: "out_for_delivery", events: [{ status: "pickup_pending", occurredAt: "2026-12-21T12:30:00.000Z" }, { status: "out_for_delivery", location: "Mumbai", remark: "Out for delivery" }] });
    const plain = await bz.track(fakeCtx(() => ({ json: { success: true, awb: "7D113", currentStatus: "In Transit" } })).ctx, "7D113");
    expect(plain.ok && plain.value).toMatchObject({ status: "in_transit", events: [] });
  });

  it("webhook: one scan, RTO by flag, other events refused", () => {
    const hook = (data: Record<string, unknown>) => bz.parseTrackingWebhook!({ event: "ORDER_STATUS_UPDATE", time: 1, data: { orderId: "CX123456", awb: "7D113288136", vendor: "DT", status: "In Transit", statusDesc: "Bag received at Delhi Hub", rto: false, statusLocation: "Delhi Hub", statusDateTime: "2026-12-22T08:15:00.000Z", ...data } });
    expect(hook({})).toEqual({ ok: true, value: [{ awb: "7D113288136", events: [{ status: "in_transit", rawStatus: "In Transit", occurredAt: "2026-12-22T08:15:00.000Z", location: "Delhi Hub", remark: "Bag received at Delhi Hub" }] }] });
    const r = hook({ status: "Delivered", rto: true });
    expect(r.ok && r.value[0].events[0].status).toBe("rto_delivered");
    expect(bz.parseTrackingWebhook!({ hello: 1 }).ok).toBe(false);
  });

  it("cancels by AWB; health counts the pickup addresses", async () => {
    const { ctx, hits } = fakeCtx(routes());
    expect((await bz.cancel(ctx, { providerOrderRef: "BZ:CX123456", awb: "7D113" })).ok).toBe(true);
    expect(hits.at(-1)).toMatchObject({ method: "POST", path: "/orders/open/cancel/7D113" });
    const h = await bz.health(ctx);
    expect(h.ok && h.value.message).toMatch(/accepted \(2 pickup addresses/);
  });
});
