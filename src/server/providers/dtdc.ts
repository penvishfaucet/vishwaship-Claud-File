import type { ProviderQuote, ProviderQuoteComponent } from "@/server/pricing/engine";
import { lookupPincode } from "@/server/pincode";
import { firstString, jsonOrNull, providerError, rupees } from "./delhivery-common";
import { DTDC_MAX_GRAMS, DTDC_SERVICES, type DtdcPlace, type DtdcService, dtdcChargeableGrams, dtdcFreightPaise, dtdcZone } from "./dtdc-card";
import { clean, digits10 } from "./shypfy";
import { type Address, type BookRequest, type NormalizedStatus, type ProviderContext, type QuoteRequest, type Result, type ShippingAdapter, type TrackingEvent, unsupported } from "./types";

/**
 * DTDC Direct (B2C parcels) on the owner's own DTDC account: the API guide in customer.dtdc.in (Shipsy platform),
 * every call with the header `api-key`. The guide has booking, label, tracking and cancel only:
 *   - no rate API: rates come from the account's contract card (dtdc-card.ts);
 *   - no pickup API: the pickup is arranged in the DTDC portal or with the branch, so it is never reported as scheduled;
 *   - no PIN check: DTDC refuses an unserved PIN at booking, and nothing is charged then.
 * COD is offered only after the owner enters DTDC's COD charge in Service settings (the calculator does not show it).
 */
export const DTDC_BASE = "https://pxapi.dtdc.in";
const ROOT = "/api/customer/integration/consignment";

type Cat = "auth" | "validation" | "upstream" | "timeout" | "not_found" | "rate_limited" | "not_serviceable" | "ambiguous" | "unsupported";
const fail = (category: Cat, message: string, retryable = false) => ({ ok: false as const, error: { category, message: message.slice(0, 300), retryable } });

/** Non-secret account fields (customer code, hub code), saved with the credentials. */
const field = (ctx: ProviderContext, k: string) => String(((ctx.config.accountFields ?? {}) as Record<string, Record<string, string>>)[ctx.mode]?.[k] ?? "").trim();

async function call(ctx: ProviderContext, method: "GET" | "POST", path: string, body?: unknown, o: { timeoutMs?: number; binary?: boolean } = {}): Promise<Result<{ json: unknown; bytes?: Uint8Array }>> {
  const key = ctx.secrets.apiKey?.trim();
  if (!key) return fail("auth", "DTDC API key is not saved");
  let r: Response;
  try {
    r = await ctx.fetch(`${DTDC_BASE}${path}`, {
      method, timeoutMs: o.timeoutMs ?? 15_000,
      headers: { "api-key": key, accept: o.binary ? "application/pdf, application/json" : "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  } catch (e) {
    const m = (e as Error).message;
    return /timeout|abort/i.test(`${(e as Error).name} ${m}`) ? fail("timeout", "DTDC did not answer in time", true) : fail("upstream", `DTDC could not be reached: ${m}`, true);
  }
  if (r.ok && o.binary) {
    const bytes = new Uint8Array(await r.arrayBuffer());
    const head = new TextDecoder("latin1").decode(bytes.slice(0, 1024));
    if (head.includes("%PDF-")) return { ok: true, value: { json: null, bytes } };
    let json: unknown = null;
    try { json = JSON.parse(new TextDecoder().decode(bytes)); } catch { /* not JSON */ }
    return { ok: true, value: { json } };
  }
  const json = await jsonOrNull(r);
  if (r.ok) return { ok: true, value: { json } };
  if (r.status === 401 || r.status === 403) return fail("auth", "DTDC refused the API key");
  if (r.status === 429) return fail("rate_limited", "DTDC rate limit reached — try again shortly", true);
  if (r.status >= 500) return fail("upstream", providerError(json, `DTDC error ${r.status}`), true);
  return fail(r.status === 404 ? "not_found" : "validation", providerError(json, `DTDC refused the request (${r.status})`));
}

/* ---------------- rates ---------------- */

const money = (v: unknown) => { const n = typeof v === "number" ? v : Number(String(v ?? "").trim() || NaN); return Number.isFinite(n) && n >= 0 ? n : null; };
/** DTDC's COD charge from Service settings: the higher of a fixed ₹ amount and a % of the COD value. null = not entered. */
export function dtdcCodPaise(config: Record<string, unknown>, codAmount: number): number | null {
  const flat = money(config.dtdcCodFlat), pct = money(config.dtdcCodPct);
  if (!flat && !pct) return null;
  return Math.max(Math.round((flat ?? 0) * 100), Math.round((codAmount * (pct ?? 0)) / 100));
}

/** Services switched on (Service settings; default all three). */
export const dtdcServices = (config: Record<string, unknown>) => {
  const on = Array.isArray(config.dtdcServices) ? (config.dtdcServices as unknown[]).map(String) : [];
  const s = DTDC_SERVICES.filter((x) => on.includes(x.key));
  return s.length ? s : DTDC_SERVICES;
};

/** District and state of a PIN; falls back to the offline state guess when the directory is slow. */
async function place(pin: string): Promise<DtdcPlace> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const r = await Promise.race([lookupPincode(pin).catch(() => null), new Promise<null>((res) => { t = setTimeout(() => res(null), 4000); })]);
  clearTimeout(t);
  return r?.status === "found" ? { pin, state: r.state, district: r.source === "india_post" ? r.city : null } : { pin };
}

export function dtdcQuotes(config: Record<string, unknown>, req: QuoteRequest, from: DtdcPlace, to: DtdcPlace): ProviderQuote[] {
  const zone = dtdcZone(from, to);
  const p = req.packages[0];
  const cod = req.paymentType === "cod" ? dtdcCodPaise(config, req.codAmount ?? 0) : 0;
  if (cod === null) return [];
  return dtdcServices(config).flatMap((s) => {
    if (s.key === "SMART" && /^744/.test(req.destinationPincode)) return []; // the calculator offers no Smart Express to the Andamans
    const grams = dtdcChargeableGrams(p.actualWeightGrams, p, s.divisor);
    if (grams > DTDC_MAX_GRAMS) return [];
    const components: ProviderQuoteComponent[] = [{ code: "freight", label: "Freight", amount: dtdcFreightPaise(s.id, zone, grams) }, ...(cod ? [{ code: "cod_fee" as const, label: "COD charge", amount: cod }] : [])];
    return [{ provider: "dtdc", carrierCode: "dtdc", carrierName: "DTDC", serviceName: s.label, mode: "B2C" as const, components, taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: grams, providerQuoteRef: `dtdc:${s.key}` }];
  });
}

/* ---------------- booking ---------------- */

const addr = (a: Address) => {
  const l1 = clean(a.line1.replace(/[&#%;\\]/g, " "), 200), l2 = clean((a.line2 ?? "").replace(/[&#%;\\]/g, " "), 200);
  return { name: clean(a.name, 100), phone: digits10(a.mobile), alternate_phone: "", address_line_1: l1, address_line_2: l2, pincode: a.pincode, city: clean(a.city, 60), state: clean(a.state, 60), country: "India" };
};
const cm = (mm: number) => Math.max(1, Math.ceil(mm / 10));

export function dtdcBookingBody(ctx: ProviderContext, req: BookRequest, service: DtdcService) {
  const p = req.packages[0];
  const what = clean(req.products.map((x) => x.name).filter(Boolean).join(", ") || "Goods", 150);
  const value = Math.max(1, Math.round(rupees(req.declaredValue)));
  const kg = Number((p.actualWeightGrams / 1000).toFixed(3));
  const size = { length: cm(p.lengthMm), width: cm(p.breadthMm), height: cm(p.heightMm), dimension_unit: "cm", weight: kg, weight_unit: "kg" };
  const hsn = req.products.find((x) => x.hsn)?.hsn;
  return {
    customer_code: field(ctx, "customerCode"), hub_code: field(ctx, "hubCode"),
    customer_reference_number: req.vishwashipOrderId,
    load_type: "NON-DOCUMENT", service_type_id: service, consignment_type: "forward", movement_type: "forward",
    description: what, declared_value: value, invoice_amount: value, num_pieces: 1, ...size,
    ...(req.invoiceNumber ? { invoice_number: clean(req.invoiceNumber, 50) } : {}),
    ...(req.ewayBill ? { eway_bill: req.ewayBill } : {}), ...(hsn ? { hsn_code: hsn } : {}),
    ...(req.paymentType === "cod" ? { cod_amount: rupees(req.codAmount), cod_collection_mode: "cash" } : {}),
    origin_details: addr(req.pickup), destination_details: addr(req.consignee), return_details: addr(req.pickup),
    pieces_detail: [{ description: what, declared_value: value, ...size }],
  };
}

/* ---------------- tracking ---------------- */

/** Shipsy event types arrive squashed ("reachedathub") or with underscores ("pickup_scheduled"). */
export function dtdcStatus(raw: string): NormalizedStatus {
  const s = raw.toLowerCase().replace(/[^a-z]/g, "");
  if (/cancel/.test(s)) return "cancelled";
  if (/lost/.test(s)) return "lost";
  if (/rto|returntoorigin/.test(s)) return /(^|[^n])delivered$|complete/.test(s) && !/undelivered|notdelivered/.test(s) ? "rto_delivered" : /initiat|marked|request|^rto$/.test(s) ? "rto_initiated" : "rto_in_transit";
  if (/undelivered|notdelivered|attempt|deliveryfail|faileddelivery/.test(s)) return "ndr";
  if (/outfordelivery/.test(s)) return "out_for_delivery";
  if (/delivered$/.test(s)) return "delivered";
  if (/notpicked|pickupfail|outforpickup|pickup(scheduled|awaited|assigned|pending|rescheduled)/.test(s)) return "pickup_pending";
  if (/pickupcomplete|pickedup|^pickup$/.test(s)) return "picked_up";
  if (/softdata|booked|created|manifested/.test(s)) return "booked";
  return "in_transit";
}

const iso = (v: unknown) => { const n = Number(v); if (v != null && Number.isFinite(n) && n > 1e11) return new Date(n).toISOString(); const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? new Date(t).toISOString() : null; };
const text = (v: unknown, max = 160) => (typeof v === "string" || typeof v === "number" ? clean(String(v), max) : "");
const root = (j: unknown) => { const o = (j ?? {}) as Record<string, unknown>; const d = Array.isArray(o.data) ? o.data[0] : o.data; return (d && typeof d === "object" && !("reference_number" in o) ? d : o) as Record<string, unknown>; };

export function parseDtdcTrack(j: unknown) {
  const o = root(j);
  const events: TrackingEvent[] = (Array.isArray(o.events) ? (o.events as Array<Record<string, unknown>>) : []).flatMap((e) => {
    const type = text(e?.type, 80), at = iso(e?.event_time);
    if (!type || !at) return [];
    const remark = [text(e.customer_update), text(e.failure_reason)].filter(Boolean).join(" — ");
    return [{ status: dtdcStatus(type), rawStatus: type, occurredAt: at, ...(text(e.hub_name, 80) ? { location: text(e.hub_name, 80) } : {}), ...(remark ? { remark } : {}) }];
  }).sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const current = text(o.status, 80);
  return { awb: text(o.reference_number, 40), current, status: current ? dtdcStatus(current) : events.at(-1)?.status ?? null, events };
}

/* ---------------- adapter ---------------- */

const HEALTH_REF = "VSKEYCHECK0";
const trackCall = (ctx: ProviderContext, ref: string) => call(ctx, "GET", `${ROOT}/track?reference_number=${encodeURIComponent(ref)}`);
const bad = (j: unknown) => { const o = (j ?? {}) as Record<string, unknown>; return o.success === false || /^(error|fail)/i.test(String(o.status ?? "")) || !!o.error; };
const authText = (s: string) => /unauthori[sz]ed|forbidden|invalid.{0,20}(api.?key|token)|api.?key.{0,20}(invalid|missing|wrong)|authenticat/i.test(s);

export const dtdcAdapter: ShippingAdapter = {
  key: "dtdc",
  displayName: "DTDC Direct",
  implemented: ["authenticate", "health", "serviceability", "quote", "book", "label", "track", "cancel"],
  paymentModes: ["prepaid", "cod"],
  pickupScope: "shipment",

  /** The guide has no login check: a tracking call with an unknown number tells a refused key from an accepted one. */
  async health(ctx) {
    if (!field(ctx, "customerCode")) return fail("validation", "Save the DTDC customer code first");
    const r = await trackCall(ctx, HEALTH_REF);
    if (!r.ok) {
      if (authText(r.error.message)) return fail("auth", "DTDC refused the API key");
      if (r.error.category !== "not_found" && r.error.category !== "validation") return r;
    } else if (authText(JSON.stringify(r.value.json ?? ""))) return fail("auth", "DTDC refused the API key");
    return { ok: true, value: { message: "DTDC accepted the API key" } };
  },

  async quote(ctx, req) {
    if (req.mode !== "B2C" || req.paymentType === "fod" || req.direction === "reverse") return { ok: true, value: [] };
    if (req.packages.reduce((t, p) => t + p.count, 0) !== 1) return { ok: true, value: [] };
    const [from, to] = await Promise.all([place(req.originPincode), place(req.destinationPincode)]);
    return { ok: true, value: dtdcQuotes(ctx.config, req, from, to) };
  },

  async book(ctx, req) {
    if (req.mode !== "B2C") return fail("validation", "DTDC Direct books B2C parcels only");
    if (req.paymentType === "fod") return fail("validation", "DTDC does not offer freight on delivery");
    if (req.packages.reduce((t, p) => t + p.count, 0) !== 1) return fail("validation", "DTDC Direct books one package per order");
    if (req.paymentType === "cod" && dtdcCodPaise(ctx.config, req.codAmount) === null) return fail("validation", "DTDC COD is not switched on for this account");
    if (!field(ctx, "customerCode")) return fail("validation", "DTDC customer code is not saved for this account");
    if (digits10(req.consignee.mobile).length !== 10) return fail("validation", "The delivery address needs a 10-digit mobile number");
    const service = DTDC_SERVICES.find((s) => `dtdc:${s.key}` === req.quote.providerQuoteRef);
    if (!service) return fail("validation", "This quote is not from DTDC Direct — refresh rates");
    const r = await call(ctx, "POST", `${ROOT}/upload/softdata/v2`, dtdcBookingBody(ctx, req, service.id), { timeoutMs: 30_000 });
    const check = `check the DTDC portal for order ${req.vishwashipOrderId} before booking again`;
    if (!r.ok) return r.error.category === "timeout" || r.error.category === "upstream" ? fail("ambiguous", `${r.error.message} — ${check}`, true) : r;
    const o = root(r.value.json);
    if (bad(r.value.json) || bad(o)) {
      const why = firstString(o, ["message", "reason", "error.message", "error"]) ?? providerError(r.value.json, "DTDC refused the booking");
      return fail("validation", /AUTO_ALLOCATED_HUB_NOT_FOUND/.test(JSON.stringify(r.value.json)) ? "DTDC found no hub for this pickup PIN — save the DTDC hub code in the account (ask DTDC for it)" : why);
    }
    const awb = firstString(o, ["reference_number"]);
    if (!awb) return fail("ambiguous", `DTDC accepted the booking but returned no consignment number — ${check}`, true);
    return { ok: true, value: { providerOrderRef: awb, awb, state: "confirmed", labelAvailable: true } };
  },

  /** No lookup by our order id is documented: a timed-out booking stays ambiguous and is checked in the portal. */
  async lookupBooking() { return { ok: true, value: null }; },

  async label(ctx, ref, format) {
    const formatsAvailable = ["thermal_4x6" as const];
    if (format !== "thermal_4x6") return { ok: true, value: { formatsAvailable } };
    const id = ref.awb || ref.providerOrderRef;
    if (!id) return fail("validation", "No consignment number yet");
    const r = await call(ctx, "GET", `${ROOT}/shippinglabel/stream?${new URLSearchParams({ reference_number: id, label_code: "SHIP_LABEL_4X6", label_format: "pdf" })}`, undefined, { binary: true, timeoutMs: 25_000 });
    if (!r.ok) return r;
    if (!r.value.bytes) return fail("not_found", providerError(r.value.json, "DTDC has not generated the label yet"), true);
    return { ok: true, value: { pdf: r.value.bytes, formatsAvailable } };
  },

  async schedulePickup() { return unsupported("pickup (arrange it in the DTDC portal or with the DTDC branch)"); },

  async track(ctx, awb) {
    const r = await trackCall(ctx, awb);
    if (!r.ok) return r;
    const t = parseDtdcTrack(r.value.json);
    if (bad(r.value.json) || !t.status) return fail("not_found", "No tracking data yet", true);
    return { ok: true, value: { awb: t.awb || awb, carrierName: "DTDC", status: t.status, events: t.events } };
  },

  async cancel(ctx, ref) {
    const id = ref.awb || ref.providerOrderRef;
    if (!id) return fail("validation", "No consignment number to cancel");
    const r = await call(ctx, "POST", `${ROOT}/cancel`, { AWBNo: [id], customerCode: field(ctx, "customerCode") });
    if (!r.ok) return r;
    const o = (r.value.json ?? {}) as Record<string, unknown>;
    const done = (Array.isArray(o.successConsignments) ? (o.successConsignments as Array<Record<string, unknown>>) : []).some((c) => c?.success !== false && String(c?.reference_number ?? "") === id);
    if (!done) return fail("validation", firstString(o, ["failures.0.message", "failureConsignments.0.message", "failures.0.reason", "message"]) ?? "DTDC did not confirm the cancellation");
    return { ok: true, value: { acknowledged: true } };
  },

  async ndrAction() { return unsupported("NDR action (tell the DTDC branch or use the DTDC portal)"); },
};

/** How the card priced a lane, for Admin → Rate check. */
export async function dtdcRaw(_ctx: ProviderContext, req: QuoteRequest): Promise<Record<string, string>> {
  const [from, to] = await Promise.all([place(req.originPincode), place(req.destinationPincode)]);
  return { source: "DTDC contract card (portal Rate Calculator, 2026-12-19)", zone: dtdcZone(from, to), from: JSON.stringify(from), to: JSON.stringify(to) };
}
