import { createHash, randomBytes } from "node:crypto";
import type { ProviderQuote } from "@/server/pricing/engine";
import { amountToPaise, firstString, jsonOrNull } from "./delhivery-common";
import { carrierFromName, mapShipmozoStatus } from "./shipmozo";
import {
  type BookRequest, type BookResult, type ErrorCategory, type NormalizedStatus, type ProviderContext, type PushedUpdate, type QuoteRequest, type Result, type ShippingAdapter, type TrackingEvent,
  chargeableWeight, unsupported,
} from "./types";

/**
 * BlitzShipz (aggregator, B2C "Express" parcels) — their Open API documentation (www.app.blitzshipz.com/open-api/documentation,
 * read 2026-12-21). Base https://open.blitzshipz.com/api/v1, header x-api-key (panel → Settings → Profile → Access Key).
 *   Rates    POST /serviceability-rates { originPincode, destinationPincode, paymentMode, weight, … } → data.couriers[] { vendorCode, vendorName, serviceable, tat, rate.totalAmount }
 *   Pickup   POST /warehouses · GET /warehouses (stored name = "<business id> - <name>")
 *   Order    POST /orders → awb = their order id (CX… / CD…), nothing booked yet
 *            The live reply is not the documented one (2026-12-29: order made in the panel, no number where we read it), see createdOrderId.
 *            Without a number: POST /rates/by-reference { referenceNumber } → orderId + rates; refused when two orders share the reference.
 *   Re-rate  POST /rates { orderId } → data.rates.basePricing[] / advancePricing[] { vendorCode, totalAmount }
 *   Book     POST /orders/{orderId}/generate-awb { vendorCode, weight, amount } → data.awbs[orderId]. An order already live is refused
 *            with its waybill (409), so asking twice can never ship twice.
 *   Track    GET /orders/{order id or AWB}/track · Cancel POST /orders/open/cancel/{AWB} · Label POST /labels/thermal (PDF)
 *   Webhook  ORDER_STATUS_UPDATE → our tracking webhook URL (token in the URL)
 *
 * Limits that shaped this adapter:
 *  - 100 requests per 15 minutes for the whole account. Rates are cached per lane + weight slab, and a budget keeps room for
 *    bookings: rates and tracking stop first. For the same reason a pickup address is registered at its first booking, not for
 *    every customer when the account is switched on.
 *  - Amounts include 18% GST (the panel shows ₹54.28 = ₹46.00 + ₹8.28), the COD charge is inside them.
 *  - No e-way bill field, and their panel demands one from ₹50,000: such orders are not offered.
 *  - The NDR call documents no action or remark, so it is not used. Freight (B2B) is not in the Open API.
 * providerOrderRef = "BZ:<orderId>". Quote ref = "blitzshipz:<vendorCode>:<total paise as quoted>:<vendor name>".
 */
export const BLITZSHIPZ_BASE = "https://open.blitzshipz.com/api/v1";
const VOL_DIVISOR = 5000;
const SLAB_GRAMS = 500;
const EWAY_FROM_PAISE = 50_000_00;

type Fail = { ok: false; status: number; error: { category: ErrorCategory; message: string; retryable: boolean; detail?: string } };
const fail = (category: ErrorCategory, message: string, retryable = false, status = 0): Fail => ({ ok: false, status, error: { category, message: message.slice(0, 300), retryable } });

/* ---------- request budget (their limit: 100 per 15 minutes) ---------- */
export type Use = "rates" | "track" | "book";
const WINDOW_MS = 15 * 60_000;
/** Highest number of requests already made in the window at which this kind of call may still be sent. */
const CEILING: Record<Use, number> = { rates: 55, track: 70, book: 96 };
const sent = new Map<string, number[]>();
const pausedUntil = new Map<string, number>();
const inWindow = (id: string, now: number) => { const xs = (sent.get(id) ?? []).filter((t) => now - t < WINDOW_MS); sent.set(id, xs); return xs; };
export function takeBudget(accountId: string, use: Use, now = Date.now()): boolean {
  if ((pausedUntil.get(accountId) ?? 0) > now && use !== "book") return false;
  const xs = inWindow(accountId, now);
  if (xs.length >= CEILING[use]) return false;
  xs.push(now);
  return true;
}

/* ---------- caches ---------- */
type Row = { code: string; name: string; totalPaise: number; etaDays?: number };
const RATE_TTL_MS = 20 * 60_000;
const rateCache = new Map<string, { until: number; answer: Promise<Result<Row[]>> }>();
const warehouseNames = new Map<string, string>();
export function _resetBlitzshipz() { sent.clear(); pausedUntil.clear(); rateCache.clear(); warehouseNames.clear(); }

function errorText(j: unknown, status: number) {
  const list = (j as { errors?: unknown } | null)?.errors;
  const detail = Array.isArray(list) ? list.map((e) => [firstString(e, ["field"]), firstString(e, ["message"])].filter(Boolean).join(": ")).filter(Boolean).join("; ") : "";
  return detail || firstString(j, ["message", "error", "data.message"]) || `HTTP ${status}`;
}

type Reply = { ok: true; json: unknown; bytes?: Uint8Array };
async function call(ctx: ProviderContext, use: Use, method: "GET" | "POST", path: string, body?: unknown, opts: { timeoutMs?: number; pdf?: boolean } = {}): Promise<Reply | Fail> {
  const key = ctx.secrets.apiKey?.trim();
  if (!key) return fail("auth", "Courier partner access key is not configured");
  if (!takeBudget(ctx.accountId, use)) return fail("rate_limited", "Courier partner request limit reached — try again in a few minutes", true);
  let r: Response;
  let j: unknown = null;
  let bytes: Uint8Array | undefined;
  try {
    r = await ctx.fetch(`${BLITZSHIPZ_BASE}${path}`, {
      method, timeoutMs: opts.timeoutMs ?? 11_000,
      headers: { accept: opts.pdf ? "application/pdf, application/json" : "application/json", "x-api-key": key, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (opts.pdf && r.status < 400) bytes = new Uint8Array(await r.arrayBuffer());
    else j = await jsonOrNull(r);
  } catch (e) { return fail("timeout", `Courier partner did not respond: ${(e as Error).message}`, true); }
  if (r.status < 400 && (j as { success?: unknown } | null)?.success !== false) return { ok: true, json: j, bytes };
  const msg = errorText(j, r.status);
  if (r.status === 401 || r.status === 403) return fail("auth", `Courier partner refused the access key: ${msg}`, false, r.status);
  if (r.status === 429) {
    // "Warehouse limit exceeded for your plan" is answered with 429 as well: that one does not pass with time
    if (/warehouse/i.test(msg)) return fail("validation", "The courier partner account cannot take more pickup addresses on its plan", false, 429);
    pausedUntil.set(ctx.accountId, Date.now() + 2 * 60_000);
    return fail("rate_limited", "Courier partner request limit reached — try again in a few minutes", true, 429);
  }
  if (r.status === 404) return fail("not_found", msg, false, 404);
  if (r.status >= 500) return fail("upstream", `Courier partner error: ${msg}`, true, r.status);
  return fail("validation", msg, false, r.status);
}

const rupees = (paise: number) => Math.round(paise) / 100;
const cm = (mm: number) => Math.max(1, Math.ceil(mm / 10));
const phone10 = (s: string | null | undefined) => { const d = String(s ?? "").replace(/\D/g, "").slice(-10); return /^[1-9]\d{9}$/.test(d) ? d : ""; };
const clean = (s: string | null | undefined, max = 190) => String(s ?? "").replace(/[<>"`]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

export const bzRef = (orderId: string) => `BZ:${orderId}`;
export const parseBzRef = (ref: string | null | undefined) => /^BZ:(.+)$/.exec(String(ref ?? ""))?.[1] ?? null;

/** Billable weight, rounded up to the 0.5 kg steps of their rate card: same price, and one cached rate serves the whole step. */
export const slabGrams = (packages: QuoteRequest["packages"]) => chargeableWeight(packages, { divisor: VOL_DIVISOR, roundToGrams: SLAB_GRAMS, minGrams: SLAB_GRAMS }).chargeableGrams;
const oneParcel = (packages: QuoteRequest["packages"]) => packages.reduce((t, p) => t + p.count, 0) === 1;
/** The value their COD charge is worked out on: the amount to collect, else the declared value. */
const shipmentValue = (r: { paymentType: string; codAmount?: number; declaredValue?: number }) => Math.max(1_00, (r.paymentType === "cod" ? r.codAmount : r.declaredValue) || r.declaredValue || 0);

/** Their totals include GST unless Admin says otherwise after a rate check. */
const gstInside = (ctx: ProviderContext) => ctx.config.gstTreatment !== "exclusive";
const preTax = (ctx: ProviderContext, totalPaise: number) => (gstInside(ctx) ? Math.round((totalPaise * 100) / 118) : totalPaise);

/** Couriers that can be booked, with a price. A courier listed as serviceable without a price is left out. */
export function parseCouriers(j: unknown, cod: boolean): Row[] {
  const list = (j as { data?: { couriers?: unknown } } | null)?.data?.couriers;
  const out: Row[] = [];
  for (const x of (Array.isArray(list) ? list : []) as Array<Record<string, unknown> | null>) {
    if (!x || x.serviceable !== true || (cod ? x.codAvailable === false : x.prepaidAvailable === false)) continue;
    const code = clean(firstString(x, ["vendorCode"]), 20), totalPaise = amountToPaise(firstString(x, ["rate.totalAmount"]));
    if (!/^[A-Za-z0-9_-]+$/.test(code) || totalPaise <= 0 || out.some((o) => o.code === code)) continue;
    const tat = Number(x.tat);
    out.push({ code, name: clean(firstString(x, ["vendorName"]), 60).replace(/:/g, " ") || code, totalPaise, ...(x.tat != null && tat > 0 ? { etaDays: Math.ceil(tat) } : {}) });
  }
  return out;
}

const rateBody = (req: QuoteRequest) => {
  const p = req.packages[0];
  return {
    originPincode: Number(req.originPincode), destinationPincode: Number(req.destinationPincode), paymentMode: req.paymentType === "cod" ? "COD" : "Prepaid",
    weight: slabGrams(req.packages) / 1000, declaredAmount: rupees(shipmentValue(req)), length: cm(p.lengthMm), breadth: cm(p.breadthMm), height: cm(p.heightMm),
  };
};

async function lanes(ctx: ProviderContext, req: QuoteRequest): Promise<Result<Row[]>> {
  const cod = req.paymentType === "cod", now = Date.now();
  // Prepaid prices depend on lane + weight step only; a COD charge also depends on the amount.
  const key = [ctx.accountId, req.originPincode, req.destinationPincode, slabGrams(req.packages), cod ? `cod${shipmentValue(req)}` : "prepaid"].join("|");
  const hit = rateCache.get(key);
  if (hit && hit.until > now) return hit.answer;
  if (rateCache.size > 2000) for (const [k, v] of rateCache) if (v.until <= now || rateCache.size > 2000) rateCache.delete(k);
  // the promise is kept, so the same question asked at the same moment is sent once
  const answer = (async (): Promise<Result<Row[]>> => {
    const r = await call(ctx, "rates", "POST", "/serviceability-rates", rateBody(req));
    return r.ok ? { ok: true, value: parseCouriers(r.json, cod) } : r;
  })();
  rateCache.set(key, { until: now + RATE_TTL_MS, answer });
  const r = await answer;
  if (!r.ok) rateCache.delete(key);
  return r;
}

const allowed = (ctx: ProviderContext, code: string, name: string) => {
  const only = ((ctx.config.courierIds as string[] | undefined) ?? []).map((x) => String(x).trim().toLowerCase()).filter(Boolean);
  return !only.length || only.includes(code.toLowerCase()) || only.includes(name.toLowerCase());
};

/** Their name for a pickup address: from our content, so an edited address becomes a new one and a retry finds its own. */
export function warehouseName(p: BookRequest["pickup"]) {
  const h = createHash("sha256").update([p.name, phone10(p.mobile), p.line1, p.line2 ?? "", p.pincode, p.city, p.state].join("|").toLowerCase()).digest("hex");
  return `VS${h.slice(0, 12).toUpperCase()}`;
}

/** Register the pickup address on its first booking; afterwards the stored name is known. */
async function pickupWarehouse(ctx: ProviderContext, p: BookRequest["pickup"]): Promise<Result<string>> {
  const name = warehouseName(p), key = `${ctx.accountId}|${name}`;
  const known = warehouseNames.get(key);
  if (known) return { ok: true, value: known };
  const keep = (full: string): Result<string> => { warehouseNames.set(key, full); return { ok: true, value: full }; };
  const r = await call(ctx, "book", "POST", "/warehouses", {
    name, address: clean([p.line1, p.line2].filter(Boolean).join(", "), 250), pin: p.pincode, city: clean(p.city, 60), state: clean(p.state, 60),
    phone: phone10(p.mobile), email: clean(p.email, 100) || "noreply@vishwaship.in", returnSame: true, primary: false,
  }, { timeoutMs: 20_000 });
  const made = r.ok ? firstString(r.json, ["data.warehouse.name"]) : null;
  if (made) return keep(made);
  if (!r.ok && r.status !== 409 && !["timeout", "upstream"].includes(r.error.category)) return r;
  // it exists already, or the answer was lost: read the exact stored name
  const l = await call(ctx, "book", "GET", "/warehouses");
  if (!l.ok) return l;
  const list = (l.json as { data?: { warehouses?: unknown } } | null)?.data?.warehouses;
  const full = (Array.isArray(list) ? list : []).map((w) => firstString(w, ["name"]) ?? "").find((n) => n === name || n.endsWith(` - ${name}`));
  return full ? keep(full) : r.ok ? fail("validation", "The courier partner did not save the pickup address", true) : r;
}

/** POST /orders body. The order total must equal what is collected on COD. `reference` is new for every attempt, so it always means one order. */
export function blitzshipzOrderBody(req: BookRequest, warehouse: string, reference: string) {
  const value = shipmentValue(req);
  const priced = req.products.length > 0 && req.products.every((p) => p.unitPrice > 0 && p.qty >= 1);
  const items = priced ? req.products : [{ name: req.products.map((p) => p.name).join(", ") || "Goods", qty: 1, unitPrice: value, sku: undefined }];
  const sum = items.reduce((t, p) => t + p.unitPrice * p.qty, 0);
  const p = req.packages[0], d = req.consignee;
  const L = cm(p.lengthMm), B = cm(p.breadthMm), H = cm(p.heightMm);
  return {
    warehouseName: warehouse, sellerName: clean(req.pickup.name, 100) || "Seller", sellerAddress: clean([req.pickup.line1, req.pickup.line2, req.pickup.city].filter(Boolean).join(", "), 250),
    dropName: clean(d.name, 100) || "Customer", dropAddress: clean([d.line1, d.line2].filter(Boolean).join(", "), 300), dropCity: clean(d.city, 60), dropState: clean(d.state, 60),
    ...(d.email ? { dropEmail: clean(d.email, 100) } : {}), dropMobile: phone10(d.mobile), dropPincode: Number(d.pincode), referenceNumber: reference,
    totalTaxes: 0, totalAmount: rupees(value), fragile: false, paymentMode: req.paymentType === "cod" ? "COD" : "Prepaid",
    items: items.map((x, i) => ({ sku: clean(x.sku, 40) || `ITEM${i + 1}`, name: clean(x.name, 100) || "Goods", itemName: clean(x.name, 100) || "Goods", quantity: Math.max(1, x.qty), unitPrice: rupees(x.unitPrice), taxAmount: 0, length: 0, breadth: 0, height: 0, weight: 0 })),
    l: L, b: B, h: H, volumentricWeight: Math.round(((L * B * H) / VOL_DIVISOR) * 1000) / 1000, actualWeight: Math.max(0.001, p.actualWeightGrams / 1000), // "volumentric" is their spelling
    discountAmount: rupees(Math.max(0, sum - value)), shippingCost: rupees(Math.max(0, value - sum)),
  };
}

const ORDER_NO = /\bC[A-Z]\d{4,12}\b/;
/**
 * Their order number (CX… / CD…) in a create or by-reference reply: the documented places first, then any order-id / awb
 * field at any depth, then the message. Other fields are never read: a product code of the customer could look the same.
 */
export function createdOrderId(j: unknown): string | null {
  const direct = firstString(j, ["data.orderId", "orderId", "awb", "data.awb"]);
  if (direct && /^[A-Za-z0-9_-]{3,40}$/.test(direct)) return direct;
  const walk = (v: unknown, named: boolean, depth: number): string | null => {
    if (typeof v === "string") return named ? ORDER_NO.exec(v)?.[0] ?? null : null;
    if (!v || typeof v !== "object" || depth > 6) return null;
    for (const [k, x] of Object.entries(v)) {
      const hit = walk(x, Array.isArray(v) ? named : /^(_?id|awbs?|awb_?(no|number)|order_?(ids?|no|number)|message|data|order)$/i.test(k), depth + 1);
      if (hit) return hit;
    }
    return null;
  };
  return walk(j, true, 0);
}

/**
 * Price of one courier for a created order (GST-inclusive as sent), or null when it is not offered.
 * Documented as `totalAmount`; their panel's own reply for a real order says `amount` (DT 54.28, seen 2026-12-29).
 * Lists are basePricing[] / advancePricing[], or vendors[] with one basePricing / advancePricing object each.
 */
export function orderRate(j: unknown, code: string): number | null {
  type Obj = Record<string, unknown>;
  const top = (j ?? {}) as Obj, data = (top.data && typeof top.data === "object" ? top.data : {}) as Obj;
  for (const r of [data.rates, top.rates, data, top] as Array<Obj | null | undefined>) {
    if (!r || typeof r !== "object") continue;
    const vendors = Array.isArray(r.vendors) ? (r.vendors as Array<Obj | null>) : [];
    const lists = [r.basePricing, r.advancePricing, ...vendors.flatMap((v) => [v?.basePricing, v?.advancePricing].map((x) => (x && !Array.isArray(x) ? [{ vendorCode: v?.vendorCode, ...(x as Obj) }] : x)))];
    for (const list of lists) for (const x of Array.isArray(list) ? list : []) {
      if (firstString(x, ["vendorCode"])?.toLowerCase() !== code.toLowerCase()) continue;
      const paise = amountToPaise(firstString(x, ["totalAmount", "amount"]));
      if (paise > 0) return paise;
    }
  }
  return null;
}

/** Field names of a reply, no values: kept in the audit log when a reply cannot be read. */
export const replyShape = (j: unknown, depth = 0): string => {
  if (Array.isArray(j)) return `[${j.length ? replyShape(j[0], depth + 1) : ""}]`;
  if (!j || typeof j !== "object") return typeof j;
  return depth > 4 ? "{…}" : `{${Object.entries(j).slice(0, 14).map(([k, v]) => `${/^C[A-Z]\d+$/.test(k) ? "<order>" : k}:${replyShape(v, depth + 1)}`).join(",")}}`;
};

const awbText = (s: string | null | undefined) => { const t = String(s ?? "").trim(); return /^[A-Za-z0-9-]{5,40}$/.test(t) && /\d/.test(t) ? t : null; };
/** "Order already live! Waybill: 123" → 123 */
export const liveWaybill = (msg: string) => awbText(/waybill\s*[:#-]*\s*([A-Za-z0-9-]+)/i.exec(msg)?.[1]);

/** AWB of one order in a generate-awb reply: documented as data.awbs[orderId]; also read as a waybill field. */
export function replyAwb(j: unknown, orderId: string): string | null {
  const top = (j ?? {}) as Record<string, unknown>, data = (top.data && typeof top.data === "object" ? top.data : {}) as Record<string, unknown>;
  for (const d of [data, top]) {
    const mine = (d.awbs as Record<string, unknown> | undefined)?.[orderId];
    for (const x of [typeof mine === "object" ? firstString(mine, ["waybill", "awb"]) : mine, firstString(d, ["waybill"]), firstString(d, ["awb"])]) {
      const awb = awbText(x == null ? null : String(x));
      if (awb && awb !== orderId) return awb;
    }
  }
  return null;
}

/** BlitzShipz statuses: Manifested = handed to the courier for pickup, Dispatched = out for delivery, Pending = delivery failed (NDR). */
export function mapBlitzshipzStatus(raw: string, rto = false): NormalizedStatus {
  const s = raw.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (/^cancel/.test(s)) return "cancelled";
  if (/^lost$/.test(s)) return "lost";
  if (rto || /\brto\b/.test(s)) {
    if (/^rto$|deliver|verified/.test(s) && !/undeliver|out for/.test(s)) return "rto_delivered";
    return /initiat|marked/.test(s) ? "rto_initiated" : "rto_in_transit";
  }
  if (!s || s === "manifest") return "booked";
  if (s === "manifested" || s === "not picked") return "pickup_pending";
  if (s === "dispatched") return "out_for_delivery";
  if (s === "pending" || s === "undelivered") return "ndr";
  return mapShipmozoStatus(raw);
}

/** Scan time → ISO; a time without a zone is Indian time. */
const isoTime = (v: string | null) => {
  if (!v) return null;
  const s = /^\d{12,14}$/.test(v) ? Number(v) : /(z|[+-]\d{2}:?\d{2})$/i.test(v) ? v : /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}/.test(v) ? `${v.replace(" ", "T")}+05:30` : v;
  const t = new Date(s).getTime();
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};

function eventFrom(x: Record<string, unknown>, rtoOrder: boolean): TrackingEvent | null {
  const raw = clean(firstString(x, ["status", "currentStatus"]), 120), at = isoTime(firstString(x, ["statusDateTime", "dateTime", "time", "date"]));
  if (!raw || !at) return null;
  const words = clean(firstString(x, ["statusDesc", "instructions", "remark"]), 200), place = clean(firstString(x, ["statusLocation", "location"]), 120);
  const remark = words && words !== "NULL" && words.toLowerCase() !== raw.toLowerCase() ? words : "";
  return { status: mapBlitzshipzStatus(raw, rtoOrder || x.rto === true), rawStatus: raw, occurredAt: at, ...(place ? { location: place } : {}), ...(remark ? { remark } : {}) };
}

/** Track reply. Documented fields: awb, orderId, waybill, currentStatus, scans; read at the top level or under data. */
export function parseBlitzshipzTrack(j: unknown) {
  const top = (j ?? {}) as Record<string, unknown>;
  const d = (top.data && typeof top.data === "object" && !Array.isArray(top.data) ? top.data : top) as Record<string, unknown>;
  const list = [d.scans, d.tracking, d.history, top.scans, top.data].find(Array.isArray) as Array<Record<string, unknown> | null> | undefined;
  const events = (list ?? []).map((x) => (x ? eventFrom(x, false) : null)).filter((x): x is TrackingEvent => !!x).sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const current = clean(firstString(d, ["currentStatus", "status"]), 120) || firstString(top, ["currentStatus"]) || "";
  const currentText = /^\d+$/.test(current) ? "" : current; // "status": 200 is the reply code, not a shipment status
  return {
    current: currentText, waybill: awbText(firstString(d, ["waybill"])), awbField: awbText(firstString(d, ["awb"])), vendor: firstString(d, ["vendorName", "vendorCode", "vendor"]),
    events, status: currentText ? mapBlitzshipzStatus(currentText, d.rto === true || d.rtoMarked === true) : events.at(-1)?.status ?? ("booked" as NormalizedStatus),
  };
}

const booked = (ctx: ProviderContext, orderId: string, awb: string, totalPaise?: number): Result<BookResult> => ({
  ok: true, value: { providerOrderRef: bzRef(orderId), awb, ...(totalPaise ? { carrierChargePaise: preTax(ctx, totalPaise) } : {}), state: "confirmed", labelAvailable: true },
});

export const blitzshipzAdapter: ShippingAdapter = {
  key: "blitzshipz",
  displayName: "BlitzShipz",
  implemented: ["authenticate", "health", "serviceability", "quote", "book", "booking_lookup", "label", "track", "cancel", "inbound_events"],
  paymentModes: ["prepaid", "cod"],
  pickupScope: "shipment",

  async health(ctx) {
    const r = await call(ctx, "book", "GET", "/warehouses");
    if (!r.ok) return r;
    const n = Number(firstString(r.json, ["data.count"]) ?? 0) || 0;
    return { ok: true, value: { message: `Courier partner access key accepted (${n} pickup address${n === 1 ? "" : "es"} on the account)` } };
  },

  async quote(ctx, req) {
    if (req.mode !== "B2C" || req.paymentType === "fod" || req.direction === "reverse" || !oneParcel(req.packages)) return { ok: true, value: [] };
    if (Math.max(shipmentValue(req), req.declaredValue ?? 0) >= EWAY_FROM_PAISE) return { ok: true, value: [] };
    const r = await lanes(ctx, req);
    if (!r.ok) return r;
    const grams = slabGrams(req.packages);
    const value: ProviderQuote[] = r.value.filter((x) => allowed(ctx, x.code, x.name)).map((x) => {
      const c = carrierFromName(x.name);
      return {
        provider: "blitzshipz", carrierCode: c.code.replace(/^sm-/, "bz-"), carrierName: c.name, serviceName: x.name, mode: "B2C", ...(x.etaDays ? { etaDays: x.etaDays } : {}),
        components: [{ code: "freight", label: "Freight", amount: preTax(ctx, x.totalPaise) }], taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: grams,
        providerQuoteRef: `blitzshipz:${x.code}:${x.totalPaise}:${x.name}`,
      };
    });
    return value.length ? { ok: true, value } : fail("not_serviceable", `Courier partner has no courier from ${req.originPincode} to ${req.destinationPincode} for this shipment`);
  },

  async book(ctx, req) {
    if (req.mode !== "B2C") return fail("validation", "This courier partner books B2C parcels only");
    if (req.paymentType === "fod") return fail("validation", "This courier partner does not offer freight on delivery");
    if (!oneParcel(req.packages)) return fail("validation", "This courier partner books one package per order");
    if (!phone10(req.consignee.mobile) || !phone10(req.pickup.mobile)) return fail("validation", "Pickup and delivery addresses need a 10-digit mobile number");
    if (Math.max(shipmentValue(req), req.declaredValue) >= EWAY_FROM_PAISE) return fail("validation", "This courier partner does not take orders of ₹50,000 or more (e-way bill) — choose another courier");
    const m = /^blitzshipz:([^:]+):(\d+):(.+)$/.exec(req.quote.providerQuoteRef ?? "");
    if (!m) return fail("validation", "This quote is not from this courier partner — refresh rates");
    const code = m[1], quoted = Number(m[2]), name = m[3];
    // Until the AWB is asked for nothing is booked: say so plainly, instead of leaving the customer's money on hold.
    const nothing = (e: Fail["error"]) => (["timeout", "upstream", "rate_limited"].includes(e.category) ? fail("validation", "The courier partner is not responding — nothing was booked, please try again in a few minutes", true) : { ok: false as const, error: e });

    // 1. pickup address and order (free)
    const wh = await pickupWarehouse(ctx, req.pickup);
    if (!wh.ok) return nothing(wh.error);
    const reference = `${req.vishwashipOrderId}-${randomBytes(3).toString("hex")}`;
    const o = await call(ctx, "book", "POST", "/orders", blitzshipzOrderBody(req, wh.value, reference), { timeoutMs: 25_000 });
    if (!o.ok) return nothing(o.error);
    let orderId = createdOrderId(o.json);
    let rr: Reply | Fail | null = null;
    if (!orderId) {
      rr = await call(ctx, "book", "POST", "/rates/by-reference", { referenceNumber: reference }, { timeoutMs: 20_000 });
      if (!rr.ok) return nothing(rr.error);
      orderId = createdOrderId(rr.json);
    }
    if (!orderId) return fail("validation", "The courier partner returned no order number — nothing was booked, please try again", true);

    // 2. loss guard: the real order must not cost more than the customer was quoted
    rr ??= await call(ctx, "book", "POST", "/rates", { orderId }, { timeoutMs: 20_000 });
    if (!rr.ok) return nothing(rr.error);
    const total = orderRate(rr.json, code);
    if (total === null) {
      const f = fail("validation", `${name} is no longer offered for this shipment — nothing was booked, please refresh rates`);
      return { ...f, error: { ...f.error, detail: `rates reply for ${code}: ${replyShape(rr.json)}`.slice(0, 600) } };
    }
    if (total > quoted + 100) return fail("validation", `${name} now costs more than quoted — nothing was booked, please refresh rates`);

    // 3. book. Asking again is safe: a live order answers with its waybill instead of shipping twice.
    const ask = () => call(ctx, "book", "POST", `/orders/${encodeURIComponent(orderId)}/generate-awb`, { vendorCode: code, weight: slabGrams(req.packages) / 1000, amount: rupees(total) }, { timeoutMs: 40_000 });
    let b = await ask();
    if (!b.ok && b.status === 500) b = await ask();
    if (b.ok) {
      const awb = replyAwb(b.json, orderId);
      if (awb) return booked(ctx, orderId, awb, total);
      const failed = (b.json as { data?: { failed?: unknown[] } } | null)?.data?.failed;
      const why = Array.isArray(failed) && failed.length ? firstString(failed[0], ["message", "reason", "error"]) : null;
      if (why) { const w = liveWaybill(why); return w ? booked(ctx, orderId, w, total) : fail("validation", why); }
    } else {
      const w = b.status === 409 ? liveWaybill(b.error.message) : null;
      if (w) return booked(ctx, orderId, w, total);
      const unclear = ["timeout", "upstream"].includes(b.error.category) || (b.status === 409 && /already live/i.test(b.error.message));
      if (!unclear) {
        if (/insufficient balance/i.test(b.error.message)) return fail("validation", "The courier partner account has too little balance for this booking — choose another courier");
        return b;
      }
    }
    // The AWB was asked for and the answer is unclear: money stays on hold until lookupBooking knows.
    return { ok: true, value: { providerOrderRef: bzRef(orderId), awb: null, carrierChargePaise: preTax(ctx, total), state: "pending_async", labelAvailable: false } };
  },

  /** Reads only. null = their panel still calls it "Manifest": created, no courier assigned, nothing charged. */
  async lookupBooking(ctx, ref) {
    const orderId = parseBzRef(ref.providerOrderRef);
    if (!orderId) return fail("not_found", "No courier partner order number — check the courier partner panel");
    const r = await call(ctx, "track", "GET", `/orders/${encodeURIComponent(orderId)}/track`);
    if (!r.ok) return r;
    const t = parseBlitzshipzTrack(r.json);
    const awb = [t.waybill, t.awbField].find((x) => x && x !== orderId);
    if (awb) return booked(ctx, orderId, awb);
    if (/^(manifest|not live|deleted)$/i.test(t.current)) return { ok: true, value: null };
    return { ok: true, value: { providerOrderRef: bzRef(orderId), awb: null, state: "pending_async", labelAvailable: false, ...(t.current ? { note: t.current } : {}) } };
  },

  async label(ctx, ref, format) {
    const formatsAvailable = ["thermal_4x6" as const];
    if (format !== "thermal_4x6") return { ok: true, value: { formatsAvailable } };
    const orderId = parseBzRef(ref.providerOrderRef);
    if (!orderId) return fail("validation", "No courier partner order number for this shipment");
    const r = await call(ctx, "book", "POST", "/labels/thermal", { orderIds: [orderId], returnAddressVisible: true, mobileNumberVisible: true }, { timeoutMs: 25_000, pdf: true });
    if (!r.ok) return r.status === 422 ? fail("not_found", "The label is ready once the courier assigns the AWB — try again in a few minutes", true, 422) : r;
    if (!r.bytes || !new TextDecoder("latin1").decode(r.bytes.slice(0, 1024)).includes("%PDF")) return fail("not_found", "Courier partner has not generated the label yet", true);
    return { ok: true, value: { pdf: r.bytes, formatsAvailable } };
  },

  async schedulePickup() { return unsupported("pickup request (not in the courier partner's API)"); },

  async track(ctx, awb) {
    const r = await call(ctx, "track", "GET", `/orders/${encodeURIComponent(awb)}/track`);
    if (!r.ok) return r;
    const t = parseBlitzshipzTrack(r.json);
    if (!t.current && !t.events.length) return fail("not_found", "No tracking data yet", true);
    return { ok: true, value: { awb, carrierName: t.vendor ? carrierFromName(t.vendor).name : "Courier", status: t.status, events: t.events } };
  },

  async cancel(ctx, ref) {
    if (!ref.awb) return fail("validation", "No AWB to cancel yet");
    const r = await call(ctx, "book", "POST", `/orders/open/cancel/${encodeURIComponent(ref.awb)}`, undefined, { timeoutMs: 25_000 });
    return r.ok || /already (been )?cancel/i.test(r.error.message) ? { ok: true, value: { acknowledged: true } } : r;
  },

  /** ORDER_STATUS_UPDATE: one scan of one order. */
  parseTrackingWebhook(body): Result<PushedUpdate[]> {
    const b = (body ?? {}) as Record<string, unknown>;
    if (b.event !== "ORDER_STATUS_UPDATE" || !b.data || typeof b.data !== "object") return fail("validation", "Unknown event");
    const d = b.data as Record<string, unknown>;
    const awb = awbText(firstString(d, ["awb"])), ev = eventFrom(d, d.rto === true);
    return { ok: true, value: awb && ev ? [{ awb, events: [ev] }] : [] };
  },

  async ndrAction() { return unsupported("NDR action (the courier partner's API does not document it — take it in their panel)"); },
};

/** Raw rate reply for Admin → Rate check. */
export async function blitzshipzRaw(ctx: ProviderContext, req: QuoteRequest): Promise<Record<string, string>> {
  const r = await call(ctx, "rates", "POST", "/serviceability-rates", rateBody(req));
  return { request: JSON.stringify(rateBody(req)), rates: (r.ok ? JSON.stringify(r.json) : `ERROR: ${r.error.message}`).slice(0, 8000) };
}
