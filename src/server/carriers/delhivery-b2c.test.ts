import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BookRequest, ProviderContext, QuoteRequest } from "@/server/providers/types";

vi.mock("server-only", () => ({}));
const { delhiveryB2cAdapter: dl, delhiveryTime, mapB2cStatus, _resetDelhiveryB2c } = await import("@/server/providers/delhivery-b2c");
const { b2cCharges } = await import("@/server/providers/delhivery-common");
const { ALL_ELIGIBLE_COMPONENT_RULES, pickMarkup, priceQuote } = await import("@/server/pricing/engine");

const COST = [{ charge_DL: 40, charge_FS: 5, charge_COD: 0, charge_RTO: 0, gross_amount: 45, total_amount: 53.1, zone: "D", charged_weight: 500 }];
const pin = (o: Record<string, unknown> = {}) => ({ delivery_codes: [{ postal_code: { pin: 1, pre_paid: "Y", cod: "Y", cash: "Y", pickup: "Y", remarks: "", ...o } }] });
type Route = (url: string, init: RequestInit) => unknown;
function server(over: { dest?: unknown; origin?: unknown; cost?: Route } = {}) {
  const calls: Array<{ url: string; body: string }> = [];
  const fetch = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, body: String(init.body ?? "") });
    const out = url.includes("filter_codes=249401") ? over.origin ?? pin() : url.includes("filter_codes=") ? over.dest ?? pin()
      : url.includes("invoice/charges") ? (over.cost ? over.cost(url, init) : COST) : url.includes("expected_tat") ? { data: { tat: 4 } }
      : url.includes("cmu/create") ? { packages: [{ waybill: "AWB1", status: "Success" }] } : { status: true };
    return out instanceof Response ? out : new Response(JSON.stringify(out));
  });
  const ctx: ProviderContext = { accountId: "pa1", mode: "live", config: { shippingMode: "S" }, secrets: { apiToken: "test-token" }, fetch: fetch as never };
  return { ctx, calls, costs: () => calls.filter((c) => c.url.includes("invoice/charges")).length };
}
const req: QuoteRequest = { mode: "B2C", originPincode: "249401", destinationPincode: "400001", paymentType: "prepaid", packages: [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] };

beforeEach(() => _resetDelhiveryB2c());

describe("Delhivery B2C Direct", () => {
  it("quotes Delhivery's own price; the customer pays exactly 20% more, then GST", async () => {
    const r = await dl.quote(server().ctx, req);
    if (!r.ok) throw new Error(r.error.message);
    const m = pickMarkup([], "delhivery_b2c", "B2C", null);
    expect(m.bps).toBe(2000);
    const p = priceQuote(r.value[0], m, { gstBps: 1800, componentRules: ALL_ELIGIBLE_COMPONENT_RULES });
    expect(p.sellingSubtotal).toBe(5400); // 45 × 1.2
    expect(p.total).toBe(6372);
    expect(r.value[0].etaDays).toBe(4);
  });
  it("adds a charge it does not know, so the cost is never below Delhivery's total", () => {
    expect(b2cCharges([{ charge_DL: 40, new_levy: 7, gross_amount: 47 }])!.reduce((t, c) => t + c.amount, 0)).toBe(4700);
    expect(b2cCharges([{ gross_amount: 0 }])).toBeNull();
  });
  it("asks the Shipping Cost API once for the same parcel (50 calls / 5 minutes), also at the same moment", async () => {
    const s = server();
    await Promise.all([dl.quote(s.ctx, req), dl.quote(s.ctx, req)]);
    await dl.quote(s.ctx, req);
    expect(s.costs()).toBe(1);
    await dl.quote(s.ctx, { ...req, packages: [{ ...req.packages[0], actualWeightGrams: 1500 }] });
    expect(s.costs()).toBe(2);
  });
  it("waits after a 429 and never keeps a failed answer", async () => {
    let cost: Response | unknown = new Response("{}", { status: 429 });
    const s = server({ cost: () => cost });
    const a = await dl.quote(s.ctx, req);
    expect(!a.ok && a.error.category).toBe("rate_limited");
    await dl.quote(s.ctx, req);
    expect(s.costs()).toBe(1);
    _resetDelhiveryB2c(); cost = [{}];
    expect((await dl.quote(s.ctx, req)).ok).toBe(false);
    cost = COST;
    expect((await dl.quote(s.ctx, req)).ok).toBe(true);
  });
  it("offers nothing to an embargoed PIN, or from a PIN Delhivery does not pick up from", async () => {
    for (const o of [{ dest: pin({ remarks: "Embargo" }) }, { dest: { delivery_codes: [] } }, { origin: pin({ pickup: "N" }) }, { origin: { delivery_codes: [] } }]) {
      const s = server(o), r = await dl.quote(s.ctx, req);
      expect(!r.ok && r.error.category).toBe("not_serviceable");
      expect(s.costs()).toBe(0);
    }
  });
  it("books in the mode that was quoted", async () => {
    const s = server(); s.ctx.config.shippingMode = "E";
    const b = { vishwashipOrderId: "o1", orderNumber: "VS1", quote: { carrierCode: "delhivery", serviceName: "Delhivery B2C Surface" }, mode: "B2C", paymentType: "cod", codAmount: 99900, declaredValue: 99900,
      pickup: { name: "Shop", mobile: "9999999999", line1: "A & B", pincode: "249401", city: "Haridwar", state: "Uttarakhand", providerWarehouseRef: "VS-W1" },
      consignee: { name: "Asha", mobile: "9999999998", line1: "1 & 2 Road #4", pincode: "400001", city: "Mumbai", state: "Maharashtra" }, packages: req.packages, products: [{ name: "Soap", qty: 1, unitPrice: 99900 }] } as BookRequest;
    const r = await dl.book(s.ctx, b);
    expect(r.ok && r.value.awb).toBe("AWB1");
    const sent = JSON.parse(new URLSearchParams(s.calls[0].body).get("data")!);
    expect(sent.pickup_location.name).toBe("VS-W1");
    expect(sent.shipments[0]).toMatchObject({ shipping_mode: "Surface", payment_mode: "COD", cod_amount: "999", add: "1 & 2 Road #4" });
  });
  it("reads scan times as Indian time and follows the documented status table", async () => {
    expect(delhiveryTime("2026-12-24T10:00:00.000")).toBe("2026-12-24T04:30:00.000Z");
    expect(delhiveryTime("2026-12-24 10:00:00")).toBe("2026-12-24T04:30:00.000Z");
    expect(delhiveryTime("2026-12-24T04:30:00Z")).toBe("2026-12-24T04:30:00.000Z");
    expect(delhiveryTime("")).toBeUndefined(); expect(delhiveryTime("soon")).toBeUndefined();
    const table: Array<[string, string, string]> = [["UD", "Manifested", "booked"], ["UD", "Not Picked", "pickup_pending"], ["UD", "In Transit", "in_transit"], ["UD", "Pending", "at_delivery_center"], ["UD", "Dispatched", "out_for_delivery"], ["DL", "Delivered", "delivered"],
      ["RT", "In Transit", "rto_in_transit"], ["DL", "RTO", "rto_delivered"], ["DL", "DTO", "reverse_delivered"], ["PP", "Scheduled", "pickup_pending"], ["PU", "In Transit", "reverse_in_transit"], ["CN", "Closed", "cancelled"]];
    for (const [t, s, want] of table) expect([t, s, mapB2cStatus(t, s)]).toEqual([t, s, want]);
  });
  it("undelivered parcels: re-attempt, new address and return go to Delhivery", async () => {
    const s = server();
    for (const a of [{ kind: "reattempt" }, { kind: "update_address", payload: { line1: "New 5", mobile: "+91 9876543210" } }, { kind: "rto" }] as const) expect((await dl.ndrAction(s.ctx, { awb: "A1" }, a)).ok).toBe(true);
    expect(s.calls.map((c) => [c.url.split(".com")[1], JSON.parse(c.body)])).toEqual([
      ["/api/p/update", { data: [{ waybill: "A1", act: "RE-ATTEMPT" }] }],
      ["/api/p/edit", { waybill: "A1", add: "New 5", phone: ["9876543210"] }],
      ["/api/p/edit", { waybill: "A1", cancellation: "true" }],
    ]);
    expect((await dl.ndrAction(s.ctx, { awb: "A1" }, { kind: "update_address", payload: {} })).ok).toBe(false);
  });
});
