import { beforeEach, describe, expect, it, vi } from "vitest";

// QuickPost adapter (api.shipexindia.com, QuickPost B2C API Postman collection) with every HTTP call faked.
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => { throw new Error("no db in this test"); }, schema: {} }));
vi.mock("@/server/pincode", () => ({ lookupPincode: async (pin: string) => ({ status: "found", source: "india_post", city: pin === "249402" ? "Haridwar" : "New Delhi", state: pin === "249402" ? "Uttarakhand" : "Delhi" }) }));

const Q = await import("@/server/providers/quickpost");
const { CARRIER_SPECS, partnerCodeFor } = await import("@/server/carriers/specs");
const { getAdapter } = await import("@/server/providers/registry");
const { CARRIER_NATIVE } = await import("@/server/labels/formats");
const { CLIENT_MARGIN_PROVIDERS } = await import("@/server/pricing/engine");
const { EXPECTED_SERVICES } = await import("@/server/quotes/public-rates");
const { hideProviders } = await import("@/server/customer-safe");
const qp = Q.quickpostAdapter;

type Hit = { method: string; path: string; body: Record<string, unknown> | null; auth: string | null };
function fakeCtx(handler: (h: Hit) => { status?: number; json?: unknown }, config: Record<string, unknown> = { service: "B2C", probeQuotes: true, userId: "U77" }) {
  const hits: Hit[] = [];
  const ctx = {
    accountId: "pa_qp", mode: "live", config, secrets: { email: "ops@x.test", password: "pw-test-1" },
    fetch: async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      expect(u.host).toBe("api.shipexindia.com");
      const h: Hit = { method: init.method ?? "GET", path: u.pathname.replace("/v1/api/external", ""), body: init.body ? JSON.parse(String(init.body)) : null, auth: (init.headers as Record<string, string>)?.authorization ?? null };
      hits.push(h);
      if (h.path === "/generateToken") return new Response(JSON.stringify({ success: true, message: "Token generated successfully", data: { token: "JWT1" } }), { status: 200 });
      const r = handler(h);
      return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
    },
  };
  return { ctx: ctx as never, hits };
}

const RATES = { status: "success", message: "Rate calculation successful.", data: [
  { courierServiceName: "Dtdc Surface", courierId: "03", codCharges: 0, forward: { charges: 50, gst: 9, finalCharges: 59 }, serviceable: true },
  { courierServiceName: "Delhivery Surface 1KG", courierId: "02", codCharges: 30, forward: { charges: 96, gst: 17.28, finalCharges: 113 }, serviceable: true },
  { courierServiceName: "Bluedart Express", courierId: "04", codCharges: 0, forward: { charges: 59, gst: 10.62, finalCharges: 70 }, serviceable: false },
] };
const routes = (extra: Record<string, unknown> = {}) => (h: Hit) => {
  if (h.path === "/createOrder") return { status: 201, json: { success: true, message: "Order created successfully.", data: { orderId: 566281, clientOrderId: h.body?.shipmentId, status: "new" } } };
  if (h.path === "/serviceableCourierServices/rate") return { json: extra.rates ?? RATES };
  if (h.path === "/orderBooking") return { json: { status: "success", data: { orderId: "566281", courierServiceName: h.body?.courierServiceName, courierId: h.body?.courierId, awb_number: "7D113288136", labelUrl: null } } };
  return { json: { success: true } };
};
const QREQ = { mode: "B2C" as const, direction: "forward" as const, originPincode: "249402", destinationPincode: "110001", paymentType: "prepaid" as const, declaredValue: 99800,
  packages: [{ count: 1, lengthMm: 100, breadthMm: 150, heightMm: 50, actualWeightGrams: 500 }] };
const BREQ = {
  vishwashipOrderId: "ord_q1", orderNumber: "VS-1", quote: { carrierCode: "dtdc", serviceName: "Dtdc Surface", providerQuoteRef: "quickpost:03:5000:Dtdc Surface" },
  mode: "B2C" as const, paymentType: "cod" as const, codAmount: 99800, declaredValue: 99800,
  pickup: { name: "Ravi", mobile: "9876543210", line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand", providerWarehouseRef: "VS-W1" },
  consignee: { name: "Asha", mobile: "+91 91234 56780", line1: "Flat 4", line2: "Sector 1", pincode: "110001", city: "New Delhi", state: "Delhi" },
  packages: [{ count: 1, lengthMm: 100, breadthMm: 150, heightMm: 50, actualWeightGrams: 500 }], products: [{ name: "T-Shirt", sku: "TS1", qty: 2, unitPrice: 49900 }],
};

beforeEach(() => Q._resetQuickPost());

describe("QuickPost registration", () => {
  it("is a hidden B2C aggregator on api.shipexindia.com, wired everywhere", () => {
    expect(CARRIER_SPECS.quickpost).toMatchObject({ route: "aggregator", services: ["B2C"], build: "implemented", sandbox: false, hosts: { live: ["api.shipexindia.com"] } });
    expect(CARRIER_SPECS.quickpost.fields.every((f) => f.secret)).toBe(true);
    expect(partnerCodeFor("quickpost", { service: "B2C" })).toBe("VIQP001B2C");
    expect(getAdapter("quickpost")).toBe(qp);
    expect(CARRIER_NATIVE.quickpost).toEqual(["thermal_4x6"]);
    expect(CLIENT_MARGIN_PROVIDERS.some((p) => p.key === "quickpost")).toBe(true);
    expect(EXPECTED_SERVICES.some((s) => s.key === "quickpost_b2c")).toBe(true);
    expect(hideProviders("QuickPost: see https://app.quickpost.in/x and api.shipexindia.com")).not.toMatch(/quick\s*post|shipex/i);
  });
});

describe("QuickPost rates", () => {
  it("without the rate-check switch gives no rates and calls nothing", async () => {
    const { ctx, hits } = fakeCtx(routes(), { service: "B2C" });
    const r = await qp.quote(ctx, QREQ);
    expect(!r.ok && r.error.category).toBe("unsupported");
    expect(hits).toHaveLength(0);
  });

  it("creates one rate-check order, lists serviceable couriers (COD fee apart) and caches the shape", async () => {
    const { ctx, hits } = fakeCtx(routes());
    const r = await qp.quote(ctx, { ...QREQ, paymentType: "cod", codAmount: 99800 });
    expect(r.ok && r.value.map((q) => [q.serviceName, q.carrierName, q.components.reduce((t, c) => t + c.amount, 0), q.providerQuoteRef])).toEqual([
      ["Dtdc Surface", "DTDC", 5000, "quickpost:03:5000:Dtdc Surface"],
      ["Delhivery Surface 1KG", "Delhivery", 12600, "quickpost:02:12600:Delhivery Surface 1KG"],
    ]);
    const o = hits.find((h) => h.path === "/createOrder")!;
    expect(o.auth).toBe("Bearer JWT1");
    expect(o.body).toMatchObject({ pickupAddress: { pinCode: "249402", city: "Haridwar" }, receiverAddress: { pinCode: "110001" }, packageDetails: { deadWeight: 0.5, volumetricWeight: { length: 10, width: 15, height: 5 } }, paymentDetails: { method: "COD", amount: 998 } });
    expect(hits.find((h) => h.path === "/serviceableCourierServices/rate")!.body).toEqual({ orderId: "566281" });
    await qp.quote(ctx, { ...QREQ, paymentType: "cod", codAmount: 99800 });
    expect(hits.filter((h) => h.path === "/createOrder")).toHaveLength(1);
  });

  it("offers nothing for FOD, reverse, multi-box or B2B", async () => {
    const { ctx, hits } = fakeCtx(routes());
    for (const req of [{ ...QREQ, paymentType: "fod" as const }, { ...QREQ, direction: "reverse" as const }, { ...QREQ, packages: [{ ...QREQ.packages[0], count: 2 }] }, { ...QREQ, mode: "B2B" as const }]) {
      const r = await qp.quote(ctx, req);
      expect(r.ok && r.value).toEqual([]);
    }
    expect(hits).toHaveLength(0);
  });
});

describe("QuickPost booking", () => {
  it("creates the real order, re-checks the rate and books the quoted courier", async () => {
    const { ctx, hits } = fakeCtx(routes());
    const r = await qp.book(ctx, BREQ);
    expect(r.ok && r.value).toMatchObject({ providerOrderRef: "QP:566281:03", awb: "7D113288136", carrierChargePaise: 5000, state: "confirmed" });
    const o = hits.find((h) => h.path === "/createOrder")!;
    expect(o.body).toMatchObject({ receiverAddress: { contactName: "Asha", phoneNumber: "9123456780", address: "Flat 4, Sector 1" }, productDetails: [{ name: "T-Shirt", quantity: 2, unitPrice: "499" }], paymentDetails: { method: "COD", amount: 998 } });
    expect(typeof o.body?.shipmentId).toBe("number");
    expect(hits.find((h) => h.path === "/orderBooking")!.body).toEqual({ orderId: "566281", courierServiceName: "Dtdc Surface", courierId: "03" });
  });

  it("amount = products − discount + other charges with tax, extra COD or a discount (Bloom & Grow, 29 Dec 2026)", () => {
    const pay = (over: object) => Q.quickpostOrderBody({ ...BREQ, products: [{ name: "Studs", qty: 1, unitPrice: 8000 }], ...over } as never).paymentDetails;
    expect(pay({ paymentType: "prepaid", codAmount: 0, declaredValue: 8240 })).toEqual({ method: "Prepaid", amount: 82.4, totalDiscount: 0, otherCharges: 2.4 });
    expect(pay({ paymentType: "cod", codAmount: 10000, declaredValue: 8240 })).toEqual({ method: "COD", amount: 100, totalDiscount: 0, otherCharges: 20 });
    expect(pay({ paymentType: "cod", codAmount: 5000, declaredValue: 8240 })).toEqual({ method: "COD", amount: 50, totalDiscount: 30, otherCharges: 0 });
    expect(pay({ paymentType: "prepaid", codAmount: 0, declaredValue: 8000 })).toEqual({ method: "Prepaid", amount: 80, totalDiscount: 0, otherCharges: 0 });
  });

  it("books nothing when the courier now costs more than quoted, or is gone", async () => {
    const dear = { data: [{ ...RATES.data[0], forward: { charges: 80, gst: 14.4, finalCharges: 94.4 } }] };
    const a = fakeCtx(routes({ rates: dear }));
    const r1 = await qp.book(a.ctx, BREQ);
    expect(!r1.ok && r1.error.message).toMatch(/costs more than quoted — nothing was booked/);
    expect(a.hits.some((h) => h.path === "/orderBooking")).toBe(false);
    const b = fakeCtx(routes({ rates: { data: [RATES.data[1]] } }));
    const r2 = await qp.book(b.ctx, BREQ);
    expect(!r2.ok && r2.error.category).toBe("not_serviceable");
    expect(b.hits.some((h) => h.path === "/orderBooking")).toBe(false);
  });

  it("a booking timeout is ambiguous; a refused order is a validation error", async () => {
    const t = fakeCtx((h) => (h.path === "/orderBooking" ? { status: 502, json: { status: "failure", message: "Unexpected server error" } } : routes()(h)));
    const r1 = await qp.book(t.ctx, BREQ);
    expect(!r1.ok && r1.error.category).toBe("ambiguous");
    const v = fakeCtx(() => ({ status: 400, json: { success: false, message: "Validation error", details: "Phone number must be exactly 10 digits" } }));
    const r2 = await qp.book(v.ctx, BREQ);
    expect(!r2.ok && r2.error).toMatchObject({ category: "validation", message: "Phone number must be exactly 10 digits" });
  });
});

describe("QuickPost label, tracking, cancel, NDR, pickup address", () => {
  it("label link, tracking with user id, cancel by AWB", async () => {
    const { ctx, hits } = fakeCtx((h) => {
      if (h.path.startsWith("/generateLabel/")) return { json: { success: true, label: "https://cdn.quickpost.test/l.pdf" } };
      if (h.path === "/trackOrder") return { json: { success: true, data: { awb_number: "7D1", status: "In Transit", courierServiceName: "Dtdc Surface", tracking: [
        { status: "ORDER_CONFIRMED", location: "Haridwar", dateTime: "2026-12-13T10:00:00Z", instructions: "Order Has been Confirmed" },
        { status: "READY_FOR_DISPATCH", location: "Haridwar", dateTime: "2026-12-13T11:00:00Z" },
        { status: "In Transit", location: "Delhi", dateTime: "2026-12-14T09:00:00Z" },
      ] } } };
      return { json: { success: true, message: "Order cancelled successfully" } };
    });
    const l = await qp.label(ctx, { providerOrderRef: "QP:1:03", awb: "7D1" }, "thermal_4x6");
    expect(l.ok && l.value.url).toBe("https://cdn.quickpost.test/l.pdf");
    const t = await qp.track(ctx, "7D1");
    expect(t.ok && t.value).toMatchObject({ status: "in_transit", carrierName: "DTDC" });
    expect(t.ok && t.value.events.map((e) => e.status)).toEqual(["booked", "pickup_pending", "in_transit"]);
    expect(hits.find((h) => h.path === "/trackOrder")!.body).toEqual({ userId: "U77", awb: "7D1" });
    expect((await qp.cancel(ctx, { providerOrderRef: "QP:1:03", awb: "7D1" })).ok).toBe(true);
    expect(hits.at(-1)).toMatchObject({ method: "POST", path: "/cancelledOrder/7D1" });
  });

  it("delivery date: read from the panel's tracking when the tracking API leaves it out, asked once an hour", async () => {
    const { ctx, hits } = fakeCtx((h) => h.path === "/trackOrder" ? { json: { success: true, data: { awb_number: "7D1", status: "In Transit", tracking: [] } } }
      : { json: { awb_number: "7D1", estimatedDeliveryDate: "2026-12-30T18:29:59.999Z" } });
    vi.useFakeTimers({ now: new Date("2026-12-25T10:00:00Z"), toFake: ["Date"] });
    try {
      for (let i = 0; i < 2; i++) { const t = await qp.track(ctx, "7D1"); expect(t.ok && t.value.etaDate).toBe("2026-12-30T18:29:59.999Z"); }
    } finally { vi.useRealTimers(); }
    expect(hits.filter((h) => h.path.endsWith("/GetTrackingByAwb/7D1"))).toHaveLength(1);
  });

  it("a refused date never breaks the tracking", async () => {
    const { ctx } = fakeCtx((h) => h.path === "/trackOrder" ? { json: { success: true, data: { awb_number: "7D1", status: "In Transit", tracking: [] } } } : { status: 500, json: {} });
    const t = await qp.track(ctx, "7D1");
    expect(t.ok && [t.value.status, t.value.etaDate]).toEqual(["in_transit", undefined]);
  });

  it("tracking needs the user id", async () => {
    const { ctx } = fakeCtx(routes(), { service: "B2C" });
    const r = await qp.track(ctx, "7D1");
    expect(!r.ok && r.error.message).toMatch(/user id/);
  });

  it("NDR uses the courier id from the booking ref", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: { success: true, data: { status: "Accepted" } } }));
    expect((await qp.ndrAction(ctx, { awb: "7D1", providerOrderRef: "QP:566281:03" }, { kind: "rto" })).ok).toBe(true);
    expect(hits.at(-1)).toMatchObject({ path: "/ndr/create", body: { courierId: "03", awb_number: "7D1", action: "RTO" } });
    await qp.ndrAction(ctx, { awb: "7D1", providerOrderRef: "QP:566281:03" }, { kind: "reattempt", payload: { phone: "9123456780", comments: "Call first" } });
    expect(hits.at(-1)!.body).toMatchObject({ action: "RE-ATTEMPT", phone: "9123456780", comments: "Call first" });
    const none = await qp.ndrAction(ctx, { awb: "7D1" }, { kind: "rto" });
    expect(!none.ok && none.error.category).toBe("validation");
  });

  it("pickup address: a duplicate counts as registered", async () => {
    const { ctx } = fakeCtx(() => ({ status: 409, json: { success: false, code: 409, message: "Duplicate address detected. This pickup address already exists." } }));
    const r = await qp.registerWarehouse!(ctx, { code: "W1", label: "Main", contactName: "Ravi", mobile: "9876543210", line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand" });
    expect(r.ok && r.value.ref).toBe("VS-W1");
  });

  it("pickup address without a house number does not stop the booking; other refusals still do", async () => {
    const w = { code: "W1", label: "Main", contactName: "Ravi", mobile: "9876543210", line1: "Near Shiv Mandir Main Road", pincode: "249402", city: "Haridwar", state: "Uttarakhand" };
    const text = fakeCtx(() => ({ status: 400, json: { success: false, message: "Please add House No / Flat No / Plot No in the pickup address. The pickup address cannot be only text." } }));
    const r = await qp.registerWarehouse!(text.ctx, w);
    expect(r.ok && r.value.ref).toBe("VS-W1");
    const pin = fakeCtx(() => ({ status: 400, json: { success: false, message: "Invalid pincode" } }));
    expect((await qp.registerWarehouse!(pin.ctx, w)).ok).toBe(false);
    const down = fakeCtx(() => ({ status: 502, json: { message: "Bad gateway" } }));
    expect((await qp.registerWarehouse!(down.ctx, w)).ok).toBe(false);
    // the order itself carries the address exactly as the customer saved it
    const b = fakeCtx(routes());
    expect((await qp.book(b.ctx, { ...BREQ, pickup: { ...BREQ.pickup, line1: w.line1 } })).ok).toBe(true);
    expect(b.hits.find((h) => h.path === "/createOrder")!.body).toMatchObject({ pickupAddress: { address: "Near Shiv Mandir Main Road" } });
  });
});
