import type { ProviderQuote } from "@/server/pricing/engine";
import { firstString } from "./delhivery-common";
import {
  clean, digits10, goswiftClient, goswiftNdrAction, goswiftRegisterWarehouse, parseSfRef, parseShypfyRate, parseShypfyTrack,
  parseShypfyWebhook, phoneNum, sfRef, shypfyB2cBody, shypfyRateBody,
} from "./shypfy";
import { type BookRequest, type ProviderContext, type QuoteRequest, type Result, type ShippingAdapter, chargeableWeight, unsupported } from "./types";

/**
 * Ekart Direct (Ekart Logistics' own "Elite" panel, B2C parcels) — OpenAPI "Ekart API Docs" v3.8.10 (from the owner,
 * 2026-12-13). Ekart Elite runs on the same platform as Shypfy, so the login, rates, booking, label, tracking, NDR,
 * address and webhook calls are the Shypfy ones on another host (shared client in shypfy.ts). Differences:
 *   - host https://app.elite.ekartlogistics.in, no sandbox (every call runs on the live account);
 *   - `service` SURFACE | EXPRESS is required on package/create and taken as serviceType by /data/v3/serviceability:
 *     one rate per service switched on in Service settings (default Surface), booked with that service;
 *   - consignee_alternate_phone is required (we send the consignee's mobile);
 *   - Ekart itself is the courier: every rate is shown as Ekart and nothing is hidden from the customer.
 * AWB = the Ekart tracking id (all APIs take it; public link app.elite.ekartlogistics.in/track/<id>); the vendor waybill
 * (barcodes.wbn) is kept as the LR number. providerOrderRef = "B2C:<tracking id>". Quote ref = "ekart:SURFACE" / "ekart:EXPRESS".
 * Not connected yet: reverse pickups (payment_mode Pickup + QC), multi-package (MPS), delayed dispatch, EWBN update.
 */
export const EKART_BASE = "https://app.elite.ekartlogistics.in";
const { token, call } = goswiftClient(EKART_BASE);

type Svc = "SURFACE" | "EXPRESS";
type Cat = "auth" | "validation" | "upstream" | "timeout" | "not_found" | "rate_limited" | "not_serviceable" | "ambiguous" | "unsupported";
const fail = (category: Cat, message: string, retryable = false) => ({ ok: false as const, error: { category, message: message.slice(0, 300), retryable } });

/** Services switched on for the account (Service settings; default Surface only). */
export const ekartServices = (ctx: ProviderContext): Svc[] => {
  const raw = Array.isArray(ctx.config.ekartServices) ? (ctx.config.ekartServices as unknown[]).map(String) : [];
  const s = (["SURFACE", "EXPRESS"] as const).filter((x) => raw.includes(x));
  return s.length ? [...s] : ["SURFACE"];
};
const svcLabel = (s: Svc) => (s === "EXPRESS" ? "Ekart Express" : "Ekart Surface");

export function ekartRateBody(req: QuoteRequest, service: Svc) {
  return { ...shypfyRateBody(req), serviceType: service };
}

/** One service's reply → one Ekart rate (the dearest row, should Ekart list more than one group). */
export function ekartQuoteFrom(rows: Array<Record<string, unknown>>, req: QuoteRequest, service: Svc, gstTreatment: string): ProviderQuote | { error: string } | null {
  const parsed = [];
  let firstErr: string | null = null;
  for (const row of rows) {
    const p = parseShypfyRate({ ...(row ?? {}), courierGroup: firstString(row ?? {}, ["courierGroup"]) ?? "Ekart" }, { cod: req.paymentType === "cod", gstTreatment });
    if ("error" in p) { firstErr ??= p.error; continue; }
    parsed.push(p);
  }
  if (!parsed.length) return firstErr ? { error: firstErr } : null;
  const p = parsed.reduce((a, b) => (b.preTaxPaise > a.preTaxPaise ? b : a));
  const grams = chargeableWeight(req.packages, { divisor: 5000, roundToGrams: 500, minGrams: 500 }).chargeableGrams;
  return {
    provider: "ekart", carrierCode: "ekart", carrierName: "Ekart", serviceName: svcLabel(service), mode: "B2C", etaDays: p.etaDays,
    components: p.components, taxInclusive: p.taxInclusive, taxRateBps: 1800, chargeableWeightGrams: grams, providerQuoteRef: `ekart:${service}`,
  };
}

/** Booking body: the shared package/create body plus Ekart's required service and alternate phone. */
export function ekartB2cBody(ctx: ProviderContext, req: BookRequest, service: Svc) {
  const { courier_group: _drop, ...body } = shypfyB2cBody(ctx, req, null) as ReturnType<typeof shypfyB2cBody> & { courier_group?: string };
  void _drop;
  return { ...body, service, consignee_alternate_phone: digits10(req.consignee.mobile) };
}

const ambiguous = (e: { category: Cat; message: string; retryable: boolean }, note: string) =>
  e.category === "timeout" || e.category === "upstream" ? fail("ambiguous", `${e.message} — ${note}`, true) : { ok: false as const, error: e };

export const ekartAdapter: ShippingAdapter = {
  key: "ekart",
  displayName: "Ekart Direct",
  implemented: ["authenticate", "health", "warehouse_sync", "serviceability", "quote", "book", "label", "track", "cancel", "ndr", "inbound_events"],
  paymentModes: ["prepaid", "cod"],
  pickupScope: "shipment",

  async health(ctx) {
    const t = await token(ctx, true);
    if (!t.ok) return t;
    const r = await call(ctx, "GET", "/api/v2/addresses", undefined, { timeoutMs: 10_000 });
    if (!r.ok) return r;
    const n = Array.isArray(r.value.json) ? r.value.json.length : null;
    return { ok: true, value: { message: `Ekart login accepted${n != null ? ` (${n} pickup address${n === 1 ? "" : "es"} on the account)` : ""}` } };
  },

  async quote(ctx, req) {
    if (req.mode !== "B2C" || req.paymentType === "fod" || req.direction === "reverse") return { ok: true, value: [] };
    if (req.packages.reduce((t, p) => t + p.count, 0) !== 1) return { ok: true, value: [] }; // one parcel per order
    if (req.paymentType === "cod" && (req.codAmount ?? 0) > 49_999_00) return { ok: true, value: [] }; // documented COD limit
    const gst = String(ctx.config.gstTreatment ?? "exclusive");
    const out: ProviderQuote[] = [];
    let lastErr: { category: Cat; message: string; retryable: boolean } | null = null;
    for (const service of ekartServices(ctx)) {
      const r = await call(ctx, "POST", "/data/v3/serviceability", ekartRateBody(req, service));
      if (!r.ok) { lastErr = r.error.category === "validation" && /servic|pincode/i.test(r.error.message) ? { ...r.error, category: "not_serviceable" } : r.error; continue; }
      const j = r.value.json as unknown;
      const rows = (Array.isArray(j) ? j : Array.isArray((j as Record<string, unknown>)?.data) ? (j as Record<string, unknown>).data : []) as Array<Record<string, unknown>>;
      const q = ekartQuoteFrom(rows, req, service, gst);
      if (q && "error" in q) { lastErr = { category: "upstream", message: `Ekart rate could not be verified: ${q.error}`, retryable: false }; continue; }
      if (q) out.push(q);
    }
    if (out.length) return { ok: true, value: out };
    if (lastErr) return { ok: false, error: lastErr };
    return fail("not_serviceable", `Ekart does not serve ${req.originPincode} → ${req.destinationPincode} for this shipment`);
  },

  registerWarehouse: (ctx, w) => goswiftRegisterWarehouse(call, ctx, w),

  async book(ctx, req) {
    if (req.mode !== "B2C") return fail("validation", "Ekart Direct books B2C parcels only");
    if (!req.pickup.providerWarehouseRef) return fail("validation", "Pickup address is not registered with Ekart");
    if (req.paymentType === "fod") return fail("validation", "Ekart does not offer freight on delivery");
    if (!phoneNum(req.consignee.mobile)) return fail("validation", "The delivery address needs a 10-digit mobile number");
    if (req.packages.reduce((t, p) => t + p.count, 0) !== 1) return fail("validation", "Ekart Direct books one package per order");
    if (req.paymentType === "cod" && req.codAmount > 49_999_00) return fail("validation", "Ekart collects at most ₹49,999 COD");
    const ref = req.quote.providerQuoteRef ?? "";
    if (!ref.startsWith("ekart:")) return fail("validation", "This quote is not from Ekart Direct — refresh rates");
    const service: Svc = ref.slice(6) === "EXPRESS" ? "EXPRESS" : "SURFACE";
    const r = await call(ctx, "PUT", "/api/v1/package/create", ekartB2cBody(ctx, req, service), { timeoutMs: 30_000 });
    if (!r.ok) return ambiguous(r.error, `check the Ekart panel for order ${req.vishwashipOrderId} before booking again`);
    const id = firstString(r.value.json, ["tracking_id"]);
    if (!id) return fail("ambiguous", "Ekart accepted the shipment but returned no tracking id", true);
    return { ok: true, value: { providerOrderRef: sfRef("B2C", id), awb: id, lrNumber: firstString(r.value.json, ["barcodes.wbn", "wbn"]), state: "confirmed", labelAvailable: true, pickupScheduled: true } };
  },

  /** No order-lookup API is documented: a timed-out booking is reported as ambiguous and checked in the panel. */
  async lookupBooking() { return { ok: true, value: null }; },

  async label(ctx, ref, format) {
    const formatsAvailable = ["thermal_4x6" as const];
    if (format !== "thermal_4x6") return { ok: true, value: { formatsAvailable } };
    const id = parseSfRef(ref.providerOrderRef).trackingId || ref.awb;
    if (!id) return fail("validation", "No tracking id yet");
    const r = await call(ctx, "POST", "/api/v1/package/label", { ids: [id] }, { binary: true, timeoutMs: 25_000 });
    if (!r.ok) return r;
    if (!r.value.bytes?.length) return fail("not_found", clean(firstString(r.value.json, ["description", "message", "remark"]) ?? "", 200) || "Ekart has not generated the label yet", true);
    return { ok: true, value: { pdf: r.value.bytes, formatsAvailable } };
  },

  async schedulePickup() { return unsupported("pickup (Ekart schedules the pickup when the shipment is created)"); },

  async track(ctx, awb) {
    const r = await call(ctx, "GET", `/api/v1/track/${encodeURIComponent(awb)}`, undefined, { open: true });
    if (!r.ok) return r;
    const t = parseShypfyTrack((r.value.json ?? {}) as Record<string, unknown>, awb);
    if (!t.current && !t.events.length) return fail("not_found", "No tracking data yet", true);
    return { ok: true, value: { awb: t.awb, carrierName: "Ekart", status: t.status, events: t.events, etaDate: t.etaDate } };
  },

  async cancel(ctx, ref) {
    const id = parseSfRef(ref.providerOrderRef).trackingId || ref.awb;
    if (!id) return fail("validation", "No tracking id to cancel");
    const r = await call(ctx, "DELETE", `/api/v1/package/cancel?tracking_id=${encodeURIComponent(id)}`);
    if (!r.ok) return r;
    return { ok: true, value: { acknowledged: true } };
  },

  parseTrackingWebhook: parseShypfyWebhook,

  ndrAction: (ctx, ref, action) => goswiftNdrAction(call, ctx, ref, action),
};

/** Raw serviceability replies for Admin → Rate check (the token travels only in the header). */
export async function ekartRaw(ctx: ProviderContext, req: QuoteRequest): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const s of ekartServices(ctx)) {
    const r = await call(ctx, "POST", "/data/v3/serviceability", ekartRateBody(req, s));
    out[s.toLowerCase()] = (r.ok ? JSON.stringify(r.value.json) : `ERROR: ${r.error.message}`).slice(0, 4000);
  }
  return out;
}

/** Manifest PDF link for up to 100 tracking ids (POST /data/v2/generate/manifest). */
export async function ekartManifest(ctx: ProviderContext, trackingIds: string[]): Promise<Result<{ number: string | null; url: string }>> {
  const r = await call(ctx, "POST", "/data/v2/generate/manifest", { ids: trackingIds.slice(0, 100) });
  if (!r.ok) return r;
  const url = firstString(r.value.json, ["manifestDownloadUrl"]);
  if (!url || !/^https:\/\//i.test(url)) return fail("upstream", "Ekart returned no manifest link", true);
  return { ok: true, value: { number: firstString(r.value.json, ["manifestNumber"]), url } };
}
