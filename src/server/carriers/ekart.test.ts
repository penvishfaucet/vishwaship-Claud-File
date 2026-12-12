import { beforeEach, describe, expect, it, vi } from "vitest";

// Ekart Direct adapter (app.elite.ekartlogistics.in, Ekart API Docs v3.8.10) with every HTTP call faked.
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => { throw new Error("no db in this test"); }, schema: {} }));
vi.mock("@/server/pincode", () => ({ lookupPincode: async () => ({ status: "not_found" }) }));
vi.mock("@/server/providers/oda-check", () => ({ odaStatus: async () => null, delhiveryB2bServes: async () => null }));

const S = await import("@/server/providers/shypfy");
const E = await import("@/server/providers/ekart");
const { CARRIER_SPECS, partnerCodeFor, validateBaseUrl } = await import("@/server/carriers/specs");
const { getAdapter, PROVIDER_CATALOG } = await import("@/server/providers/registry");
const { CARRIER_NATIVE } = await import("@/server/labels/formats");
const { CLIENT_MARGIN_PROVIDERS } = await import("@/server/pricing/engine");
const { EXPECTED_SERVICES, serviceKey, sourceName } = await import("@/server/quotes/public-rates");
const ek = E.ekartAdapter;

type Hit = { method: string; path: string; query: string; body: Record<string, unknown> | null; auth: string | null };
function fakeCtx(handler: (h: Hit) => { status?: number; json?: unknown; pdf?: string }, config: Record<string, unknown> = { service: "B2C" }) {
  const hits: Hit[] = [];
  const ctx = {
    accountId: "pa_ek", mode: "live", config, secrets: { clientId: "EKC1", username: "api@x.test", password: "pw-test-1" },
    fetch: async (url: string, init: RequestInit = {}) => {
      const u = new URL(url);
      expect(u.host).toBe("app.elite.ekartlogistics.in");
      const h: Hit = { method: init.method ?? "GET", path: u.pathname, query: u.search, body: init.body ? JSON.parse(String(init.body)) : null, auth: (init.headers as Record<string, string>)?.authorization ?? null };
      hits.push(h);
      if (h.path.startsWith("/integrations/v2/auth/token/")) return new Response(JSON.stringify({ access_token: "EKTOK", token_type: "Bearer", expires_in: 86400, scope: "core:all" }), { status: 200 });
      const r = handler(h);
      if (r.pdf) return new Response(r.pdf, { status: 200, headers: { "content-type": "application/pdf" } });
      return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
    },
  };
  return { ctx: ctx as never, hits };
}

const rate = (freight: string, tax: string, total: string, extra: Record<string, unknown> = {}) => ({ tat: { min: 2, max: 4 }, forwardDeliveredCharges: { forwardFreight: freight, forwardFuelSurcharge: "0", codCharges: "0", deliveredTotalTax: tax, totalForwardDeliveredEstimate: total }, ...extra });
const QREQ = { mode: "B2C" as const, direction: "forward" as const, originPincode: "249402", destinationPincode: "110001", paymentType: "prepaid" as const, declaredValue: 100000,
  packages: [{ count: 1, lengthMm: 250, breadthMm: 200, heightMm: 150, actualWeightGrams: 750 }] };
const BREQ = {
  vishwashipOrderId: "ord_e1", orderNumber: "VS-1", invoiceNumber: "INV-9", quote: { carrierCode: "ekart", serviceName: "Ekart Surface", providerQuoteRef: "ekart:SURFACE" },
  mode: "B2C" as const, paymentType: "cod" as const, codAmount: 49900, declaredValue: 49900,
  pickup: { name: "Ravi", mobile: "9876543210", line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand", providerWarehouseRef: "VS-W1001" },
  consignee: { name: "Asha Rani", mobile: "+91 91234 56780", line1: "Flat 4", line2: "Sector 1", pincode: "411001", city: "Pune", state: "Maharashtra" },
  packages: [{ count: 1, lengthMm: 200, breadthMm: 150, heightMm: 100, actualWeightGrams: 500 }], products: [{ name: "Shoes", sku: "SH-1", qty: 1, unitPrice: 49900 }],
};

beforeEach(() => S._resetShypfyAuth());

describe("Ekart Direct registration", () => {
  it("is a direct B2C provider on the Ekart Elite host, wired everywhere", () => {
    expect(CARRIER_SPECS.ekart).toMatchObject({ name: "Ekart Direct", route: "direct", services: ["B2C"], build: "implemented", sandbox: false, hosts: { live: ["app.elite.ekartlogistics.in"] } });
    expect(CARRIER_SPECS.ekart.fields.map((f) => f.key)).toEqual(["clientId", "username", "password", "webhookToken"]);
    expect(CARRIER_SPECS.ekart.fields.every((f) => f.secret)).toBe(true);
    expect(validateBaseUrl(CARRIER_SPECS.ekart, "live", "https://evil.example.com").ok).toBe(false);
    expect(partnerCodeFor("ekart", { service: "B2C" })).toBe("VIEK001B2C");
    expect(getAdapter("ekart")).toBe(ek);
    expect(PROVIDER_CATALOG.find((p) => p.adapter === "ekart")?.status).toBe("implemented");
    expect(CARRIER_NATIVE.ekart).toEqual(["thermal_4x6"]);
    expect(CLIENT_MARGIN_PROVIDERS.some((p) => p.key === "ekart")).toBe(true);
    expect(EXPECTED_SERVICES.some((s) => s.key === "ekart")).toBe(true);
    expect(serviceKey("ekart", "B2C")).toBe("ekart");
    expect(sourceName("ekart", "B2C", {})).toBe("Ekart Direct");
  });
});

describe("Ekart Direct rates", () => {
  it("logs in with the client id, asks Surface by default and shows one Ekart rate, GST apart", async () => {
    const { ctx, hits } = fakeCtx((h) => (h.path === "/data/v3/serviceability" ? { json: [rate("100", "18", "118", { courierGroup: "EKART" })] } : { json: {} }));
    const r = await ek.quote(ctx, QREQ);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value).toHaveLength(1);
    expect(r.value[0]).toMatchObject({ provider: "ekart", carrierCode: "ekart", carrierName: "Ekart", serviceName: "Ekart Surface", providerQuoteRef: "ekart:SURFACE", taxInclusive: false, etaDays: 4 });
    expect(r.value[0].components.reduce((t, c) => t + c.amount, 0)).toBe(10000);
    expect(hits[0].path).toBe("/integrations/v2/auth/token/EKC1");
    const q = hits.find((h) => h.path === "/data/v3/serviceability")!;
    expect(q.auth).toBe("Bearer EKTOK");
    expect(q.body).toMatchObject({ pickupPincode: "249402", dropPincode: "110001", weight: "750", length: "25", width: "20", height: "15", paymentType: "Prepaid", serviceType: "SURFACE" });
  });

  it("asks each service switched on, takes the dearest row, and needs no courierGroup", async () => {
    const { ctx, hits } = fakeCtx((h) => (h.body?.serviceType === "EXPRESS" ? { json: [rate("150", "27", "177")] } : { json: [rate("90", "16.2", "106.2"), rate("100", "18", "118")] }), { service: "B2C", ekartServices: ["SURFACE", "EXPRESS"] });
    const r = await ek.quote(ctx, QREQ);
    expect(r.ok && r.value.map((q) => [q.serviceName, q.components.reduce((t, c) => t + c.amount, 0)])).toEqual([["Ekart Surface", 10000], ["Ekart Express", 15000]]);
    expect(hits.filter((h) => h.path === "/data/v3/serviceability")).toHaveLength(2);
  });

  it("offers nothing for FOD, reverse, multi-box or B2B, and refuses COD above ₹49,999", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: [rate("100", "18", "118")] }));
    for (const req of [{ ...QREQ, paymentType: "fod" as const }, { ...QREQ, direction: "reverse" as const }, { ...QREQ, packages: [{ ...QREQ.packages[0], count: 2 }] }, { ...QREQ, mode: "B2B" as const }, { ...QREQ, paymentType: "cod" as const, codAmount: 50_000_00 }]) {
      const r = await ek.quote(ctx, req);
      expect(r.ok && r.value).toEqual([]);
    }
    expect(hits).toHaveLength(0);
  });

  it("an empty reply is not serviceable", async () => {
    const { ctx } = fakeCtx(() => ({ json: [] }));
    const r = await ek.quote(ctx, QREQ);
    expect(!r.ok && r.error.category).toBe("not_serviceable");
  });
});

describe("Ekart Direct booking, label, tracking, cancel", () => {
  it("books with service, alternate phone and the registered pickup alias", async () => {
    const { ctx, hits } = fakeCtx((h) => (h.path === "/api/v1/package/create" ? { json: { status: true, remark: "Successfully created shipment", tracking_id: "500999A3408005", vendor: "Ekart", barcodes: { wbn: "EKW123", order: "ord_e1" } } } : { json: {} }));
    const r = await ek.book(ctx, BREQ);
    expect(r.ok && r.value).toMatchObject({ providerOrderRef: "B2C:500999A3408005", awb: "500999A3408005", lrNumber: "EKW123", state: "confirmed", labelAvailable: true });
    const b = hits.find((h) => h.path === "/api/v1/package/create")!;
    expect(b.method).toBe("PUT");
    expect(b.body).toMatchObject({ service: "SURFACE", payment_mode: "COD", cod_amount: 499, consignee_alternate_phone: "9123456780", order_number: "ord_e1", weight: 500, length: 20, width: 15, height: 10,
      pickup_location: { name: "VS-W1001" }, return_location: { name: "VS-W1001" }, drop_location: { pin: 411001, phone: 9123456780, country: "India" } });
    expect(b.body).not.toHaveProperty("courier_group");
  });

  it("books Express when the Express rate was picked, and refuses quotes from another partner", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: { status: true, tracking_id: "T2" } }));
    await ek.book(ctx, { ...BREQ, quote: { ...BREQ.quote, providerQuoteRef: "ekart:EXPRESS" } });
    expect(hits.find((h) => h.path === "/api/v1/package/create")!.body?.service).toBe("EXPRESS");
    const bad = await ek.book(ctx, { ...BREQ, quote: { ...BREQ.quote, providerQuoteRef: "shypfy:auto" } });
    expect(!bad.ok && bad.error.category).toBe("validation");
  });

  it("a timeout on booking is ambiguous (check the panel before booking again); a refusal is a validation error", async () => {
    const t = fakeCtx(() => ({ status: 502, json: { message: "gateway" } }));
    const r1 = await ek.book(t.ctx, BREQ);
    expect(!r1.ok && r1.error.category).toBe("ambiguous");
    const v = fakeCtx(() => ({ json: { status: false, remark: "Pincode not serviceable" } }));
    const r2 = await ek.book(v.ctx, BREQ);
    expect(!r2.ok && r2.error).toMatchObject({ category: "validation", message: "Pincode not serviceable" });
  });

  it("downloads the PDF label, tracks via the open API and cancels by tracking id", async () => {
    const { ctx, hits } = fakeCtx((h) => {
      if (h.path === "/api/v1/package/label") return { pdf: "%PDF-1.4 label" };
      if (h.path.startsWith("/api/v1/track/")) return { json: { _id: "T1", track: { status: "In Transit", ctime: 1765600000000, desc: "Reached hub", location: "Delhi", details: [{ status: "Picked Up", ctime: 1765500000000, desc: "Picked", location: "Haridwar" }] }, edd: 1765800000000 } };
      return { json: { data: [{ status: true, tracking_id: "T1", remark: "cancelled" }] } };
    });
    const l = await ek.label(ctx, { providerOrderRef: "B2C:T1", awb: "T1" }, "thermal_4x6");
    expect(l.ok && l.value.pdf?.length).toBeGreaterThan(0);
    expect(hits.find((h) => h.path === "/api/v1/package/label")!.body).toEqual({ ids: ["T1"] });
    const t = await ek.track(ctx, "T1");
    expect(t.ok && t.value).toMatchObject({ carrierName: "Ekart", status: "in_transit" });
    expect(t.ok && t.value.events.map((e) => e.status)).toEqual(["picked_up", "in_transit"]);
    expect(hits.find((h) => h.path.startsWith("/api/v1/track/"))!.auth).toBeNull();
    const c = await ek.cancel(ctx, { providerOrderRef: "B2C:T1", awb: "T1" });
    expect(c.ok).toBe(true);
    expect(hits.at(-1)).toMatchObject({ method: "DELETE", path: "/api/v1/package/cancel", query: "?tracking_id=T1" });
  });

  it("reads the track_updated webhook and sends NDR actions", async () => {
    const w = ek.parseTrackingWebhook!({ ctime: 1657523187604, status: "Delivered", location: "", desc: "Delivered Successfully", attempts: "0", wbn: "318019134877", id: "501346BN6838925", orderNumber: "41839" });
    expect(w.ok && w.value[0]).toMatchObject({ awb: "501346BN6838925", events: [{ status: "delivered" }] });
    const { ctx, hits } = fakeCtx(() => ({ json: { status: true, tracking_id: "T1", remark: "ok" } }));
    expect((await ek.ndrAction(ctx, { awb: "T1" }, { kind: "rto" })).ok).toBe(true);
    expect(hits.at(-1)).toMatchObject({ path: "/api/v2/package/ndr", body: { action: "RTO", wbn: "T1" } });
  });

  it("registers a pickup address as VS-<code>", async () => {
    const { ctx, hits } = fakeCtx(() => ({ json: { status: true, alias: "VS-W1001", remark: "added" } }));
    const r = await ek.registerWarehouse!(ctx, { code: "W1001", label: "Main", contactName: "Ravi", mobile: "9876543210", line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand" });
    expect(r.ok && r.value.ref).toBe("VS-W1001");
    expect(hits.at(-1)).toMatchObject({ method: "POST", path: "/api/v2/address", body: { alias: "VS-W1001", phone: 9876543210, pincode: 249402, country: "India" } });
  });
});
