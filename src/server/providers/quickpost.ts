import { courierDate } from "@/lib/eta";
import type { ProviderQuote, ProviderQuoteComponent } from "@/server/pricing/engine";
import { lookupPincode } from "@/server/pincode";
import { amountToPaise, firstString, jsonOrNull } from "./delhivery-common";
import { carrierFromName, mapShipmozoStatus } from "./shipmozo";
import {
  type BookRequest, type NormalizedStatus, type ProviderContext, type QuoteRequest, type Result, type ShippingAdapter, type TrackingEvent,
  chargeableWeight, unsupported,
} from "./types";

/**
 * QuickPost (aggregator, B2C parcels) — Postman collection "QuickPost B2C API" from the owner (2026-12-13).
 * Base URL in the collection: https://api.shipexindia.com/v1/api/external (QuickPost's panel is app.quickpost.in).
 * No sandbox: every call runs on the live account and bookings spend the QuickPost wallet.
 *   Auth     POST /generateToken { email, password } → { data.token } (JWT; expiry not documented → kept 12 h, renewed on a 401)
 *   Order    POST /createOrder { shipmentId, pickupAddress, receiverAddress, productDetails[], packageDetails (kg / cm),
 *            paymentDetails { method COD | Prepaid, amount } } → { data.orderId }
 *   Rates    POST /serviceableCourierServices/rate { orderId } → [{ courierServiceName, courierId, codCharges,
 *            forward { charges, gst, finalCharges }, serviceable }]   ← rates exist ONLY for an order already created
 *   Book     POST /orderBooking { orderId, courierServiceName, courierId } → { data.awb_number, labelUrl }
 *   Label    GET  /generateLabel/{awb} → { label: url }
 *   Cancel   POST /cancelledOrder/{awb} (only "Ready To Ship")
 *   Track    POST /trackOrder { userId, awb } → { data { status, courierServiceName, tracking[{ status, location, dateTime, instructions }] } }
 *   NDR      POST /ndr/create { courierId, awb_number, action RE-ATTEMPT | RTO, comments, next_attempt_date, phone }
 *   Pickup   POST /createPickupAddress (409 = already exists) · Manifest POST /generateManifest { awbs }
 *
 * Rates: QuickPost has no pincode-based rate API — the rate list needs a created order. Customer quotes therefore come
 * from a sample ("rate check") order per shipment shape, ONLY when Admin switches "probeQuotes" on (cached 30 min).
 * Booking always creates the real order, reads its rates again and books only if the chosen courier still costs no
 * more than the quote (₹1 rounding) — otherwise nothing is booked (the unbooked order stays "new" and costs nothing).
 * providerOrderRef = "QP:<orderId>:<courierId>". Units: Vishwaship g / mm / paise → QuickPost kg / cm / ₹.
 */
export const QUICKPOST_BASE = "https://api.shipexindia.com/v1/api/external";

type Cat = "auth" | "validation" | "upstream" | "timeout" | "not_found" | "rate_limited" | "not_serviceable" | "ambiguous" | "unsupported";
const fail = (category: Cat, message: string, retryable = false) => ({ ok: false as const, error: { category, message: message.slice(0, 300), retryable } });

const tokens = new Map<string, { key: string; token: string; until: number }>();
const rateCache = new Map<string, { until: number; rows: Array<Record<string, unknown>> }>();
/** Tests only. */
export const _resetQuickPost = () => { etas.clear(); tokens.clear(); rateCache.clear(); };

const qErr = (j: unknown): string | null => {
  if (!j || typeof j !== "object") return null;
  const o = j as Record<string, unknown>;
  const errs = Array.isArray(o.errors) ? o.errors.map(String).join("; ") : "";
  return ([firstString(j, ["details", "message", "error"]), errs].filter(Boolean).join(": ") || null)?.slice(0, 240) ?? null;
};

async function token(ctx: ProviderContext, fresh = false): Promise<Result<string>> {
  const email = ctx.secrets.email?.trim(), password = ctx.secrets.password ?? "";
  if (!email || !password) return fail("auth", "Courier partner email and password are not configured");
  const key = `${email}|${password.length}|${password.slice(-2)}`;
  const have = tokens.get(ctx.accountId);
  if (!fresh && have && have.key === key && have.until > Date.now()) return { ok: true, value: have.token };
  let r: Response;
  try {
    r = await ctx.fetch(`${QUICKPOST_BASE}/generateToken`, { method: "POST", timeoutMs: 12_000, headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ email, password }) });
  } catch (e) { return fail("timeout", `Courier partner did not respond: ${(e as Error).message}`, true); }
  const j = await jsonOrNull(r);
  if (r.status >= 500) return fail("upstream", `Courier partner login error HTTP ${r.status}`, true);
  const t = firstString(j, ["data.token", "token"]);
  if (r.status >= 400 || !t) { tokens.delete(ctx.accountId); return fail("auth", `Courier partner rejected the email / password: ${qErr(j) ?? `HTTP ${r.status}`}`); }
  tokens.set(ctx.accountId, { key, token: t, until: Date.now() + 12 * 3600_000 });
  return { ok: true, value: t };
}

type Reply = { status: number; json: unknown };
/** One authorised call; a 401 fetches a new token once. */
async function call(ctx: ProviderContext, method: string, path: string, body?: unknown, timeoutMs = 15_000): Promise<Result<Reply>> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const t = await token(ctx, attempt > 0);
    if (!t.ok) return t;
    let r: Response;
    try {
      r = await ctx.fetch(`${QUICKPOST_BASE}${path}`, {
        method, timeoutMs,
        headers: { accept: "application/json", "content-type": "application/json", authorization: `Bearer ${t.value}` },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) { return fail("timeout", `Courier partner did not respond: ${(e as Error).message}`, true); }
    if (r.status === 401 && attempt === 0) { tokens.delete(ctx.accountId); continue; }
    const json = await jsonOrNull(r);
    if (r.status === 401 || r.status === 403) { tokens.delete(ctx.accountId); return fail("auth", `Courier partner refused the login: ${qErr(json) ?? `HTTP ${r.status}`}`); }
    if (r.status === 429) return fail("rate_limited", "Courier partner rate limit reached — try again shortly", true);
    if (r.status >= 500) return fail("upstream", `Courier partner error HTTP ${r.status}${qErr(json) ? `: ${qErr(json)}` : ""}`, true);
    if (r.status === 404) return fail("not_found", qErr(json) ?? "Not found");
    if (r.status >= 400) return fail("validation", qErr(json) ?? `HTTP ${r.status}`);
    const o = (json ?? {}) as Record<string, unknown>;
    if (o.success === false || o.status === "failure") return fail("validation", qErr(json) ?? "Courier partner refused the request");
    return { ok: true, value: { status: r.status, json } };
  }
  return fail("auth", "Courier partner refused the login");
}

const num = (v: unknown) => { const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[,₹\s]/g, "")) : NaN; return Number.isFinite(n) ? n : NaN; };
const rupees = (paise: number) => Math.round(paise) / 100;
const cm = (mm: number) => Math.max(1, Math.ceil(mm / 10));
const kg = (g: number) => Math.round(g) / 1000;
const phone10 = (s: string) => { const d = String(s ?? "").replace(/\D/g, "").slice(-10); return d.length === 10 ? d : ""; };
const clean = (s: string | null | undefined, max = 190) => String(s ?? "").replace(/[<>"`]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const VOL_DIVISOR = 5000;
/** "Please add House No / Flat No / Plot No in the pickup address. The pickup address cannot be only text." */
const needsHouseNumber = (e: { category: string; message: string }) => e.category === "validation" && /house\s*no|flat\s*no|plot\s*no|only text/i.test(e.message);

/** QuickPost's numeric shipmentId: our order number when it is all digits, else a stable 9-digit number from our order id. */
export function shipmentIdFor(req: { vishwashipOrderId: string; orderNumber: string }): number {
  if (/^\d{1,15}$/.test(req.orderNumber)) return Number(req.orderNumber);
  let h = 2166136261;
  for (const ch of req.vishwashipOrderId) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
  return 100_000_000 + (h % 900_000_000);
}
export const qpRef = (orderId: string, courierId: string) => `QP:${orderId}:${courierId}`;
export const parseQpRef = (ref: string | null | undefined) => {
  const m = /^QP:([^:]+):(.*)$/.exec(String(ref ?? ""));
  return m ? { orderId: m[1], courierId: m[2] } : null;
};

const packageDetails = (packages: QuoteRequest["packages"]) => {
  const p = packages[0];
  const L = cm(p.lengthMm), W = cm(p.breadthMm), H = cm(p.heightMm);
  const vol = Math.round(((L * W * H) / VOL_DIVISOR) * 1000) / 1000;
  const dead = Math.max(0.001, kg(p.actualWeightGrams));
  return { deadWeight: dead, applicableWeight: Math.max(dead, vol), volumetricWeight: { length: L, width: W, height: H, calculatedWeight: vol } };
};

/** createOrder body from a real booking. */
export function quickpostOrderBody(req: BookRequest) {
  const cod = req.paymentType === "cod";
  const items = req.products.length ? req.products : [{ name: "Goods", qty: 1, unitPrice: req.declaredValue, sku: undefined }];
  const sum = items.reduce((t, x) => t + x.unitPrice * Math.max(1, x.qty), 0);
  const amount = cod ? req.codAmount : req.declaredValue || sum;
  const addr = (a: BookRequest["consignee"]) => ({
    contactName: clean(a.name, 100) || "Customer", email: clean(a.email, 100) || "noreply@vishwaship.in", phoneNumber: phone10(a.mobile),
    address: clean([a.line1, a.line2].filter(Boolean).join(", "), 300), pinCode: a.pincode, city: clean(a.city, 60), state: clean(a.state, 60),
  });
  return {
    shipmentId: shipmentIdFor(req),
    pickupAddress: addr(req.pickup), receiverAddress: addr(req.consignee),
    productDetails: items.map((x, i) => ({ id: String(i + 1), quantity: Math.max(1, x.qty), name: clean(x.name, 100) || "Goods", sku: clean(x.sku ?? `ITEM${i + 1}`, 40), unitPrice: String(rupees(x.unitPrice)) })),
    packageDetails: packageDetails(req.packages),
    // they refuse an amount that is not products − discount + other charges (Bloom & Grow, 29 Dec 2026: 3% tax, "₹82.4 but it must be ₹80")
    paymentDetails: { method: cod ? "COD" : "Prepaid", amount: rupees(amount), totalDiscount: rupees(Math.max(0, sum - amount)), otherCharges: rupees(Math.max(0, amount - sum)) },
  };
}

/** One rate row → pre-tax components (freight + COD charge), or null when not serviceable / no positive rate. */
export function parseQuickpostRate(row: Record<string, unknown>, cod: boolean): { name: string; courierId: string; components: ProviderQuoteComponent[]; prePaise: number } | null {
  if (row.serviceable === false) return null;
  const name = clean(firstString(row, ["courierServiceName"]), 80);
  const courierId = clean(firstString(row, ["courierId"]), 20);
  const f = (row.forward ?? {}) as Record<string, unknown>;
  let charges = num(f.charges);
  if (!(charges > 0)) { const fin = num(f.finalCharges), gst = num(f.gst); if (fin > 0) charges = gst >= 0 ? fin - gst : fin / 1.18; }
  if (!name || !courierId || !(charges > 0)) return null;
  const codFee = cod ? num(row.codCharges) : 0;
  const components: ProviderQuoteComponent[] = [{ code: "freight", label: "Freight", amount: amountToPaise(charges) }];
  if (codFee > 0) components.push({ code: "cod_fee", label: "COD charge", amount: amountToPaise(codFee) });
  return { name, courierId, components, prePaise: components.reduce((t, c) => t + c.amount, 0) };
}

const rowsOf = (j: unknown) => {
  const o = (j ?? {}) as Record<string, unknown>;
  return (Array.isArray(j) ? j : Array.isArray(o.data) ? o.data : []) as Array<Record<string, unknown>>;
};
async function ratesFor(ctx: ProviderContext, orderId: string): Promise<Result<Array<Record<string, unknown>>>> {
  const r = await call(ctx, "POST", "/serviceableCourierServices/rate", { orderId: String(orderId) });
  return r.ok ? { ok: true, value: rowsOf(r.value.json) } : r;
}

const allowedCouriers = (ctx: ProviderContext) => new Set(((ctx.config.courierIds as string[] | undefined) ?? []).map((x) => String(x).trim().toLowerCase()).filter(Boolean));
const allows = (ctx: ProviderContext, p: { name: string; courierId: string }) => { const a = allowedCouriers(ctx); return !a.size || a.has(p.courierId.toLowerCase()) || a.has(p.name.toLowerCase()); };

/** Sample order for rates (only with probeQuotes on): pickup / delivery town from the PIN, placeholder contact. */
async function probeRates(ctx: ProviderContext, req: QuoteRequest): Promise<Result<Array<Record<string, unknown>>>> {
  const cod = req.paymentType === "cod";
  const value = req.declaredValue || req.codAmount || 100_00;
  const pd = packageDetails(req.packages);
  const key = `${ctx.accountId}|${req.originPincode}|${req.destinationPincode}|${cod}|${rupees(cod ? req.codAmount ?? 0 : value)}|${pd.deadWeight}|${pd.volumetricWeight.length}x${pd.volumetricWeight.width}x${pd.volumetricWeight.height}`;
  const hit = rateCache.get(key);
  if (hit && hit.until > Date.now()) return { ok: true, value: hit.rows };
  const [o, d] = await Promise.all([lookupPincode(req.originPincode), lookupPincode(req.destinationPincode)]);
  if (o.status !== "found" || d.status !== "found") return fail("validation", `PIN ${o.status !== "found" ? req.originPincode : req.destinationPincode} was not found`);
  const phone = phone10(String(ctx.config.probePhone ?? "")) || "9999999999";
  const place = (pin: string, town: { city: string; state: string }) => ({ contactName: "Rate check", email: "noreply@vishwaship.in", phoneNumber: phone, address: "Rate check only - do not ship", pinCode: pin, city: clean(town.city, 60) || "City", state: clean(town.state, 60) });
  const c = await call(ctx, "POST", "/createOrder", {
    shipmentId: 900_000_000 + Math.floor(Math.random() * 99_999_999),
    pickupAddress: place(req.originPincode, o), receiverAddress: place(req.destinationPincode, d),
    productDetails: [{ id: "1", quantity: 1, name: "Rate check", sku: "RATECHECK", unitPrice: String(rupees(value)) }],
    packageDetails: pd, paymentDetails: { method: cod ? "COD" : "Prepaid", amount: rupees(cod ? req.codAmount ?? 0 : value), totalDiscount: 0, otherCharges: 0 },
  });
  if (!c.ok) return c;
  const orderId = firstString(c.value.json, ["data.orderId", "orderId"]);
  if (!orderId) return fail("upstream", "Courier partner created the rate-check order but returned no orderId", true);
  const r = await ratesFor(ctx, orderId);
  if (r.ok) rateCache.set(key, { until: Date.now() + 30 * 60_000, rows: r.value });
  return r;
}

/** QuickPost / courier status text → Vishwaship status (QuickPost-only words first, then the shared courier text rules). */
export function mapQuickpostStatus(raw: string): NormalizedStatus {
  const s = raw.toLowerCase().replace(/[_-]+/g, " ").trim();
  if (!s || s === "new" || /^order (booked|confirmed|placed|created)$/.test(s)) return "booked";
  if (/ready (to|for) (ship|dispatch|pickup)|manifest/.test(s)) return "pickup_pending";
  if (/^dispatched$/.test(s)) return "in_transit";
  return mapShipmozoStatus(raw);
}

/**
 * QuickPost's B2C scan times are Indian time with a "Z" (UTC) at the end: a scan of 8:38 pm in their panel comes as
 * "…T20:38:00Z" (live 2026-12-22, all 18 parcels). `ist` reads them as Indian time. Otherwise (Cargo, not seen live yet)
 * they are read as written, unless that puts a scan in the future, which only Indian time marked as UTC can do.
 */
function scanClock(times: string[], ist: boolean): (t: string) => number {
  const asIst = (t: string) => { const m = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)(?:Z|\+00:?00)?$/i.exec(t.trim()); return Date.parse(m ? `${m[1]}T${m[2]}+05:30` : t); };
  const shifted = ist || times.some((t) => Date.parse(t) > Date.now() + 10 * 60_000);
  return shifted ? asIst : (t) => Date.parse(t);
}

/** DTDC scans come as a short code ("DLV", "OUTDLV", "CDIN") with the words in `instructions`: an unknown code is read from its words. */
function scanStatus(raw: string, remark: string): NormalizedStatus {
  const s = mapQuickpostStatus(raw);
  return s === "booked" && remark && /^[A-Z][A-Z0-9]{1,9}$/.test(raw.trim()) ? mapQuickpostStatus(remark) : s;
}

export function parseQuickpostTrack(j: unknown, awb: string, opts: { ist?: boolean } = {}) {
  const d = ((j as Record<string, unknown>)?.data ?? {}) as Record<string, unknown>;
  const list = (Array.isArray(d.tracking) ? d.tracking : []) as Array<Record<string, unknown>>;
  const events: TrackingEvent[] = [];
  const clock = scanClock(list.map((e) => firstString(e, ["dateTime"]) ?? ""), !!opts.ist);
  for (const e of list) {
    const raw = firstString(e, ["status"]) ?? "";
    const t = clock(firstString(e, ["dateTime"]) ?? "");
    if (!raw || !Number.isFinite(t)) continue;
    const remark = clean(firstString(e, ["instructions"]), 200);
    events.push({ status: scanStatus(raw, remark ?? ""), rawStatus: raw.slice(0, 200), occurredAt: new Date(t).toISOString(), ...(firstString(e, ["location"]) ? { location: clean(firstString(e, ["location"]), 120) } : {}), ...(remark && remark.toLowerCase() !== raw.toLowerCase() ? { remark } : {}) });
  }
  events.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const current = firstString(d, ["status"]) ?? "";
  const status = current ? mapQuickpostStatus(current) : events.at(-1)?.status ?? "booked";
  return { awb: firstString(d, ["awb_number"]) ?? awb, status, events, courier: firstString(d, ["courierServiceName"]), etaDate: courierDate(firstString(d, ["estimatedDeliveryDate"])) };
}

/** Dates read from the panel tracking, per AWB: asked again after an hour, not at every poll. */
const etas = new Map<string, { at: number; eta?: string }>();

/** The user id inside QuickPost's own login token (a JWT), when it carries one: tracking then works without the setting. */
export function userIdFromToken(jwt: string): string {
  try {
    const p = JSON.parse(Buffer.from(jwt.split(".")[1] ?? "", "base64url").toString("utf8")) as unknown;
    const id = firstString(p, ["userId", "user_id", "id", "user.id", "user.userId", "data.id", "data.userId"]) ?? "";
    return /^\d{1,12}$/.test(id) ? id : "";
  } catch { return ""; }
}

export const quickpostAdapter: ShippingAdapter = {
  key: "quickpost",
  displayName: "QuickPost",
  implemented: ["authenticate", "health", "warehouse_sync", "quote", "book", "label", "track", "cancel", "ndr"],
  paymentModes: ["prepaid", "cod"],
  pickupScope: "shipment",

  async health(ctx) {
    const t = await token(ctx, true);
    return t.ok ? { ok: true, value: { message: "Courier partner login accepted" } } : t;
  },

  async quote(ctx, req) {
    if (req.mode !== "B2C" || req.paymentType === "fod" || req.direction === "reverse") return { ok: true, value: [] };
    if (req.packages.reduce((t, p) => t + p.count, 0) !== 1) return { ok: true, value: [] }; // one parcel per order
    if (ctx.config.probeQuotes !== true) return fail("unsupported", "Courier partner rates need a rate-check order — switch on \"Live rates by rate-check order\" in Service settings");
    const r = await probeRates(ctx, req);
    if (!r.ok) return r.error.category === "validation" && /servic|pincode/i.test(r.error.message) ? fail("not_serviceable", r.error.message) : r;
    const cod = req.paymentType === "cod";
    const grams = chargeableWeight(req.packages, { divisor: VOL_DIVISOR, roundToGrams: 500, minGrams: 500 }).chargeableGrams;
    const out: ProviderQuote[] = [];
    for (const row of r.value) {
      const p = parseQuickpostRate(row ?? {}, cod);
      if (!p || !allows(ctx, p) || out.some((q) => q.serviceName === p.name)) continue;
      const c = carrierFromName(p.name);
      out.push({ provider: "quickpost", carrierCode: c.code.replace(/^sm-/, "qp-"), carrierName: c.name, serviceName: p.name, mode: "B2C", components: p.components, taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: grams, providerQuoteRef: `quickpost:${p.courierId}:${p.prePaise}:${p.name}` });
    }
    if (!out.length) return fail("not_serviceable", `Courier partner has no courier from ${req.originPincode} to ${req.destinationPincode} for this shipment`);
    return { ok: true, value: out };
  },

  async registerWarehouse(ctx, w) {
    const ph = phone10(w.mobile);
    if (!ph) return fail("validation", "The pickup address needs a 10-digit mobile number");
    const r = await call(ctx, "POST", "/createPickupAddress", {
      contactName: clean(w.contactName || w.label, 100), email: clean(w.email, 100) || "noreply@vishwaship.in", phoneNumber: ph,
      address: clean([w.line1, w.line2].filter(Boolean).join(", "), 300), pinCode: w.pincode, city: clean(w.city, 60), state: clean(w.state, 60),
    });
    // 409 "Duplicate address" = already registered. Orders carry the full pickup address, so the ref is our own code.
    // A saved pickup address without a house / flat / plot number is refused only here, in QuickPost's address book; orders
    // accept it. The address book is not needed to book, so that refusal must not stop the booking (owner 2026-12-21).
    if (!r.ok && !/duplicate|already|exist/i.test(r.error.message) && !needsHouseNumber(r.error)) return r;
    return { ok: true, value: { ref: `VS-${w.code}` } };
  },

  async book(ctx, req: BookRequest) {
    if (req.mode !== "B2C") return fail("validation", "This courier partner books B2C parcels only");
    if (req.paymentType === "fod") return fail("validation", "This courier partner does not offer freight on delivery");
    if (!phone10(req.consignee.mobile) || !phone10(req.pickup.mobile)) return fail("validation", "Pickup and delivery addresses need a 10-digit mobile number");
    if (req.packages.reduce((t, p) => t + p.count, 0) !== 1) return fail("validation", "This courier partner books one package per order");
    // quote ref = quickpost:<courierId>:<quoted pre-tax paise>:<courier service name>
    const m = /^quickpost:([^:]+):(\d+):(.+)$/.exec(req.quote.providerQuoteRef ?? "");
    if (!m) return fail("validation", "This quote is not from this courier partner — refresh rates");
    const [, courierId, quotedStr, serviceName] = m;
    const quoted = Number(quotedStr);
    const c = await call(ctx, "POST", "/createOrder", quickpostOrderBody(req), 30_000);
    if (!c.ok) return c.error.category === "timeout" || c.error.category === "upstream" ? fail("ambiguous", `${c.error.message} — check the courier partner panel for order ${req.vishwashipOrderId} before booking again`, true) : c;
    const orderId = firstString(c.value.json, ["data.orderId", "orderId"]);
    if (!orderId) return fail("ambiguous", "Courier partner created the order but returned no orderId", true);
    // Loss guard: the real order's rate for the chosen courier must not exceed what the customer was quoted.
    const rates = await ratesFor(ctx, orderId);
    if (!rates.ok) return fail(rates.error.retryable ? "upstream" : rates.error.category, `Courier partner rates for the new order: ${rates.error.message} — nothing was booked`, rates.error.retryable);
    const row = rates.value.map((x) => parseQuickpostRate(x ?? {}, req.paymentType === "cod")).find((p) => p && p.courierId === courierId && p.name.toLowerCase() === serviceName.toLowerCase());
    if (!row) return fail("not_serviceable", `${serviceName} is no longer offered for this shipment — nothing was booked, please refresh rates`);
    if (row.prePaise > quoted + 100) return fail("validation", `${serviceName} now costs more than quoted — nothing was booked, please refresh rates`);
    const b = await call(ctx, "POST", "/orderBooking", { orderId: String(orderId), courierServiceName: row.name, courierId }, 45_000);
    if (!b.ok) return b.error.category === "timeout" || b.error.category === "upstream" ? fail("ambiguous", `${b.error.message} — check order ${orderId} in the courier partner panel before booking again`, true) : b;
    const awb = firstString(b.value.json, ["data.awb_number", "awb_number"]);
    if (!awb) return fail("ambiguous", `Courier partner accepted order ${orderId} but returned no AWB`, true);
    return { ok: true, value: { providerOrderRef: qpRef(orderId, courierId), awb, carrierChargePaise: row.prePaise, state: "confirmed", labelAvailable: true, pickupScheduled: true } };
  },

  /** No order-lookup API: a timed-out booking is reported as ambiguous and checked in the panel. */
  async lookupBooking() { return { ok: true, value: null }; },

  async label(ctx, ref, format) {
    const formatsAvailable = ["thermal_4x6" as const];
    if (format !== "thermal_4x6") return { ok: true, value: { formatsAvailable } };
    if (!ref.awb) return fail("validation", "No AWB yet");
    const r = await call(ctx, "GET", `/generateLabel/${encodeURIComponent(ref.awb)}`, undefined, 25_000);
    if (!r.ok) return r;
    const url = firstString(r.value.json, ["label", "data.label", "labelUrl", "data.labelUrl"]);
    if (!url || !/^https:\/\//i.test(url)) return fail("not_found", "Courier partner has not generated the label yet", true);
    return { ok: true, value: { url, formatsAvailable } };
  },

  async schedulePickup() { return unsupported("pickup (the courier partner schedules the pickup when the order is booked)"); },

  async track(ctx, awb) {
    let userId = String(ctx.config.userId ?? ctx.secrets.userId ?? "").trim();
    if (!userId) { const t = await token(ctx); if (!t.ok) return t; userId = userIdFromToken(t.value); }
    if (!userId) return fail("validation", "Enter the courier partner user id in Service settings (needed for tracking; QuickPost panel → Profile → User ID)");
    const r = await call(ctx, "POST", "/trackOrder", { userId, awb });
    if (!r.ok) return r;
    const t = parseQuickpostTrack(r.value.json, awb, { ist: true });
    if (!t.events.length && t.status === "booked" && !((r.value.json as Record<string, unknown>)?.data)) return fail("not_found", "No tracking data yet", true);
    return { ok: true, value: { awb: t.awb, carrierName: t.courier ? carrierFromName(t.courier).name : "Courier", status: t.status, events: t.events, etaDate: t.etaDate ?? (t.status === "delivered" ? undefined : await panelEta(ctx, awb)) } };
  },

  async cancel(ctx, ref) {
    if (!ref.awb) return fail("validation", "No AWB to cancel");
    const r = await call(ctx, "POST", `/cancelledOrder/${encodeURIComponent(ref.awb)}`);
    return r.ok ? { ok: true, value: { acknowledged: true } } : r;
  },

  async ndrAction(ctx, ref, action) {
    const courierId = parseQpRef(ref.providerOrderRef)?.courierId;
    if (!courierId) return fail("validation", "Courier id unknown for this shipment — take the NDR action in the courier partner panel");
    const pl = action.payload ?? {};
    const tomorrow = new Date(Date.now() + 5.5 * 3600_000 + 86_400_000).toISOString().slice(0, 10);
    const asked = typeof pl.date === "string" && /^\d{4}-\d{2}-\d{2}/.test(pl.date) ? pl.date.slice(0, 10) : "";
    const date = asked && asked >= tomorrow ? asked : tomorrow;
    const ph = phone10(String(pl.phone ?? pl.mobile ?? ""));
    const comments = clean([pl.comments ?? pl.buyerSaid ?? pl.remark, pl.address ?? pl.line1].filter(Boolean).join(" · "), 300);
    const r = await call(ctx, "POST", "/ndr/create", {
      courierId, awb_number: ref.awb, action: action.kind === "rto" ? "RTO" : "RE-ATTEMPT",
      ...(comments ? { comments } : {}), ...(action.kind === "rto" ? {} : { scheduled_delivery_date: date, next_attempt_date: date }), ...(ph ? { phone: ph } : {}),
    });
    return r.ok ? { ok: true, value: { acknowledged: true } } : r;
  },
};

/** Raw rate reply for Admin → Rate check (creates one rate-check order, even with probeQuotes off). */
export async function quickpostRaw(ctx: ProviderContext, req: QuoteRequest) {
  const r = await probeRates(ctx, req);
  return { rates: (r.ok ? JSON.stringify(r.value) : `ERROR: ${r.error.message}`).slice(0, 6000) };
}

/** Manifest links for up to 100 AWBs (POST /generateManifest). */
export async function quickpostManifest(ctx: ProviderContext, awbs: string[]): Promise<Result<Array<{ awb: string; url: string | null; message: string | null }>>> {
  const r = await call(ctx, "POST", "/generateManifest", { awbs: awbs.slice(0, 100) });
  if (!r.ok) return r;
  const list = (Array.isArray((r.value.json as Record<string, unknown>)?.results) ? (r.value.json as Record<string, unknown>).results : []) as Array<Record<string, unknown>>;
  return { ok: true, value: list.map((x) => ({ awb: String(x.awb ?? ""), url: firstString(x, ["manifest"]), message: firstString(x, ["message"]) })) };
}

// ---------- weight discrepancies (QuickPost panel → Tools → Weight Discrepancy) ----------

/**
 * The external API document has no weight discrepancies and the tracking reply carries no charged weight; QuickPost only
 * lists them in its panel (seen live 2026-12-23, AWB 52710410705445). The panel reads
 *   GET /v1/dispreancy/getAllDiscrepancy?userSearch=<account _id>&page&limit   (their spelling; x-shipping-mode b2c | cargo)
 *   → { total, results: [{ awbNumber, enteredWeight{applicableWeight kg}, chargedWeight{applicableWeight, deadWeight kg},
 *       excessWeightCharges{excessCharges ₹ incl. GST, priceBreakup{freight, gst}}, adminStatus, disputeDeadline, createdAt }] }
 * adminStatus: pending | Accepted | Discrepancy Raised | Discrepancy Declined | escalated. A row not answered within its
 * disputeDeadline (24 hours after it is raised) is taken from the QuickPost wallet.
 * Login: the API token first, else the panel login with the same email / password. Read only.
 */
const PANEL_BASE = "https://api.shipexindia.com/v1";
export type QuickpostDiscrepancy = { awb: string; chargedGrams: number; deadGrams: number | null; extraPreTaxPaise: number; status: string; deadline: Date | null; raisedAt: Date | null };

export function parseQuickpostDiscrepancy(row: Record<string, unknown>): QuickpostDiscrepancy | null {
  const awb = String(row.awbNumber ?? "").trim();
  const w = (row.chargedWeight ?? {}) as Record<string, unknown>, x = (row.excessWeightCharges ?? {}) as Record<string, unknown>;
  const grams = Math.round(num(w.applicableWeight) * 1000), dead = Math.round(num(w.deadWeight) * 1000);
  const total = num(x.excessCharges), b = (x.priceBreakup ?? {}) as Record<string, unknown>;
  const freight = num(b.freight), gst = num(b.gst);
  if (!awb || !(grams > 0) || !(total > 0)) return null;
  // the breakup is used only when it adds up to the amount QuickPost takes
  const pre = freight > 0 && gst >= 0 && Math.abs(freight + gst - total) <= 0.05 ? freight : total / 1.18;
  const date = (v: unknown) => { const d = new Date(String(v ?? "")); return v && !Number.isNaN(d.getTime()) ? d : null; };
  return { awb, chargedGrams: grams, deadGrams: dead > 0 ? dead : null, extraPreTaxPaise: Math.round(pre * 100), status: String(row.adminStatus ?? row.status ?? "").trim().toLowerCase(), deadline: date(row.disputeDeadline), raisedAt: date(row.createdAt) };
}

async function panelGet(ctx: ProviderContext, jwt: string, path: string, mode: "b2c" | "cargo"): Promise<Result<unknown>> {
  let r: Response;
  try {
    r = await ctx.fetch(`${PANEL_BASE}${path}`, { method: "GET", timeoutMs: 25_000, headers: { accept: "application/json", authorization: `Bearer ${jwt}`, "x-shipping-mode": mode } });
  } catch (e) { return fail("timeout", `QuickPost did not respond: ${(e as Error).message}`, true); }
  const j = await jsonOrNull(r);
  if (r.status === 401 || r.status === 403) return fail("auth", `QuickPost refused the login: ${qErr(j) ?? `HTTP ${r.status}`}`);
  if (r.status >= 400) return fail(r.status >= 500 ? "upstream" : "validation", `QuickPost: ${qErr(j) ?? `HTTP ${r.status}`}`, r.status >= 500);
  return { ok: true, value: j };
}

/** The panel's own login. With two-step verification on, QuickPost sends an OTP instead of a token: reported, never retried by itself. */
async function panelLogin(ctx: ProviderContext): Promise<Result<string>> {
  let r: Response;
  try {
    r = await ctx.fetch(`${PANEL_BASE}/external/login`, { method: "POST", timeoutMs: 15_000, headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ email: ctx.secrets.email?.trim(), password: ctx.secrets.password ?? "" }) });
  } catch (e) { return fail("timeout", `QuickPost did not respond: ${(e as Error).message}`, true); }
  const j = (await jsonOrNull(r)) as Record<string, unknown> | null;
  if (r.status >= 500) return fail("upstream", `QuickPost login error HTTP ${r.status}`, true);
  if (j?.twoFactorRequired) return fail("auth", "QuickPost asks for an OTP at login (two-step verification is on for this account)");
  const t = typeof j?.data === "string" ? j.data : firstString(j, ["token", "data.token"]);
  return r.status < 400 && t ? { ok: true, value: t } : fail("auth", `QuickPost login failed: ${qErr(j) ?? `HTTP ${r.status}`}`);
}

/** Every weight discrepancy on the account (B2C or Cargo). */
export async function quickpostDiscrepancies(ctx: ProviderContext, mode: "b2c" | "cargo"): Promise<Result<QuickpostDiscrepancy[]>> {
  const me = await panelUser(ctx, mode);
  if (!me.ok) return me;
  const r = await panelList(ctx, me.value, mode, "/dispreancy/getAllDiscrepancy", {});
  if (!r.ok) return r;
  return { ok: true, value: r.value.map(parseQuickpostDiscrepancy).filter((x): x is QuickpostDiscrepancy => !!x) };
}

/** One passbook line: − = taken from our wallet, + = given back. */
export type QuickpostPassbookLine = { id: string; awb: string; orderId: string; paise: number };
export function parseQuickpostPassbook(row: Record<string, unknown>): QuickpostPassbookLine | null {
  const kind = String(row.category ?? "").trim().toLowerCase(), amount = Math.abs(num(row.amount));
  if (!row._id || !/^(debit|credit)$/.test(kind)) return null;
  return { id: String(row._id), awb: String(row.awb_number ?? "").trim(), orderId: String(row.orderId ?? "").trim(), paise: Math.round(amount * 100) * (kind === "debit" ? -1 : 1) };
}

/** Our own wallet passbook since `from` (panel → Wallet → Passbook). Any line that cannot be read fails the whole answer: a lost refund line would look like money owed. */
export async function quickpostPassbook(ctx: ProviderContext, mode: "b2c" | "cargo", from: Date): Promise<Result<QuickpostPassbookLine[]>> {
  const me = await panelUser(ctx, mode);
  if (!me.ok) return me;
  const r = await panelList(ctx, me.value, mode, "/adminBilling/allPassbook", { fromDate: from.toISOString(), toDate: new Date().toISOString() });
  if (!r.ok) return r;
  const out = r.value.map(parseQuickpostPassbook);
  if (out.some((x) => !x)) return fail("upstream", "QuickPost's passbook has a new format");
  return { ok: true, value: out as QuickpostPassbookLine[] };
}

/** Money in our QuickPost wallets (panel → Wallet): B2C and, when the account has one, Cargo. */
export type QuickpostWallet = { paise: number; holdPaise: number };
export async function quickpostWallets(ctx: ProviderContext): Promise<Result<{ main: QuickpostWallet; cargo: QuickpostWallet | null }>> {
  const me = await panelUser(ctx, "b2c");
  if (!me.ok) return me;
  const r = await panelGet(ctx, me.value.jwt, "/recharge/wallets", "b2c");
  if (!r.ok) return r;
  const o = (r.value ?? {}) as Record<string, unknown>, box = (o.main ? o : o.data ?? {}) as { main?: Record<string, unknown>; cargo?: Record<string, unknown> };
  const read = (w?: Record<string, unknown>): QuickpostWallet | null => { const b = w?.balance == null || w.balance === "" ? NaN : Number(w.balance); return Number.isFinite(b) ? { paise: Math.round(b * 100), holdPaise: Math.round((Number(w!.holdAmount ?? 0) || 0) * 100) } : null; };
  const main = read(box.main);
  return main ? { ok: true, value: { main, cargo: read(box.cargo) } } : fail("upstream", "QuickPost's wallet page has a new format");
}

type PanelUser = { jwt: string; userId: string };
/** The tracking API leaves out the delivery date that QuickPost's own tracking page shows (2026-12-25): read it there. Never fails the tracking. */
async function panelEta(ctx: ProviderContext, awb: string): Promise<string | undefined> {
  const seen = etas.get(awb);
  if (seen && Date.now() - seen.at < 3600_000) return seen.eta;
  const t = await token(ctx);
  if (!t.ok) return seen?.eta;
  const r = await panelGet(ctx, t.value, `/orders/GetTrackingByAwb/${encodeURIComponent(awb)}`, "b2c").catch(() => null);
  const eta = r?.ok ? courierDate(firstString(r.value, ["estimatedDeliveryDate", "data.estimatedDeliveryDate"])) : seen?.eta;
  if (etas.size > 5000) etas.clear();
  etas.set(awb, { at: Date.now(), eta });
  return eta;
}

async function panelUser(ctx: ProviderContext, mode: "b2c" | "cargo"): Promise<Result<PanelUser>> {
  let jwt = "", userId = "", refused: Result<never> = fail("auth", "QuickPost did not accept the login for its panel");
  for (const signIn of [token, (c: ProviderContext) => token(c, true), panelLogin]) {
    const t = await signIn(ctx);
    const me = t.ok ? await panelGet(ctx, t.value, "/user/getUserDetails", mode) : t;
    if (!me.ok) { if (me.error.category !== "auth") return me; refused = me; continue; }
    userId = firstString(me.value, ["user._id", "data.user._id", "data._id"]) ?? "";
    if (t.ok && userId) { jwt = t.value; break; }
  }
  return userId ? { ok: true, value: { jwt, userId } } : refused;
}

/** Every row of a panel list, only for our own account. */
async function panelList(ctx: ProviderContext, me: PanelUser, mode: "b2c" | "cargo", path: string, query: Record<string, string>): Promise<Result<Record<string, unknown>[]>> {
  const out: Record<string, unknown>[] = [];
  const limit = 200;
  for (let page = 1; page <= 25; page++) {
    const r = await panelGet(ctx, me.jwt, `${path}?${new URLSearchParams({ ...query, userSearch: me.userId, page: String(page), limit: String(limit) })}`, mode);
    if (!r.ok) return r;
    const o = (r.value ?? {}) as { total?: unknown; results?: unknown };
    if (!Array.isArray(o.results)) return fail("upstream", "QuickPost's list has a new format");
    out.push(...o.results.map((x) => (x ?? {}) as Record<string, unknown>));
    if (!o.results.length || page * limit >= num(o.total)) break;
  }
  return { ok: true, value: out };
}
