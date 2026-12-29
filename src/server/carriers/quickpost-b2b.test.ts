import { describe, expect, it, vi } from "vitest";

// QuickPost Cargo (B2B) adapter — QuickPost B2B API Documentation, 2026-12-17 — with every HTTP call faked.
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => { throw new Error("no db in this test"); }, schema: {} }));

const Q = await import("@/server/providers/quickpost-b2b");
const { CARRIER_SPECS, partnerCodeFor } = await import("@/server/carriers/specs");
const { getAdapter } = await import("@/server/providers/registry");
const { CLIENT_MARGIN_PROVIDERS, pickMarkup, priceQuote, ALL_ELIGIBLE_COMPONENT_RULES } = await import("@/server/pricing/engine");
const { sourceName, serviceKey } = await import("@/server/quotes/public-rates");
const ad = Q.quickpostB2bAdapter;

type Hit = { method: string; path: string; body: Record<string, any> | null; auth: string | null };
type Rep = { status?: number; json?: unknown; pdf?: boolean; throws?: boolean };
function fake(routes: Record<string, Rep | ((h: Hit, nth: number) => Rep)>, config: Record<string, unknown> = { service: "B2B" }) {
  const hits: Hit[] = [];
  const ctx = {
    accountId: "pa_qpb", mode: "live", config, secrets: { apiKey: "b2b_live_test" },
    fetch: async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      expect(u.host).toBe("api.shipexindia.com");
      const path = u.pathname.replace("/v1/api/external/b2b", "");
      const h: Hit = { method: init.method ?? "GET", path, body: init.body ? JSON.parse(String(init.body)) : null, auth: (init.headers as Record<string, string>)?.authorization ?? null };
      hits.push(h);
      const r0 = routes[path] ?? { status: 404, json: { success: false, errorCode: "ROUTE_NOT_FOUND", message: "no" } };
      const r = typeof r0 === "function" ? r0(h, hits.filter((x) => x.path === path).length) : r0;
      if (r.throws) throw new Error("timed out");
      return r.pdf ? new Response("%PDF-1.4 x", { status: 200 }) : new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
    },
  };
  return { ctx: ctx as never, hits };
}
const err = (status: number, errorCode: string, message = "x") => ({ status, json: { success: false, statusCode: status, errorCode, message } });

// the row printed in the document (4.3)
const ROW = { courierServiceName: "Surface Express", mode: "surface", totalCharges: 924.65, charges: { billableWeightKg: 48, freight: 576, fuelSurcharge: 57.6, docketCharges: 100, rovCharges: 50, codCharges: 0, odaCharges: 0, minimumBillingTopUp: 0, subtotal: 783.6, gst: 141.05, total: 924.65 } };
const rates = (rows: unknown[] = [ROW]) => ({ json: { success: true, data: { rates: rows } } });
const created = { status: 201, json: { success: true, data: { orderId: 900001, status: "new" } } };
const PK = [{ count: 4, lengthMm: 500, breadthMm: 400, heightMm: 300, actualWeightGrams: 10_000 }];
const QREQ = { mode: "B2B" as const, originPincode: "110020", destinationPincode: "400093", paymentType: "prepaid" as const, declaredValue: 1500000, packages: PK };
const A = { name: "A", mobile: "9876543210", line1: "Plot 4", pincode: "110020", city: "New Delhi", state: "Delhi" };
const BREQ = { vishwashipOrderId: "ord_1", orderNumber: "VS1", quote: { carrierCode: "qp-surface-express", serviceName: "Surface Express", providerQuoteRef: "quickpost_b2b:78360:Surface Express" }, mode: "B2B" as const, paymentType: "prepaid" as const, codAmount: 0, declaredValue: 1500000,
  pickup: A, consignee: { ...A, pincode: "400093", city: "Mumbai", state: "Maharashtra" }, packages: PK, products: [{ name: "Steel rods", qty: 10, unitPrice: 150000, hsn: "7214" }], ewayBill: "1234 5678 9012" };
const booked = { json: { success: true, data: { orderId: 900001, status: "Ready To Ship", awbNumber: "GT123456", awbStatus: "ASSIGNED", lrn: "GT123456", charges: { total: 924.65, breakdown: { subtotal: 783.6 } } } } };

describe("QuickPost B2B registration", () => {
  it("COD switched off in Admin: prepaid stays, COD is refused (owner 2026-12-19)", async () => {
    const { paymentConfig, modeAllowed } = await import("@/server/payment-modes");
    const { adapterFor } = await import("@/server/providers/registry");
    for (const adapter of ["quickpost", "quickpost_b2b"]) {
      const acct = { adapter, category: "shipping", configPublic: { payments: { prepaid: true, cod: false } } } as unknown as Parameters<typeof paymentConfig>[0];
      const pay = paymentConfig(acct, adapterFor(acct));
      expect(modeAllowed(pay, "prepaid").ok).toBe(true);
      expect(modeAllowed(pay, "cod").ok).toBe(false);
      expect(modeAllowed(pay, "fod").ok).toBe(false);
    }
  });

  it("is a hidden B2B aggregator with its own key, partner code and margin", () => {
    expect(CARRIER_SPECS.quickpost_b2b).toMatchObject({ route: "aggregator", services: ["B2B"], sandbox: false });
    expect(partnerCodeFor("quickpost_b2b", { service: "B2B" })).toBe("VIQP002B2B");
    expect(getAdapter("quickpost_b2b")).toBe(ad);
    expect(CLIENT_MARGIN_PROVIDERS.some((p) => p.key === "quickpost_b2b" && p.mode === "B2B")).toBe(true);
    expect(serviceKey("quickpost_b2b", "B2B")).toBe("quickpost_b2b");
    expect(sourceName("quickpost_b2b", "B2B", { service: "B2B" })).toBe("Partner network B2B · VIQP002B2B");
  });
});

describe("QuickPost B2B rates", () => {
  it("reads the document's example to the paisa, creates no order, and 15% margin goes on the whole cost", async () => {
    const { ctx, hits } = fake({ "/rateCalculator": rates() });
    const r = await ad.quote(ctx, QREQ);
    if (!r.ok) throw new Error(r.error.message);
    const q = r.value[0];
    expect(q.components.reduce((t, c) => t + c.amount, 0)).toBe(78360);
    expect(q).toMatchObject({ serviceName: "Surface Express", mode: "B2B", chargeableWeightGrams: 48000, taxInclusive: false, providerQuoteRef: "quickpost_b2b:78360:Surface Express" });
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ auth: "Bearer b2b_live_test", body: { pickupPincode: "110020", deliveryPincode: "400093", paymentMethod: "Prepaid", orderValue: 15000, rovType: "ROV Owner", packages: [{ noOfBox: 4, weightPerBox: 10, length: 50, width: 40, height: 30 }] } });
    const m = pickMarkup([{ id: "m", provider: "quickpost_b2b:B2B", orgId: null, bps: 1500, version: 1, effectiveFrom: new Date(0) }], "quickpost_b2b", "B2B", null);
    const p = priceQuote(q, m, { gstBps: 1800, componentRules: ALL_ELIGIBLE_COMPONENT_RULES, componentRulesVersion: 1 });
    expect(p.costPreTax).toBe(78360);
    expect(Math.abs(p.total - Math.round(78360 * 1.15 * 1.18))).toBeLessThanOrEqual(3);
  });
  it("shows charges QuickPost lists apart (top-up) as other, never drops them", () => {
    const p = Q.parseB2bRate({ ...ROW, charges: { ...ROW.charges, minimumBillingTopUp: 100, subtotal: 883.6 } })!;
    expect(p.prePaise).toBe(88360);
    expect(p.components.find((c) => c.code === "other")?.amount).toBe(10000);
  });
  it("route not served → not serviceable; FOD, reverse and B2C are not asked", async () => {
    const a = fake({ "/rateCalculator": err(422, "ROUTE_NOT_CONFIGURED") });
    const r = await ad.quote(a.ctx, QREQ);
    expect(!r.ok && r.error.category).toBe("not_serviceable");
    const b = fake({});
    for (const x of [{ paymentType: "fod" as const }, { direction: "reverse" as const }, { mode: "B2C" as const }]) expect(await ad.quote(b.ctx, { ...QREQ, ...x })).toEqual({ ok: true, value: [] });
    expect(b.hits).toHaveLength(0);
  });
});

describe("QuickPost B2B booking", () => {
  it("order → price again → book", async () => {
    const { ctx, hits } = fake({ "/createOrder": created, "/serviceableCourierServices/rate": rates(), "/orderBooking": booked });
    const r = await ad.book(ctx, BREQ);
    expect(r).toMatchObject({ ok: true, value: { awb: "GT123456", providerOrderRef: "QPB:900001", state: "confirmed", carrierChargePaise: 78360 } });
    expect(hits.map((h) => h.path)).toEqual(["/createOrder", "/serviceableCourierServices/rate", "/orderBooking"]);
    const o = hits[0].body!;
    expect(o.shipmentId).toMatch(/^[A-Z0-9]{10}$/);
    expect(o.shipmentId).toMatch(/\d/);
    expect(o).toMatchObject({ paymentDetails: { method: "Prepaid", amount: 15000, totalDiscount: 0, otherCharges: 0 }, otherDetails: { ewaybill: "123456789012" } });
    expect(hits[2].body).toEqual({ orderId: 900001, courierServiceName: "Surface Express" });
  });
  it("books nothing when the price went up, the service is gone or the order call fails", async () => {
    const dear = fake({ "/createOrder": created, "/serviceableCourierServices/rate": rates([{ ...ROW, charges: { ...ROW.charges, subtotal: 900 } }]), "/orderBooking": booked });
    const gone = fake({ "/createOrder": created, "/serviceableCourierServices/rate": rates([{ ...ROW, courierServiceName: "Other" }]), "/orderBooking": booked });
    const down = fake({ "/createOrder": { throws: true }, "/orderBooking": booked });
    for (const f of [dear, gone, down]) {
      const r = await ad.book(f.ctx, BREQ);
      expect(!r.ok && r.error.category).toBe("validation"); // the wallet hold is released at once
      expect(f.hits.some((h) => h.path === "/orderBooking")).toBe(false);
    }
  });
  it("a tentative rate the courier refuses for the real order is a PIN refusal, an added ODA charge is named", async () => {
    const { isServiceabilityError, rejectedPin } = await import("@/server/carriers/nsz");
    const run = async (rows: unknown[]) => { const f = fake({ "/createOrder": created, "/serviceableCourierServices/rate": rates(rows), "/orderBooking": booked }); const r = await ad.book(f.ctx, BREQ); expect(f.hits.some((h) => h.path === "/orderBooking")).toBe(false); return r.ok ? "" : r.error.message; };
    const refused = await run([{ ...ROW, courierServiceName: "Gati B2B" }]);
    expect(isServiceabilityError(refused)).toBe(true);
    expect(rejectedPin(refused, "110020", "400093")).toEqual({ side: "d", pin: "400093" });
    const oda = await run([{ ...ROW, charges: { ...ROW.charges, odaCharges: 800, subtotal: 1583.6 } }]);
    expect(oda).toContain("ODA");
    expect(isServiceabilityError(oda)).toBe(false);
    expect(isServiceabilityError(await run([]))).toBe(false); // an empty list says nothing about the courier
  });
  it("always sends the invoice number and date QuickPost asks for, in its form", async () => {
    const at = new Date("2026-12-28T20:00:00Z"); // 29 Dec, 1:30 am in India
    const strict = { "/createOrder": (h: Hit) => { const o = h.body!.otherDetails; return /^[A-Za-z0-9/-]{1,16}$/.test(o?.invoiceNumber ?? "") && /^\d{4}-\d\d-\d\d$/.test(o?.invoiceDate ?? "") ? created : err(400, "VALIDATION_ERROR", "otherDetails.invoiceNumber is required; otherDetails.invoiceDate is required"); }, "/serviceableCourierServices/rate": rates(), "/orderBooking": booked };
    const { ctx, hits } = fake(strict);
    expect(await ad.book(ctx, { ...BREQ, ewayBill: undefined, invoiceNumber: "INV/26/0042", invoiceDate: at, sellerGstin: "05czspp7978k3z3" })).toMatchObject({ ok: true, value: { awb: "GT123456", state: "confirmed" } });
    expect(hits[0].body!.otherDetails).toEqual({ gstin: "05CZSPP7978K3Z3", ewaybill: "", invoiceNumber: "INV/26/0042", invoiceDate: "2026-12-29" });
    const plain = fake(strict);
    expect((await ad.book(plain.ctx, { ...BREQ, sellerGstin: "wrong" })).ok).toBe(true);
    expect(plain.hits[0].body!.otherDetails).toMatchObject({ gstin: "", ewaybill: "123456789012", invoiceNumber: "VS1" });
  });
  it("invoice number: too long or odd ones fall back to our order number, then are shortened", () => {
    const n = (invoiceNumber: string | undefined, orderNumber: string) => Q.b2bInvoiceNumber({ invoiceNumber, orderNumber, vishwashipOrderId: "ord_1" });
    expect(n(undefined, "VSMXSJEHDA")).toBe("VSMXSJEHDA");
    expect(n("407-0702126-6751556", "VSMXSJEHDA")).toBe("VSMXSJEHDA");
    expect(n(undefined, "407-0702126-6751556")).toBe("0702126-6751556");
    expect(n("  ", "#")).toBe("ord1");
  });
  it("COD: products − discount + other = the amount to collect; ids change with the content, not between retries", () => {
    const less = Q.b2bOrderBody({ ...BREQ, paymentType: "cod", codAmount: 1400000 }), more = Q.b2bOrderBody({ ...BREQ, paymentType: "cod", codAmount: 1600050 });
    expect(less.paymentDetails).toEqual({ method: "COD", amount: 14000, totalDiscount: 1000, otherCharges: 0 });
    expect(more.paymentDetails).toEqual({ method: "COD", amount: 16000.5, totalDiscount: 0, otherCharges: 1000.5 });
    expect(Q.b2bShipmentId("o", less)).toBe(Q.b2bShipmentId("o", less));
    expect(Q.b2bShipmentId("o", less)).not.toBe(Q.b2bShipmentId("o", more));
  });
  it("an unclear booking answer stays pending; a pending AWB is picked up later", async () => {
    for (const rep of [{ throws: true }, err(504, "BOOKING_PENDING"), { json: { success: true, data: { orderId: 900001, status: "Ready To Ship", awbNumber: null, awbStatus: "PENDING" } } }]) {
      const { ctx } = fake({ "/createOrder": created, "/serviceableCourierServices/rate": rates(), "/orderBooking": rep });
      expect(await ad.book(ctx, BREQ)).toMatchObject({ ok: true, value: { awb: null, state: "pending_async", providerOrderRef: "QPB:900001" } });
    }
    const ref = { vishwashipOrderId: "ord_1", providerOrderRef: "QPB:900001" };
    const ready = fake({ "/order/900001": { json: { success: true, data: { status: "Ready To Ship", awbNumber: "77", childAwbNumbers: ["77", "78"], lrn: "LR1" } } } });
    expect(await ad.lookupBooking(ready.ctx, ref)).toMatchObject({ ok: true, value: { awb: "77", state: "confirmed", pieceIds: ["77", "78"], lrNumber: "LR1" } });
    const wait = fake({ "/order/900001": { json: { success: true, data: { status: "Ready To Ship", awbNumber: null } } } });
    expect(await ad.lookupBooking(wait.ctx, ref)).toMatchObject({ ok: true, value: { state: "pending_async" } });
  });
  it("money is released only after the unbooked order is cancelled at QuickPost", async () => {
    const ref = { vishwashipOrderId: "ord_1", providerOrderRef: "QPB:900001" };
    const fresh = { json: { success: true, data: { status: "new" } } };
    const ok = fake({ "/order/900001": fresh, "/cancelOrder": { json: { success: true, data: {} } } });
    expect(await ad.lookupBooking(ok.ctx, ref)).toEqual({ ok: true, value: null });
    const busy = fake({ "/order/900001": fresh, "/cancelOrder": err(409, "ORDER_PROCESSING") });
    expect(await ad.lookupBooking(busy.ctx, ref)).toMatchObject({ ok: true, value: { state: "pending_async" } });
  });
  it("too little balance is refused; a lost answer finds its own booking; a cancelled old order is not reused", async () => {
    const poor = fake({ "/createOrder": created, "/serviceableCourierServices/rate": rates(), "/orderBooking": err(402, "INSUFFICIENT_BALANCE") });
    const r = await ad.book(poor.ctx, BREQ);
    expect(!r.ok && r.error.category).toBe("validation");
    const again = fake({ "/createOrder": { json: { success: true, duplicate: true, data: { orderId: 900001, status: "Ready To Ship" } } }, "/order/900001": booked });
    expect(await ad.book(again.ctx, BREQ)).toMatchObject({ ok: true, value: { awb: "GT123456", state: "confirmed" } });
    expect(again.hits.some((h) => h.path === "/orderBooking")).toBe(false);
    const old = fake({ "/createOrder": (_h, n) => (n === 1 ? { json: { success: true, data: { orderId: 1, status: "Cancelled" } } } : created), "/serviceableCourierServices/rate": rates(), "/orderBooking": booked });
    expect((await ad.book(old.ctx, BREQ)).ok).toBe(true);
    const ids = old.hits.filter((h) => h.path === "/createOrder").map((h) => h.body!.shipmentId);
    expect(new Set(ids).size).toBe(2);
  });
});

describe("QuickPost B2B after booking", () => {
  const ref = { providerOrderRef: "QPB:900001", awb: "GT123456" };
  it("label PDF, pickup, cancel, key test", async () => {
    const { ctx, hits } = fake({ "/generateLabel/900001": { pdf: true }, "/generatePickup": { json: { data: { results: [{ orderId: 900001, success: true, message: "Pickup scheduled" }] } } }, "/cancelOrder": { json: { success: true } }, "/services": { json: { success: true, data: { services: [{ courierServiceName: "Surface Express" }] } } } });
    const l = await ad.label(ctx, ref, "thermal_4x6");
    expect(l.ok && l.value.pdf?.length).toBeGreaterThan(5);
    expect(await ad.schedulePickup(ctx, ref, "2026-12-18")).toEqual({ ok: true, value: { scheduledFor: "2026-12-18" } });
    expect(hits.find((h) => h.path === "/generatePickup")!.body).toEqual({ orderIds: [900001], pickupDate: "2026-12-18" });
    expect(await ad.cancel(ctx, ref)).toEqual({ ok: true, value: { acknowledged: true } });
    expect((await ad.health(ctx)).ok).toBe(true);
    const bad = await ad.health(fake({ "/services": err(401, "API_KEY_INVALID") }).ctx);
    expect(!bad.ok && bad.error.category).toBe("auth");
  });
  it("webhooks: tracking gives events once, details and test events add nothing, anything else is refused", () => {
    const scan = { status: "In Transit", location: "Jaipur Hub", dateTime: "2026-12-18T06:00:00Z", instructions: "Arrived at hub" };
    const r = ad.parseTrackingWebhook!({ event: "shipment.tracking", data: { awbNumber: "77", latest: scan, tracking: [{ status: "Ready To Ship", location: "Delhi", dateTime: "2026-12-17T06:00:00Z" }, scan] } });
    expect(r.ok && r.value[0].events.map((e) => e.status)).toEqual(["pickup_pending", "in_transit"]);
    expect(ad.parseTrackingWebhook!({ event: "shipment.details", data: { awbNumber: "77" } })).toEqual({ ok: true, value: [] });
    expect(ad.parseTrackingWebhook!({ event: "shipment.tracking", test: true, data: { awbNumber: "77", latest: scan } })).toEqual({ ok: true, value: [] });
    expect(ad.parseTrackingWebhook!({ hello: 1 }).ok).toBe(false);
  });
});
