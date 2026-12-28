import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Fship adapter with every HTTP call faked; replies copied from their staging server (2026-12-29).
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => { throw new Error("no db in this test"); }, schema: {} }));

const F = await import("@/server/providers/fship");
const { CARRIER_SPECS, partnerCodeFor } = await import("@/server/carriers/specs");
const { getAdapter } = await import("@/server/providers/registry");
const { CLIENT_MARGIN_PROVIDERS, pickMarkup } = await import("@/server/pricing/engine");
const { EXPECTED_SERVICES, serviceKey } = await import("@/server/quotes/public-rates");
const { hideProviders } = await import("@/server/customer-safe");
const fs = F.fshipAdapter;

type Hit = { path: string; body: Record<string, unknown> | null; key: string | null; host: string };
type Answer = { status?: number; json?: unknown; boom?: boolean };
const rate = (o: Record<string, unknown>) => ({ service_mode: "surface", zone_name: "Metro", rto_charge: 9.44, courier_rating: 4, expectedDeliveryDate: new Date(Date.now() + 4 * 86400_000).toISOString().slice(0, 19), ...o });
const RATES = { status: true, response: "", shipment_rates: [
  rate({ courier_name: "Blue Dart - Express", shipping_charge: 59, cod_charge: 35.4, courier_id: 14, service_mode: "air" }),
  rate({ courier_name: "DTDC Surface", shipping_charge: 35.4, cod_charge: 29.5, courier_id: 17 }),
  rate({ courier_name: "Delhivery Reverse", shipping_charge: 20, cod_charge: 20, courier_id: 21 }),
  rate({ courier_name: "No Price", shipping_charge: 0, cod_charge: 20, courier_id: 22 }),
] };
const BOOKED = { route_code: "", order_status: "success", apiorderid: 4462070, waybill: "FSPP0004462070", status: true, response: "Order placed successfully", labelurl: "https://manifest.fship.in/files/label_1.pdf" };
function fake(over: Record<string, (h: Hit, n: number) => Answer> = {}, config: Record<string, unknown> = {}, mode: "live" | "test" = "live") {
  const hits: Hit[] = [];
  const ctx = { accountId: "pa_fs", mode, config, secrets: { signature: "k" }, fetch: async (url: string, init: RequestInit = {}) => {
    const u = new URL(url), h: Hit = { host: u.host, path: u.pathname.replace("/api/", ""), body: init.body ? JSON.parse(String(init.body)) : null, key: (init.headers as Record<string, string>).signature ?? null };
    hits.push(h);
    const d: Record<string, Answer> = { ratecalculator: { json: RATES }, createforwardorder: { json: BOOKED }, addwarehouse: { json: { warehouseId: 13825, status: true, response: "Warehouse saved successfully." } } };
    const r = over[h.path]?.(h, hits.filter((x) => x.path === h.path).length) ?? d[h.path] ?? { json: { status: true } };
    if (r.boom) throw new Error("timed out");
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
  } };
  return { ctx: ctx as never, hits, count: (p: string) => hits.filter((h) => h.path === p).length };
}
const Q = { mode: "B2C" as const, direction: "forward" as const, originPincode: "249401", destinationPincode: "400001", paymentType: "prepaid" as const, declaredValue: 500_00, packages: [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: 500 }] };
const COD = { ...Q, paymentType: "cod" as const, codAmount: 500_00 };
const B = {
  vishwashipOrderId: "ord1", orderNumber: "VSMTEST1", quote: { carrierCode: "dtdc", serviceName: "DTDC Surface", providerQuoteRef: "fship:17:surface:6490:DTDC Surface" },
  mode: "B2C" as const, paymentType: "cod" as const, codAmount: 500_00, declaredValue: 500_00,
  pickup: { name: "Ravi", mobile: "9876543210", line1: "Plot 1", pincode: "249401", city: "Haridwar", state: "Uttarakhand", providerWarehouseRef: "13825" },
  consignee: { name: "Asha", mobile: "+91 91234 56780", line1: "Flat 4", pincode: "400001", city: "Mumbai", state: "Maharashtra" },
  packages: Q.packages, products: [{ name: "T-Shirt", sku: "TS1", qty: 2, unitPrice: 250_00 }],
};
beforeEach(() => F._resetFship());

describe("Fship", () => {
  it("is a hidden B2C aggregator with a code starting with F and 20% by default", () => {
    expect(CARRIER_SPECS.fship).toMatchObject({ route: "aggregator", services: ["B2C"], build: "implemented" });
    expect(partnerCodeFor("fship", { service: "B2C" })).toBe("F001B2C");
    expect(getAdapter("fship")).toBe(fs);
    expect(CLIENT_MARGIN_PROVIDERS.some((p) => p.key === "fship")).toBe(true);
    expect(EXPECTED_SERVICES.some((s) => s.key === serviceKey("fship", "B2C"))).toBe(true);
    expect(pickMarkup([], "fship", "B2C", null).bps).toBe(2000);
    expect(hideProviders("Fship refused: https://capi.fship.in/api, F-Ship / F SHIP")).not.toMatch(/f[\s-]?ship/i);
    expect(hideProviders("cost of shipping, proof ship")).toBe("cost of shipping, proof ship");
  });

  it("rates: GST taken out, COD only on COD, unusable rows left out, asked once", async () => {
    const { ctx, hits } = fake();
    const [p, c] = [await fs.quote(ctx, Q), await fs.quote(ctx, COD)];
    if (!p.ok || !c.ok) throw new Error("no rates");
    expect(p.value.map((q) => [q.serviceName, q.carrierCode, q.components.map((x) => x.amount), q.taxInclusive])).toEqual([["Blue Dart - Express", "blue-dart", [50_00], false], ["DTDC Surface", "dtdc", [30_00], false]]);
    expect(c.value[1].components.map((x) => [x.code, x.amount])).toEqual([["freight", 30_00], ["cod_fee", 25_00]]);
    expect(c.value[1].providerQuoteRef).toBe(B.quote.providerQuoteRef);
    expect(p.value[0].etaDays).toBeGreaterThanOrEqual(3);
    await fs.quote(ctx, { ...Q, declaredValue: 900_00 });
    expect(hits).toHaveLength(2);
    expect(hits[0]).toMatchObject({ host: "capi.fship.in", key: "k", body: { source_Pincode: "249401", payment_Mode: "P", shipment_Weight: 0.5, shipment_Length: 10 } });
  });

  it("settings: excluding GST, only some couriers, staging host", async () => {
    const { ctx, hits } = fake({}, { gstTreatment: "exclusive", courierIds: ["17"] }, "test");
    const r = await fs.quote(ctx, Q);
    expect(r.ok && r.value.map((q) => q.components[0].amount)).toEqual([35_40]);
    expect(hits[0].host).toBe("capi-qc.fship.in");
  });

  it("offers nothing it cannot book; an unserved PIN and a refused key are told apart", async () => {
    const { ctx, hits } = fake();
    for (const q of [{ ...Q, mode: "B2B" as const }, { ...Q, paymentType: "fod" as const }, { ...Q, direction: "reverse" as const }, { ...Q, declaredValue: 50_000_00 }, { ...Q, packages: [{ ...Q.packages[0], count: 2 }] }]) expect(await fs.quote(ctx, q)).toEqual({ ok: true, value: [] });
    expect(hits).toHaveLength(0);
    const no = await fs.quote(fake({ ratecalculator: () => ({ json: { status: false, response: "Pickup/Desitination pincode not servicable.", shipment_rates: [] } }) }).ctx, Q);
    expect(!no.ok && no.error.category).toBe("not_serviceable");
    F._resetFship();
    const key = await fs.quote(fake({ ratecalculator: () => ({ status: 401, json: { title: "Unauthorized" } }) }).ctx, Q);
    expect(!key.ok && key.error.category).toBe("auth");
  });

  it("books the quoted courier once", async () => {
    const { ctx, hits } = fake();
    const r = await fs.book(ctx, B);
    expect(r.ok && r.value).toEqual({ providerOrderRef: "FS:4462070|https://manifest.fship.in/files/label_1.pdf", awb: "FSPP0004462070", carrierChargePaise: 55_00, state: "confirmed", labelAvailable: true });
    expect(hits.map((h) => h.path)).toEqual(["ratecalculator", "createforwardorder"]);
    expect(hits[1].body).toMatchObject({ orderId: "VSMTEST1", payment_Mode: 1, cod_Amount: 500, total_Amount: 500, pick_Address_ID: 13825, courierId: 17, express_Type: "surface", customer_Mobile: "9123456780", customer_Emailid: "noreply@vishwaship.in" });
  });

  it("never sends a booking twice: no clear answer is ambiguous", async () => {
    for (const a of [{ boom: true }, { status: 500, json: { raw: "Oops" } }, { json: { status: true, apiorderid: 0, waybill: "" } }]) {
      F._resetFship();
      const f = fake({ createforwardorder: () => a }), r = await fs.book(f.ctx, B);
      expect(!r.ok && r.error.category).toBe("ambiguous");
      expect(f.count("createforwardorder")).toBe(1);
    }
    const l = await fs.lookupBooking(fake().ctx, { vishwashipOrderId: "ord1" });
    expect(l.ok).toBe(false); // never "not booked"
  });

  it("books nothing when it got dearer, is gone, rates fail or the courier refuses", async () => {
    const dear = { ...RATES, shipment_rates: [rate({ courier_name: "DTDC Surface", shipping_charge: 40, cod_charge: 29.5, courier_id: 17 })] };
    for (const [a, re] of [[{ json: dear }, /costs more/], [{ json: { status: true, shipment_rates: [] } }, /no longer offered/], [{ boom: true }, /nothing was booked/]] as Array<[Answer, RegExp]>) {
      F._resetFship();
      const f = fake({ ratecalculator: () => a }), r = await fs.book(f.ctx, B);
      expect(!r.ok && r.error).toMatchObject({ category: "validation", message: expect.stringMatching(re) });
      expect(f.count("createforwardorder")).toBe(0);
    }
    F._resetFship();
    const r = await fs.book(fake({ createforwardorder: () => ({ json: { order_status: "falied", apiorderid: 0, waybill: "", status: false, response: "BlueDart - Temporary Embargo" } }) }).ctx, B);
    expect(!r.ok && r.error).toMatchObject({ category: "validation", message: "BlueDart - Temporary Embargo" });
  });

  it("pickup address: a taken name is saved under a new one", async () => {
    const f = fake({ addwarehouse: (_h, n) => (n === 1 ? { json: { warehouseId: -1, status: false, response: "Warehouse name is already exists." } } : { json: { warehouseId: 77, status: true } }) });
    const r = await fs.registerWarehouse!(f.ctx, { code: "W1", label: "Main", contactName: "Ravi", mobile: "9876543210", line1: "Plot 1", pincode: "249401", city: "Haridwar", state: "Uttarakhand" });
    expect(r).toEqual({ ok: true, value: { ref: "77" } });
    expect(f.hits[0].body!.warehouseName).toBe("VS-W1");
    expect(f.hits[1].body!.warehouseName).toMatch(/^VS-W1-\w+$/);
  });

  it("tracking: Indian time, oldest first, repeats once, their words", async () => {
    const line = (dateandTime: string, status: string, remark = status) => ({ dateandTime, status, remark, location: "", shipmentJourney: 1 });
    const { ctx } = fake({ trackinghistory: () => ({ json: { status: true, summary: { waybill: "X", fulfilledby: "Ekart", status: "Dispatched", expectedDeliveryDate: "2027-01-01T16:30:00" }, trackingdata: [
      line("2026-12-31T09:00:00", "Dispatched", "Out for delivery"), line("2026-12-29T01:36:01.547", "Manifested"), line("2026-12-29T01:36:01.547", "Manifested"), line("2026-12-29T01:34:17.323", "Booked")] } }) });
    const r = await fs.track(ctx, "X");
    expect(r.ok && r.value).toMatchObject({ carrierName: "Ekart", status: "out_for_delivery" });
    expect(r.ok && r.value.events.map((e) => [e.status, e.occurredAt])).toEqual([["booked", "2026-12-28T20:04:17.323Z"], ["pickup_pending", "2026-12-28T20:06:01.547Z"], ["out_for_delivery", "2026-12-31T03:30:00.000Z"]]);
    expect(["Order Cancelled", "Pickup Initiated", "In Transit", "Delivered", "Undelivered", "RTO Initiated", "RTO Delivered", "Picked Up"].map(F.mapFshipStatus)).toEqual(["cancelled", "pickup_pending", "in_transit", "delivered", "ndr", "rto_initiated", "rto_delivered", "picked_up"]);
  });

  it("pickup, cancel and NDR", async () => {
    const f = fake({ registerpickup: () => ({ json: { status: true, apipickuporderids: [{ pickupOrderId: 213900, waybills: ["X1234"], pickupDate: "2026-12-30T00:00:00" }] } }) });
    expect(await fs.schedulePickup(f.ctx, { providerOrderRef: "FS:9", awb: "X1234" }, "2026-12-29")).toEqual({ ok: true, value: { pickupRef: "213900", scheduledFor: "2026-12-30" } });
    expect((await fs.cancel(f.ctx, { providerOrderRef: "FS:9", awb: "X1234" })).ok).toBe(true);
    const ref = { awb: "X1234", providerOrderRef: "FS:9|https://manifest.fship.in/a.pdf" };
    await fs.ndrAction(f.ctx, ref, { kind: "rto" });
    await fs.ndrAction(f.ctx, ref, { kind: "update_address", payload: { line1: "2 New Road" } });
    await fs.ndrAction(f.ctx, ref, { kind: "update_address", payload: { mobile: "9123456780" } });
    expect(f.hits.filter((h) => h.path === "reattemptorder").map((h) => [h.body!.apiorderid, h.body!.action])).toEqual([[9, "rto"], [9, "change-address"], [9, "change-phone"]]);
    const no = await fs.cancel(fake({ cancelorder: () => ({ json: { status: false, response: "Shipment can not be cancelled" } }) }).ctx, { providerOrderRef: "FS:9", awb: "X1234" });
    expect(no.ok).toBe(false);
  });

  it("opens a label link only on fship.in", () => {
    expect(F.parseFsRef(F.fsRef("9", "https://evil.test/a.pdf"))).toEqual({ orderId: "9", label: null });
    expect(F.parseFsRef("FS:9|https://xfship.in/a.pdf")).toEqual({ orderId: "9", label: null });
  });
});

describe("migration 0145", () => {
  it("Gold 20%, Gold Plus 15%, Smart Saver 13%, account off with code F001B2C", async () => {
    const { PGlite } = await import("@electric-sql/pglite");
    const db = new PGlite();
    await db.exec(`create table provider_accounts(id text primary key, adapter text, category text, label text, mode text, status text, config_public jsonb);
      create table markup_rules(id text primary key, provider text, org_id text, bps int, version int, effective_from timestamptz, created_by text, cleared_at timestamptz);
      create table price_lists(id text, name text, margins jsonb, is_default boolean); create table org_settings(org_id text, key text, value jsonb);
      insert into price_lists values ('g','Gold','{"*":1000}',true),('gp','Gold Plus','{"*":900}',false),('ss','Smart Saver','{"*":900}',false),('fl','Flat All-in','{"*":900}',false);
      insert into org_settings values ('o1','price_list','{"id":"gp"}'),('o2','price_list','{"id":"ss"}'),('o3','price_list','{"id":"ss"}');
      insert into markup_rules values ('a','velocity','o1',1,1,now(),'x',null),('b','velocity','o2',1,1,now(),'x',null),('c','*','o3',500,1,now(),'x',null);`);
    const run = async () => { for (const s of readFileSync("migrations/0145_fship_account.sql", "utf8").split("--> statement-breakpoint")) await db.exec(s); };
    await run(); await run(); // a second run changes nothing
    expect((await db.query("select id, margins->>'fship' m from price_lists order by id")).rows).toEqual([{ id: "fl", m: "2000" }, { id: "g", m: "2000" }, { id: "gp", m: "1500" }, { id: "ss", m: "1300" }]);
    expect((await db.query("select provider, org_id, bps from markup_rules where provider like 'fship%' order by org_id nulls first")).rows).toEqual([{ provider: "fship:B2C", org_id: null, bps: 2000 }, { provider: "fship", org_id: "o1", bps: 1500 }, { provider: "fship", org_id: "o2", bps: 1300 }]);
    expect((await db.query("select status, config_public->>'partnerCode' code from provider_accounts")).rows).toEqual([{ status: "disabled", code: "F001B2C" }]);
  }, 60_000);
});
