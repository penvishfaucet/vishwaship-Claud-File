import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Blue Dart Direct (API specs of developer.dhl.com) with every HTTP call faked.
const DIST: Record<string, [string, string]> = { "249401": ["Haridwar", "Uttarakhand"], "249407": ["Haridwar", "Uttarakhand"], "247667": ["Haridwar", "Uttarakhand"], "110001": ["Central Delhi", "Delhi"], "400001": ["Mumbai", "Maharashtra"], "411001": ["Pune", "Maharashtra"], "600001": ["Chennai", "Tamil Nadu"], "560001": ["Bangalore", "Karnataka"], "781001": ["Kamrup", "Assam"], "190001": ["Srinagar", "Jammu & Kashmir"], "800001": ["Patna", "Bihar"], "700001": ["Kolkata", "West Bengal"], "744101": ["South Andaman", "Andaman and Nicobar Islands"] };
const files = new Map<string, Buffer>();
const oda = vi.hoisted(() => ({ v: null as boolean | null }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => { throw new Error("no db in this test"); }, schema: {} }));
vi.mock("@/server/pincode", () => ({ lookupPincode: async (p: string) => (DIST[p] ? { status: "found", city: DIST[p][0], state: DIST[p][1], source: "india_post" } : { status: "not_found" }) }));
vi.mock("@/server/providers/oda-check", () => ({ odaStatus: async () => oda.v, delhiveryB2bServes: async () => null }));
vi.mock("@/server/storage", () => ({ putPrivate: async (k: string, b: Buffer) => { files.set(k, b); }, getPrivate: async (k: string) => { const f = files.get(k); if (!f) throw new Error("none"); return f; } }));

const B = await import("@/server/providers/bluedart");
const C = await import("@/server/providers/bluedart-card");
const { CARRIER_SPECS, partnerCodeFor } = await import("@/server/carriers/specs");
const { getAdapter } = await import("@/server/providers/registry");
const { CLIENT_MARGIN_PROVIDERS, pickMarkup } = await import("@/server/pricing/engine");
const { EXPECTED_SERVICES, serviceKey } = await import("@/server/quotes/public-rates");
const bd = B.bluedartAdapter;

const SECRETS = { clientId: "cid-1", clientSecret: "csec-1", loginId: "LOGIN1", licenseKey: "lic-secret-1" };
const NOW = { bdMonth: C.istMonth(), bdFuelAir: 100, bdFuelSurface: 50, bdCaf: 20, bdIncrease: 0, bdCodesConfirmed: true };
type Hit = { method: string; path: string; query: URLSearchParams; body: Record<string, unknown> | null; headers: Record<string, string> };
type Rep = { status?: number; json?: unknown; throws?: Error };
const OK_LANE = { GetDomesticTransitTimeForPinCodeandProductResult: { IsError: false, ExpectedDateDelivery: "", EDLMessage: "" } };
function fake(handler: (h: Hit) => Rep | undefined = () => undefined, config: Record<string, unknown> = {}, secrets: Record<string, string> = SECRETS) {
  const hits: Hit[] = [];
  const ctx = {
    accountId: "pa_bd", mode: "live", secrets, config: { service: "B2C", ...NOW, accountFields: { live: { customerCode: "000123", areaCode: "abc" } }, ...config },
    fetch: async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      expect(u.host).toBe("apigateway.bluedart.com");
      const h: Hit = { method: init.method ?? "GET", path: u.pathname.replace("/in/transportation", ""), query: u.searchParams, body: init.body ? JSON.parse(String(init.body)) : null, headers: init.headers as Record<string, string> };
      hits.push(h);
      const r = handler(h) ?? (h.path === "/token/v1/login" ? { json: { JWTToken: "jwt-1" } } : h.path.startsWith("/transit/") ? { json: OK_LANE } : { json: {} });
      if (r.throws) throw r.throws;
      return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200 });
    },
  };
  return { ctx: ctx as never, hits };
}
const box = (grams: number, cm = 10, count = 1) => ({ count, lengthMm: cm * 10, breadthMm: cm * 10, heightMm: cm * 10, actualWeightGrams: grams });
const Q = (from: string, to: string, x: object = {}) => ({ mode: "B2C" as const, originPincode: from, destinationPincode: to, paymentType: "prepaid" as const, packages: [box(500)], ...x });
const sum = (c: Array<{ amount: number }>) => c.reduce((t, y) => t + y.amount, 0);
const amt = (c: Array<{ label: string; amount: number }>, re: RegExp) => c.filter((x) => re.test(x.label)).reduce((t, x) => t + x.amount, 0) / 100;
async function rates(req: ReturnType<typeof Q> | Record<string, unknown>, config: object = {}) {
  const r = await bd.quote(fake(undefined, config as never).ctx, req as never);
  if (!r.ok) throw new Error(r.error.message);
  return r.value;
}
beforeEach(() => { B._resetBluedart(); files.clear(); oda.v = null; });

describe("Blue Dart Direct registration", () => {
  it("is wired for B2C and B2B with a 20% default margin", () => {
    expect(CARRIER_SPECS.bluedart).toMatchObject({ route: "direct", services: ["B2C", "B2B"], build: "implemented" });
    expect(CARRIER_SPECS.bluedart.fields.filter((f) => f.secret).map((f) => f.key)).toEqual(["clientId", "clientSecret", "loginId", "licenseKey"]);
    expect([partnerCodeFor("bluedart", { service: "B2C" }), partnerCodeFor("bluedart", { service: "B2B" })]).toEqual(["VIBD001B2C", "VIBD002B2B"]);
    expect(getAdapter("bluedart")).toBe(bd);
    for (const mode of ["B2C", "B2B"] as const) {
      expect(EXPECTED_SERVICES.some((s) => s.key === serviceKey("bluedart", mode))).toBe(true);
      expect(CLIENT_MARGIN_PROVIDERS.some((p) => p.key === `bluedart:${mode}`)).toBe(true);
      expect(pickMarkup([], "bluedart", mode, null).bps).toBe(2000);
    }
  });
});

describe("monthly surcharges", () => {
  const dec = new Date("2026-12-31T10:00:00Z"), jan = new Date("2026-12-31T19:00:00Z"); // 1 Jan 2027, 00:30 IST
  const saved = { bdMonth: "2026-12", bdFuelAir: 103.8, bdFuelSurface: 103.8, bdCaf: 20 };
  it("last month's figures never price a new month (IST)", () => {
    expect(C.bdSurcharges(saved, dec).ok).toBe(true);
    expect(C.bdSurcharges(saved, jan)).toEqual({ ok: false, reason: "Blue Dart fuel surcharge and CAF for 2027-01 are not saved yet" });
    expect(C.bdSurcharges({ ...saved, bdCaf: null }, dec).ok).toBe(false);
  });
  it("from 2027 the card is raised by the announced 12% unless the owner saves another figure", () => {
    const inc = (x: object, d: Date) => { const r = C.bdSurcharges({ ...saved, ...x }, d); return r.ok ? r.value.increasePct : null; };
    expect(inc({}, dec)).toBe(0);
    expect(inc({ bdMonth: "2027-01" }, jan)).toBe(12);
    expect(inc({ bdMonth: "2027-01", bdIncrease: 0 }, jan)).toBe(0);
    expect(inc({ bdMonth: "2027-01", bdIncrease: 9 }, jan)).toBe(9);
  });
  it("no surcharges: no rate and no call", async () => {
    const f = fake(undefined, { bdMonth: "2020-01" });
    expect(await bd.quote(f.ctx, Q("249401", "400001"))).toMatchObject({ ok: false, error: { category: "validation" } });
    expect(f.hits).toEqual([]);
  });
});

describe("B2C e-com card", () => {
  it("zones: first slab per lane", async () => {
    const lane = async (a: string, b: string) => (await rates(Q(a, b))).map((q) => amt(q.components, /^Freight$/));
    expect(await lane("249401", "249407")).toEqual([33, 33]);
    expect(await lane("249401", "247667")).toEqual([39, 35]); // same district, another town: not "intra city"
    expect(await lane("249401", "110001")).toEqual([39, 35]);
    expect(await lane("110001", "400001")).toEqual([55, 41]);
    expect(await lane("600001", "560001")).toEqual([55, 41]); // metros in one region: the dearer
    expect(await lane("249401", "400001")).toEqual([62, 45]);
    expect(await lane("249401", "781001")).toEqual([69, 50]);
    expect(await lane("249401", "190001")).toEqual([69, 50]);
  });
  it("adds IDC (air only), CAF and fuel; fuel on all or on freight only", async () => {
    const [air, sfc] = await rates(Q("249401", "400001"));
    expect(sum(air.components)).toBe(6200 + 310 + 1240 + 7750);
    expect(sum(sfc.components)).toBe(4500 + 900 + 2700);
    expect(air).toMatchObject({ taxInclusive: false, taxRateBps: 1800, carrierCode: "blue-dart", chargeableWeightGrams: 500 });
    const [air2] = await rates(Q("249401", "400001"), { bdFuelOnAll: false });
    expect(sum(air2.components)).toBe(6200 + 310 + 1240 + 6200);
  });
  it("500 g steps; volumetric ÷5000 by air and ÷2700 by surface", async () => {
    expect((await rates(Q("249401", "400001", { packages: [box(501)] }))).map((q) => q.chargeableWeightGrams)).toEqual([1000, 1000]);
    expect((await rates(Q("249401", "400001", { packages: [box(500, 20)] }))).map((q) => q.chargeableWeightGrams)).toEqual([2000, 3000]);
    expect((await rates(Q("249401", "400001", { packages: [box(500, 20)] }), { bdEcomDivisor: "5000" })).map((q) => q.chargeableWeightGrams)).toEqual([2000, 2000]);
  });
  it("COD: the higher of ₹45 and 2.5%, up to ₹50,000", async () => {
    const cod = async (rs: number) => (await rates(Q("249401", "400001", { paymentType: "cod", codAmount: rs * 100 }))).map((q) => amt(q.components, /COD/));
    expect(await cod(1000)).toEqual([45, 45]);
    expect(await cod(4000)).toEqual([100, 100]);
    expect(await cod(50001)).toEqual([]);
  });
  it("valuable goods, islands, several boxes, FOD and reverse", async () => {
    expect(amt((await rates(Q("249401", "400001", { declaredValue: 30_000_00 })))[0].components, /Valuable/)).toBe(500);
    expect(await bd.quote(fake().ctx, Q("249401", "744101"))).toMatchObject({ ok: false, error: { category: "not_serviceable" } });
    for (const x of [{ packages: [box(500, 10, 2)] }, { paymentType: "fod" }, { direction: "reverse" }, { mode: "B2B" }]) expect(await rates(Q("249401", "400001", x))).toEqual([]);
  });
});

describe("B2B card", () => {
  const S = { fuelAirPct: 100, fuelSurfacePct: 50, cafPct: 20, fuelOnAll: true, increasePct: 0, ecomSurfaceDivisor: 2700 as const };
  const P = (pin: string) => ({ pin, district: DIST[pin][0], state: DIST[pin][1] });
  const price = (s: "AIR" | "SURFACE", a: string, b: string, pk = [box(20_000, 10)], edl: import("@/server/providers/bluedart-card").BdEdl = { edl: false }, valuePaise = 10_000_00) => C.priceB2b(s, P(a), P(b), pk, S, { valuePaise, edl })!;
  it("the zone matrix is complete and symmetric", () => {
    const R = ["N", "E", "W", "S", "NE", "JK"] as const;
    for (const a of R) for (const b of R) { expect(C.b2bZone(a, b)).toBeGreaterThan(0); expect(C.b2bZone(a, b)).toBe(C.b2bZone(b, a)); }
    expect([C.b2bZone("N", "S"), C.b2bZone("E", "S"), C.b2bZone("JK", "N"), C.b2bZone("NE", "E")]).toEqual([3, 4, 2, 2]);
  });
  it("Haridwar → Mumbai, 20 kg: every charge", () => {
    const s = price("SURFACE", "249401", "400001").components;
    expect([amt(s, /^Freight/), amt(s, /CAF/), amt(s, /IDC/), amt(s, /Fuel/), amt(s, /Docket/), amt(s, /Environment/), amt(s, /FOV/)]).toEqual([340, 68, 0, 204, 170, 80, 110]);
    const a = price("AIR", "249401", "400001").components;
    expect([amt(a, /^Freight/), amt(a, /CAF/), amt(a, /IDC/), amt(a, /Fuel/)]).toEqual([1600, 320, 80, 2000]);
  });
  it("minimum 10 kg and minimum freight; volumetric ÷2700 / ÷5000", () => {
    expect(price("SURFACE", "249401", "110001", [box(3000)])).toMatchObject({ chargeableGrams: 10_000 });
    expect(amt(price("SURFACE", "249401", "110001", [box(3000)]).components, /^Freight/)).toBe(180);
    expect(price("SURFACE", "249401", "400001", [box(5000, 45, 2)]).chargeableGrams).toBe(68_000);
    expect(price("AIR", "249401", "400001", [box(5000, 45, 2)]).chargeableGrams).toBe(37_000);
  });
  it("remote states, oversize boxes, value and Delhi charge", () => {
    expect(amt(price("SURFACE", "249401", "800001").components, /Remote/)).toBe(80);
    expect(amt(price("SURFACE", "249401", "400001", [box(40_000, 40, 2)]).components, /Oversize/)).toBe(200);
    expect(amt(price("AIR", "249401", "400001", [box(80_000)]).components, /Oversize/)).toBe(1500);
    expect(amt(price("SURFACE", "249401", "400001", undefined, undefined, 1_00_000_00).components, /FOV/)).toBe(200);
    expect(amt(price("SURFACE", "400001", "600001").components, /Environment/)).toBe(0);
  });
  it("extended delivery: priced by km, never guessed", () => {
    expect(C.edlRupees({ edl: true, km: 35 }, 120, false)).toBe(990);
    expect(C.edlRupees({ edl: true, km: 80 }, 90, false)).toBe(825);
    expect(C.edlRupees({ edl: true, km: null }, 10, true)).toBe(3000);
    expect(price("SURFACE", "249401", "400001", undefined, { edl: true, km: null }).pending).toMatch(/distance/);
    expect(price("SURFACE", "249401", "400001", undefined, { edl: true, km: 300 }).pending).toMatch(/distance/);
    expect(price("SURFACE", "249401", "400001").pending).toBeUndefined();
  });
  it("Blue Dart silent about extended delivery: only a clear answer from the other list makes it bookable", async () => {
    const q = Q("249401", "400001", { mode: "B2B", packages: [box(20_000)] });
    const ask = async (v: boolean | null) => { B._resetBluedart(); oda.v = v; const r = await bd.quote(fake((h) => (h.path.startsWith("/transit/") ? { status: 500 } : undefined), { service: "B2B" }).ctx, q); return r.ok && r.value.map((x) => !!x.pending); };
    expect(await ask(null)).toEqual([true, true]);
    expect(await ask(true)).toEqual([true, true]);
    expect(await ask(false)).toEqual([false, false]);
  });
  it("COD and carrier's risk are not offered", async () => {
    for (const x of [{ paymentType: "cod", codAmount: 100 }, { rov: "carrier" }]) expect(await rates(Q("249401", "400001", { mode: "B2B", packages: [box(20_000)], ...x }), { service: "B2B" })).toEqual([]);
  });
});

describe("login and lane check", () => {
  it("one token for many calls; a refused token is renewed once; keys stay in the headers", async () => {
    let n = 0;
    const f = fake((h) => (h.path.startsWith("/transit/") && n++ === 0 ? { status: 401, json: { title: "Unauthorized" } } : undefined), { bdAir: false });
    expect((await bd.quote(f.ctx, Q("249401", "400001"))).ok).toBe(true);
    await bd.quote(f.ctx, Q("249401", "110001"));
    const logins = f.hits.filter((h) => h.path === "/token/v1/login");
    expect(logins).toHaveLength(2);
    expect(logins[0].headers).toMatchObject({ ClientID: "cid-1", clientSecret: "csec-1" });
    expect(f.hits.at(-1)!.headers.JWTToken).toBe("jwt-1");
  });
  it("health: asks for what is missing, tells a wrong app key from a wrong licence key", async () => {
    expect(await bd.health(fake(undefined, {}, { loginId: "L", licenseKey: "K" }).ctx)).toMatchObject({ ok: false, error: { message: expect.stringMatching(/Client ID, Client Secret/) } });
    expect(await bd.health(fake((h) => (h.path === "/token/v1/login" ? { status: 401 } : undefined)).ctx)).toMatchObject({ ok: false, error: { category: "auth" } });
    expect(await bd.health(fake((h) => (h.path.startsWith("/transit/") ? { status: 400, json: { title: "Bad Request", "error-response": [{ Message: "Invalid Licence Key" }] } } : undefined)).ctx)).toMatchObject({ ok: false, error: { category: "auth", message: expect.stringMatching(/Invalid Licence Key/) } });
    expect((await bd.health(fake().ctx)).ok).toBe(true);
  });
  it("an unserved PIN is no service; an outage still prices B2C from the card", async () => {
    const no = fake((h) => (h.path.startsWith("/transit/") ? { status: 400, json: { "error-response": [{ Message: "Pincode not serviceable" }] } } : undefined));
    expect(await bd.quote(no.ctx, Q("249401", "400001"))).toMatchObject({ ok: false, error: { category: "not_serviceable" } });
    B._resetBluedart();
    const down = await bd.quote(fake((h) => (h.path.startsWith("/transit/") ? { throws: new Error("aborted") } : undefined)).ctx, Q("249401", "400001"));
    expect(down.ok && down.value.length).toBe(2);
  });
  it("reads the delivery date", () => {
    const pickup = Date.UTC(2026, 11, 30, 10, 30);
    expect(B.parseLane({ GetDomesticTransitTimeForPinCodeandProductResult: { IsError: false, ExpectedDateDelivery: "02-JAN-27", EDLMessage: "EDL location 42 KM" } }, pickup)).toEqual({ served: true, etaDays: 3, edl: { edl: true, km: 42 } });
  });
  it("Rate check raw data holds no credential", async () => {
    const raw = JSON.stringify(await B.bluedartRaw(fake().ctx, Q("249401", "400001")));
    for (const v of Object.values(SECRETS)) expect(raw).not.toContain(v);
  });
});

const PDF = Buffer.concat([Buffer.from("%PDF-1.4 "), Buffer.alloc(200, 65)]);
const REQ = {
  vishwashipOrderId: "ord_mabc12345defghijkmnpqrst", orderNumber: "VS-1", invoiceNumber: "INVOICE-2026-0099", quote: { carrierCode: "blue-dart", serviceName: "Blue Dart Surface", providerQuoteRef: "bluedart:SURFACE" },
  mode: "B2C" as const, paymentType: "cod" as const, codAmount: 49900, declaredValue: 49900,
  pickup: { name: "Ravi", mobile: "9876543210", line1: "Plot #1 & 2, Industrial Area Phase Two", pincode: "249401", city: "Haridwar", state: "Uttarakhand" },
  consignee: { name: "Asha Rani", mobile: "+91 91234 56780", line1: "Flat 4, Shanti Apartments, Near Old Water Tank", line2: "Sector 1", pincode: "411001", city: "Pune", state: "Maharashtra" },
  packages: [box(750, 20)], products: [{ name: "Shoes", qty: 1, unitPrice: 49900, hsn: "6403" }],
};
type Body = { Request: { Consignee: Record<string, string>; Services: Record<string, unknown>; Shipper: Record<string, unknown> }; Profile: Record<string, string> };
const booked = (o: object) => (h: Hit): Rep | undefined => (h.path === "/waybill/v1/GenerateWayBill" ? { json: { GenerateWayBillResult: o } } : undefined);

describe("booking", () => {
  it("sends the documented body, keeps the label, returns waybill and pickup token", async () => {
    const f = fake(booked({ IsError: false, IsErrorInPU: false, AWBNo: "69012345678", TokenNumber: "778899", AWBPrintContent: [...PDF] }));
    expect(await bd.book(f.ctx, REQ)).toEqual({ ok: true, value: { providerOrderRef: "69012345678", awb: "69012345678", state: "confirmed", labelAvailable: true, pickupRef: "778899" } });
    const b = f.hits.at(-1)!.body as unknown as Body;
    expect(b.Request.Services).toMatchObject({ ProductCode: "E", SubProductCode: "C", CollectableAmount: 499, DeclaredValue: 499, ActualWeight: 0.75, PieceCount: 1, RegisterPickup: true, PickupTime: "1600", CreditReferenceNo: "12345DEFGHIJKMNPQRST" });
    expect(String(b.Request.Services.InvoiceNo).length).toBeLessThanOrEqual(10);
    expect(b.Request.Shipper).toMatchObject({ OriginArea: "ABC", CustomerCode: "000123", IsToPayCustomer: false });
    expect(b.Request.Consignee.ConsigneeMobile).toBe("9123456780");
    for (const k of [1, 2, 3]) expect(b.Request.Consignee[`ConsigneeAddress${k}`].length).toBeLessThanOrEqual(30);
    expect(b.Profile).toEqual({ LoginID: "LOGIN1", LicenceKey: "lic-secret-1", Api_type: "S" });
    const l = await bd.label(f.ctx, { providerOrderRef: "69012345678", awb: "69012345678" }, "thermal_4x6");
    expect(l.ok && Buffer.from(l.value.pdf!).equals(PDF)).toBe(true);
    expect((await bd.label(f.ctx, { providerOrderRef: "1", awb: "1" }, "thermal_4x6")).ok).toBe(false);
  });
  it("B2B: all boxes under one waybill, with the e-way bill", async () => {
    const f = fake(booked({ IsError: false, AWBNo: "7", IsErrorInPU: true, TokenNumber: "1" }), { service: "B2B" });
    const r = await bd.book(f.ctx, { ...REQ, mode: "B2B", paymentType: "prepaid", codAmount: 0, ewayBill: "123456789012", packages: [box(20_000, 40, 3)] });
    expect(r.ok && r.value.pickupRef).toBeUndefined(); // the pickup part failed: never shown as scheduled
    const s = (f.hits.at(-1)!.body as unknown as Body).Request.Services;
    expect(s).toMatchObject({ PieceCount: 3, ActualWeight: 60, SubProductCode: "", CollectableAmount: 0, Dimensions: [{ Length: 40, Breadth: 40, Height: 40, Count: 3 }], itemdtl: [{ eWaybillNumber: "123456789012" }] });
  });
  it("never books before the codes are confirmed; such rates are shown as pending", async () => {
    const f = fake(undefined, { bdCodesConfirmed: false });
    expect(await bd.book(f.ctx, REQ)).toMatchObject({ ok: false, error: { category: "validation" } });
    expect(f.hits).toEqual([]);
    expect((await rates(Q("249401", "400001"), { bdCodesConfirmed: false })).every((q) => !!q.pending)).toBe(true);
  });
  it("a refusal is a refusal; a timeout, a 5xx or a reply without waybill is ambiguous, and it is sent once", async () => {
    const cases: Array<[Rep, string]> = [
      [{ json: { GenerateWayBillResult: { IsError: true, AWBNo: "", Status: [{ StatusCode: "X", StatusInformation: "Insufficient balance" }] } } }, "validation"],
      [{ status: 400, json: { "error-response": [{ IsError: true, Status: [{ StatusInformation: "Invalid pincode" }] }] } }, "validation"],
      [{ throws: new Error("The operation was aborted") }, "ambiguous"], [{ status: 502 }, "ambiguous"], [{ json: {} }, "ambiguous"],
    ];
    for (const [rep, cat] of cases) {
      B._resetBluedart();
      const f = fake((h) => (h.path === "/waybill/v1/GenerateWayBill" ? rep : undefined));
      const r = await bd.book(f.ctx, REQ);
      expect(!r.ok && r.error.category).toBe(cat);
      expect(f.hits.filter((h) => h.path === "/waybill/v1/GenerateWayBill")).toHaveLength(1);
      if (cat === "validation") expect(!r.ok && r.error.message).toMatch(/Insufficient balance|Invalid pincode/);
    }
  });
  it("lookup: found by reference, otherwise never reported as 'not booked'", async () => {
    const ref = B.bdRef(REQ.vishwashipOrderId);
    const hit = fake((h) => (h.path.startsWith("/tracking/") ? { json: { ShipmentData: { Shipment: { WaybillNo: "690", RefNo: ref, StatusType: "PU", Status: "Online shipment booked" } } } } : undefined));
    expect(await bd.lookupBooking(hit.ctx, { vishwashipOrderId: REQ.vishwashipOrderId })).toMatchObject({ ok: true, value: { awb: "690" } });
    expect(hit.hits.at(-1)!.query.get("awb")).toBe("ref");
    expect((await bd.lookupBooking(fake().ctx, { vishwashipOrderId: REQ.vishwashipOrderId })).ok).toBe(false);
  });
  it("cancel: only a clear yes counts", async () => {
    const c = (rep: Rep) => { B._resetBluedart(); return bd.cancel(fake((h) => (h.path === "/waybill/v1/CancelWaybill" ? rep : undefined)).ctx, { providerOrderRef: "1", awb: "1" }); };
    expect((await c({ json: { CancelWaybillResult: { AWBNo: "1", IsError: false } } })).ok).toBe(true);
    expect((await c({ status: 400, json: { "error-response": [{ IsError: true, Status: [{ StatusInformation: "Waybill already been cancelled" }] }] } })).ok).toBe(true);
    expect((await c({ json: { CancelWaybillResult: { IsError: true, Status: [{ StatusInformation: "CancelFailure" }] } } })).ok).toBe(false);
    expect((await c({ json: {} })).ok).toBe(false);
  });
  it("pickup day: before 2 pm today, else the next day, never Sunday", () => {
    const day = (s: string) => new Date(B.bdPickup(new Date(s))).toISOString();
    expect(day("2026-12-30T05:00:00Z")).toBe("2026-12-30T10:30:00.000Z");
    expect(day("2026-12-30T09:00:00Z")).toBe("2026-12-31T10:30:00.000Z");
    expect(day("2027-01-02T09:00:00Z")).toBe("2027-01-04T10:30:00.000Z");
  });
});

describe("tracking", () => {
  it("maps Blue Dart's scan words", () => {
    const m: Record<string, string> = {
      "Shipment Delivered": "delivered", "Shipment Out For Delivery": "out_for_delivery", "Shipment Arrived": "in_transit", "Shipment Further Connected": "in_transit", "Shipment Picked Up": "picked_up",
      "Pickup Has Been Registered": "pickup_pending", "Pickup Employee Is Out To P/U Shipment": "pickup_pending", "Shipment Not Picked Up": "pickup_pending", "Consignee Not Available": "ndr", "Consignee Refused To Accept": "ndr",
      "Address Incomplete": "ndr", "Undelivered Shipment Returned To Origin": "rto_in_transit", "Returned To Shipper": "rto_in_transit", "Shipment Delivered To Shipper, Returned To Origin": "rto_delivered",
      "Comm Flight, Veh/Train; Delayed/Cancelled": "in_transit", "Online Shipment Booked": "booked", "Shipment Lost": "lost", "Shipment Could Not Be Delivered": "in_transit",
    };
    expect(Object.fromEntries(Object.keys(m).map((k) => [k, B.bluedartStatus(k)]))).toEqual(m);
  });
  it("reads one scan or many, in IST; UD alone is no failed delivery", async () => {
    const S = (Scan: string, ScanDate: string, ScanTime: string) => ({ Scan, ScanDate, ScanTime, ScannedLocation: "Pune Hub" });
    const t = (shipment: object) => bd.track(fake((h) => (h.path.startsWith("/tracking/") ? { json: { ShipmentData: { Shipment: [shipment] } } } : undefined)).ctx, "690");
    const many = await t({ WaybillNo: "690", StatusType: "UD", Status: "Shipment Arrived", ExpectedDeliveryDate: "02 January 2027", Scans: [{ ScanDetail: S("Shipment Arrived", "31-Dec-2026", "14:05") }, { ScanDetail: S("Shipment Picked Up", "30-Dec-2026", "18:00") }] });
    expect(many.ok && many.value).toMatchObject({ status: "in_transit", carrierName: "Blue Dart", events: [{ status: "picked_up", occurredAt: "2026-12-30T12:30:00.000Z" }, { status: "in_transit", occurredAt: "2026-12-31T08:35:00.000Z", location: "Pune Hub" }] });
    const one = await t({ WaybillNo: "690", StatusType: "DL", Status: "Shipment Delivered", Scans: { ScanDetail: S("Shipment Delivered", "02-Jan-2027", "11:00") } });
    expect(one.ok && [one.value.status, one.value.events.length]).toEqual(["delivered", 1]);
    const back = await t({ WaybillNo: "690", StatusType: "RT", Status: "Shipment Delivered" });
    expect(back.ok && back.value.status).toBe("rto_delivered");
    expect(await t({ WaybillNo: "690", StatusType: "NF", Status: "Incorrect Waybill number or No Information" })).toMatchObject({ ok: false, error: { category: "not_found" } });
  });
});

describe("migration 0149", () => {
  it("adds both services switched off with a 20% margin, once, and keeps what exists", async () => {
    const db = new PGlite();
    await db.exec(`create table provider_accounts(id text primary key, adapter text, category text, label text, mode text, status text, config_public jsonb);
      create table markup_rules(id text primary key, provider text, org_id text, bps int, version int, effective_from timestamptz, created_by text, cleared_at timestamptz);
      create table price_lists(id text, name text, margins jsonb, is_default boolean); create table org_settings(org_id text, key text, value jsonb);
      insert into price_lists values ('g','Gold','{"*":1000}',true),('gp','Gold Plus','{"*":900,"bluedart:B2C":1100}',false);
      insert into org_settings values ('o1','price_list','{"id":"gp"}'),('o2','price_list','{"id":"gp"}');
      insert into markup_rules values ('a','velocity','o1',1,1,now(),'x',null),('c','*','o2',500,1,now(),'x',null);`);
    const run = async () => { for (const s of readFileSync("migrations/0149_bluedart_direct.sql", "utf8").split("--> statement-breakpoint")) await db.exec(s); };
    await run(); await run();
    expect((await db.query("select id, status, config_public->>'service' svc, config_public->'payments'->>'cod' cod from provider_accounts order by id")).rows).toEqual([{ id: "pa_bluedart_b2b", status: "disabled", svc: "B2B", cod: "false" }, { id: "pa_bluedart_b2c", status: "disabled", svc: "B2C", cod: "true" }]);
    expect((await db.query("select provider, org_id, bps from markup_rules where provider like 'bluedart%' order by org_id nulls first, provider")).rows).toEqual([
      { provider: "bluedart:B2B", org_id: null, bps: 2000 }, { provider: "bluedart:B2C", org_id: null, bps: 2000 }, { provider: "bluedart:B2B", org_id: "o1", bps: 2000 }, { provider: "bluedart:B2C", org_id: "o1", bps: 1100 }]);
  }, 60_000);
});
