import { beforeEach, describe, expect, it } from "vitest";
import {
  _resetIndiaPostTokens, indiaPostAdapter, mapIndiaPostEvent, parseIndiaPostTariff, parseIndiaPostTrack, parseIndiaPostWebhook,
  parseSeries, pickOffice, productsFor, s10Barcode, s10CheckDigit, tariffQuery,
} from "@/server/providers/indiapost";
import type { ProviderContext, QuoteRequest } from "@/server/providers/types";

const req: QuoteRequest = { mode: "B2C", originPincode: "400001", destinationPincode: "110001", paymentType: "prepaid", packages: [{ count: 1, lengthMm: 300, breadthMm: 210, heightMm: 5, actualWeightGrams: 250 }] };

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
    expect(q).toContain("product-code=SP&weight=250&source-pincode=400001&destination-pincode=110001&length=30&width=21&height=0.5");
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

  it("bulk tracking reply", () => {
    const t = parseIndiaPostTrack({ success: true, data: [{ booking_details: { article_number: "RK775227016IN" }, tracking_details: [
      { date: "2026-09-07T12:56:46.613Z", event: "Taken out for delivery", office: "Kalanjoor SO", rts: false },
      { date: "2026-09-05T23:24:16.038Z", event: "Item Booked", office: "Changanacherry HO", rts: false },
    ], del_status: { del_status: "not delivered" } }] }, "RK775227016IN");
    expect(t?.status).toBe("out_for_delivery");
    expect(t?.events[0].status).toBe("picked_up");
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

  it("a rejected login is an auth error", async () => {
    const c = ctx(() => json({ success: false, message: "Invalid credentials" }, 401));
    const r = await indiaPostAdapter.health(c);
    expect(!r.ok && r.error.category).toBe("auth");
  });
});
