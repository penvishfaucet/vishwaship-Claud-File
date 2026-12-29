import { beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const V = await import("@/server/providers/velocity");
const { hideProviders } = await import("@/server/customer-safe");
const { CARRIER_SPECS, partnerCodeFor } = await import("@/server/carriers/specs");
const { paymentConfig, modeAllowed } = await import("@/server/payment-modes");
const { CARRIER_NATIVE } = await import("@/server/labels/formats");
const { velocityAdapter: vl } = V;

type Hit = { method: string; path: string; body: Record<string, unknown> | null; auth: string | null };
function fakeCtx(handler: (h: Hit) => { status?: number; json: unknown }, config: Record<string, unknown> = {}, accountId = "pa_vl") {
  const hits: Hit[] = [];
  const ctx = {
    accountId, mode: "live", config, secrets: { apiKey: "KEY123" },
    fetch: async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      expect(u.host).toBe("shazam.velocity.in");
      const h: Hit = { method: init.method ?? "GET", path: u.pathname.replace("/custom/api/v1", ""), body: init.body ? JSON.parse(String(init.body)) : null, auth: (init.headers as Record<string, string>)?.authorization ?? null };
      hits.push(h);
      const r = handler(h);
      return new Response(JSON.stringify(r.json), { status: r.status ?? 200 });
    },
  };
  return { ctx: ctx as never, hits };
}

const RATES = {
  status: "SUCCESS",
  result: {
    serviceable_couriers: [
      { carrier_id: "CAR0EPDPJXXL4", carrier_name: "Delhivery Standard", carrier_code: "delhivery", charges: { forward_freight_charges: 85, cod_charges: 25, rto_charges: 85, total_forward_charges: 110 }, platform_fee: 5, expected_delivery: { pickup: "2026-12-04", delivery: "2099-01-01" } },
      { carrier_id: "CARXB1", carrier_name: "XpressBees Standard", charges: { forward_freight_charges: 70, cod_charges: 0, total_forward_charges: 70 } },
      { carrier_id: "", carrier_name: "Broken", charges: { total_forward_charges: 50 } },
    ],
    shipment_details: { dead_weight: 750, volumetric_weight: 1500, applicable_weight: 1500, zone: "B" },
  },
};
const QREQ = { mode: "B2C" as const, direction: "forward" as const, originPincode: "400001", destinationPincode: "110001", paymentType: "cod" as const, codAmount: 250000, declaredValue: 250000,
  packages: [{ count: 1, lengthMm: 250, breadthMm: 200, heightMm: 150, actualWeightGrams: 750 }] };
const BREQ = {
  vishwashipOrderId: "ord_v1", orderNumber: "VS-1", quote: { carrierCode: "delhivery", serviceName: "Delhivery Standard", providerQuoteRef: "velocity:CAR0EPDPJXXL4" },
  mode: "B2C" as const, paymentType: "cod" as const, codAmount: 49900, declaredValue: 49900,
  pickup: { name: "Ravi", mobile: "9876543210", line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand", providerWarehouseRef: "WHYYB5" },
  consignee: { name: "Asha Rani", mobile: "+91 91234 56780", line1: "Flat 4", line2: "Sector 1", pincode: "411001", city: "Pune", state: "Maharashtra" },
  packages: [{ count: 1, lengthMm: 200, breadthMm: 150, heightMm: 100, actualWeightGrams: 500 }], products: [{ name: "Shoes", sku: "SH-1", qty: 1, unitPrice: 49900 }],
};

beforeEach(() => V._resetVelocityAuth());

describe("Velocity registration", () => {
  it("is a B2C aggregator on the approved host, prepaid + COD (no FOD), 4×6 label, partner code, name hidden from customers", () => {
    expect(CARRIER_SPECS.velocity).toMatchObject({ adapter: "velocity", route: "aggregator", services: ["B2C"], build: "implemented", sandbox: false, hosts: { live: ["shazam.velocity.in"] } });
    expect(CARRIER_SPECS.velocity.fields.map((f) => f.key)).toEqual(["apiKey", "webhookToken"]);
    expect(CARRIER_SPECS.velocity.fields.every((f) => f.secret)).toBe(true);
    expect(partnerCodeFor("velocity", { service: "B2C" })).toBe("VIVL001B2C");
    const pay = paymentConfig({ configPublic: {} } as never, vl);
    expect(modeAllowed(pay, "cod").ok).toBe(true);
    expect(modeAllowed(pay, "fod").ok).toBe(false);
    expect(CARRIER_NATIVE.velocity).toEqual(["thermal_4x6"]);
    expect(vl.implemented).toEqual(expect.arrayContaining(["authenticate", "health", "warehouse_sync", "serviceability", "quote", "book", "label", "track", "cancel", "ndr", "reconciliation", "inbound_events"]));
    expect(vl.implemented).not.toContain("pickup"); // Velocity schedules pickup itself at AWB assignment
    expect(hideProviders("Velocity rejected: see https://shazam.velocity.in/custom/api/v1/rates")).toBe("Courier partner rejected: see courier partner");
  });
});

describe("Velocity rates", () => {
  it("asks /rates in grams / cm / rupees, splits COD charge and platform fee, keeps the applicable weight", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: RATES }));
    const r = await vl.quote(ctx, QREQ as never);
    if (!r.ok) throw new Error(r.error.message);
    expect(hits[0]).toMatchObject({ method: "POST", path: "/rates", auth: "Bearer KEY123" });
    expect(hits[0].body).toEqual({ journey_type: "forward", origin_pincode: "400001", destination_pincode: "110001", dead_weight: 750, length: 25, width: 20, height: 15, payment_method: "cod", shipment_value: 2500 });
    expect(r.value).toHaveLength(2);
    expect(r.value[0]).toMatchObject({
      provider: "velocity", carrierCode: "delhivery", serviceName: "Delhivery Standard", taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: 1500, providerQuoteRef: "velocity:CAR0EPDPJXXL4",
      components: [{ code: "freight", amount: 8500 }, { code: "cod_fee", amount: 2500 }, { code: "other", label: "Platform fee", amount: 500 }],
    });
  });
  it("honours the carrier allow-list and GST basis; stays out of B2B, FOD, reverse and multi-box", async () => {
    const { ctx } = fakeCtx(() => ({ json: RATES }), { courierIds: ["CARXB1"], gstTreatment: "inclusive" });
    const r = await vl.quote(ctx, { ...QREQ, paymentType: "prepaid", codAmount: 0 } as never);
    expect(r.ok && r.value.map((q) => [q.providerQuoteRef, q.taxInclusive])).toEqual([["velocity:CARXB1", true]]);
    for (const req of [{ ...QREQ, mode: "B2B" }, { ...QREQ, paymentType: "fod" }, { ...QREQ, direction: "reverse" }, { ...QREQ, packages: [{ ...QREQ.packages[0], count: 2 }] }]) {
      const x = await vl.quote(ctx, req as never);
      expect(x.ok && x.value).toEqual([]);
    }
  });
  it("never offers a rate without a carrier id or a positive charge", () => {
    expect("error" in V.parseVelocityRate({ carrier_name: "X", charges: { total_forward_charges: 10 } }, { cod: false, gstTreatment: "exclusive", actualGrams: 1, applicableGrams: 0 })).toBe(true);
    expect("error" in V.parseVelocityRate({ carrier_id: "C", charges: { total_forward_charges: 0 } }, { cod: false, gstTreatment: "exclusive", actualGrams: 1, applicableGrams: 0 })).toBe(true);
  });
  it("charges the total when the parts do not add up to it (never less than Velocity bills)", () => {
    const p = V.parseVelocityRate({ carrier_id: "C", carrier_name: "DTDC", charges: { forward_freight_charges: 50, cod_charges: 10, total_forward_charges: 80 } }, { cod: true, gstTreatment: "exclusive", actualGrams: 500, applicableGrams: 0 });
    if ("error" in p) throw new Error(p.error);
    expect(p.quote.components.reduce((t, c) => t + c.amount, 0)).toBe(8000);
  });
  it("falls back to the bare key once when Bearer is refused, and remembers it", async () => {
    const { ctx, hits } = fakeCtx((h) => (h.auth === "KEY123" ? { json: RATES } : { status: 401, json: { message: "Unauthorized" } }), {}, "pa_bare");
    expect((await vl.quote(ctx, QREQ as never)).ok).toBe(true);
    expect((await vl.quote(ctx, QREQ as never)).ok).toBe(true);
    expect(hits.map((h) => h.auth)).toEqual(["Bearer KEY123", "KEY123", "KEY123"]);
  });
  it("a refused key is an auth error, not a rate", async () => {
    const { ctx } = fakeCtx(() => ({ status: 401, json: { message: "Unauthorized" } }), {}, "pa_bad");
    const r = await vl.quote(ctx, QREQ as never);
    expect(!r.ok && r.error.category).toBe("auth");
  });
});

describe("Velocity booking", () => {
  it("forward-order (our order id, kg / cm, COD) → forward-order-shipment with the quoted carrier → AWB, pickup scheduled", async () => {
    const { ctx, hits } = fakeCtx((h) => {
      if (h.path === "/shipments") return { json: { data: [], meta: { total: 0 } } };
      if (h.path === "/forward-order") return { json: { status: 1, payload: { order_created: 1, awb_generated: 0, shipment_id: "SHIXRE1ER7BQI", order_id: "ORDBJSDAMG9YN" } } };
      if (h.path === "/forward-order-shipment") return { json: { status: 1, payload: { awb_generated: 1, label_generated: 1, pickup_generated: 1, awb_code: "34812010700125", courier_name: "Delhivery Standard", label_url: "https://x/l.pdf" } } };
      return { status: 404, json: {} };
    });
    const r = await vl.book(ctx, BREQ as never);
    if (!r.ok) throw new Error(r.error.message);
    expect(r.value).toMatchObject({ providerOrderRef: "ORDBJSDAMG9YN/SHIXRE1ER7BQI", awb: "34812010700125", state: "confirmed", labelAvailable: true, pickupScheduled: true });
    const create = hits.find((h) => h.path === "/forward-order")!.body!;
    expect(create).toMatchObject({ order_id: "ord_v1", warehouse_id: "WHYYB5", payment_method: "COD", cod_collectible: 499, billing_phone: "9123456780", billing_pincode: "411001", weight: 0.5, length: 20, breadth: 15, height: 10 });
    expect(hits.find((h) => h.path === "/forward-order-shipment")!.body).toEqual({ shipment_id: "SHIXRE1ER7BQI", carrier_id: "CAR0EPDPJXXL4" });
    expect(hits.filter((h) => h.path === "/forward-order")).toHaveLength(1); // one order, one charge
  });
  it("an order already created by an earlier, uncertain try is reused — never a second order", async () => {
    const { ctx, hits } = fakeCtx((h) => {
      if (h.path === "/shipments") return { json: { data: [{ id: "SH1", attributes: { status: "pending", order: { id: "ORD1", display_id: "ord_v1" } } }] } };
      if (h.path === "/forward-order-shipment") return { json: { status: 1, payload: { awb_code: "AWB9", pickup_generated: 1 } } };
      return { status: 500, json: {} };
    });
    const r = await vl.book(ctx, BREQ as never);
    expect(r.ok && r.value.awb).toBe("AWB9");
    expect(hits.some((h) => h.path === "/forward-order")).toBe(false);
  });
  it("a timeout while creating is ambiguous (looked up before any retry); a refused courier is a clear error", async () => {
    const t = fakeCtx((h) => (h.path === "/shipments" ? { json: { data: [] } } : { status: 503, json: {} }));
    const r1 = await vl.book(t.ctx, BREQ as never);
    expect(!r1.ok && r1.error.category).toBe("ambiguous");
    const n = fakeCtx((h) => h.path === "/shipments" ? { json: { data: [] } } : h.path === "/forward-order" ? { json: { status: 1, payload: { shipment_id: "S", order_id: "O" } } } : { status: 422, json: { message: "Courier not serviceable" } });
    const r2 = await vl.book(n.ctx, BREQ as never);
    expect(!r2.ok && r2.error).toMatchObject({ category: "validation" });
    expect(!r2.ok && r2.error.message).toMatch(/not serviceable/);
  });
  it("COD above the order value and a taxed product still add up (Bloom & Grow, 29 Dec 2026)", async () => {
    const book = async (over: object) => {
      const { ctx, hits } = fakeCtx((h) => h.path === "/shipments" ? { json: { data: [] } } : h.path === "/forward-order" ? { json: { status: 1, payload: { shipment_id: "S", order_id: "O" } } } : { json: { status: 1, payload: { awb_code: "A1" } } });
      expect((await vl.book(ctx, { ...BREQ, ...over } as never)).ok).toBe(true);
      return hits.find((h) => h.path === "/forward-order")!.body as { order_items: Array<{ units: number; selling_price: number }>; sub_total: number; cod_collectible: number };
    };
    const sum = (b: { order_items: Array<{ units: number; selling_price: number }> }) => Math.round(b.order_items.reduce((t, x) => t + x.units * x.selling_price, 0) * 100) / 100;
    const taxed = { products: [{ name: "JEWELRY", qty: 1, unitPrice: 67000, hsn: "7117", taxBps: 300, lineTotal: 69010 }], declaredValue: 69010 };
    const b = await book({ ...taxed, codAmount: 77000 });
    expect(b).toMatchObject({ sub_total: 770, cod_collectible: 770 });
    expect(b.order_items.map((x) => x.selling_price)).toEqual([690.1, 79.9]);
    expect(sum(b)).toBe(770);
    // part already paid: the value stays, only the balance is collected
    const part = await book({ ...taxed, codAmount: 20000 });
    expect(part).toMatchObject({ sub_total: 690.1, cod_collectible: 200 });
    expect(part.order_items).toHaveLength(1);
    const pre = await book({ ...taxed, paymentType: "prepaid", codAmount: 0 });
    expect(pre).toMatchObject({ sub_total: 690.1, cod_collectible: 0, payment_method: "PREPAID" });
  });
  it("a refusal shows the courier partner's own reason, never a bare HTTP 400, and keeps the reply for the audit log", async () => {
    const refuse = async (json: unknown) => {
      const { ctx } = fakeCtx((h) => (h.path === "/shipments" ? { json: { data: [] } } : { status: 400, json }));
      const r = await vl.book(ctx, BREQ as never);
      if (r.ok) throw new Error("booked");
      expect(r.error.category).toBe("validation");
      return r.error;
    };
    expect((await refuse({ errors: { billing_phone: ["is invalid"] } })).message).toBe("billing phone is invalid");
    expect((await refuse({ error: { code: 12, message: "COD is above the order value" } })).message).toBe("COD is above the order value");
    expect((await refuse({ errors: [{ field: "sub_total", message: "does not match" }] })).message).toBe("sub total does not match");
    const none = await refuse({ status: 0, odd: 7 });
    expect(none.message).toMatch(/without giving a reason \(HTTP 400\)/);
    expect(none.detail).toBe('{"status":0,"odd":7}');
  });
  it("refuses a quote without a Velocity carrier, an unregistered pickup, FOD and multi-box", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: {} }));
    for (const b of [{ ...BREQ, quote: { ...BREQ.quote, providerQuoteRef: "shiprocket:10" } }, { ...BREQ, pickup: { ...BREQ.pickup, providerWarehouseRef: undefined } }, { ...BREQ, paymentType: "fod" }, { ...BREQ, packages: [{ ...BREQ.packages[0], count: 2 }] }]) {
      const r = await vl.book(ctx, b as never);
      expect(!r.ok && r.error.category).toBe("validation");
    }
    expect(hits).toHaveLength(0);
  });
});

describe("Velocity tracking", () => {
  const TRACK = (status: string) => ({ result: { "AWB1": { tracking_data: {
    track_status: 1, shipment_status: status, label_url: "https://s3.x/label.pdf", track_url: "https://shipfastt.in/track/AWB1",
    shipment_track: [{ awb_code: "AWB1", courier_name: "Delhivery Standard", current_status: "Delivered", weight: 0.3 }],
    shipment_track_activities: [
      { date: "2026-12-01 10:00:00", activity: "PICKED UP", location: "Delhi" },
      { date: "2026-12-02 09:00:00", activity: "OUT FOR DELIVERY", location: "Pune" },
    ] } } } });
  it("maps the authoritative shipment_status; scans become events in IST", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: TRACK("out_for_delivery") }));
    const r = await vl.track(ctx, "AWB1");
    if (!r.ok) throw new Error(r.error.message);
    expect(hits[0]).toMatchObject({ path: "/order-tracking", body: { awbs: ["AWB1"] } });
    expect(r.value.status).toBe("out_for_delivery");
    expect(r.value.events.map((e) => [e.status, e.occurredAt])).toEqual([["picked_up", "2026-12-01T04:30:00.000Z"], ["out_for_delivery", "2026-12-02T03:30:00.000Z"]]);
    expect(r.value.chargedWeightGrams).toBeUndefined(); // tracking weight has no unit: never used for discrepancies
  });
  it("every documented status maps; unknown text never moves a shipment forward", () => {
    const m = V.mapVelocityStatus;
    expect([m("pending"), m("ready_for_pickup"), m("pickup_scheduled"), m("not_picked"), m("in_transit"), m("out_for_delivery"), m("delivered")])
      .toEqual(["booked", "pickup_pending", "pickup_pending", "pickup_pending", "in_transit", "out_for_delivery", "delivered"]);
    expect([m("ndr_raised"), m("need_attention"), m("reattempt_delivery"), m("cancelled"), m("rejected"), m("lost")]).toEqual(["ndr", "ndr", "ndr", "cancelled", "cancelled", "lost"]);
    expect([m("rto_initiated"), m("rto_in_transit"), m("rto_need_attention"), m("rto_delivered"), m("rto_lost")]).toEqual(["rto_initiated", "rto_in_transit", "rto_in_transit", "rto_delivered", "lost"]);
    expect([m("return_in_transit"), m("return_delivered"), m("return_cancelled")]).toEqual(["reverse_in_transit", "reverse_delivered", "cancelled"]);
    expect([m("PICKED UP"), m("OUT FOR DELIVERY"), m("DELIVERED")]).toEqual(["picked_up", "out_for_delivery", "delivered"]);
    expect([m("externally_fulfilled"), m("others"), m("Shipment info received"), m("")]).toEqual(["booked", "booked", "booked", "booked"]);
  });
  it("label = the pre-signed label_url from tracking", async () => {
    const { ctx } = fakeCtx(() => ({ json: TRACK("in_transit") }));
    const r = await vl.label(ctx, { providerOrderRef: "O/S", awb: "AWB1" }, "thermal_4x6");
    expect(r.ok && r.value.url).toBe("https://s3.x/label.pdf");
  });
  it("courier re-weigh: only when switched on, after pickup, and only with a stated unit", async () => {
    const shipments = { data: [{ id: "S", attributes: { tracking_number: "AWB1", applied_weight: { value: 1250, metric_unit: "g" } } }] };
    const off = fakeCtx((h) => (h.path === "/shipments" ? { json: shipments } : { json: TRACK("in_transit") }));
    expect((await vl.track(off.ctx, "AWB1")).ok && off.hits.some((h) => h.path === "/shipments")).toBe(false);
    const on = fakeCtx((h) => (h.path === "/shipments" ? { json: shipments } : { json: TRACK("in_transit") }), { useAppliedWeight: true });
    const r = await vl.track(on.ctx, "AWB1");
    expect(r.ok && r.value.chargedWeightGrams).toBe(1250);
    const early = fakeCtx((h) => (h.path === "/shipments" ? { json: shipments } : { json: TRACK("pickup_scheduled") }), { useAppliedWeight: true });
    const e = await vl.track(early.ctx, "AWB1");
    expect(e.ok && e.value.chargedWeightGrams).toBeUndefined();
    expect(V.appliedGrams({ attributes: { applied_weight: { value: 1.2, metric_unit: "kg" } } })).toBe(1200);
    expect(V.appliedGrams({ attributes: { applied_weight: { value: 1.2 } } })).toBeNull();
  });
  it("parses the status_change webhook", () => {
    const r = V.parseVelocityWebhook({ event: "status_change", event_id: "e1", event_timestamp: "2026-04-15T10:58:47+05:30", data: { tracking_number: "AWB1", status: "delivered", sub_status: "delivered_to_customer", shipment_type: "forward" } });
    expect(r.ok && r.value).toEqual([{ awb: "AWB1", events: [{ status: "delivered", rawStatus: "delivered", occurredAt: "2026-04-15T05:28:47.000Z", remark: "delivered_to_customer" }] }]);
    expect(V.parseVelocityWebhook({ event: "x", data: {} }).ok).toBe(false);
  });
});

describe("Velocity cancel, NDR, warehouse, COD", () => {
  it("cancels by AWB; without an AWB it says so instead of pretending", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: { message: "Bulk Shipment cancellation is in progress." } }));
    expect((await vl.cancel(ctx, { providerOrderRef: "O/S", awb: "AWB1" })).ok).toBe(true);
    expect(hits[0]).toMatchObject({ path: "/cancel-order", body: { awbs: ["AWB1"] } });
    const r = await vl.cancel(ctx, { providerOrderRef: "O/S", awb: null });
    expect(!r.ok && r.error.category).toBe("validation");
  });
  it("re-attempt (with new address / phone) and RTO go to the documented endpoints", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: { success: true, message: "ok", data: {} } }));
    expect((await vl.ndrAction(ctx, { awb: "AWB1" }, { kind: "update_address", payload: { line1: "123 New Street", mobile: "9876543210" } })).ok).toBe(true);
    expect((await vl.ndrAction(ctx, { awb: "AWB1" }, { kind: "rto" })).ok).toBe(true);
    expect(hits[0]).toMatchObject({ path: "/reattempt", body: { awb: "AWB1", updated_address: { address_line: "123 New Street" }, updated_phone_number: "+919876543210" } });
    expect(hits[1]).toMatchObject({ path: "/initiate-rto", body: { awb: "AWB1" } });
  });
  it("registers a pickup address and returns Velocity's warehouse_id", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: { status: "SUCCESS", payload: { warehouse_id: "WH66DU" } } }));
    const r = await vl.registerWarehouse!(ctx, { code: "W1", label: "Main", contactName: "Ravi", mobile: "+91 98765 43210", line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand" });
    expect(r.ok && r.value.ref).toBe("WH66DU");
    expect(hits[0].body).toMatchObject({ name: "VS-W1", phone_number: "9876543210", address_attributes: { zip: "249402", country: "India" } });
    const bad = fakeCtx(() => ({ json: { status: "ERROR", message: "Validation failed: Phone number is invalid" } }));
    const e = await vl.registerWarehouse!(bad.ctx, { code: "W1", label: "Main", contactName: "Ravi", mobile: "1", line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand" });
    expect(!e.ok && e.error.message).toMatch(/Phone number is invalid/);
  });
  it("reads COD remittance (UTR only when paid) and shipping charges", async () => {
    const { ctx } = fakeCtx((h) => h.path === "/cod-remittance"
      ? { json: { data: [{ tracking_number: "AWB1", delivery_date: "2026-07-20", cod_amount: 499.0, remittance_date: "2026-07-29", utr_no: "UTR1" }, { tracking_number: "P1", error: "AWB P1 is a prepaid order." }] } }
      : { json: { data: [{ tracking_number: "AWB1", charges: [{ event_type: "shipment_debit", transaction_type: "debit", amount_without_gst: 85.5, amount_with_gst: 100.89 }, { event_type: "platform_fee", transaction_type: "debit", amount_without_gst: 5, amount_with_gst: 5.9 }, { event_type: "shipment_rto_debit", transaction_type: "debit", amount_without_gst: 29, amount_with_gst: 34.22 }] }] } });
    const c = await V.velocityCodRemittance(ctx, ["AWB1", "P1"]);
    expect(c.ok && c.value).toEqual([{ awb: "AWB1", codPaise: 49900, deliveredOn: "2026-07-20", remittanceDate: "2026-07-29", utr: "UTR1" }, { awb: "P1", codPaise: 0, deliveredOn: null, remittanceDate: null, utr: null, error: "AWB P1 is a prepaid order." }]);
    const s = await V.velocityShippingCharges(ctx, ["AWB1"]);
    expect(s.ok && s.value[0]).toMatchObject({ awb: "AWB1", debitPreTaxPaise: 11950, creditPreTaxPaise: 0, rto: [{ event: "shipment_rto_debit", prePaise: 2900, at: null }] });
  });
});
