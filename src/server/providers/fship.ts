import type { ProviderQuote } from "@/server/pricing/engine";
import { amountToPaise, firstString, jsonOrNull } from "./delhivery-common";
import { carrierFromName, mapShipmozoStatus } from "./shipmozo";
import {
  type BookRequest, type ErrorCategory, type NormalizedStatus, type ProviderContext, type QuoteRequest, type Result, type ShippingAdapter, type TrackingEvent,
  chargeableWeight,
} from "./types";

/**
 * Fship (aggregator, B2C parcels) — "Fship API Integration Guide" V1.2.3.3 (owner's PDF, 2026-12-29), checked the same day against
 * their staging server. Base https://capi.fship.in/api (staging https://capi-qc.fship.in/api), header `signature`.
 *   Rates    POST /ratecalculator → shipment_rates[] { courier_id, courier_name, shipping_charge, cod_charge, service_mode, expectedDeliveryDate }
 *   Pickup   POST /addwarehouse → warehouseId (names are unique; no call lists the saved ones)
 *   Book     POST /createforwardorder { courierId, pick_Address_ID, … } → waybill, apiorderid, labelurl. Creates AND ships in one call.
 *   Request  POST /registerpickup { waybills } · Track POST /trackinghistory · Cancel POST /cancelorder · NDR POST /reattemptorder
 *
 * What the staging server showed and the guide does not say:
 *  - THE SAME orderId SENT TWICE GIVES TWO AWBs, and an order can only be looked up by its AWB. So a booking is sent exactly once:
 *    without a clear answer it is "ambiguous" (money on hold, a person checks the Fship panel), never sent again.
 *  - Every courier comes back whatever payment and express type is asked; the COD charge is separate and always filled in.
 *  - Amounts are whole rupees × 1.18, so GST is inside (the guide says "excluding GST"). Admin can switch it after a Rate check.
 *  - The customer's email is required. A refused booking answers HTTP 200 with status false and no waybill.
 * providerOrderRef = "FS:<apiorderid>" + "|<label link>" when they sent one. Quote ref = "fship:<courier id>:<air|surface>:<total paise>:<name>".
 */
export const FSHIP_BASE = { live: "https://capi.fship.in/api", test: "https://capi-qc.fship.in/api" } as const;
const VOL_DIVISOR = 5000;
const EWAY_FROM_PAISE = 50_000_00;
const RATE_TTL_MS = 10 * 60_000;

type Fail = { ok: false; status: number; error: { category: ErrorCategory; message: string; retryable: boolean } };
const fail = (category: ErrorCategory, message: string, retryable = false, status = 0): Fail => ({ ok: false, status, error: { category, message: message.slice(0, 300), retryable } });

type Reply = { ok: true; json: unknown };
/** HTTP 200 with `status: false` is a refusal. */
async function call(ctx: ProviderContext, method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 11_000): Promise<Reply | Fail> {
  const key = ctx.secrets.signature?.trim();
  if (!key) return fail("auth", "Courier partner client key is not configured");
  let r: Response, j: unknown;
  try {
    r = await ctx.fetch(`${FSHIP_BASE[ctx.mode]}/${path}`, {
      method, timeoutMs, headers: { accept: "application/json", "content-type": "application/json", signature: key },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    j = await jsonOrNull(r);
  } catch (e) { return fail("timeout", `Courier partner did not respond: ${(e as Error).message}`, true); }
  const msg = firstString(j, ["response", "message", "title", "raw"]) || `HTTP ${r.status}`;
  if (r.status === 401 || r.status === 403) return fail("auth", "Courier partner refused the client key", false, r.status);
  if (r.status === 429) return fail("rate_limited", "Courier partner request limit reached — try again in a few minutes", true, 429);
  if (r.status === 404) return fail("not_found", msg, false, 404);
  if (r.status >= 500) return fail("upstream", `Courier partner error: ${msg}`, true, r.status);
  if (r.status >= 400 || (j as { status?: unknown } | null)?.status === false) {
    return /does not exist/i.test(msg) ? fail("not_found", msg, false, r.status) : fail("validation", msg, false, r.status);
  }
  return { ok: true, json: j };
}

const rupees = (paise: number) => Math.round(paise) / 100;
const cm = (mm: number) => Math.max(1, Math.ceil(mm / 10));
const phone10 = (s: string | null | undefined) => { const d = String(s ?? "").replace(/\D/g, "").slice(-10); return /^[1-9]\d{9}$/.test(d) ? d : ""; };
const clean = (s: string | null | undefined, max = 190) => String(s ?? "").replace(/[<>"`]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const mail = (s: string | null | undefined) => (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s ?? "").trim()) ? String(s).trim().slice(0, 100) : "noreply@vishwaship.in");
const oneParcel = (packages: QuoteRequest["packages"]) => packages.reduce((t, p) => t + p.count, 0) === 1;
const awbText = (s: string | null) => { const t = (s ?? "").trim(); return /^[A-Za-z0-9-]{5,40}$/.test(t) && /\d/.test(t) ? t : null; };
/** The amount collected on COD (their COD charge depends on it), else the declared value. */
const shipmentValue = (r: { paymentType: string; codAmount?: number; declaredValue?: number }) => Math.max(1_00, (r.paymentType === "cod" ? r.codAmount : r.declaredValue) || r.declaredValue || 0);
const preTax = (ctx: ProviderContext, paise: number) => (ctx.config.gstTreatment === "exclusive" ? paise : Math.round((paise * 100) / 118));

const labelLink = (s: string | null) => { try { const u = new URL(s ?? ""); return u.protocol === "https:" && (u.hostname === "fship.in" || u.hostname.endsWith(".fship.in")) ? u.href : null; } catch { return null; } };
export const fsRef = (orderId: string, label?: string | null) => `FS:${orderId}${labelLink(label ?? null) ? `|${labelLink(label ?? null)}` : ""}`;
export function parseFsRef(ref: string | null | undefined): { orderId: string; label: string | null } | null {
  const m = /^FS:(\d+)(?:\|(.+))?$/.exec(String(ref ?? ""));
  return m ? { orderId: m[1], label: labelLink(m[2] ?? null) } : null;
}

/* ---------- rates ---------- */
type Row = { id: string; name: string; freight: number; cod: number; mode: "air" | "surface"; etaDays?: number };

/** Their times carry no zone: Indian time. */
const isoTime = (v: string | null) => {
  if (!v) return null;
  const s = v.trim().replace(" ", "T");
  const t = new Date(/(z|[+-]\d{2}:?\d{2})$/i.test(s) ? s : /T\d{2}:\d{2}/.test(s) ? `${s}+05:30` : `${s}T00:00:00+05:30`).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

/** Couriers that can be booked: a courier id, a price, and on COD a COD charge (none = we would not know the cost). */
export function parseFshipRates(j: unknown, cod: boolean, now = Date.now()): Row[] {
  const list = (j as { shipment_rates?: unknown } | null)?.shipment_rates;
  const out: Row[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    const id = firstString(x, ["courier_id"]) ?? "", freight = amountToPaise(firstString(x, ["shipping_charge"])), codCharge = cod ? amountToPaise(firstString(x, ["cod_charge"])) : 0;
    const name = clean(firstString(x, ["courier_name"]), 60).replace(/:/g, " ");
    if (!/^[1-9]\d*$/.test(id) || !name || freight <= 0 || (cod && codCharge <= 0) || /\breverse\b/i.test(name) || out.some((o) => o.id === id)) continue;
    const eta = isoTime(firstString(x, ["expectedDeliveryDate"])), days = eta ? Math.ceil((new Date(eta).getTime() - now) / 86_400_000 - 0.01) : 0;
    out.push({ id, name, freight, cod: codCharge, mode: /air|express/i.test(firstString(x, ["service_mode"]) ?? "") ? "air" : "surface", ...(days >= 1 && days <= 30 ? { etaDays: days } : {}) });
  }
  return out;
}

const measures = (p: QuoteRequest["packages"][number]) => {
  const L = cm(p.lengthMm), W = cm(p.breadthMm), H = cm(p.heightMm);
  return { shipment_Weight: Math.max(0.001, p.actualWeightGrams / 1000), shipment_Length: L, shipment_Width: W, shipment_Height: H, volumetric_Weight: Math.round(((L * W * H) / VOL_DIVISOR) * 1000) / 1000 };
};
const rateBody = (req: QuoteRequest) => ({
  source_Pincode: req.originPincode, destination_Pincode: req.destinationPincode, payment_Mode: req.paymentType === "cod" ? "COD" : "P",
  amount: rupees(shipmentValue(req)), express_Type: "surface", ...measures(req.packages[0]),
});

const rateCache = new Map<string, { until: number; answer: Promise<Result<Row[]>> }>();
export function _resetFship() { rateCache.clear(); }

async function rates(ctx: ProviderContext, req: QuoteRequest, fresh = false): Promise<Result<Row[]>> {
  const body = rateBody(req), now = Date.now();
  // prepaid prices do not depend on the value of the goods
  const key = JSON.stringify([ctx.accountId, ctx.mode, { ...body, amount: req.paymentType === "cod" ? body.amount : 0 }]);
  const hit = rateCache.get(key);
  if (!fresh && hit && hit.until > now) return hit.answer;
  if (rateCache.size > 2000) for (const [k, v] of rateCache) if (v.until <= now || rateCache.size > 2000) rateCache.delete(k);
  // the promise is kept, so the same question asked at the same moment is sent once
  const answer = (async (): Promise<Result<Row[]>> => {
    const r = await call(ctx, "POST", "ratecalculator", body);
    if (r.ok) return { ok: true, value: parseFshipRates(r.json, req.paymentType === "cod") };
    return r.error.category === "validation" && /serv[ia]*ce?able/i.test(r.error.message) ? { ok: true, value: [] } : r; // "Pickup/Desitination pincode not servicable."
  })();
  rateCache.set(key, { until: now + RATE_TTL_MS, answer });
  const r = await answer;
  if (!r.ok) rateCache.delete(key);
  return r;
}

const allowed = (ctx: ProviderContext, x: Row) => {
  const only = ((ctx.config.courierIds as string[] | undefined) ?? []).map((v) => String(v).trim().toLowerCase()).filter(Boolean);
  return !only.length || only.includes(x.id) || only.includes(x.name.toLowerCase());
};

/* ---------- booking ---------- */
export function fshipOrderBody(req: BookRequest, courierId: string, air: boolean) {
  const value = shipmentValue(req), cod = req.paymentType === "cod", d = req.consignee;
  const priced = req.products.length > 0 && req.products.every((p) => p.unitPrice > 0 && p.qty >= 1);
  const items: BookRequest["products"] = priced ? req.products : [{ name: req.products.map((p) => p.name).join(", ") || "Goods", qty: 1, unitPrice: value }];
  return {
    customer_Name: clean(d.name, 100) || "Customer", customer_Mobile: phone10(d.mobile), customer_Emailid: mail(d.email), customer_Address: clean([d.line1, d.line2].filter(Boolean).join(", "), 300),
    landMark: "", customer_Address_Type: "Home", customer_PinCode: d.pincode, customer_City: clean(d.city, 60),
    orderId: req.orderNumber, invoice_Number: clean(req.invoiceNumber, 40) || req.orderNumber, // the number staff can find in the Fship panel
    payment_Mode: cod ? 1 : 2, express_Type: air ? "air" : "surface", is_Ndd: 0, order_Amount: rupees(value), tax_Amount: 0, extra_Charges: 0, total_Amount: rupees(value), cod_Amount: cod ? rupees(req.codAmount) : 0,
    ...measures(req.packages[0]), latitude: 0, longitude: 0, pick_Address_ID: Number(req.pickup.providerWarehouseRef), return_Address_ID: 0,
    products: items.map((x, i) => ({ productId: "", productName: clean(x.name, 100) || "Goods", unitPrice: rupees(x.unitPrice), quantity: Math.max(1, x.qty), productCategory: "", hsnCode: clean(x.hsn, 12), sku: clean(x.sku, 40) || `ITEM${i + 1}`, taxRate: 0, productDiscount: rupees(x.discount ?? 0) })),
    courierId: Number(courierId),
  };
}

/* ---------- tracking ---------- */
/** Their words: Manifested / Pickup Initiated = waiting for the courier, Dispatched = out for delivery. */
export function mapFshipStatus(raw: string): NormalizedStatus {
  const s = raw.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (/^(order |shipment )?cancell?ed$/.test(s)) return "cancelled";
  if (!s || s === "booked") return "booked";
  if (s === "manifested" || /^pickup (initiated|registered|generated)/.test(s)) return "pickup_pending";
  if (s === "dispatched") return "out_for_delivery";
  if (/^(exception|delivery exception)$/.test(s)) return "ndr";
  return mapShipmozoStatus(raw);
}

export function parseFshipTrack(j: unknown) {
  const top = (j ?? {}) as { summary?: unknown; trackingdata?: unknown };
  const current = clean(firstString(top.summary, ["status"]), 120), seen = new Set<string>();
  const events: TrackingEvent[] = [];
  for (const x of Array.isArray(top.trackingdata) ? top.trackingdata : []) {
    const raw = clean(firstString(x, ["status", "Status"]), 120), at = isoTime(firstString(x, ["dateandTime", "DateandTime", "dateAndTime"]));
    if (!raw || !at || seen.has(`${raw}|${at}`)) continue;
    seen.add(`${raw}|${at}`);
    const place = clean(firstString(x, ["location", "Location"]), 120), words = clean(firstString(x, ["remark", "Remark"]), 200);
    events.push({ status: mapFshipStatus(raw), rawStatus: raw, occurredAt: at, ...(place ? { location: place } : {}), ...(words && words.toLowerCase() !== raw.toLowerCase() ? { remark: words } : {}) });
  }
  events.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const eta = isoTime(firstString(top.summary, ["expectedDeliveryDate"]));
  return { current, courier: firstString(top.summary, ["fulfilledby"]), etaDate: eta ?? undefined, events, status: current ? mapFshipStatus(current) : events.at(-1)?.status ?? ("booked" as NormalizedStatus) };
}

export const fshipAdapter: ShippingAdapter = {
  key: "fship",
  displayName: "Fship",
  implemented: ["authenticate", "health", "warehouse_sync", "serviceability", "quote", "book", "label", "pickup", "track", "cancel", "ndr"],
  paymentModes: ["prepaid", "cod"],
  pickupScope: "shipment",

  async health(ctx) {
    const r = await call(ctx, "GET", "getallcourier");
    if (!r.ok) return r;
    if (!Array.isArray(r.json)) return fail("upstream", "Courier partner gave no courier list", true);
    return { ok: true, value: { message: `Courier partner client key accepted (${r.json.length} couriers on the account)` } };
  },

  async registerWarehouse(ctx, w) {
    const mobile = phone10(w.mobile);
    if (!mobile) return fail("validation", "The pickup address needs a 10-digit mobile number");
    const add = (name: string) => call(ctx, "POST", "addwarehouse", {
      warehouseId: 0, warehouseName: name, contactName: clean(w.contactName, 60) || "Seller", addressLine1: clean(w.line1, 200), addressLine2: clean(w.line2, 200),
      pincode: w.pincode, city: clean(w.city, 60), stateId: 0, countryId: 0, phoneNumber: mobile, email: mail(w.email), // state 0: they read it from the PIN code
    }, 20_000);
    const name = `VS-${w.code}`.slice(0, 50);
    let r = await add(name);
    // The name is taken (an earlier answer was lost) and no call gives its id back: save it under a new name.
    if (!r.ok && /already exist/i.test(r.error.message)) r = await add(`${name}-${Date.now().toString(36).slice(-5)}`);
    if (!r.ok) return r;
    const ref = firstString(r.json, ["warehouseId"]) ?? "";
    return /^[1-9]\d*$/.test(ref) ? { ok: true, value: { ref } } : fail("validation", "The courier partner did not save the pickup address", true);
  },

  async quote(ctx, req) {
    if (req.mode !== "B2C" || req.paymentType === "fod" || req.direction === "reverse" || !oneParcel(req.packages)) return { ok: true, value: [] };
    if (Math.max(shipmentValue(req), req.declaredValue ?? 0) >= EWAY_FROM_PAISE) return { ok: true, value: [] };
    const r = await rates(ctx, req);
    if (!r.ok) return r;
    const grams = chargeableWeight(req.packages, { divisor: VOL_DIVISOR, roundToGrams: 500, minGrams: 500 }).chargeableGrams;
    const value: ProviderQuote[] = r.value.filter((x) => allowed(ctx, x)).map((x) => {
      const c = carrierFromName(x.name);
      return {
        provider: "fship", carrierCode: c.code.replace(/^sm-/, "fs-"), carrierName: c.name, serviceName: x.name, mode: "B2C", ...(x.etaDays ? { etaDays: x.etaDays } : {}),
        components: [{ code: "freight", label: "Freight", amount: preTax(ctx, x.freight) }, ...(x.cod ? [{ code: "cod_fee" as const, label: "COD charge", amount: preTax(ctx, x.cod) }] : [])],
        taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: grams, providerQuoteRef: `fship:${x.id}:${x.mode}:${x.freight + x.cod}:${x.name}`,
      };
    });
    return value.length ? { ok: true, value } : fail("not_serviceable", `Courier partner has no courier from ${req.originPincode} to ${req.destinationPincode} for this shipment`);
  },

  async book(ctx, req) {
    if (req.mode !== "B2C") return fail("validation", "This courier partner books B2C parcels only");
    if (req.paymentType === "fod") return fail("validation", "This courier partner does not offer freight on delivery");
    if (!oneParcel(req.packages)) return fail("validation", "This courier partner books one package per order");
    if (!phone10(req.consignee.mobile)) return fail("validation", "The delivery address needs a 10-digit mobile number");
    if (Math.max(shipmentValue(req), req.declaredValue) >= EWAY_FROM_PAISE) return fail("validation", "This courier partner does not take orders of ₹50,000 or more (e-way bill) — choose another courier");
    if (!/^[1-9]\d*$/.test(req.pickup.providerWarehouseRef ?? "")) return fail("validation", "This pickup address is not registered with the courier partner yet");
    const m = /^fship:(\d+):(air|surface):(\d+):(.+)$/.exec(req.quote.providerQuoteRef ?? "");
    if (!m) return fail("validation", "This quote is not from this courier partner — refresh rates");
    const [, courierId, expressType, quoted, name] = m;

    // 1. loss guard: the courier must not cost more than the customer was quoted
    const now = await rates(ctx, { mode: "B2C", originPincode: req.pickup.pincode, destinationPincode: req.consignee.pincode, paymentType: req.paymentType, codAmount: req.codAmount, declaredValue: req.declaredValue, packages: req.packages }, true);
    if (!now.ok) return now.error.category === "auth" ? now : fail("validation", "The courier partner is not responding — nothing was booked, please try again in a few minutes", true);
    const row = now.value.find((x) => x.id === courierId);
    if (!row) return fail("validation", `${name} is no longer offered for this shipment — nothing was booked, please refresh rates`);
    const total = row.freight + row.cod;
    if (total > Number(quoted) + 100) return fail("validation", `${name} now costs more than quoted — nothing was booked, please refresh rates`);

    // 2. book, exactly once (a repeat would make a second AWB)
    const b = await call(ctx, "POST", "createforwardorder", fshipOrderBody(req, courierId, expressType === "air"), 55_000);
    if (!b.ok) {
      if (["timeout", "upstream"].includes(b.error.category)) return fail("ambiguous", `No clear answer from the courier partner — look for order ${req.orderNumber} in the Fship panel before booking it again (${b.error.message})`);
      if (/balance|recharge/i.test(b.error.message)) return fail("validation", "The courier partner account has too little balance for this booking — choose another courier");
      return b.error.category === "not_found" ? fail("validation", b.error.message) : b;
    }
    const orderId = firstString(b.json, ["apiorderid"]) ?? "", awb = awbText(firstString(b.json, ["waybill"]));
    if (!/^[1-9]\d*$/.test(orderId) && !awb) return fail("ambiguous", `The courier partner gave no AWB — look for order ${req.orderNumber} in the Fship panel before booking it again`);
    const label = firstString(b.json, ["labelurl"]);
    return { ok: true, value: { providerOrderRef: fsRef(orderId || "0", label), awb, carrierChargePaise: preTax(ctx, total), state: awb ? "confirmed" : "pending_async", labelAvailable: !!awb } };
  },

  /** Their API finds an order only by its AWB, so an unclear booking is settled by a person in the panel; never guessed. */
  async lookupBooking() { return fail("not_found", "The courier partner has no order search — check this order number in the Fship panel"); },

  async label(ctx, ref, format) {
    const formatsAvailable = ["thermal_4x6" as const];
    if (format !== "thermal_4x6") return { ok: true, value: { formatsAvailable } };
    const url = parseFsRef(ref.providerOrderRef)?.label;
    if (!url) return fail("not_found", "The courier partner sent no label link for this shipment");
    try {
      const r = await ctx.fetch(url, { method: "GET", timeoutMs: 20_000, headers: { accept: "application/pdf" } });
      const pdf = new Uint8Array(await r.arrayBuffer());
      if (r.status >= 400 || !new TextDecoder("latin1").decode(pdf.slice(0, 1024)).includes("%PDF")) return fail("not_found", `The courier partner's label could not be opened (HTTP ${r.status})`);
      return { ok: true, value: { pdf, formatsAvailable } };
    } catch (e) { return fail("timeout", `Courier partner did not send the label: ${(e as Error).message}`, true); }
  },

  /** Asking again gives the same pickup back, so a repeat is safe. */
  async schedulePickup(ctx, ref, date) {
    if (!ref.awb) return fail("validation", "No AWB yet");
    const r = await call(ctx, "POST", "registerpickup", { waybills: [ref.awb] }, 25_000);
    if (!r.ok) return r;
    const pickupRef = firstString(r.json, ["apipickuporderids.0.pickupOrderId"]), on = firstString(r.json, ["apipickuporderids.0.pickupDate"])?.slice(0, 10);
    if (!pickupRef || pickupRef === "0") return fail("upstream", "The courier partner did not confirm the pickup", true);
    return { ok: true, value: { pickupRef, scheduledFor: on && /^\d{4}-\d{2}-\d{2}$/.test(on) && on > "2020" ? on : date } };
  },

  async track(ctx, awb) {
    const r = await call(ctx, "POST", "trackinghistory", { waybill: awb });
    if (!r.ok) return r;
    const t = parseFshipTrack(r.json);
    if (!t.current && !t.events.length) return fail("not_found", "No tracking data yet", true);
    return { ok: true, value: { awb, carrierName: t.courier ? carrierFromName(t.courier).name : "Courier", status: t.status, ...(t.etaDate ? { etaDate: t.etaDate } : {}), events: t.events } };
  },

  async cancel(ctx, ref) {
    if (!ref.awb) return fail("validation", "No AWB to cancel yet");
    const r = await call(ctx, "POST", "cancelorder", { reason: "Cancelled by the seller", waybill: ref.awb }, 25_000);
    return r.ok || /already (been )?cancel/i.test(r.error.message) ? { ok: true, value: { acknowledged: true } } : r;
  },

  async ndrAction(ctx, ref, action) {
    const orderId = Number(parseFsRef(ref.providerOrderRef)?.orderId ?? 0);
    if (!orderId) return fail("validation", "No courier partner order number for this shipment");
    const p = action.payload ?? {}, line1 = clean(String(p.line1 ?? ""), 300), mobile = phone10(String(p.mobile ?? ""));
    const kind = action.kind === "rto" ? "rto" : action.kind === "reattempt" ? "re-attempt" : line1 ? "change-address" : "change-phone";
    if (kind === "change-phone" && !mobile) return fail("validation", "Enter the new address or a 10-digit mobile number");
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(p.date ?? "")) ? String(p.date) : new Date(Date.now() + 29.5 * 3600_000).toISOString().slice(0, 10); // tomorrow, Indian time
    const r = await call(ctx, "POST", "reattemptorder", { apiorderid: orderId, action: kind, reattempt_date: `${day}T06:00:00.000Z`, contact_name: "", complete_address: line1, landmark: "", mobilenumber: mobile, remarks: clean(String(p.comments ?? ""), 200) || (kind === "rto" ? "Return to seller" : "Please deliver again") }, 20_000);
    return r.ok ? { ok: true, value: { acknowledged: true } } : r;
  },
};

/** Raw rate reply for Admin → Rate check. */
export async function fshipRaw(ctx: ProviderContext, req: QuoteRequest): Promise<Record<string, string>> {
  const r = await call(ctx, "POST", "ratecalculator", rateBody(req));
  return { request: JSON.stringify(rateBody(req)), rates: (r.ok ? JSON.stringify(r.json) : `ERROR: ${r.error.message}`).slice(0, 8000) };
}
