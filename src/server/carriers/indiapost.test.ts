import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  _resetIndiaPostTokens, addressLines, articleFor, indiaPostAdapter, mapIndiaPostEvent, parseIndiaPostTariff, parseIndiaPostTrack, parseIndiaPostWebhook,
  parseSeries, pickOffice, productsFor, s10Barcode, s10CheckDigit, tariffQuery,
} from "@/server/providers/indiapost";
import type { BookRequest, ProviderContext, QuoteRequest } from "@/server/providers/types";

const req: QuoteRequest = { mode: "B2C", originPincode: "400001", destinationPincode: "110001", paymentType: "prepaid", packages: [{ count: 1, lengthMm: 300, breadthMm: 210, heightMm: 5, actualWeightGrams: 250 }] };

vi.mock("@/server/providers/indiapost-barcodes", () => ({ allocateIndiaPostBarcode: async () => ({ ok: true, value: s10Barcode("ET", 21433001) }) }));

describe("India Post helpers", () => {
  it("S10 check digit (UPU)", () => {
    // RR473124829GB is the UPU S10 worked example: serial 47312482 → check digit 9
    expect(s10CheckDigit("47312482")).toBe(9);
    expect(s10Barcode("ET", 21433001)).toMatch(/^ET21433001\dIN$/);
    expect(parseSeries("ET21433001XIN")).toEqual({ prefix: "ET", serial: 21433001 });
    expect(parseSeries("et21434000")).toEqual({ prefix: "ET", serial: 21434000 });
    expect(parseSeries("E2143")).toBeNull();
  });

  it("tariff query uses grams, cm and the documented parameter names", () => {
    const q = tariffQuery("SP", req);
    expect(q.startsWith("/v1/speed-post/tariffs?")).toBe(true);
    expect(q).toContain("product-code=SP&weight=250&source-pincode=400001&destination-pincode=110001&length=30&width=21&height=1");
    expect(tariffQuery("BP", req)).toContain("/v1/business-parcel-tariff/calculate?product-code=BP");
  });

  it("Speed Post sample reply → pre-tax 130 (72 + 58 VAS), GST added by Vishwaship", () => {
    const q = parseIndiaPostTariff("SP", { success: true, base_tariff: 72, vas_charges: 58, cgst: 12, sgst: 12, total_tax: 24, final_amount: 154, chargeable_weight: 250 }, 250);
    if ("error" in q) throw new Error(q.error);
    expect(q.components.reduce((t, c) => t + c.amount, 0)).toBe(13000);
    expect(q.taxInclusive).toBe(false);
    expect(q.carrierName).toBe("India Post");
    expect(q.providerQuoteRef).toBe("indiapost:SP");
  });

  it("24 hr reply: discounted price is used (final − tax), not base_tariff", () => {
    const q = parseIndiaPostTariff("24_SPEEDPOST_DOC", { price: 144, vas_charges: { INSVAL: 16 }, base_tariff: 160, total_tax: 28, final_amount: 188, assured_delivery_day: "2099-01-01" }, 100);
    if ("error" in q) throw new Error(q.error);
    expect(q.components.reduce((t, c) => t + c.amount, 0)).toBe(16000);
  });

  it("products by weight", () => {
    expect(productsFor(400, false)).toEqual(["SP", "BP"]);
    expect(productsFor(400, true)).toEqual(["SP", "BP", "24_SPEEDPOST_DOC", "48_SPEEDPOST_DOC", "24_SPP_PARSPL"]);
    expect(productsFor(2000, true)).toEqual(["SP", "BP", "24_SPP_PARSPL"]);
    expect(productsFor(40_000, false)).toEqual([]);
  });

  it("office pick follows the guide (delivery office, not BPO)", () => {
    expect(pickOffice([
      { office_id: "21661267", office_type_code: "SPO", delivery_office_flag: false },
      { office_id: "21360043", office_type_code: "HPO", office_name: "Mysuru H.O", delivery_office_flag: true },
    ])).toBe("21360043");
    expect(pickOffice([{ office_id: "1", office_type_code: "BPO", delivery_office_flag: true }])).toBeNull();
  });

  it("event mapping never moves forward on unknown text", () => {
    expect(mapIndiaPostEvent("Item Booked")).toBe("picked_up");
    expect(mapIndiaPostEvent("Pickup Request Raised")).toBe("pickup_pending");
    expect(mapIndiaPostEvent("Bag Received")).toBe("in_transit");
    expect(mapIndiaPostEvent("Item received at Destination")).toBe("at_delivery_center");
    expect(mapIndiaPostEvent("Taken out for delivery")).toBe("out_for_delivery");
    expect(mapIndiaPostEvent("Item Kept on Hold Intimation Delivered")).toBe("ndr");
    expect(mapIndiaPostEvent("Item Delivered")).toBe("delivered");
    expect(mapIndiaPostEvent("Item Dispatched", true)).toBe("rto_in_transit");
    expect(mapIndiaPostEvent("something new")).toBe("booked");
  });

  it("every event listed in the document of 14.10.2026", () => {
    const want: Record<string, string> = {
      "Pickup Request Raised": "pickup_pending", "Pickup Assigned": "pickup_pending", "Item Pickup Cancelled": "pickup_pending", "Item Pickedup": "picked_up",
      "Item inducted": "picked_up", "Item Booked": "picked_up", "Item bagged": "in_transit", "Item Dispatched": "in_transit", "Bag Dispatch": "in_transit",
      "Bag Received": "in_transit", "Item Received": "in_transit", "Item received at Destination": "at_delivery_center", "Item Invoiced": "out_for_delivery",
      "Taken out for delivery": "out_for_delivery", "Item Kept on Hold": "ndr", "Item Redirected": "in_transit", "Item Returned to Sender": "rto_in_transit",
      "Item Delivered(Addressee)": "delivered", "Item Delivered (Addressee)": "delivered", "Item Delivered(Sender)": "rto_delivered",
    };
    for (const [event, status] of Object.entries(want)) expect([event, mapIndiaPostEvent(event)]).toEqual([event, status]);
    expect(mapIndiaPostEvent("Item Delivered(Addressee)", true)).toBe("rto_delivered");
    // a remark never turns a known event into another one
    expect(mapIndiaPostEvent("Item Delivered(Addressee)", false, "refused earlier")).toBe("delivered");
  });

  it("webhook: a cancelled pickup visit is not a cancelled parcel, a delivery is a delivery", () => {
    const one = (event_code: string, event_description: string) => {
      const r = parseIndiaPostWebhook({ article_number: "AW784699994IN", event_code, event_description, event_date: "2025-11-09", event_time: "08:37:52" });
      return r.ok && r.value[0].events[0].status;
    };
    expect(one("Cancelled", "Item Pickup Cancelled")).toBe("pickup_pending");
    expect(one("ITEM_DELIVERY", "Item Delivered(Addressee)")).toBe("delivered");
    expect(one("ITEM_DELIVERY", "Item Delivered(Sender)")).toBe("rto_delivered");
  });

  it("sizes: longest side first, documents and parcels within India Post's limits", () => {
    const p = (l: number, b: number, h: number, g: number) => ({ count: 1, lengthMm: l, breadthMm: b, heightMm: h, actualWeightGrams: g });
    expect(articleFor("SP", p(300, 210, 5, 250))).toEqual({ type: "SP_INLAND_DOC", doc: true });
    expect(articleFor("SP", p(300, 210, 50, 250))).toHaveProperty("error");
    expect(articleFor("BP", p(300, 210, 50, 250))).toEqual({ type: "BUSINESS_PARCEL", doc: false });
    expect(articleFor("SP", p(50, 100, 200, 900))).toEqual({ type: "SP_INLAND_PARCEL", doc: false });
    expect(articleFor("BP", p(100, 100, 100, 900))).toHaveProperty("error");
    expect(articleFor("SP", p(1600, 100, 100, 900))).toHaveProperty("error");
  });

  it("address: nothing is cut, too long is refused", () => {
    expect(addressLines("12 Main Road", "Near Temple")).toEqual(["12 Main Road, Near Temple", "", ""]);
    const long = Array.from({ length: 30 }, (_, i) => `word${i}`).join(" ");
    const l = addressLines(long)!;
    expect(l.filter(Boolean).join(" ")).toBe(long);
    expect(l.every((x) => x.length <= 80)).toBe(true);
    expect(addressLines("x".repeat(241))).toBeNull();
  });

  it("bulk tracking reply", () => {
    const t = parseIndiaPostTrack({ success: true, data: [{ booking_details: { article_number: "RK775227016IN" }, tracking_details: [
      { date: "2026-09-07T12:56:46.613Z", event: "Taken out for delivery", office: "Kalanjoor SO", rts: false },
      { date: "2026-09-05T23:24:16.038Z", event: "Item Booked", office: "Changanacherry HO", rts: false },
    ], del_status: { del_status: "not delivered" } }] }, "RK775227016IN");
    expect(t?.status).toBe("out_for_delivery");
    expect(t?.events[0].status).toBe("picked_up");
    // 23:24:16 is Indian time (booked_on in the same sample: 23:24:16+05:30)
    expect(t?.events[0].occurredAt).toBe("2026-09-05T17:54:16.038Z");
  });

  it("webhook payload", () => {
    const r = parseIndiaPostWebhook({ article_number: "AW784699994IN", event_code: "BAG_CLOSE", event_description: "Bag Close", event_date: "2025-11-09", event_time: "08:37:52", event_office_name: "KADUGODI BNPL CENTRE" });
    expect(r.ok && r.value[0].awb).toBe("AW784699994IN");
    expect(r.ok && r.value[0].events[0].status).toBe("in_transit");
    expect(r.ok && r.value[0].events[0].occurredAt).toBe("2025-11-09T03:07:52.000Z");
  });
});

describe("India Post adapter (mocked API)", () => {
  beforeEach(() => _resetIndiaPostTokens());
  const ctx = (handler: (url: string, init: RequestInit) => Response): ProviderContext & { calls: string[] } => {
    const calls: string[] = [];
    return { calls, accountId: "a1", mode: "test", config: {}, secrets: { username: "u", password: "p" }, fetch: async (url, init) => { calls.push(url); return handler(url, init); } };
  };
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { "content-type": "application/json" } });

  it("logs in once, sends the bearer token and returns Speed Post + Business Parcel", async () => {
    const c = ctx((url, init) => {
      if (url.endsWith("/v1/access/login")) return json({ success: true, data: { access_token: "T1", expires_in: 900 } });
      expect((init.headers as Record<string, string>).authorization).toBe("Bearer T1");
      if (url.includes("speed-post")) return json({ success: true, base_tariff: 72, vas_charges: 0, total_tax: 13, final_amount: 85 });
      return json({ success: true, base_tariff: 70, vas_charges: {}, total_tax: 12.6, final_amount: 82.6 });
    });
    const r = await indiaPostAdapter.quote(c, req);
    expect(r.ok && r.value.map((q) => q.serviceName)).toEqual(["Speed Post", "Business Parcel"]);
    expect(c.calls.filter((u) => u.endsWith("/login")).length).toBe(1);
    expect(c.calls[0]).toBe("https://test.cept.gov.in/beextcustomer/v1/access/login");
  });

  it("COD and multi-box are not quoted", async () => {
    const c = ctx(() => json({}));
    expect(await indiaPostAdapter.quote(c, { ...req, paymentType: "cod", codAmount: 10000 })).toEqual({ ok: true, value: [] });
    expect(await indiaPostAdapter.quote(c, { ...req, packages: [{ ...req.packages[0], count: 2 }] })).toEqual({ ok: true, value: [] });
  });

  const address = { name: "Test Sender", mobile: "9876543210", line1: "12 Main Road", pincode: "400001", city: "Mumbai", state: "Maharashtra" };
  const booking = {
    vishwashipOrderId: "o1", orderNumber: "1", quote: { carrierCode: "india-post", serviceName: "Business Parcel", providerQuoteRef: "indiapost:BP" }, mode: "B2C", paymentType: "prepaid",
    codAmount: 0, declaredValue: 50000, pickup: address, consignee: { ...address, pincode: "110001", city: "Delhi", state: "Delhi" }, packages: [{ count: 1, lengthMm: 100, breadthMm: 200, heightMm: 50, actualWeightGrams: 900 }], products: [],
  } as unknown as BookRequest;
  const fields = { customerId: "3000064781", contractSpeedPost: "41585456", dropoffOfficeId: "21260024", barcodeFrom: "ET21433001", barcodeTo: "ET21434000" };

  it("books with the shared sandbox contract, longest side first", async () => {
    let sent: Record<string, unknown> = {};
    const c = ctx((url, init) => {
      if (url.endsWith("/v1/access/login")) return json({ success: true, data: { access_token: "T1", expires_in: 36000 } });
      sent = JSON.parse(String(init.body)).articles[0];
      return json({ success: true, mail_booking_dom_id: 1, valid_articles: [{ barcode_no: sent.barcode_no, calculated_tariff: 70 }], error_articles: [] });
    });
    c.config = { accountFields: { test: fields } };
    const r = await indiaPostAdapter.book(c, booking);
    expect(r.ok && r.value.awb).toBe(s10Barcode("ET", 21433001));
    expect(sent).toMatchObject({ contract_id: "41585456", article_type: "BUSINESS_PARCEL", shape_of_article: "NROL", length: 20, breadth_diameter: 10, height: 5 });
    c.mode = "live"; // production never borrows another product's contract
    c.config = { accountFields: { live: fields } };
    const live = await indiaPostAdapter.book(c, booking);
    expect(!live.ok && live.error.message).toContain("contract id for Business Parcel");
  });

  it("a wrong mobile number is refused before a barcode is used", async () => {
    const c = ctx(() => json({}));
    c.config = { accountFields: { test: fields } };
    const r = await indiaPostAdapter.book(c, { ...booking, consignee: { ...booking.consignee, mobile: "1234567890" } });
    expect(!r.ok && r.error.message).toContain("receiver mobile");
    expect(c.calls).toEqual([]);
  });

  it("a rejected login is an auth error", async () => {
    const c = ctx(() => json({ success: false, message: "Invalid credentials" }, 401));
    const r = await indiaPostAdapter.health(c);
    expect(!r.ok && r.error.category).toBe("auth");
  });
});
