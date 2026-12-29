import { isReturnEvent } from "@/lib/courier-events";
import type { ProviderQuote, ProviderQuoteComponent } from "@/server/pricing/engine";
import { amountToPaise, firstString, jsonOrNull } from "./delhivery-common";
import { carrierFromName, mapShipmozoStatus } from "./shipmozo";
import {
  type BookRequest, type BookResult, type NormalizedStatus, type ProviderContext, type PushedUpdate, type QuoteRequest, type Result, type ShippingAdapter,
  type TrackingEvent, unsupported, weightFields,
} from "./types";

/**
 * Velocity (aggregator, B2C parcels) — public guide https://www.velocity.in/shipping-faq/api/ (read 2026-12-03).
 *   Base    https://shazam.velocity.in/custom/api/v1     (no sandbox: every call runs on the live account)
 *   Auth    API key from dashboard.velocity.in → Settings → API Keys (valid up to 365 days), sent as
 *           `Authorization: Bearer <key>`. Some samples in the guide send the bare key, so on a 401 the bare form is
 *           tried once and the working form is remembered per account.
 *   Rates   POST /rates { journey_type, origin_pincode, destination_pincode, dead_weight (g), length/width/height (cm),
 *           payment_method cod|prepaid, shipment_value } → result.serviceable_couriers[{ carrier_id, carrier_name,
 *           charges{ forward_freight_charges, cod_charges, total_forward_charges }, platform_fee, expected_delivery }],
 *           result.shipment_details.applicable_weight (g). GST basis is not stated → Service settings (default: excluding GST).
 *   Book    POST /forward-order (order + items, weight kg, cm, warehouse_id) → payload{ order_id, shipment_id }
 *           POST /forward-order-shipment { shipment_id, carrier_id } → payload{ awb_code, courier_name, label_url,
 *           pickup_generated } — Velocity schedules the pickup in this step (no separate pickup API).
 *   Track   POST /order-tracking { awbs: [≤50] } → result[awb].tracking_data{ shipment_status, shipment_track[],
 *           shipment_track_activities[{ date, activity, location }], label_url, track_url }. 50 calls / 5 min / IP.
 *   Cancel  POST /cancel-order { awbs } (asynchronous; only before pickup)
 *   NDR     POST /reattempt { awb, updated_address{ address_line, landmark }, updated_phone_number, comments } · POST /initiate-rto { awb }
 *   Warehouse POST /warehouse { name, phone_number, email, contact_person, address_attributes{…} } → payload.warehouse_id
 *   Orders  POST /shipments { page, per_page, search, order_display_id[] } → data[].attributes (applied_weight in g)
 *   COD     POST /cod-remittance { awbs: [≤100] } → data[{ tracking_number, cod_amount, remittance_date, utr_no }] (5 / min)
 *   Webhook { event, event_id, event_timestamp, data{ tracking_number, status, sub_status, … } } (Settings → Webhooks)
 *
 * Units: Vishwaship grams / mm / paise → Velocity grams (rates) or kg (orders), cm, rupees.
 * providerOrderRef = "<velocity order_id>/<shipment_id>". Nothing ever gets an invented AWB.
 */
export const VELOCITY_BASE = "https://shazam.velocity.in/custom/api/v1";

type Fail = { ok: false; error: { category: "auth" | "validation" | "upstream" | "timeout" | "not_found" | "rate_limited" | "not_serviceable" | "ambiguous" | "unsupported"; message: string; retryable: boolean } };
const fail = (category: Fail["error"]["category"], message: string, retryable = false): Fail => ({ ok: false, error: { category, message: message.slice(0, 300), retryable } });

/** Which Authorization form the account accepted ("bearer" per the guide, "bare" as in most samples). */
const authForm = new Map<string, "bearer" | "bare">();
/** Tests only. */
export const _resetVelocityAuth = () => authForm.clear();

const vError = (j: unknown): string | null => {
  if (!j || typeof j !== "object") return null;
  const plain = firstString(j, ["message", "error", "errors.0", "payload.message", "result.message", "raw"]);
  if (plain) return plain.slice(0, 240);
  // field errors come nested: { errors: { billing_phone: ["is invalid"] } }, { error: { message } }, { errors: [{ field, message }] }
  const o = j as Record<string, unknown>;
  const words = [...new Set([o.errors, o.error, o.message, o.details, o.detail, (o.payload as Record<string, unknown> | null | undefined)?.errors].flatMap((x) => errorWords(x)))];
  return words.length ? words.slice(0, 4).join("; ").slice(0, 240) : null;
};

/** Every text in a nested error value, with the field name it belongs to ("billing phone is invalid"). */
function errorWords(v: unknown, field = "", depth = 0): string[] {
  if (v == null || depth > 4) return [];
  if (typeof v === "string") return v.trim() ? [`${field ? `${field.replace(/_/g, " ")} ` : ""}${v.trim()}`] : [];
  if (Array.isArray(v)) return v.flatMap((x) => errorWords(x, field, depth + 1));
  if (typeof v !== "object") return [];
  const o = v as Record<string, unknown>;
  const text = firstString(o, ["message", "msg", "detail", "description"]);
  if (text) return errorWords(text, firstString(o, ["field", "param", "attribute"]) ?? field, depth + 1);
  return Object.entries(o).flatMap(([k, x]) => (/^(code|status|status_code|type)$/.test(k) ? [] : errorWords(x, /^(errors?|details?|base)$/.test(k) ? field : k, depth + 1)));
}

async function call(ctx: ProviderContext, path: string, body: unknown, opts: { timeoutMs?: number; method?: string } = {}): Promise<Result<Record<string, unknown>>> {
  const key = ctx.secrets.apiKey?.trim();
  if (!key) return fail("auth", "Courier partner API key not configured");
  const known = authForm.get(ctx.accountId);
  const forms: Array<"bearer" | "bare"> = known ? [known] : ["bearer", "bare"];
  let r: Response | null = null;
  let j: Record<string, unknown> | null = null;
  for (const form of forms) {
    try {
      r = await ctx.fetch(`${VELOCITY_BASE}${path}`, {
        method: opts.method ?? "POST", timeoutMs: opts.timeoutMs ?? 15_000,
        headers: { authorization: form === "bearer" ? `Bearer ${key}` : key, accept: "application/json", "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch (e) { return fail("timeout", `Courier partner did not respond: ${(e as Error).message}`, true); }
    j = (await jsonOrNull(r)) as Record<string, unknown> | null;
    if (r.status !== 401) { if (!known) authForm.set(ctx.accountId, form); break; }
  }
  if (!r) return fail("timeout", "Courier partner did not respond", true);
  if (r.status === 401 || r.status === 403) { authForm.delete(ctx.accountId); return fail("auth", `Courier partner rejected the API key: ${vError(j) ?? `HTTP ${r.status}`}`); }
  if (r.status === 429) return fail("rate_limited", "Courier partner rate limit reached — try again shortly", true);
  if (r.status >= 500) return fail("upstream", `Courier partner error HTTP ${r.status}${vError(j) ? `: ${vError(j)}` : ""}`, true);
  if (!j || typeof j !== "object") return fail("upstream", `Courier partner returned an unreadable response (HTTP ${r.status})`, true);
  if (r.status === 404) return fail("not_found", vError(j) ?? "Not found");
  if (r.status === 422) return fail("validation", vError(j) ?? "Courier partner could not do this (HTTP 422)");
  if (r.status >= 400) {
    // the reply itself is kept for the audit log, so a refusal without readable words can still be looked up
    const f = fail("validation", vError(j) ?? `Courier partner refused these order details without giving a reason (HTTP ${r.status})`);
    return { ok: false, error: { ...f.error, detail: JSON.stringify(j).slice(0, 500) } };
  }
  // envelopes: { status: "SUCCESS" | "ERROR" }, { status: 1 | 0, payload }, { success: true | false }
  const st = j.status;
  if (st === "ERROR" || st === "FAILURE" || st === 0 || st === "0" || j.success === false) return fail("validation", vError(j) ?? "Courier partner refused the request");
  return { ok: true, value: j };
}

const num = (v: unknown) => { const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[,₹\s]/g, "")) : NaN; return Number.isFinite(n) ? n : NaN; };
const rupees = (paise: number) => Math.round(paise) / 100;
const kg = (g: number) => Math.max(0.01, Math.round(g) / 1000);
const cm = (mm: number) => Math.max(1, Math.ceil(mm / 10));
const digits10 = (s: string) => s.replace(/\D/g, "").slice(-10);
const clean = (s: string | null | undefined, max = 190) => String(s ?? "").replace(/[<>"`]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
const istStamp = (d = new Date()) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 16).replace("T", " ");
export const vRef = (orderId: string, shipmentId: string) => `${orderId}/${shipmentId}`;
export const parseVRef = (ref: string) => { const [orderId, shipmentId] = String(ref ?? "").split("/"); return { orderId: orderId || null, shipmentId: shipmentId || null }; };
/** Velocity times: ISO with offset, or "YYYY-MM-DD HH:mm(:ss)" in IST. */
const at = (t: string | null) => {
  if (!t) return null;
  const s = t.trim();
  const ms = new Date(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s.replace(" ", "T")}+05:30`).getTime();
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

/**
 * Velocity status code (or activity text) → Vishwaship status. The documented codes are matched exactly; other text
 * is read conservatively and anything unknown stays "booked", so it never moves a shipment forward.
 */
export function mapVelocityStatus(raw: string): NormalizedStatus {
  const s = raw.toLowerCase().trim().replace(/[\s-]+/g, "_");
  const exact: Record<string, NormalizedStatus> = {
    pending: "booked", processing: "booked", ready_for_pickup: "pickup_pending", pickup_scheduled: "pickup_pending", not_picked: "pickup_pending",
    out_for_pickup: "pickup_pending", picked_up: "picked_up", in_transit: "in_transit", reached_at_destination_hub: "at_delivery_center",
    out_for_delivery: "out_for_delivery", delivered: "delivered",
    ndr_raised: "ndr", need_attention: "ndr", reattempt_delivery: "ndr", rejected: "cancelled", cancelled: "cancelled", lost: "lost",
    rto_initiated: "rto_initiated", rto_in_transit: "rto_in_transit", rto_need_attention: "rto_in_transit", rto_delivered: "rto_delivered", rto_lost: "lost",
    // rto_cancelled: the return was called off and the shipment goes on to the buyer
    rto_cancelled: "in_transit",
    return_pickup_scheduled: "pickup_pending", return_not_picked: "pickup_pending", return_in_transit: "reverse_in_transit", return_ndr_raised: "reverse_in_transit",
    return_need_attention: "reverse_in_transit", return_delivered: "reverse_delivered", return_qc_failed: "cancelled", return_rejected: "cancelled",
    return_cancelled: "cancelled", return_lost: "lost",
  };
  if (exact[s]) return exact[s];
  if (!s || s === "externally_fulfilled" || s === "others") return "booked";
  if (/cancel/.test(s)) return mapShipmozoStatus(raw);
  // Ekart return leg ("return_expected", "return_out_for_delivery"): the line next to it carries the RTO code
  if (/^return_(expected|received|out_for)/.test(s)) return "booked";
  if (/(^|_)rto(_|$)|return_to_origin/.test(s)) return /delivered/.test(s) && !/undelivered|not_delivered/.test(s) ? "rto_delivered" : /initiat/.test(s) ? "rto_initiated" : "rto_in_transit";
  if (/out_for_delivery|^ofd$/.test(s)) return "out_for_delivery";
  if (/undeliver|ndr|not_delivered|delivery_attempt/.test(s)) return "ndr";
  if (/^delivered$|_delivered$|^delivered_/.test(s)) return "delivered";
  if (/out_for_pickup|pickup_?failed|pickup_reattempt|pickup_(scheduled|assigned|generated|pending)/.test(s)) return "pickup_pending";
  if (/picked_up|^pickup_done|shipment_picked/.test(s)) return "picked_up";
  if (/reached_at_(destination|delivery)/.test(s)) return "at_delivery_center";
  if (/in_transit|^shipped$|dispatched|reached|arrived|connected|departed|added_to_(bag|trip)|vehicle_delayed|delayed_due_to/.test(s)) return "in_transit";
  if (/\blost\b/.test(s)) return "lost";
  // the courier's own scan words, shared by every partner. "Delivered" only from Velocity's own code: it also knows a return
  const words = mapShipmozoStatus(raw);
  return words === "delivered" ? "booked" : words;
}

/** One courier from /rates → priced quote. GST basis from config.gstTreatment (default exclusive: GST is added on top). */
export function parseVelocityRate(row: Record<string, unknown>, ctx: { cod: boolean; gstTreatment: string; actualGrams: number; applicableGrams: number }): { quote: ProviderQuote; carrierId: string } | { error: string } {
  const carrierId = firstString(row, ["carrier_id", "id"]);
  const name = firstString(row, ["carrier_name", "name"]) ?? "";
  if (!carrierId) return { error: `${name || "A courier"} has no carrier_id` };
  const ch = (row.charges ?? {}) as Record<string, unknown>;
  const freight = num(ch.forward_freight_charges), cod = ctx.cod ? num(ch.cod_charges) : 0, total = num(ch.total_forward_charges);
  const platform = num(row.platform_fee);
  if (!(total > 0) && !(freight > 0)) return { error: `${name || carrierId}: no positive rate` };
  const components: ProviderQuoteComponent[] = [];
  if (freight > 0 && (!(total > 0) || Math.abs(freight + (cod > 0 ? cod : 0) - total) < 0.011)) {
    components.push({ code: "freight", label: "Freight", amount: amountToPaise(freight) });
    if (cod > 0) components.push({ code: "cod_fee", label: "COD charge", amount: amountToPaise(cod) });
  } else {
    // the parts do not add up to the total: charge the total (never less than what Velocity bills)
    const t = total > 0 ? total : freight;
    if (cod > 0 && cod < t) components.push({ code: "freight", label: "Freight", amount: amountToPaise(t) - amountToPaise(cod) }, { code: "cod_fee", label: "COD charge", amount: amountToPaise(cod) });
    else components.push({ code: "freight", label: "Freight", amount: amountToPaise(t) });
  }
  if (platform > 0) components.push({ code: "other", label: "Platform fee", amount: amountToPaise(platform) });
  const exp = (row.expected_delivery ?? {}) as Record<string, unknown>;
  const eddRaw = firstString(exp, ["delivery"]) ?? firstString(row, ["edd", "expected_delivery_date"]);
  const edd = eddRaw ? new Date(eddRaw).getTime() : NaN;
  const etaN = num(row.estimated_delivery_days ?? row.eta_days);
  const etaDays = etaN > 0 && etaN < 60 ? Math.round(etaN) : Number.isFinite(edd) ? Math.max(1, Math.ceil((edd - Date.now()) / 86400_000)) : undefined;
  const carrier = carrierFromName(name);
  return {
    carrierId,
    quote: {
      provider: "velocity", carrierCode: carrier.code.replace(/^sm-/, "vl-"), carrierName: carrier.name, serviceName: name || carrier.name, mode: "B2C",
      etaDays: etaDays && etaDays < 60 ? etaDays : undefined, components, taxInclusive: ctx.gstTreatment === "inclusive", taxRateBps: 1800,
      chargeableWeightGrams: Math.max(ctx.applicableGrams > 0 ? Math.round(ctx.applicableGrams) : 0, ctx.actualGrams),
      providerQuoteRef: `velocity:${carrierId}`,
    },
  };
}

export function velocityRateBody(req: QuoteRequest) {
  const p = req.packages[0];
  const cod = req.paymentType === "cod";
  return {
    journey_type: req.direction === "reverse" ? "return" : "forward", origin_pincode: req.originPincode, destination_pincode: req.destinationPincode,
    dead_weight: Math.max(1, Math.round(p.actualWeightGrams)), length: cm(p.lengthMm), width: cm(p.breadthMm), height: cm(p.heightMm),
    payment_method: cod ? "cod" : "prepaid", ...(cod ? { shipment_value: rupees(req.codAmount || req.declaredValue || 100) } : {}),
  };
}

/** The tracking_data of one AWB from /order-tracking (keyed by AWB; read loosely). */
function trackingDataOf(j: Record<string, unknown>, awb: string): Record<string, unknown> | null {
  const res = (j.result ?? j.data ?? j) as Record<string, unknown>;
  const entry = (res?.[awb] ?? (Array.isArray(res) ? res[0] : Object.values(res ?? {})[0])) as Record<string, unknown> | undefined;
  if (!entry || typeof entry !== "object") return null;
  return (entry.tracking_data ?? entry) as Record<string, unknown>;
}

export function parseVelocityTrack(j: Record<string, unknown>, awb: string) {
  const td = trackingDataOf(j, awb) ?? {};
  const acts = (Array.isArray(td.shipment_track_activities) ? td.shipment_track_activities : []) as Array<Record<string, unknown>>;
  const events: TrackingEvent[] = [];
  for (const a of acts) {
    const raw = firstString(a, ["status", "activity", "sr-status-label"]) ?? "";
    const when = at(firstString(a, ["date", "time", "timestamp"]));
    if (!raw || !when) continue;
    const activity = firstString(a, ["activity"]) ?? undefined;
    events.push({ status: mapVelocityStatus(raw), rawStatus: raw.slice(0, 200), location: firstString(a, ["location"]) ?? undefined, occurredAt: when, remark: activity && activity !== raw ? activity.slice(0, 200) : undefined });
  }
  events.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const t0 = (Array.isArray(td.shipment_track) ? td.shipment_track[0] : null) as Record<string, unknown> | null;
  // the guide: the top-level shipment_status is authoritative (carrier events can arrive out of order)
  const current = firstString(td, ["shipment_status", "track_status"]) ?? firstString(t0, ["current_status"]) ?? "";
  const status = current && !/^\d+$/.test(current) ? mapVelocityStatus(current) : events.at(-1)?.status ?? "booked";
  if (current && !/^\d+$/.test(current) && events.at(-1)?.status !== status) events.push({ status, rawStatus: current.slice(0, 200), occurredAt: events.at(-1)?.occurredAt ?? new Date().toISOString(), ...(events.length ? {} : { noTime: true }) });
  const eta = firstString(td, ["etd", "edd", "estimated_delivery_date"]) ?? firstString(t0, ["edd"]);
  const label = firstString(td, ["label_url"]);
  return {
    awb: firstString(t0, ["awb_code"]) ?? awb, carrierName: firstString(t0, ["courier_name"]) ?? firstString(td, ["courier_name", "carrier_name"]) ?? "Courier",
    status, events, current, etaDate: eta && !Number.isNaN(new Date(eta).getTime()) ? new Date(eta).toISOString() : undefined,
    labelUrl: label && /^https:\/\//i.test(label) ? label : null,
  };
}

export function parseVelocityWebhook(body: unknown): Result<PushedUpdate[]> {
  const list = Array.isArray(body) ? body : [body];
  const out: PushedUpdate[] = [];
  for (const b of list) {
    const o = (b ?? {}) as Record<string, unknown>;
    const d = (o.data ?? {}) as Record<string, unknown>;
    const awb = String(d.tracking_number ?? d.awb ?? "").trim();
    const st = String(d.status ?? "").trim();
    const when = at(firstString(o, ["event_timestamp"]) ?? firstString(d, ["updated_at", "delivered_at"]));
    if (!awb || !st || !when) continue;
    const sub = String(d.sub_status ?? "").trim();
    const edd = firstString(d, ["estimated_delivery_date"]);
    out.push({ awb, events: [{ status: mapVelocityStatus(st), rawStatus: st.slice(0, 120), occurredAt: when, ...(sub && sub !== st ? { remark: sub.slice(0, 200) } : {}) }], ...(edd && !Number.isNaN(new Date(edd).getTime()) ? { etaDate: new Date(edd).toISOString() } : {}) });
  }
  return out.length ? { ok: true, value: out } : fail("validation", "Expected data.tracking_number, data.status and event_timestamp");
}

/** A shipment from /shipments (Order Details) → booking, when it has our order id. */
function bookingFromShipment(row: Record<string, unknown>): BookResult | null {
  const a = (row.attributes ?? row) as Record<string, unknown>;
  const status = String(a.status ?? "");
  if (/cancel|rejected/i.test(status)) return null;
  const shipmentId = firstString(row, ["id"]) ?? firstString(a, ["shipment_id"]);
  const orderId = firstString(a, ["order.id", "order_id"]);
  if (!shipmentId || !orderId) return null;
  const awb = firstString(a, ["tracking_number", "awb", "awb_code"]);
  return { providerOrderRef: vRef(orderId, shipmentId), awb: awb || null, lrNumber: null, state: awb ? "confirmed" : "pending_async", labelAvailable: !!awb, pickupScheduled: !!awb };
}

async function findShipments(ctx: ProviderContext, filter: Record<string, unknown>): Promise<Result<Array<Record<string, unknown>>>> {
  const r = await call(ctx, "/shipments", { page: 1, per_page: 20, sort_order: "desc", ...filter });
  if (!r.ok) return r;
  return { ok: true, value: (Array.isArray(r.value.data) ? r.value.data : []) as Array<Record<string, unknown>> };
}

/** Applied (charged) weight in grams from an Order Details row, only when the unit is stated. */
export function appliedGrams(row: Record<string, unknown>): number | null {
  const a = (row.attributes ?? row) as Record<string, unknown>;
  const w = a.applied_weight as Record<string, unknown> | undefined;
  const v = num(w?.value), unit = String(w?.metric_unit ?? "").toLowerCase();
  if (!(v > 0)) return null;
  if (unit === "g" || unit === "gm" || unit === "grams") return Math.round(v);
  if (unit === "kg" || unit === "kgs") return Math.round(v * 1000);
  return null;
}

/** The weight Velocity applies to one AWB now (grams), null when it states none. */
export async function velocityAppliedGrams(ctx: ProviderContext, awb: string): Promise<number | null> {
  const s = await findShipments(ctx, { search: awb, per_page: 5 });
  const row = s.ok ? s.value.find((x) => firstString(x.attributes ?? x, ["tracking_number"]) === awb) : undefined;
  return row ? appliedGrams(row) : null;
}

/** COD the courier partner has paid (or will pay) for these AWBs — Finance → COD remittance, ≤ 100 per call. */
export async function velocityCodRemittance(ctx: ProviderContext, awbs: string[]): Promise<Result<Array<{ awb: string; codPaise: number; deliveredOn: string | null; remittanceDate: string | null; utr: string | null; error?: string }>>> {
  const out: Array<{ awb: string; codPaise: number; deliveredOn: string | null; remittanceDate: string | null; utr: string | null; error?: string }> = [];
  for (let i = 0; i < awbs.length; i += 100) {
    const r = await call(ctx, "/cod-remittance", { awbs: awbs.slice(i, i + 100) });
    if (!r.ok) return r;
    for (const x of (Array.isArray(r.value.data) ? r.value.data : []) as Array<Record<string, unknown>>) {
      const awb = String(x.tracking_number ?? "").trim();
      if (!awb) continue;
      out.push({ awb, codPaise: amountToPaise(x.cod_amount), deliveredOn: firstString(x, ["delivery_date"]), remittanceDate: firstString(x, ["remittance_date"]), utr: firstString(x, ["utr_no"]), ...(x.error ? { error: String(x.error).slice(0, 200) } : {}) });
    }
  }
  return { ok: true, value: out };
}

/** One charge (+) or refund (−), pre-tax. */
export type VelocityRtoLine = { event: string; prePaise: number; at: string | null };

/** What Velocity charged per AWB (Finance → Shipping charges), pre-tax paise, for reconciliation. */
export async function velocityShippingCharges(ctx: ProviderContext, awbs: string[]): Promise<Result<Array<{ awb: string; debitPreTaxPaise: number; creditPreTaxPaise: number; events: string[]; rto: VelocityRtoLine[]; extra: VelocityRtoLine[]; error?: string }>>> {
  const out: Array<{ awb: string; debitPreTaxPaise: number; creditPreTaxPaise: number; events: string[]; rto: VelocityRtoLine[]; extra: VelocityRtoLine[]; error?: string }> = [];
  for (let i = 0; i < awbs.length; i += 100) {
    const r = await call(ctx, "/shipping-charges", { awbs: awbs.slice(i, i + 100) });
    if (!r.ok) return r;
    for (const x of (Array.isArray(r.value.data) ? r.value.data : []) as Array<Record<string, unknown>>) {
      const awb = String(x.tracking_number ?? "").trim();
      if (!awb) continue;
      const ch = (Array.isArray(x.charges) ? x.charges : []) as Array<Record<string, unknown>>;
      const isMove = (c: Record<string, unknown>) => /^(debit|credit)$/i.test(String(c.transaction_type)) && amountToPaise(c.amount_without_gst) > 0;
      const line = (c: Record<string, unknown>): VelocityRtoLine => {
        const d = firstString(c, ["created_at", "transaction_date", "date"]), t = d ? new Date(d) : null;
        return { event: String(c.event_type), prePaise: (/^debit$/i.test(String(c.transaction_type)) ? 1 : -1) * amountToPaise(c.amount_without_gst), at: t && !Number.isNaN(t.getTime()) ? t.toISOString() : null };
      };
      const sum = (t: string) => ch.filter((c) => String(c.transaction_type).toLowerCase() === t).reduce((s, c) => s + amountToPaise(c.amount_without_gst), 0);
      out.push({ awb, debitPreTaxPaise: sum("debit"), creditPreTaxPaise: sum("credit"), events: ch.map((c) => String(c.event_type ?? "")).filter(Boolean),
        // return charges only, e.g. "shipment_rto_debit"; COD reversals and the "rto_risk" fee are not a return charge
        rto: ch.filter((c) => isReturnEvent(String(c.event_type)) && isMove(c)).map(line),
        // everything else with a name; server/rto/extra.ts leaves out freight and COD
        extra: ch.filter((c) => c.event_type && !isReturnEvent(String(c.event_type)) && isMove(c)).map(line), ...(x.error ? { error: String(x.error).slice(0, 200) } : {}) });
    }
  }
  return { ok: true, value: out };
}

/**
 * Products, order value and COD of one booking, so that they add up: a line's own discount / tax is part of its price,
 * and COD above the order value (delivery charge the seller collects) is a line of its own. On 29 Dec 2026 an order of
 * ₹690.10 with COD ₹770 was refused seven times with HTTP 400; every accepted COD order had COD = order value.
 */
export function velocityMoney(req: Pick<BookRequest, "products" | "declaredValue" | "codAmount" | "paymentType">) {
  const cod = req.paymentType === "cod" ? req.codAmount : 0;
  const value = req.declaredValue || cod;
  const extra = cod > value ? cod - value : 0;
  const products = req.products.length ? req.products : [{ name: "Goods", qty: 1, unitPrice: value }];
  const items = products.map((x) => ({
    name: clean(x.name, 100) || "Goods", sku: clean(x.sku ?? "", 40) || clean(x.name, 40) || "item", units: x.qty,
    selling_price: rupees(x.lineTotal != null ? x.lineTotal / Math.max(1, x.qty) : x.unitPrice), ...(x.hsn ? { hsn: x.hsn } : {}),
  }));
  if (extra) items.push({ name: "Delivery and other charges", sku: "CHARGES", units: 1, selling_price: rupees(extra) });
  return { order_items: items, sub_total: rupees(value + extra), cod_collectible: rupees(cod) };
}

export const velocityAdapter: ShippingAdapter = {
  key: "velocity",
  displayName: "Velocity",
  implemented: ["authenticate", "health", "warehouse_sync", "serviceability", "quote", "book", "booking_lookup", "label", "track", "cancel", "ndr", "reconciliation", "inbound_events"],
  // FOD is not offered by Velocity; COD is collected by the courier and remitted by Velocity.
  paymentModes: ["prepaid", "cod"],
  pickupScope: "shipment",

  async health(ctx) {
    const r = await call(ctx, "/shipments", { page: 1, per_page: 1 }, { timeoutMs: 10_000 });
    if (!r.ok) return r;
    const total = firstString(r.value, ["meta.total"]);
    return { ok: true, value: { message: `Courier partner API key accepted${total ? ` (${total} shipment${total === "1" ? "" : "s"} on the account)` : ""}` } };
  },

  async quote(ctx, req) {
    if (req.mode !== "B2C" || req.paymentType === "fod") return { ok: true, value: [] };
    if (req.direction === "reverse") return { ok: true, value: [] }; // reverse pickups are not booked through Velocity yet
    if (req.packages.reduce((t, p) => t + p.count, 0) !== 1) return { ok: true, value: [] }; // one parcel per order
    const r = await call(ctx, "/rates", velocityRateBody(req));
    if (!r.ok) return r.error.category === "validation" && /serviceab|pincode/i.test(r.error.message) ? fail("not_serviceable", r.error.message) : r;
    const res = (r.value.result ?? {}) as Record<string, unknown>;
    const rows = (Array.isArray(res.serviceable_couriers) ? res.serviceable_couriers : []) as Array<Record<string, unknown>>;
    const applicableGrams = num((res.shipment_details as Record<string, unknown> | undefined)?.applicable_weight);
    const allow = new Set(((ctx.config.courierIds as string[] | undefined) ?? []).map(String).filter(Boolean));
    const quotes: ProviderQuote[] = [];
    const skipped: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      if (row && row.status != null && /inactive|disabled|unservic|false/i.test(String(row.status))) continue;
      const p = parseVelocityRate(row, { cod: req.paymentType === "cod", gstTreatment: String(ctx.config.gstTreatment ?? "exclusive"), actualGrams: req.packages[0].actualWeightGrams, applicableGrams: applicableGrams > 0 ? applicableGrams : 0 });
      if ("error" in p) { skipped.push(p.error); continue; }
      if ((allow.size && !allow.has(p.carrierId)) || seen.has(p.carrierId)) continue;
      seen.add(p.carrierId);
      quotes.push(p.quote);
    }
    if (!quotes.length) return fail(skipped.length ? "upstream" : "not_serviceable", skipped.length ? `Courier partner rate could not be verified: ${skipped[0]}` : `Courier partner has no courier from ${req.originPincode} to ${req.destinationPincode} for this shipment`);
    return { ok: true, value: quotes };
  },

  async registerWarehouse(ctx, w) {
    const r = await call(ctx, "/warehouse", {
      name: `VS-${w.code}`.slice(0, 60), phone_number: digits10(w.mobile), email: w.email || "support@vishwaship.in", contact_person: clean(w.contactName, 60),
      address_attributes: { street_address: clean([w.line1, w.line2].filter(Boolean).join(", "), 200), zip: w.pincode, city: clean(w.city, 60), state: clean(w.state, 60), country: "India" },
    });
    if (!r.ok) return r;
    const id = firstString(r.value, ["payload.warehouse_id", "warehouse_id", "payload.id"]);
    return id ? { ok: true, value: { ref: id } } : fail("upstream", "Courier partner created the pickup address but returned no warehouse_id", true);
  },

  /**
   * forward-order (our order id as order_id, so a retry finds it) → forward-order-shipment with the quoted carrier_id,
   * which assigns the AWB, makes the label and schedules the pickup.
   */
  async book(ctx, req) {
    const [kind, carrierId] = (req.quote.providerQuoteRef ?? "").split(":");
    if (kind !== "velocity" || !carrierId) return fail("validation", "This quote has no Courier partner carrier id — refresh rates");
    if (!req.pickup.providerWarehouseRef) return fail("validation", "Pickup address is not registered with the courier partner");
    if (req.packages.reduce((t, p) => t + p.count, 0) !== 1) return fail("validation", "This courier partner books one package per order");
    if (req.paymentType === "fod") return fail("validation", "This courier partner does not offer freight on delivery");
    const p = req.packages[0];
    const cod = req.paymentType === "cod";
    const money = velocityMoney(req);
    const [first, ...rest] = clean(req.consignee.name, 80).split(" ");

    let orderId: string | null = null, shipmentId: string | null = null;
    const prior = await velocityAdapter.lookupBooking(ctx, { vishwashipOrderId: req.vishwashipOrderId });
    if (prior.ok && prior.value?.awb) return { ok: true, value: prior.value };
    if (prior.ok && prior.value) ({ orderId, shipmentId } = parseVRef(prior.value.providerOrderRef));
    if (!shipmentId) {
      const create = await call(ctx, "/forward-order", {
        order_id: req.vishwashipOrderId, order_date: istStamp(), channel_id: "", warehouse_id: req.pickup.providerWarehouseRef,
        billing_customer_name: first || "Customer", billing_last_name: rest.join(" "), billing_address: clean([req.consignee.line1, req.consignee.line2].filter(Boolean).join(", ")),
        billing_city: clean(req.consignee.city, 60), billing_pincode: req.consignee.pincode, billing_state: clean(req.consignee.state, 60), billing_country: "India",
        billing_email: req.consignee.email ?? "", billing_phone: digits10(req.consignee.mobile), shipping_is_billing: true, print_label: true,
        order_items: money.order_items,
        payment_method: cod ? "COD" : "PREPAID", sub_total: money.sub_total, cod_collectible: money.cod_collectible, shipping_charges: 0,
        length: cm(p.lengthMm), breadth: cm(p.breadthMm), height: cm(p.heightMm), weight: kg(p.actualWeightGrams),
        ...(req.invoiceNumber ? { invoice_number: req.invoiceNumber } : {}), ...(req.ewayBill ? { ewaybill_no: req.ewayBill } : {}),
      }, { timeoutMs: 25_000 });
      if (!create.ok) return create.error.category === "timeout" || create.error.category === "upstream" ? { ok: false, error: { ...create.error, category: "ambiguous" } } : create;
      orderId = firstString(create.value, ["payload.order_id", "order_id"]);
      shipmentId = firstString(create.value, ["payload.shipment_id", "shipment_id"]);
      if (!orderId || !shipmentId) return fail("ambiguous", "Courier partner accepted the order but returned no shipment id", true);
    }
    const ref = vRef(orderId ?? "", shipmentId);
    const assign = await call(ctx, "/forward-order-shipment", { shipment_id: shipmentId, carrier_id: carrierId }, { timeoutMs: 30_000 });
    if (!assign.ok) {
      if (assign.error.category === "timeout" || assign.error.category === "upstream") return { ok: false, error: { ...assign.error, category: "ambiguous", message: `${assign.error.message} (courier partner shipment ${shipmentId})` } };
      return { ok: false, error: { ...assign.error, message: `Courier partner could not assign this courier: ${assign.error.message}` } };
    }
    let awb = firstString(assign.value, ["payload.awb_code", "awb_code", "payload.awb"]);
    if (!awb) {
      const again = await velocityAdapter.lookupBooking(ctx, { vishwashipOrderId: req.vishwashipOrderId, providerOrderRef: ref });
      if (again.ok) awb = again.value?.awb ?? null;
    }
    if (!awb && Number(firstString(assign.value, ["payload.awb_generated"]) ?? 1) === 0) return fail("validation", `Courier partner could not assign this courier: ${vError(assign.value) ?? "no AWB"}`);
    const pickup = Number(firstString(assign.value, ["payload.pickup_generated"]) ?? 0) === 1;
    return { ok: true, value: { providerOrderRef: ref, awb: awb || null, lrNumber: null, state: awb ? "confirmed" : "pending_async", labelAvailable: !!awb, pickupScheduled: !!awb && pickup, ...(pickup ? { pickupRef: "scheduled" } : {}) } };
  },

  async lookupBooking(ctx, ref) {
    const r = await findShipments(ctx, { order_display_id: [ref.vishwashipOrderId] });
    if (!r.ok) return r.error.category === "not_found" ? { ok: true, value: null } : r;
    const { shipmentId } = parseVRef(ref.providerOrderRef ?? "");
    const ours = r.value.filter((x) => {
      const a = (x.attributes ?? x) as Record<string, unknown>;
      const disp = firstString(a, ["order.display_id", "order_display_id", "order.external_id"]);
      return (shipmentId && firstString(x, ["id"]) === shipmentId) || disp === ref.vishwashipOrderId;
    });
    for (const x of ours) { const b = bookingFromShipment(x); if (b) return { ok: true, value: b }; }
    return { ok: true, value: null };
  },

  /** The tracking reply carries a pre-signed label PDF link (label_url). */
  async label(ctx, ref, format) {
    const formatsAvailable = ["thermal_4x6" as const];
    if (format !== "thermal_4x6") return { ok: true, value: { formatsAvailable } };
    if (!ref.awb) return fail("validation", "No AWB yet");
    const r = await call(ctx, "/order-tracking", { awbs: [ref.awb] });
    if (!r.ok) return r;
    const url = parseVelocityTrack(r.value, ref.awb).labelUrl;
    if (!url) return fail("not_found", "Courier partner has not generated the label yet", true);
    return { ok: true, value: { url, formatsAvailable } };
  },

  async schedulePickup() { return unsupported("pickup (the courier partner schedules pickup when the AWB is assigned)"); },

  async track(ctx, awb) {
    const r = await call(ctx, "/order-tracking", { awbs: [awb] });
    if (!r.ok) return r;
    const t = parseVelocityTrack(r.value, awb);
    if (!t.current && !t.events.length) return fail("not_found", "No tracking data yet", true);
    let chargedWeightGrams: number | undefined;
    let wf = weightFields(trackingDataOf(r.value, awb));
    // Courier re-weigh → weight discrepancy, only once Admin has switched it on (Service settings) and after pickup.
    if (ctx.config.useAppliedWeight === true && !["booked", "pickup_pending", "cancelled"].includes(t.status)) {
      const s = await findShipments(ctx, { search: awb, per_page: 5 });
      const row = s.ok ? s.value.find((x) => firstString(x.attributes ?? x, ["tracking_number"]) === awb) : undefined;
      const g = row ? appliedGrams(row) : null;
      if (g) chargedWeightGrams = g;
      if (row) wf = weightFields(row.attributes ?? row);
    }
    return { ok: true, value: { awb: t.awb, carrierName: t.carrierName, status: t.status, events: t.events, etaDate: t.etaDate, weightFields: wf, ...(chargedWeightGrams ? { chargedWeightGrams } : {}) } };
  },

  async orderWeight(ctx, ref) {
    const s = ref.awb ? await findShipments(ctx, { search: ref.awb, per_page: 5 }) : await findShipments(ctx, { search: parseVRef(ref.providerOrderRef).orderId ?? "" });
    if (!s.ok) return s;
    const row = s.value[0];
    return { ok: true, value: { weightFields: row ? weightFields(row.attributes ?? row) : [] } };
  },

  async cancel(ctx, ref) {
    if (!ref.awb) return fail("validation", "Courier partner cancels by AWB and this booking has none yet — cancel it in the courier partner panel");
    const r = await call(ctx, "/cancel-order", { awbs: [ref.awb] });
    if (!r.ok) return r;
    return { ok: true, value: { acknowledged: true } };
  },

  parseTrackingWebhook: parseVelocityWebhook,

  async ndrAction(ctx, ref, action) {
    if (action.kind === "rto") {
      const r = await call(ctx, "/initiate-rto", { awb: ref.awb });
      return r.ok ? { ok: true, value: { acknowledged: true } } : r;
    }
    const pl = action.payload ?? {};
    const line = clean(String(pl.address ?? pl.line1 ?? pl.address_line ?? ""), 200);
    const landmark = clean(String(pl.landmark ?? pl.line2 ?? ""), 100);
    const phone = digits10(String(pl.phone ?? pl.mobile ?? ""));
    const r = await call(ctx, "/reattempt", {
      awb: ref.awb,
      ...(line ? { updated_address: { address_line: line, ...(landmark ? { landmark } : {}) } } : {}),
      ...(phone.length === 10 ? { updated_phone_number: `+91${phone}` } : {}),
      comments: clean(String(pl.comments ?? pl.buyerSaid ?? pl.remark ?? "Re-attempt requested by the seller"), 200),
    });
    return r.ok ? { ok: true, value: { acknowledged: true } } : r;
  },
};

/** Raw /rates response for Admin → Rate check (the key travels only in the header). */
export async function velocityRaw(ctx: ProviderContext, req: QuoteRequest) {
  const r = await call(ctx, "/rates", velocityRateBody(req));
  return { rates: (r.ok ? JSON.stringify(r.value) : `ERROR: ${r.error.message}`).slice(0, 6000) };
}
