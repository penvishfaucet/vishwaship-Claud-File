import { createHash } from "node:crypto";
import type { ComponentCode, ProviderQuote, ProviderQuoteComponent } from "@/server/pricing/engine";
import { amountToPaise, firstString, jsonOrNull } from "./delhivery-common";
import { mapQuickpostStatus, parseQuickpostTrack } from "./quickpost";
import { carrierFromName } from "./shipmozo";
import {
  type BookRequest, type BookResult, type ErrorCategory, type ProviderContext, type PushedUpdate, type QuoteRequest, type Result, type ShippingAdapter, type TrackingEvent,
  chargeableWeight, unsupported,
} from "./types";

/**
 * QuickPost Cargo (aggregator, B2B multi-box) — "QuickPost B2B API Documentation" + Postman collection from the owner
 * (2026-12-17). Separate from the B2C API (quickpost.ts): own address, permanent API key, own webhooks, own wallet plan.
 *   Auth     Authorization: Bearer b2b_live_… on every request (Cargo panel → Settings → API & Webhooks)
 *   Rates    POST /rateCalculator (no order needed) → data.rates[] { courierServiceName, mode, totalCharges, charges { … subtotal, gst, total } }
 *   Order    POST /createOrder { shipmentId ≤ 10 chars with a number, … } → data.orderId; the same shipmentId returns the same order
 *   Re-rate  POST /serviceableCourierServices/rate { orderId }
 *   Book     POST /orderBooking { orderId, courierServiceName } → awbNumber, or awbStatus PENDING (read it later with GET /order/{id})
 *   Order    GET /order/{id} · Track POST /trackOrder { awb } · Cancel POST /cancelOrder { orderId }
 *   Pickup   POST /generatePickup { orderIds, pickupDate } · Label GET /generateLabel/{id}?format=pdf
 *   Webhook  shipment.tracking / shipment.details → our tracking webhook URL (token in the URL)
 *
 * Booking charges the customer only for what was quoted: the created order is priced again and booked only when the
 * chosen service still costs no more than the quote (₹1 rounding). Once /orderBooking was sent, an unclear answer is
 * never called a failure: the shipment stays pending with its order id and lookupBooking settles it.
 * providerOrderRef = "QPB:<orderId>". Units: Vishwaship g / mm / paise → QuickPost kg / cm / ₹.
 */
export const QUICKPOST_B2B_BASE = "https://api.shipexindia.com/v1/api/external/b2b";
const VOL_DIVISOR = 4500; // 5000 until their document of December 2026

type Fail = { ok: false; code: string | null; error: { category: ErrorCategory; message: string; retryable: boolean } };
const fail = (category: ErrorCategory, message: string, retryable = false, code: string | null = null): Fail => ({ ok: false, code, error: { category, message: message.slice(0, 300), retryable } });

const NOT_SERVED = ["INVALID_PINCODE", "ROUTE_NOT_CONFIGURED", "SERVICE_NOT_AVAILABLE"];

function errorFrom(status: number, j: unknown): Fail {
  const code = firstString(j, ["errorCode"]);
  const fields = ((j as { errors?: unknown } | null)?.errors ?? []) as unknown;
  const detail = Array.isArray(fields) ? fields.map((e) => firstString(e, ["message"])).filter(Boolean).join("; ") : "";
  const msg = detail || firstString(j, ["message"]) || `HTTP ${status}`;
  if (code === "INSUFFICIENT_BALANCE" || status === 402) return fail("validation", "The courier partner account has too little balance for this booking — choose another courier", false, code ?? "INSUFFICIENT_BALANCE");
  if (code && NOT_SERVED.includes(code)) return fail("not_serviceable", msg, false, code);
  if (status === 401 || status === 403) return fail("auth", `Courier partner refused the API key: ${msg}`, false, code);
  if (status === 404) return fail("not_found", msg, false, code);
  if (status === 429) return fail("rate_limited", "Courier partner rate limit reached — try again shortly", true, code);
  if (status >= 500) return fail("upstream", `Courier partner error: ${msg}`, true, code);
  return fail("validation", msg, false, code);
}

async function call(ctx: ProviderContext, method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 11_000): Promise<{ ok: true; json: unknown } | Fail> {
  const key = ctx.secrets.apiKey?.trim();
  if (!key) return fail("auth", "Courier partner B2B API key is not configured");
  try {
    const r = await ctx.fetch(`${QUICKPOST_B2B_BASE}${path}`, {
      method, timeoutMs, headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${key}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const j = await jsonOrNull(r);
    if (r.status >= 400 || (j as { success?: unknown } | null)?.success === false) return errorFrom(r.status, j);
    return { ok: true, json: j };
  } catch (e) { return fail("timeout", `Courier partner did not respond: ${(e as Error).message}`, true); }
}

const num = (v: unknown) => { const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v) : NaN; return Number.isFinite(n) ? n : NaN; };
const rupees = (paise: number) => Math.round(paise) / 100;
const cm = (mm: number) => Math.max(1, Math.ceil(mm / 10));
const phone10 = (s: string) => { const d = String(s ?? "").replace(/\D/g, "").slice(-10); return d.length === 10 ? d : ""; };
const clean = (s: string | null | undefined, max = 190) => String(s ?? "").replace(/[<>"`]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const sameName = (a: string, b: string) => clean(a).toLowerCase() === clean(b).toLowerCase();

export const qpbRef = (orderId: string) => `QPB:${orderId}`;
export const parseQpbRef = (ref: string | null | undefined) => /^QPB:(.+)$/.exec(String(ref ?? ""))?.[1] ?? null;
const idValue = (orderId: string) => (/^\d{1,15}$/.test(orderId) ? Number(orderId) : orderId);

const boxes = (packages: QuoteRequest["packages"]) => packages.map((p) => ({ noOfBox: p.count, weightPerBox: Math.max(0.001, p.actualWeightGrams / 1000), length: cm(p.lengthMm), width: cm(p.breadthMm), height: cm(p.heightMm) }));
/** The value QuickPost prices ROV / COD on — the same figure in the quote and in the order. */
const orderValue = (r: { paymentType: string; codAmount?: number; declaredValue?: number }) => Math.max(1_00, (r.paymentType === "cod" ? r.codAmount : r.declaredValue) || r.declaredValue || 0);
const rovType = (r: { rov?: "owner" | "carrier" }) => (r.rov === "carrier" ? "ROV Carrier" : "ROV Owner");

const PARTS: Array<[string, ComponentCode, string]> = [
  ["freight", "freight", "Freight"], ["fuelSurcharge", "fuel", "Fuel surcharge"], ["docketCharges", "docket", "Docket charge"], ["rovCharges", "fov", "ROV"],
  ["odaCharges", "oda", "ODA"], ["handlingCharges", "handling", "Handling"], ["packageHandlingCharges", "handling", "Package handling"], ["codCharges", "cod_fee", "COD charge"],
  ["pickupCharges", "other", "Pickup charge"], ["appointmentCharges", "other", "Appointment charge"], ["greenTax", "other", "Green tax"], ["deliveryCharges", "other", "Delivery charge"],
];

/** One rate row → pre-tax components that add up exactly to QuickPost's subtotal, or null without a positive price. */
export function parseB2bRate(row: Record<string, unknown>): { name: string; mode: string; components: ProviderQuoteComponent[]; prePaise: number; billableGrams: number | null } | null {
  const name = clean(firstString(row, ["courierServiceName"]), 80);
  const c = (row.charges ?? {}) as Record<string, unknown>;
  const total = num(c.total) > 0 ? num(c.total) : num(row.totalCharges);
  const subtotal = num(c.subtotal) > 0 ? num(c.subtotal) : num(c.gst) > 0 ? total - num(c.gst) : total / 1.18;
  if (!name || !(subtotal > 0)) return null;
  const prePaise = amountToPaise(subtotal);
  let components: ProviderQuoteComponent[] = [];
  for (const [key, code, label] of PARTS) if (num(c[key]) > 0) components.push({ code, label, amount: amountToPaise(num(c[key])) });
  const rest = prePaise - components.reduce((t, x) => t + x.amount, 0);
  if (rest > 0) components.push({ code: "other", label: "Other courier charges", amount: rest }); // e.g. minimum billing top-up
  if (rest < 0 || !components.some((x) => x.code === "freight")) components = [{ code: "freight", label: "Freight", amount: prePaise }];
  const kg = num(c.billableWeightKg);
  return { name, mode: clean(firstString(row, ["mode"]), 20), components, prePaise, billableGrams: kg > 0 ? Math.round(kg * 1000) : null };
}
const ratesOf = (j: unknown) => {
  const list = (j as { data?: { rates?: unknown } } | null)?.data?.rates;
  return (Array.isArray(list) ? list : []).map((x) => parseB2bRate((x ?? {}) as Record<string, unknown>)).filter((x): x is NonNullable<typeof x> => !!x);
};

const rateBody = (req: QuoteRequest) => ({
  pickupPincode: req.originPincode, deliveryPincode: req.destinationPincode, paymentMethod: req.paymentType === "cod" ? "COD" : "Prepaid",
  orderValue: rupees(orderValue(req)), packages: boxes(req.packages), rovType: rovType(req),
});

const GSTIN = /^\d{2}[A-Z]{5}\d{4}[A-Z][A-Z\d]Z[A-Z\d]$/;
const INVOICE_NO = /^[A-Za-z0-9/-]{1,16}$/;
/** Invoice number in QuickPost's form (GST rule: at most 16 of A-Z 0-9 - /): the seller's own, else our order number, as our invoice prints it. */
export function b2bInvoiceNumber(req: Pick<BookRequest, "invoiceNumber" | "orderNumber" | "vishwashipOrderId">): string {
  const own = [req.invoiceNumber, req.orderNumber].map((x) => String(x ?? "").trim());
  return own.find((x) => INVOICE_NO.test(x)) ?? (own.map((x) => x.replace(/[^A-Za-z0-9/-]/g, "").slice(-16).replace(/^[/-]+/, "")).find(Boolean) || req.vishwashipOrderId.replace(/[^A-Za-z0-9]/g, "").slice(-16));
}
const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

/**
 * createOrder body from a real booking, without the shipmentId.
 * otherDetails.invoiceNumber and invoiceDate are a must in their current document (panel → Settings → API & Webhooks →
 * API documentation, read 2026-12-29; the document of 2026-12-17 did not have them).
 */
export function b2bOrderBody(req: BookRequest) {
  const value = orderValue(req);
  const priced = req.products.length > 0 && req.products.length <= 50 && req.products.every((p) => p.unitPrice > 0 && p.qty >= 1);
  const items = priced ? req.products : [{ name: req.products.map((p) => p.name).join(", ") || "Goods", qty: 1, unitPrice: value, sku: undefined, hsn: req.products[0]?.hsn }];
  const sum = items.reduce((t, p) => t + p.unitPrice * p.qty, 0);
  const addr = (a: BookRequest["consignee"]) => ({
    contactName: clean(a.name, 100) || "Customer", email: clean(a.email, 100) || "noreply@vishwaship.in", phoneNumber: phone10(a.mobile),
    address: clean([a.line1, a.line2].filter(Boolean).join(", "), 300), pinCode: a.pincode, city: clean(a.city, 60), state: clean(a.state, 60),
  });
  const eway = String(req.ewayBill ?? "").replace(/\D/g, ""), ewaybill = eway.length === 12 ? eway : "";
  const own = String(req.sellerGstin ?? "").trim().toUpperCase(), gstin = GSTIN.test(own) ? own : "";
  return {
    pickupAddress: addr(req.pickup), receiverAddress: addr(req.consignee),
    productDetails: items.map((p, i) => ({ name: clean(p.name, 100) || "Goods", quantity: p.qty, unitPrice: rupees(p.unitPrice), sku: clean(p.sku, 40) || `ITEM${i + 1}`, ...(p.hsn ? { hsn: clean(p.hsn, 12) } : {}) })),
    packages: boxes(req.packages),
    // COD must equal products − discount + other charges: the difference to the amount to collect goes into one of them
    paymentDetails: { method: req.paymentType === "cod" ? "COD" : "Prepaid", amount: rupees(value), totalDiscount: rupees(Math.max(0, sum - value)), otherCharges: rupees(Math.max(0, value - sum)) },
    rovType: rovType(req),
    otherDetails: { gstin, ewaybill, invoiceNumber: b2bInvoiceNumber(req), invoiceDate: istDay(req.invoiceDate ?? new Date()) },
  };
}

/**
 * QuickPost's shipmentId (≤ 10 characters, must contain a number). It hands back the existing order for a repeated id,
 * so the id covers the whole content: a retry finds its own order, an edited order gets a new one.
 */
export function b2bShipmentId(orderId: string, body: unknown, n = 0): string {
  const h = createHash("sha256").update(`${orderId}|${n}|${JSON.stringify(body)}`).digest("hex");
  return `V1${BigInt(`0x${h.slice(0, 16)}`).toString(36).toUpperCase().padStart(8, "0").slice(-8)}`;
}

const statusOf = (j: unknown) => (firstString(j, ["data.status", "data.orderStatus", "data.order.status"]) ?? "").toLowerCase().replace(/[_-]+/g, " ").trim();

/** Booking facts in an orderBooking or GET /order reply. */
function bookingFrom(j: unknown, orderId: string): BookResult {
  const d = ((j as { data?: unknown } | null)?.data ?? {}) as Record<string, unknown>;
  const o = (d.order && typeof d.order === "object" ? d.order : d) as Record<string, unknown>;
  const awb = firstString(o, ["awbNumber", "awb_number", "awb"]);
  const kids = [o.childAwbNumbers, o.childAwbs].find(Array.isArray) as unknown[] | undefined;
  const pieceIds = (kids ?? []).map((x) => String(x ?? "")).filter(Boolean);
  const pre = num(firstString(o, ["charges.breakdown.subtotal", "charges.subtotal"]));
  return {
    providerOrderRef: qpbRef(orderId), awb, lrNumber: firstString(o, ["lrn"]), ...(pieceIds.length ? { pieceIds } : {}),
    ...(pre > 0 ? { carrierChargePaise: amountToPaise(pre) } : {}), state: awb ? "confirmed" : "pending_async", labelAvailable: !!awb,
  };
}
const orderDetails = (ctx: ProviderContext, orderId: string) => call(ctx, "GET", `/order/${encodeURIComponent(orderId)}`, undefined, 15_000);

export const quickpostB2bAdapter: ShippingAdapter = {
  key: "quickpost_b2b",
  displayName: "QuickPost Cargo",
  implemented: ["authenticate", "health", "quote", "book", "booking_lookup", "label", "pickup", "track", "cancel", "inbound_events"],
  paymentModes: ["prepaid", "cod"],
  pickupScope: "shipment",

  async health(ctx) {
    const r = await call(ctx, "GET", "/services");
    if (!r.ok) return r;
    const s = (r.json as { data?: { services?: unknown[] } } | null)?.data?.services;
    const n = Array.isArray(s) ? s.length : 0;
    return n ? { ok: true, value: { message: `Courier partner B2B key accepted — ${n} service${n === 1 ? "" : "s"} in the plan` } } : fail("validation", "The key works, but the account has no active B2B plan (no services) — ask QuickPost to switch on the B2B plan");
  },

  async quote(ctx, req) {
    if (req.mode !== "B2B" || req.paymentType === "fod" || req.direction === "reverse") return { ok: true, value: [] };
    const r = await call(ctx, "POST", "/rateCalculator", rateBody(req));
    if (!r.ok) return r.error.category === "not_serviceable" ? fail("not_serviceable", `Courier partner has no B2B service from ${req.originPincode} to ${req.destinationPincode}`, false, r.code) : r;
    const only = new Set(((ctx.config.courierIds as string[] | undefined) ?? []).map((x) => clean(String(x)).toLowerCase()).filter(Boolean));
    const grams = chargeableWeight(req.packages, { divisor: VOL_DIVISOR, roundToGrams: 1, minGrams: 1 }).chargeableGrams;
    const out: ProviderQuote[] = [];
    for (const p of ratesOf(r.json)) {
      if ((only.size && !only.has(p.name.toLowerCase())) || out.some((q) => sameName(q.serviceName, p.name))) continue;
      const c = carrierFromName(p.name);
      out.push({ provider: "quickpost_b2b", carrierCode: c.code.replace(/^sm-/, "qp-"), carrierName: c.name, serviceName: p.name, mode: "B2B", components: p.components, taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: p.billableGrams ?? grams, providerQuoteRef: `quickpost_b2b:${p.prePaise}:${p.name}` });
    }
    return out.length ? { ok: true, value: out } : fail("not_serviceable", `Courier partner has no B2B service from ${req.originPincode} to ${req.destinationPincode}`);
  },

  async book(ctx, req) {
    if (req.mode !== "B2B") return fail("validation", "This courier partner account books B2B shipments only");
    if (req.paymentType === "fod") return fail("validation", "This courier partner does not offer freight on delivery");
    if (!phone10(req.consignee.mobile) || !phone10(req.pickup.mobile)) return fail("validation", "Pickup and delivery addresses need a 10-digit mobile number");
    const m = /^quickpost_b2b:(\d+):(.+)$/.exec(req.quote.providerQuoteRef ?? "");
    if (!m) return fail("validation", "This quote is not from this courier partner — refresh rates");
    const quoted = Number(m[1]), service = m[2];

    // 1. the order (free; the same content always finds the same order, so a retry is safe)
    const body = b2bOrderBody(req);
    let orderId: string | null = null;
    for (let n = 0; n < 4 && !orderId; n++) {
      const make = () => call(ctx, "POST", "/createOrder", { shipmentId: b2bShipmentId(req.vishwashipOrderId, body, n), ...body }, 25_000);
      let c = await make();
      if (!c.ok && (c.error.category === "timeout" || c.error.category === "upstream")) c = await make();
      // no booking was asked for yet: say so plainly instead of leaving the customer's money on hold
      if (!c.ok) return c.error.category === "timeout" || c.error.category === "upstream" ? fail("validation", "The courier partner is not responding — nothing was booked, please try again in a few minutes", true) : c;
      const id = firstString(c.json, ["data.orderId"]);
      if (!id) return fail("validation", "The courier partner returned no order number — nothing was booked, please try again", true);
      const st = statusOf(c.json);
      if (/cancel/.test(st)) continue; // an earlier attempt, cancelled since: take the next id
      if (st && st !== "new") {
        // this very booking already went through earlier (its answer was lost)
        const d = await orderDetails(ctx, id);
        return { ok: true, value: d.ok ? bookingFrom(d.json, id) : { providerOrderRef: qpbRef(id), awb: null, state: "pending_async", labelAvailable: false } };
      }
      orderId = id;
    }
    if (!orderId) return fail("validation", "The courier partner did not accept a new order for this shipment — please choose another courier");

    // 2. loss guard: the real order must not cost more than the customer was quoted
    const rr = await call(ctx, "POST", "/serviceableCourierServices/rate", { orderId: idValue(orderId) }, 20_000);
    if (!rr.ok) return fail(rr.error.category === "not_serviceable" ? "not_serviceable" : "validation", `${rr.error.message} — nothing was booked`, rr.error.retryable, rr.code);
    const rows = ratesOf(rr.json), row = rows.find((p) => sameName(p.name, service));
    // /rateCalculator also lists couriers that have not confirmed the PINs yet (odaConfirmed: false, "Tentative" in their
    // panel); for a real order the ones that refuse drop out. Refreshing brings the same tentative rate back, so say
    // "not serviceable": booking/service.ts then remembers it and warns in the rates for this PIN (carriers/nsz.ts).
    if (!row && rows.length) return fail("validation", `${service} is not serviceable for pincode ${req.consignee.pincode} — nothing was booked`);
    if (!row) return fail("validation", `${service} is no longer offered for this shipment — nothing was booked, please refresh rates`);
    if (row.prePaise > quoted + 100) {
      const oda = row.components.find((c) => c.code === "oda")?.amount ?? 0;
      return fail("validation", oda > 0 ? `${service} adds a remote-area (ODA) charge for these PIN codes, so it costs more than quoted — nothing was booked, please choose another courier` : `${service} now costs more than quoted — nothing was booked, please refresh rates`);
    }

    // 3. book: from here an unclear answer stays pending until lookupBooking knows
    const b = await call(ctx, "POST", "/orderBooking", { orderId: idValue(orderId), courierServiceName: row.name }, 45_000);
    if (b.ok) return { ok: true, value: { carrierChargePaise: row.prePaise, ...bookingFrom(b.json, orderId) } };
    if (["timeout", "upstream", "rate_limited"].includes(b.error.category) || b.code === "ORDER_PROCESSING" || b.code === "ORDER_NOT_BOOKABLE") {
      return { ok: true, value: { providerOrderRef: qpbRef(orderId), awb: null, carrierChargePaise: row.prePaise, state: "pending_async", labelAvailable: false } };
    }
    return b;
  },

  /** Pending booking: the AWB once assigned; null only when the order is certainly not booked (cancelled, or cancelled by us now). */
  async lookupBooking(ctx, ref) {
    const orderId = parseQpbRef(ref.providerOrderRef);
    if (!orderId) return fail("not_found", "No courier partner order number — check the courier partner panel");
    const r = await orderDetails(ctx, orderId);
    if (!r.ok) return r;
    const st = statusOf(r.json);
    if (/cancel/.test(st)) return { ok: true, value: null };
    if (st === "new") {
      // never booked: cancel it at the partner first, so it cannot go through after the customer's money is released
      const c = await call(ctx, "POST", "/cancelOrder", { orderId: idValue(orderId) });
      if (c.ok || c.code === "ALREADY_CANCELLED") return { ok: true, value: null };
    }
    return { ok: true, value: bookingFrom(r.json, orderId) };
  },

  async label(ctx, ref, format) {
    const formatsAvailable = ["thermal_4x6" as const];
    if (format !== "thermal_4x6") return { ok: true, value: { formatsAvailable } };
    const orderId = parseQpbRef(ref.providerOrderRef), key = ctx.secrets.apiKey?.trim();
    if (!orderId || !key) return fail("validation", "No courier partner order number for this shipment");
    try {
      const r = await ctx.fetch(`${QUICKPOST_B2B_BASE}/generateLabel/${encodeURIComponent(orderId)}?format=pdf`, { method: "GET", timeoutMs: 25_000, headers: { accept: "application/pdf, application/json", authorization: `Bearer ${key}` } });
      const bytes = new Uint8Array(await r.arrayBuffer());
      if (r.status < 400 && new TextDecoder("latin1").decode(bytes.slice(0, 1024)).includes("%PDF")) return { ok: true, value: { pdf: bytes, formatsAvailable } };
      let j: unknown = null;
      try { j = JSON.parse(new TextDecoder().decode(bytes.slice(0, 20_000))); } catch { /* not JSON */ }
      if (r.status < 400) return fail("not_found", "Courier partner has not generated the label yet", true);
      const e = errorFrom(r.status, j);
      return e.code === "LABEL_NOT_READY" ? fail("not_found", "The label is ready once the courier assigns the AWB — try again in a few minutes", true, e.code) : e;
    } catch (e) { return fail("timeout", `Courier partner did not respond: ${(e as Error).message}`, true); }
  },

  async schedulePickup(ctx, ref, date) {
    const orderId = parseQpbRef(ref.providerOrderRef);
    if (!orderId) return fail("validation", "No courier partner order number for this shipment");
    const r = await call(ctx, "POST", "/generatePickup", { orderIds: [idValue(orderId)], pickupDate: date }, 25_000);
    if (!r.ok) return r;
    const one = (r.json as { data?: { results?: unknown[] } } | null)?.data?.results?.[0] as Record<string, unknown> | undefined;
    const msg = clean(firstString(one, ["message"]), 200);
    if (one?.success === false && !/automatic|already/i.test(msg)) return fail("validation", msg || "The courier did not accept the pickup request", true);
    const pickupRef = firstString(one, ["pickupId", "pickupRef", "pickupNumber"]);
    return { ok: true, value: { scheduledFor: date, ...(pickupRef ? { pickupRef } : {}) } };
  },

  async track(ctx, awb) {
    const r = await call(ctx, "POST", "/trackOrder", { awb }, 15_000);
    if (!r.ok) return r;
    const t = parseQuickpostTrack(r.json, awb);
    const eta = firstString(r.json, ["data.estimatedDeliveryDate"]);
    return { ok: true, value: { awb, carrierName: t.courier ? carrierFromName(t.courier).name : "Courier", status: t.status, events: t.events, ...(eta ? { etaDate: eta } : {}) } };
  },

  /** shipment.tracking → events. shipment.details (AWB assigned) and test events carry no scan: accepted, nothing to add. */
  parseTrackingWebhook(body): Result<PushedUpdate[]> {
    const b = (body ?? {}) as Record<string, unknown>;
    const event = firstString(b, ["event"]);
    if (!event || !/^shipment\.(tracking|details)$/.test(event)) return fail("validation", "Unknown event");
    const d = (b.data ?? {}) as Record<string, unknown>;
    const awb = firstString(d, ["awbNumber"]);
    if (b.test === true || d.test === true || event !== "shipment.tracking" || !awb) return { ok: true, value: [] };
    const list = [...(Array.isArray(d.tracking) ? d.tracking : []), ...(d.latest ? [d.latest] : [])];
    const seen = new Set<string>();
    const events: TrackingEvent[] = parseQuickpostTrack({ data: { tracking: list } }, awb).events
      .filter((e) => { const k = `${e.occurredAt}|${e.rawStatus}|${e.location ?? ""}`; return seen.has(k) ? false : !!seen.add(k); })
      .map((e) => ({ ...e, status: mapQuickpostStatus(e.rawStatus) }));
    const eta = firstString(d, ["estimatedDeliveryDate"]);
    return { ok: true, value: events.length ? [{ awb, events, ...(eta ? { etaDate: eta } : {}) }] : [] };
  },

  async cancel(ctx, ref) {
    const orderId = parseQpbRef(ref.providerOrderRef);
    if (!orderId) return fail("validation", "No courier partner order number to cancel");
    const r = await call(ctx, "POST", "/cancelOrder", { orderId: idValue(orderId) }, 25_000);
    return r.ok || r.code === "ALREADY_CANCELLED" ? { ok: true, value: { acknowledged: true } } : r;
  },

  async ndrAction() { return unsupported("NDR action (not in the courier partner's B2B API — take it in their panel)"); },
};

/** Raw rate reply for Admin → Rate check. */
export async function quickpostB2bRaw(ctx: ProviderContext, req: QuoteRequest) {
  const r = await call(ctx, "POST", "/rateCalculator", rateBody(req));
  return { request: JSON.stringify(rateBody(req)), rates: (r.ok ? JSON.stringify(r.json) : `ERROR: ${r.code ?? ""} ${r.error.message}`).slice(0, 6000) };
}
