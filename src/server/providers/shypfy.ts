import type { ProviderQuote, ProviderQuoteComponent } from "@/server/pricing/engine";
import { amountToPaise, firstString, jsonOrNull } from "./delhivery-common";
import { carrierFromName } from "./shipmozo";
import { COURIERS, type Zone, priceB2bDocket, zoneCandidates } from "./shypfy-b2b-card";
import { lookupPincode } from "@/server/pincode";
import { odaStatus } from "./oda-check";
import {
  type BookRequest, type BookResult, type NormalizedStatus, type ProviderContext, type PushedUpdate, type QuoteRequest, type Result,
  type ShippingAdapter, type TrackingEvent, type WarehouseInput, chargeableWeight, unsupported,
} from "./types";

/**
 * Shypfy (aggregator, B2C parcels + B2B cargo) — OpenAPI "Shypfy API Docs" v3.8.2 and "Shypfy B2B API Docs" v1.0.0
 * (supplied by the owner 2026-12-04). One host, no sandbox: every call runs on the live account.
 *   Auth     POST /integrations/v2/auth/token/{client_id} { username, password } → { access_token, token_type, expires_in }
 *            (cached 24 h by Shypfy; we keep it until 5 min before expiry and fetch again on a 401)
 *   Rates    POST /data/v3/serviceability { pickupPincode, dropPincode, length/width/height (cm), weight (g), paymentType,
 *            codAmount, invoiceAmount } → [{ courierGroup, tat{min,max}, forwardDeliveredCharges{ forwardFreight,
 *            forwardFuelSurcharge, codCharges, deliveredTotalTax, totalForwardDeliveredEstimate }, rtoDeliveredCharges{…} }]
 *   B2C      PUT /api/v1/package/create → { status, tracking_id, vendor, barcodes{ wbn } }. The documented body has NO courier
 *            field: Shypfy allocates the courier itself. So by default one rate is shown, priced at the dearest courier
 *            group Shypfy could pick (never less than what Shypfy bills). Admin can switch on "courier selection" once
 *            Shypfy confirms courier_group is honoured for the account — then every group is shown and booked by name.
 *   B2B      POST /data/v2/b2b/shipment (prepaid only; boxes in cm, input_weight g; courier_group honoured only when
 *            courier selection is enabled for the account) → { tracking_id, wbn, wbns[], vendor }. No B2B rate API is
 *            documented: B2B rates come from the courier-wise contract card (shypfy-b2b-card.ts).
 *   Label    B2C POST /api/v1/package/label { ids } → PDF · B2B POST /data/v2/b2b/shipment/label { ids } → PDF
 *   Cancel   DELETE /api/v1/package/cancel?tracking_id=
 *   Track    GET /api/v1/track/{tracking_id} (open API) → { _id, track{ status, ctime, desc, location, ndrStatus, details[] }, edd }
 *   NDR      POST /api/v2/package/ndr { action: Re-Attempt | RTO, wbn, date (ms, within 7 days, not today), phone, address }
 *   Address  POST /api/v2/address { alias, phone, address_line1, address_line2, pincode, city, state, country } → alias
 *   Webhook  topic track_updated { id, wbn, status, desc, location, ctime, edd, orderNumber } — added in the Shypfy panel
 *            (or POST /api/v2/webhook) with our URL; the token in the URL authenticates it.
 *
 * AWB = the Shypfy tracking id (every Shypfy API takes it); the courier's own waybill is kept as the LR number.
 * providerOrderRef = "B2C:<tracking id>" or "B2B:<tracking id>". Units: Vishwaship g / mm / paise → Shypfy g / cm / ₹.
 */
export const SHYPFY_BASE = "https://app.shypfy.com";

type Cat = "auth" | "validation" | "upstream" | "timeout" | "not_found" | "rate_limited" | "not_serviceable" | "ambiguous" | "unsupported";
type Fail = { ok: false; error: { category: Cat; message: string; retryable: boolean } };
const fail = (category: Cat, message: string, retryable = false): Fail => ({ ok: false, error: { category, message: message.slice(0, 300), retryable } });

/** Access token per account (keyed by the credentials, so new keys fetch a new token). */
const tokens = new Map<string, { key: string; token: string; until: number }>();
/** Tests only. */
export const _resetShypfyAuth = () => tokens.clear();

const sErr = (j: unknown): string | null => {
  if (!j || typeof j !== "object") return null;
  return (firstString(j, ["description", "message", "remark", "error", "errors.0.message", "raw"]) ?? null)?.slice(0, 240) ?? null;
};

export type Reply = { status: number; json: unknown; bytes?: Uint8Array; contentType: string };

/**
 * Login + one authorised call against a GoSwift-platform host. Shypfy (app.shypfy.com) and Ekart Direct
 * (app.elite.ekartlogistics.in) run the same API, so both use this client with their own base URL.
 */
export function goswiftClient(base: string) {
  async function token(ctx: ProviderContext, fresh = false): Promise<Result<string>> {
    const clientId = ctx.secrets.clientId?.trim(), username = ctx.secrets.username?.trim(), password = ctx.secrets.password ?? "";
    if (!clientId || !username || !password) return fail("auth", "Courier partner Client ID, username and password are not configured");
    const key = `${clientId}|${username}|${password.length}|${password.slice(-2)}`;
    const have = tokens.get(ctx.accountId);
    if (!fresh && have && have.key === key && have.until > Date.now()) return { ok: true, value: have.token };
    let r: Response;
    try {
      r = await ctx.fetch(`${base}/integrations/v2/auth/token/${encodeURIComponent(clientId)}`, {
        method: "POST", timeoutMs: 12_000, headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ username, password }),
      });
    } catch (e) { return fail("timeout", `Courier partner did not respond: ${(e as Error).message}`, true); }
    const j = (await jsonOrNull(r)) as Record<string, unknown> | null;
    if (r.status >= 500) return fail("upstream", `Courier partner login error HTTP ${r.status}`, true);
    const t = typeof j?.access_token === "string" ? j.access_token : "";
    if (r.status >= 400 || !t) { tokens.delete(ctx.accountId); return fail("auth", `Courier partner rejected the Client ID / username / password: ${sErr(j) ?? `HTTP ${r.status}`}`); }
    const secs = Number(j?.expires_in);
    tokens.set(ctx.accountId, { key, token: `${typeof j?.token_type === "string" && j.token_type ? j.token_type : "Bearer"} ${t}`, until: Date.now() + Math.max(60, (Number.isFinite(secs) && secs > 0 ? secs : 86_400) - 300) * 1000 });
    return { ok: true, value: tokens.get(ctx.accountId)!.token };
  }

  /** One authorised call; a 401 fetches a new token once. `open` = the open tracking API (no token needed). */
  async function call(ctx: ProviderContext, method: string, path: string, body?: unknown, opts: { timeoutMs?: number; open?: boolean; binary?: boolean } = {}): Promise<Result<Reply>> {
    for (let attempt = 0; attempt < 2; attempt++) {
      let auth: string | null = null;
      if (!opts.open) { const t = await token(ctx, attempt > 0); if (!t.ok) return t; auth = t.value; }
      let r: Response;
      try {
        r = await ctx.fetch(`${base}${path}`, {
          method, timeoutMs: opts.timeoutMs ?? 15_000,
          headers: { accept: opts.binary ? "application/pdf, application/octet-stream, application/json" : "application/json", ...(body !== undefined ? { "content-type": "application/json" } : {}), ...(auth ? { authorization: auth } : {}) },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
      } catch (e) { return fail("timeout", `Courier partner did not respond: ${(e as Error).message}`, true); }
      if (r.status === 401 && !opts.open && attempt === 0) { tokens.delete(ctx.accountId); continue; }
      const contentType = r.headers.get("content-type") ?? "";
      if (opts.binary && r.ok && !/json/i.test(contentType)) return { ok: true, value: { status: r.status, json: null, bytes: new Uint8Array(await r.arrayBuffer()), contentType } };
      const json = await jsonOrNull(r);
      if (r.status === 401 || r.status === 403) { tokens.delete(ctx.accountId); return fail("auth", `Courier partner refused the login: ${sErr(json) ?? `HTTP ${r.status}`}`); }
      if (r.status === 429) return fail("rate_limited", "Courier partner rate limit reached — try again shortly", true);
      if (r.status >= 500) return fail("upstream", `Courier partner error HTTP ${r.status}${sErr(json) ? `: ${sErr(json)}` : ""}`, true);
      if (r.status === 404) return fail("not_found", sErr(json) ?? "Not found");
      if (r.status >= 400) return fail("validation", sErr(json) ?? `HTTP ${r.status}`);
      // acknowledgements: { status: true | false, remark }
      if (json && typeof json === "object" && !Array.isArray(json) && (json as Record<string, unknown>).status === false) return fail("validation", sErr(json) ?? "Courier partner refused the request");
      return { ok: true, value: { status: r.status, json, contentType } };
    }
    return fail("auth", "Courier partner refused the login");
  }
  return { token, call };
}

const { token, call } = goswiftClient(SHYPFY_BASE);

const num = (v: unknown) => { const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[,₹\s]/g, "")) : NaN; return Number.isFinite(n) ? n : NaN; };
export const rupees = (paise: number) => Math.round(paise) / 100;
export const cm = (mm: number) => Math.max(1, Math.ceil(mm / 10));
export const digits10 = (s: string) => s.replace(/\D/g, "").slice(-10);
export const phoneNum = (s: string) => { const d = digits10(s); return d.length === 10 ? Number(d) : null; };
export const clean = (s: string | null | undefined, max = 190) => String(s ?? "").replace(/[<>"`]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
export const istDate = (d = new Date()) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
const msIso = (v: unknown) => { const n = num(v); return n > 1e11 ? new Date(n).toISOString() : null; };
export const sfRef = (mode: "B2C" | "B2B", trackingId: string) => `${mode}:${trackingId}`;
export const parseSfRef = (ref: string, fallback: "B2C" | "B2B" = "B2C") => {
  const m = /^(B2C|B2B):(.+)$/.exec(String(ref ?? ""));
  return m ? { mode: m[1] as "B2C" | "B2B", trackingId: m[2] } : { mode: fallback, trackingId: String(ref ?? "") || null };
};
const modeOf = (ctx: ProviderContext): "B2C" | "B2B" => (ctx.config.service === "B2B" ? "B2B" : "B2C");

/** Shypfy status (documented enum) → Vishwaship status. Unknown text stays "booked", so it never moves a shipment forward. */
export function mapShypfyStatus(raw: string): NormalizedStatus {
  const s = raw.toLowerCase().trim().replace(/[\s_-]+/g, " ");
  const exact: Record<string, NormalizedStatus> = {
    "order placed": "booked", "not serviceable": "booked",
    "pickup pending": "pickup_pending", "pickup scheduled": "pickup_pending", "out for pickup": "pickup_pending", "not picked": "pickup_pending",
    // a cancelled pickup attempt is re-tried by the courier; only "Cancelled" ends the shipment
    "pickup cancelled": "pickup_pending",
    "picked up": "picked_up", "in transit": "in_transit", "shipment delayed": "in_transit", damaged: "in_transit",
    "out for delivery": "out_for_delivery", delivered: "delivered", undelivered: "ndr",
    cancelled: "cancelled", "seller cancelled": "cancelled", lost: "lost",
    rto: "rto_initiated", "rto requested": "rto_initiated", "seller rto requested": "rto_initiated",
    "rto in transit": "rto_in_transit", "rto out for delivery": "rto_in_transit", "rto shipment delayed": "rto_in_transit", "rto failed": "rto_in_transit",
    "rto delivered": "rto_delivered",
  };
  if (exact[s]) return exact[s];
  if (!s) return "booked";
  if (/\brto\b/.test(s)) return /deliver/.test(s) && !/out for/.test(s) ? "rto_delivered" : /request|initiat/.test(s) ? "rto_initiated" : "rto_in_transit";
  if (/cancel/.test(s)) return "cancelled";
  if (/out for delivery/.test(s)) return "out_for_delivery";
  if (/undeliver|ndr|not delivered/.test(s)) return "ndr";
  if (/^delivered$/.test(s)) return "delivered";
  if (/pickup|not picked/.test(s)) return "pickup_pending";
  if (/picked/.test(s)) return "picked_up";
  if (/transit|reached|arrived|dispatched/.test(s)) return "in_transit";
  return "booked";
}

/** Courier groups Admin allows (blank = all), compared case-insensitively. */
const allowedGroups = (ctx: ProviderContext) => new Set(((ctx.config.courierGroups as string[] | undefined) ?? []).map((g) => String(g).trim().toLowerCase()).filter(Boolean));

/** One courier group from /data/v3/serviceability → pre-tax components (charge the total whenever the parts do not add up). */
export function parseShypfyRate(row: Record<string, unknown>, opts: { cod: boolean; gstTreatment: string }): { group: string; components: ProviderQuoteComponent[]; taxInclusive: boolean; preTaxPaise: number; etaDays?: number } | { error: string } {
  const group = clean(firstString(row, ["courierGroup"]), 80);
  if (!group) return { error: "a courier with no courierGroup" };
  const f = (row.forwardDeliveredCharges ?? {}) as Record<string, unknown>;
  const freight = num(f.forwardFreight), fuel = num(f.forwardFuelSurcharge), cod = opts.cod ? num(f.codCharges) : 0, tax = num(f.deliveredTotalTax), total = num(f.totalForwardDeliveredEstimate);
  const parts = (freight > 0 ? freight : 0) + (fuel > 0 ? fuel : 0) + (cod > 0 ? cod : 0);
  let components: ProviderQuoteComponent[] = [];
  let taxInclusive = false;
  if (total > 0 && tax >= 0 && Number.isFinite(tax)) {
    // documented: total = freight + fuel + COD + tax. Use the parts only when they add up (within ₹1), else the total less tax.
    const pre = total - tax;
    if (!(pre > 0)) return { error: `${group}: no positive rate` };
    if (freight > 0 && Math.abs(parts - pre) <= 1) {
      components.push({ code: "freight", label: "Freight", amount: amountToPaise(freight) });
      if (fuel > 0) components.push({ code: "fuel", label: "Fuel surcharge", amount: amountToPaise(fuel) });
      if (cod > 0) components.push({ code: "cod_fee", label: "COD charge", amount: amountToPaise(cod) });
      const diff = amountToPaise(pre) - components.reduce((t, c) => t + c.amount, 0);
      if (diff > 0) components.push({ code: "other", label: "Other charges", amount: diff }); // never below Shypfy's own total
    } else {
      components = cod > 0 && cod < pre
        ? [{ code: "freight", label: "Freight", amount: amountToPaise(pre) - amountToPaise(cod) }, { code: "cod_fee", label: "COD charge", amount: amountToPaise(cod) }]
        : [{ code: "freight", label: "Freight", amount: amountToPaise(pre) }];
    }
  } else if (parts > 0 || total > 0) {
    // no tax figure: the basis comes from Service settings (default: excluding GST, 18% added on top)
    taxInclusive = opts.gstTreatment === "inclusive";
    const amt = Math.max(parts, total > 0 ? total : 0);
    components = cod > 0 && cod < amt ? [{ code: "freight", label: "Freight", amount: amountToPaise(amt - cod) }, { code: "cod_fee", label: "COD charge", amount: amountToPaise(cod) }] : [{ code: "freight", label: "Freight", amount: amountToPaise(amt) }];
  } else return { error: `${group}: no positive rate` };
  const tat = (row.tat ?? {}) as Record<string, unknown>;
  const eta = num(tat.max) > 0 ? num(tat.max) : num(tat.min);
  const pre = components.reduce((t, c) => t + c.amount, 0);
  return { group, components, taxInclusive, preTaxPaise: taxInclusive ? Math.round((pre * 10000) / 11800) : pre, ...(eta > 0 && eta < 60 ? { etaDays: Math.round(eta) } : {}) };
}

export function shypfyRateBody(req: QuoteRequest) {
  const p = req.packages[0];
  const cod = req.paymentType === "cod";
  const value = rupees(req.declaredValue || req.codAmount || 100_00);
  return {
    pickupPincode: req.originPincode, dropPincode: req.destinationPincode,
    length: String(cm(p.lengthMm)), width: String(cm(p.breadthMm)), height: String(cm(p.heightMm)), weight: String(Math.max(1, Math.round(p.actualWeightGrams))),
    paymentType: cod ? "COD" : "Prepaid", ...(cod ? { codAmount: String(rupees(req.codAmount ?? 0)) } : {}), invoiceAmount: String(value),
  };
}

/** B2C chargeable weight for display / weight checks: volumetric at 5000, 500 g slabs (Shypfy's reply states none). */
const b2cWeight = (req: QuoteRequest) => chargeableWeight(req.packages, { divisor: 5000, roundToGrams: 500, minGrams: 500 }).chargeableGrams;

async function quoteB2c(ctx: ProviderContext, req: QuoteRequest): Promise<Result<ProviderQuote[]>> {
  if (req.paymentType === "fod" || req.direction === "reverse") return { ok: true, value: [] };
  if (req.packages.reduce((t, p) => t + p.count, 0) !== 1) return { ok: true, value: [] }; // one parcel per B2C order
  if (req.paymentType === "cod" && (req.codAmount ?? 0) > 49_999_00) return { ok: true, value: [] }; // documented COD limit
  const r = await call(ctx, "POST", "/data/v3/serviceability", shypfyRateBody(req));
  if (!r.ok) return r.error.category === "validation" && /servic|pincode/i.test(r.error.message) ? fail("not_serviceable", r.error.message) : r;
  const j = r.value.json as unknown;
  const rows = (Array.isArray(j) ? j : Array.isArray((j as Record<string, unknown>)?.data) ? (j as Record<string, unknown>).data : []) as Array<Record<string, unknown>>;
  const allow = allowedGroups(ctx);
  const parsed: Array<Exclude<ReturnType<typeof parseShypfyRate>, { error: string }>> = [];
  const skipped: string[] = [];
  for (const row of rows) {
    const p = parseShypfyRate(row ?? {}, { cod: req.paymentType === "cod", gstTreatment: String(ctx.config.gstTreatment ?? "exclusive") });
    if ("error" in p) { skipped.push(p.error); continue; }
    // The allow-list applies only when the customer picks the courier: in auto mode Shypfy may allot any group,
    // so every group counts towards the dearest rate (owner 2026-12-04: never a loss).
    if (ctx.config.courierSelection === true && allow.size && !allow.has(p.group.toLowerCase())) continue;
    if (parsed.some((x) => x.group.toLowerCase() === p.group.toLowerCase())) continue;
    parsed.push(p);
  }
  if (!parsed.length) return fail(skipped.length ? "upstream" : "not_serviceable", skipped.length ? `Courier partner rate could not be verified: ${skipped[0]}` : `Courier partner has no courier from ${req.originPincode} to ${req.destinationPincode} for this shipment`);
  const grams = b2cWeight(req);
  const quote = (p: (typeof parsed)[number], carrier: { code: string; name: string }, serviceName: string, ref: string, etaDays?: number): ProviderQuote => ({
    provider: "shypfy", carrierCode: carrier.code, carrierName: carrier.name, serviceName, mode: "B2C", etaDays,
    components: p.components, taxInclusive: p.taxInclusive, taxRateBps: 1800, chargeableWeightGrams: grams, providerQuoteRef: ref,
  });
  const brand = (g: string) => { const c = carrierFromName(g); return { code: c.code.replace(/^sm-/, "sf-"), name: c.name }; };
  if (ctx.config.courierSelection === true) {
    return { ok: true, value: parsed.map((p) => quote(p, brand(p.group), p.group, `shypfy:${p.group}`, p.etaDays)) };
  }
  // Shypfy picks the courier at booking: one rate at the dearest group it could pick, so the margin always holds.
  const dearest = parsed.reduce((a, b) => (b.preTaxPaise > a.preTaxPaise ? b : a));
  const slowest = Math.max(...parsed.map((p) => p.etaDays ?? 0));
  const one = parsed.length === 1;
  return { ok: true, value: [quote(dearest, one ? brand(dearest.group) : { code: "sf-auto", name: "Best available courier" }, one ? dearest.group : "Courier chosen at booking", "shypfy:auto", slowest > 0 ? slowest : undefined)] };
}

/** Courier names Admin allows (blank = all): matched against the courier key, name or Shypfy group label. */
const allowsCourier = (ctx: ProviderContext, c: { key: string; name: string; group: string }) => {
  const allow = allowedGroups(ctx);
  return !allow.size || [c.key, c.name, c.group, groupLabel(ctx, c)].some((x) => allow.has(x.toLowerCase()));
};
/** Shypfy's courier_group label for a card courier (Service settings; default from the card). */
const groupLabel = (ctx: ProviderContext, c: { key: string; group: string }) => {
  const own = (ctx.config.b2bGroups as Record<string, string> | undefined)?.[c.key];
  return typeof own === "string" && own.trim() ? own.trim() : c.group;
};

/** PIN → zones, via India Post (district + state). */
async function pinZones(pin: string): Promise<{ zones: Zone[]; delhi: boolean } | { error: string; retry: boolean }> {
  const r = await lookupPincode(pin);
  if (r.status === "not_found") return { error: `PIN ${pin} was not found`, retry: false };
  if (r.status === "error") return { error: r.message, retry: true };
  const zones = zoneCandidates(r.state, r.partial ? "" : r.city);
  return { zones, delhi: /delhi/i.test(r.state) };
}

/**
 * B2B rates from the courier-wise contract card (shypfy-b2b-card.ts): Delhivery, Xpressbees and Movin, zone to zone,
 * with each courier's FSC, docket, FOV, green tax, handling and ODA. Default: one rate at the dearest courier (Shypfy
 * allocates); with courier selection on, each courier separately, booked by its courier_group label.
 */
export async function quoteB2bCard(ctx: ProviderContext, req: QuoteRequest): Promise<Result<ProviderQuote[]>> {
  const grams = req.packages.reduce((t, p) => t + p.actualWeightGrams * p.count, 0);
  const [o, d, oda] = await Promise.all([pinZones(req.originPincode), pinZones(req.destinationPincode), odaStatus(req.destinationPincode, grams).catch(() => null)]);
  if ("error" in o) return fail(o.retry ? "upstream" : "validation", `Pickup PIN: ${o.error}`, o.retry);
  if ("error" in d) return fail(d.retry ? "upstream" : "validation", `Delivery PIN: ${d.error}`, d.retry);
  if (!o.zones.length || !d.zones.length) return fail("not_serviceable", `Courier partner B2B does not serve ${!o.zones.length ? req.originPincode : req.destinationPincode}`);
  const lane = { from: o.zones, to: d.zones, destDelhi: d.delhi, oda };
  // Allow-list only with courier selection on; in auto mode Shypfy may allot any card courier → price them all.
  const pick = ctx.config.courierSelection === true;
  const priced = COURIERS.filter((c) => !pick || allowsCourier(ctx, c)).map((c) => priceB2bDocket(c, lane, req.packages, req.declaredValue ?? 0)).filter((p): p is NonNullable<typeof p> => !!p);
  if (!priced.length) return fail("not_serviceable", "No courier partner B2B courier takes this shipment (box or docket weight limit)");
  const toQuote = (p: (typeof priced)[number], carrierCode: string, carrierName: string, serviceName: string, ref: string): ProviderQuote => ({
    provider: "shypfy", carrierCode, carrierName, serviceName, mode: "B2B", components: p.components, taxInclusive: false, taxRateBps: 1800,
    chargeableWeightGrams: p.chargeableGrams, providerQuoteRef: ref,
  });
  if (ctx.config.courierSelection === true) return { ok: true, value: priced.map((p) => toQuote(p, p.courier.carrierCode, p.courier.name, `${p.courier.name} B2B Surface`, `shypfy_b2b:${p.courier.key}`)) };
  const dearest = priced.reduce((a, b) => (b.prePaise > a.prePaise ? b : a));
  return { ok: true, value: [priced.length === 1 ? toQuote(dearest, dearest.courier.carrierCode, dearest.courier.name, `${dearest.courier.name} B2B Surface`, `shypfy_b2b:${dearest.courier.key}`) : toQuote(dearest, "sf-b2b", "B2B Surface (courier chosen at booking)", "B2B Surface", "shypfy_b2b:auto")] };
}

/** The tracking reply → status, events and ETA. Times are epoch ms. */
export function parseShypfyTrack(j: Record<string, unknown>, awb: string) {
  const t = (j.track ?? (j.data as Record<string, unknown> | undefined)?.track ?? {}) as Record<string, unknown>;
  const details = (Array.isArray(t.details) ? t.details : []) as Array<Record<string, unknown>>;
  const events: TrackingEvent[] = [];
  for (const d of details) {
    const raw = firstString(d, ["status"]) ?? "";
    const when = msIso(d.ctime);
    if (!raw || !when) continue;
    const desc = firstString(d, ["desc"]);
    const ndr = firstString(d, ["ndrStatus"]);
    const remark = [desc && desc !== raw ? desc : null, ndr].filter(Boolean).join(" · ");
    events.push({ status: mapShypfyStatus(raw), rawStatus: raw.slice(0, 200), location: firstString(d, ["location"]) ?? undefined, occurredAt: when, ...(remark ? { remark: remark.slice(0, 200) } : {}) });
  }
  events.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const current = firstString(t, ["status"]) ?? "";
  const status = current ? mapShypfyStatus(current) : events.at(-1)?.status ?? "booked";
  const at = msIso(t.ctime) ?? events.at(-1)?.occurredAt ?? new Date().toISOString();
  if (current && (events.at(-1)?.status !== status || events.at(-1)?.rawStatus !== current)) {
    const ndr = firstString(t, ["ndrStatus"]);
    const desc = firstString(t, ["desc"]);
    const remark = [desc && desc !== current ? desc : null, ndr].filter(Boolean).join(" · ");
    if (!events.some((e) => e.rawStatus === current && e.occurredAt === at)) events.push({ status, rawStatus: current.slice(0, 200), location: firstString(t, ["location"]) ?? undefined, occurredAt: at, ...(msIso(t.ctime) || events.length ? {} : { noTime: true }), ...(remark ? { remark: remark.slice(0, 200) } : {}) });
  }
  const edd = msIso(j.edd);
  return { awb: firstString(j, ["_id"]) ?? awb, status, current, events, etaDate: edd ?? undefined, ndrActions: (Array.isArray(t.ndrActions) ? t.ndrActions : []).map(String) };
}

/**
 * Webhook bodies: track_updated { id, status, ctime, desc, location, edd } → an update. shipment_created / _recreated
 * ({ id, wbn, vendor, orderNumber } without a status) are acknowledged and ignored.
 */
export function parseShypfyWebhook(body: unknown): Result<PushedUpdate[]> {
  const list = Array.isArray(body) ? body : [body];
  const out: PushedUpdate[] = [];
  let known = 0;
  for (const b of list) {
    const o = (b ?? {}) as Record<string, unknown>;
    const awb = String(o.id ?? "").trim();
    const st = String(o.status ?? "").trim();
    if (awb && !st && (o.vendor != null || o.channelId != null)) { known++; continue; } // shipment_created / shipment_recreated
    const when = msIso(o.ctime);
    if (!awb || !st || !when) continue;
    known++;
    const desc = String(o.desc ?? "").trim();
    const edd = msIso(o.edd);
    out.push({ awb, events: [{ status: mapShypfyStatus(st), rawStatus: st.slice(0, 120), occurredAt: when, ...(o.location ? { location: String(o.location).slice(0, 120) } : {}), ...(desc && desc !== st ? { remark: desc.slice(0, 200) } : {}) }], ...(edd ? { etaDate: edd } : {}) });
  }
  return known ? { ok: true, value: out } : fail("validation", "Expected id, status and ctime");
}

/** B2C create body (PUT /api/v1/package/create). */
export function shypfyB2cBody(ctx: ProviderContext, req: BookRequest, courierGroup: string | null) {
  const p = req.packages[0];
  const cod = req.paymentType === "cod";
  const items = req.products.length ? req.products : [{ name: "Goods", qty: 1, unitPrice: req.declaredValue, sku: undefined, hsn: undefined, discount: 0 }];
  const value = rupees(req.declaredValue || req.codAmount || items.reduce((t, x) => t + x.unitPrice * x.qty, 0));
  const pickupAddr = clean([req.pickup.line1, req.pickup.line2, req.pickup.city, req.pickup.state, req.pickup.pincode].filter(Boolean).join(", "), 300);
  return {
    order_number: req.vishwashipOrderId, invoice_number: clean(req.invoiceNumber || req.orderNumber, 60), invoice_date: istDate(),
    seller_name: clean(req.pickup.name, 100) || "Seller", seller_address: pickupAddr, seller_gst_tin: clean(String(ctx.config.sellerGstin ?? ""), 15),
    consignee_name: clean(req.consignee.name, 100) || "Customer", consignee_gst_amount: 0,
    products_desc: clean(items.map((x) => x.name).join(", "), 500) || "Goods", category_of_goods: "General",
    ...(items[0]?.hsn ? { hsn_code: clean(items[0].hsn, 12) } : {}),
    payment_mode: cod ? "COD" : "Prepaid", total_amount: value, tax_value: 0, taxable_amount: value, commodity_value: String(value),
    cod_amount: cod ? rupees(req.codAmount) : 0, quantity: Math.max(1, items.reduce((t, x) => t + x.qty, 0)), return_reason: "",
    weight: Math.max(1, Math.round(p.actualWeightGrams)), length: cm(p.lengthMm), width: cm(p.breadthMm), height: cm(p.heightMm),
    drop_location: {
      name: clean(req.consignee.name, 100) || "Customer", phone: phoneNum(req.consignee.mobile), pin: Number(req.consignee.pincode),
      address: clean([req.consignee.line1, req.consignee.line2].filter(Boolean).join(", "), 300), city: clean(req.consignee.city, 60), state: clean(req.consignee.state, 60), country: "India",
    },
    pickup_location: { name: req.pickup.providerWarehouseRef }, return_location: { name: req.pickup.providerWarehouseRef },
    items: items.map((x) => ({ product_name: clean(x.name, 100) || "Goods", ...(x.sku ? { sku: clean(x.sku, 40) } : {}), quantity: x.qty, taxable_value: Math.max(1, rupees(x.unitPrice * x.qty - (x.discount ?? 0))) })),
    ...(req.ewayBill && /^\d{12}$/.test(req.ewayBill) ? { ewbn: req.ewayBill } : {}),
    ...(courierGroup ? { courier_group: courierGroup } : {}),
  };
}

/** B2B create body (POST /data/v2/b2b/shipment), consignee sent in the request (customerId CUSTOM). */
export function shypfyB2bBody(ctx: ProviderContext, req: BookRequest) {
  const boxes = req.packages.reduce((t, p) => t + p.count, 0);
  const grams = req.packages.reduce((t, p) => t + p.actualWeightGrams * p.count, 0);
  const value = rupees(req.declaredValue);
  const key = (req.quote.providerQuoteRef ?? "").startsWith("shypfy_b2b:") ? (req.quote.providerQuoteRef ?? "").slice(11) : "";
  const courier = COURIERS.find((c) => c.key === key);
  const group = ctx.config.courierSelection === true && courier ? clean(groupLabel(ctx, courier), 80) : "";
  return {
    payment_type: "Prepaid", service_type: ctx.config.b2bServiceType === "EXPRESS" ? "EXPRESS" : "SURFACE", ...(group ? { courier_group: group } : {}),
    total_price: value, total_tax: 0,
    pickup_location: { name: req.pickup.providerWarehouseRef }, return_location: { name: req.pickup.providerWarehouseRef },
    drop_location: {
      name: clean(req.consignee.name, 100) || "Customer", phone: phoneNum(req.consignee.mobile), address_line1: clean(req.consignee.line1, 200),
      ...(req.consignee.line2 ? { address_line2: clean(req.consignee.line2, 200) } : {}), pincode: Number(req.consignee.pincode), city: clean(req.consignee.city, 60), state: clean(req.consignee.state, 60), country: "India",
    },
    consignee_details: { name: clean(req.consignee.name, 100) || "Customer" },
    packages: req.packages.map((p) => ({ length: cm(p.lengthMm), width: cm(p.breadthMm), height: cm(p.heightMm), b2b_details: { count: p.count } })),
    b2b: {
      customerId: "CUSTOM", input_weight: Math.max(1, Math.round(grams)),
      orders: [{ order_number: req.vishwashipOrderId, count: boxes, desc: clean(req.products.map((x) => x.name).join(", "), 200) || "Goods", order_value: value }],
      invoices: [{ inv_number: clean(req.invoiceNumber || req.orderNumber, 60), inv_amount: value, ...(req.ewayBill && /^\d{12}$/.test(req.ewayBill) ? { ewbn: req.ewayBill } : {}) }],
    },
  };
}

const letters = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
/** The card courier a Shypfy `vendor` text names (null = one our B2B card does not price). */
export function cardCourierOf(ctx: ProviderContext, vendor: string) {
  const v = letters(vendor);
  if (!v) return null;
  return COURIERS.find((c) => [c.key, groupLabel(ctx, c)].some((x) => { const t = letters(x); return !!t && (v.includes(t) || t.includes(v)); })) ?? null;
}

/**
 * Loss guard (owner 2026-12-04): Shypfy allotted a courier we did not price. Cancel the booking at once, so the
 * customer is never charged our lower rate while Shypfy bills a dearer courier; if the cancel fails, the funds stay
 * on hold (ambiguous) for the owner to cancel in the panel.
 */
async function refuseCourier(ctx: ProviderContext, id: string, vendor: string): Promise<Fail> {
  const why = `The courier partner allotted ${clean(vendor, 40)}, which is not the courier these rates were for.`;
  const c = await call(ctx, "DELETE", `/api/v1/package/cancel?tracking_id=${encodeURIComponent(id)}`);
  if (c.ok) return fail("validation", `${why} The booking was cancelled at once and nothing was charged — please refresh rates and book again.`);
  return fail("ambiguous", `${why} Automatic cancel failed (${c.error.message}) — cancel tracking id ${id} in the courier partner panel.`, false);
}

/** Does the allotted vendor match what was quoted? B2B: the card courier (any card courier for an auto quote). */
export function b2bVendorOk(ctx: ProviderContext, quoteRef: string, vendor: string | null): boolean {
  if (!vendor) return true; // nothing reported: the quote's courier is assumed (the dearest one for an auto quote)
  const got = cardCourierOf(ctx, vendor);
  if (!got) return false;
  const key = quoteRef.startsWith("shypfy_b2b:") ? quoteRef.slice(11) : "auto";
  return key === "auto" || key === got.key;
}

/** B2C with courier selection: the allotted vendor must be the chosen group's courier (when both are known couriers). */
export function b2cVendorOk(group: string, vendor: string | null): boolean {
  if (!vendor || !group || group === "auto") return true;
  const a = carrierFromName(group).code, b = carrierFromName(vendor).code;
  if (a.startsWith("sm-") || b.startsWith("sm-")) return letters(group).includes(letters(vendor)) || letters(vendor).includes(letters(group)) || a === b;
  return a === b;
}

type GoswiftCall = ReturnType<typeof goswiftClient>["call"];

/** Pickup address → POST /api/v2/address (alias VS-<code>; an existing alias is reused). */
export async function goswiftRegisterWarehouse(call: GoswiftCall, ctx: ProviderContext, w: WarehouseInput): Promise<Result<{ ref: string }>> {
  const alias = `VS-${w.code}`.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 50);
  const phone = phoneNum(w.mobile);
  if (!phone) return fail("validation", "The pickup address needs a 10-digit mobile number");
  const r = await call(ctx, "POST", "/api/v2/address", {
    alias, phone, address_line1: clean(w.line1, 200), ...(w.line2 ? { address_line2: clean(w.line2, 200) } : {}),
    pincode: Number(w.pincode), city: clean(w.city, 60), state: clean(w.state, 60), country: "India",
  });
  if (!r.ok && !/already|exist|duplicate/i.test(r.error.message)) return r;
  return { ok: true, value: { ref: (r.ok ? firstString(r.value.json, ["alias"]) : null) ?? alias } };
}

/** NDR → POST /api/v2/package/ndr (RTO, or Re-Attempt within the next 7 days with new address / phone). */
export async function goswiftNdrAction(call: GoswiftCall, ctx: ProviderContext, ref: { awb: string | null }, action: { kind: string; payload?: Record<string, unknown> }): Promise<Result<{ acknowledged: boolean }>> {
  if (action.kind === "rto") {
    const r = await call(ctx, "POST", "/api/v2/package/ndr", { action: "RTO", wbn: ref.awb });
    return r.ok ? { ok: true, value: { acknowledged: true } } : r;
  }
  const pl = action.payload ?? {};
  // re-attempt date: the one asked for if it is 1–7 days ahead, else tomorrow (noon IST)
  const tomorrow = new Date(`${istDate(new Date(Date.now() + 86_400_000))}T12:00:00+05:30`).getTime();
  const asked = typeof pl.date === "string" || typeof pl.date === "number" ? new Date(`${String(pl.date).slice(0, 10)}T12:00:00+05:30`).getTime() : NaN;
  const date = Number.isFinite(asked) && asked >= tomorrow && asked <= tomorrow + 6 * 86_400_000 ? asked : tomorrow;
  const address = clean(String(pl.address ?? pl.line1 ?? pl.address_line ?? ""), 300);
  const landmark = clean(String(pl.landmark ?? pl.line2 ?? ""), 100);
  const phone = digits10(String(pl.phone ?? pl.mobile ?? ""));
  const instructions = clean(String(pl.comments ?? pl.buyerSaid ?? pl.remark ?? ""), 200);
  const r = await call(ctx, "POST", "/api/v2/package/ndr", {
    action: "Re-Attempt", wbn: ref.awb, date,
    ...(address ? { address: landmark ? `${address}, ${landmark}` : address } : {}),
    ...(phone.length === 10 ? { phone } : {}),
    ...(instructions ? { instructions } : {}),
  });
  return r.ok ? { ok: true, value: { acknowledged: true } } : r;
}

const ambiguous = (e: Fail["error"] | { category: string; message: string; retryable: boolean }, note: string): Fail =>
  e.category === "timeout" || e.category === "upstream" ? fail("ambiguous", `${e.message} — ${note}`, true) : { ok: false, error: e as Fail["error"] };

export const shypfyAdapter: ShippingAdapter = {
  key: "shypfy",
  displayName: "Shypfy",
  implemented: ["authenticate", "health", "warehouse_sync", "serviceability", "quote", "book", "label", "track", "cancel", "ndr", "inbound_events"],
  // COD only for B2C (the B2B API books Prepaid); FOD is not offered.
  paymentModes: ["prepaid", "cod"],
  pickupScope: "shipment",

  async health(ctx) {
    const t = await token(ctx, true);
    if (!t.ok) return t;
    const r = await call(ctx, "GET", "/api/v2/addresses", undefined, { timeoutMs: 10_000 });
    if (!r.ok) return r;
    const n = Array.isArray(r.value.json) ? r.value.json.length : null;
    return { ok: true, value: { message: `Courier partner login accepted${n != null ? ` (${n} pickup address${n === 1 ? "" : "es"} on the account)` : ""}` } };
  },

  async quote(ctx, req) {
    if (req.mode !== modeOf(ctx)) return { ok: true, value: [] };
    if (req.mode === "B2C") return quoteB2c(ctx, req);
    if (req.paymentType !== "prepaid" || req.direction === "reverse") return { ok: true, value: [] }; // B2B API: Prepaid forward only
    return quoteB2bCard(ctx, req);
  },

  registerWarehouse: (ctx, w) => goswiftRegisterWarehouse(call, ctx, w),

  async book(ctx, req) {
    if (!req.pickup.providerWarehouseRef) return fail("validation", "Pickup address is not registered with the courier partner");
    if (req.paymentType === "fod") return fail("validation", "This courier partner does not offer freight on delivery");
    if (!phoneNum(req.consignee.mobile)) return fail("validation", "The delivery address needs a 10-digit mobile number");
    if (req.mode === "B2B") {
      if (req.paymentType !== "prepaid") return fail("validation", "This courier partner books B2B shipments as Prepaid only");
      if (req.declaredValue >= 50_000_00 && !(req.ewayBill && /^\d{12}$/.test(req.ewayBill))) return fail("validation", "An E-Way Bill number (12 digits) is needed for shipments of ₹50,000 and above");
      const r = await call(ctx, "POST", "/data/v2/b2b/shipment", shypfyB2bBody(ctx, req), { timeoutMs: 30_000 });
      if (!r.ok) return ambiguous(r.error, `check the courier partner panel for order ${req.vishwashipOrderId} before booking again`);
      const id = firstString(r.value.json, ["tracking_id"]);
      if (!id) return fail("ambiguous", "Courier partner accepted the B2B shipment but returned no tracking id", true);
      if (!b2bVendorOk(ctx, req.quote.providerQuoteRef ?? "", firstString(r.value.json, ["vendor", "courier", "courier_name"]))) return refuseCourier(ctx, id, firstString(r.value.json, ["vendor", "courier", "courier_name"]) ?? "");
      const wbns = Array.isArray((r.value.json as Record<string, unknown>).wbns) ? ((r.value.json as Record<string, unknown>).wbns as unknown[]).map(String).filter(Boolean) : [];
      return { ok: true, value: { providerOrderRef: sfRef("B2B", id), awb: id, lrNumber: firstString(r.value.json, ["wbn"]), ...(wbns.length ? { pieceIds: wbns } : {}), state: "confirmed", labelAvailable: true, pickupScheduled: true } };
    }
    if (req.packages.reduce((t, p) => t + p.count, 0) !== 1) return fail("validation", "This courier partner books one package per B2C order");
    if (req.paymentType === "cod" && req.codAmount > 49_999_00) return fail("validation", "This courier partner collects at most ₹49,999 COD");
    const ref = req.quote.providerQuoteRef ?? "";
    if (!ref.startsWith("shypfy:")) return fail("validation", "This quote is not from this courier partner — refresh rates");
    const group = ref.slice("shypfy:".length);
    const r = await call(ctx, "PUT", "/api/v1/package/create", shypfyB2cBody(ctx, req, ctx.config.courierSelection === true && group && group !== "auto" ? group : null), { timeoutMs: 30_000 });
    if (!r.ok) return ambiguous(r.error, `check the courier partner panel for order ${req.vishwashipOrderId} before booking again`);
    const id = firstString(r.value.json, ["tracking_id"]);
    if (!id) return fail("ambiguous", "Courier partner accepted the shipment but returned no tracking id", true);
    const vendor = firstString(r.value.json, ["vendor", "courier", "courier_name"]);
    if (!b2cVendorOk(group, vendor)) return refuseCourier(ctx, id, vendor ?? "");
    return { ok: true, value: { providerOrderRef: sfRef("B2C", id), awb: id, lrNumber: firstString(r.value.json, ["barcodes.wbn", "wbn"]), state: "confirmed", labelAvailable: true, pickupScheduled: true } };
  },

  /** No order-lookup API is documented: a timed-out booking is reported as ambiguous and checked in the panel. */
  async lookupBooking() { return { ok: true, value: null }; },

  async label(ctx, ref, format) {
    const formatsAvailable = ["thermal_4x6" as const];
    if (format !== "thermal_4x6") return { ok: true, value: { formatsAvailable } };
    const { mode, trackingId } = parseSfRef(ref.providerOrderRef, modeOf(ctx));
    const id = trackingId || ref.awb;
    if (!id) return fail("validation", "No tracking id yet");
    const r = await call(ctx, "POST", mode === "B2B" ? "/data/v2/b2b/shipment/label" : "/api/v1/package/label", { ids: [id] }, { binary: true, timeoutMs: 25_000 });
    if (!r.ok) return r;
    if (!r.value.bytes?.length) return fail("not_found", sErr(r.value.json) ?? "Courier partner has not generated the label yet", true);
    return { ok: true, value: { pdf: r.value.bytes, formatsAvailable } };
  },

  async schedulePickup() { return unsupported("pickup (the courier partner schedules the pickup when the shipment is created)"); },

  async track(ctx, awb) {
    const r = await call(ctx, "GET", `/api/v1/track/${encodeURIComponent(awb)}`, undefined, { open: true });
    if (!r.ok) return r;
    const j = (r.value.json ?? {}) as Record<string, unknown>;
    const t = parseShypfyTrack(j, awb);
    if (!t.current && !t.events.length) return fail("not_found", "No tracking data yet", true);
    return { ok: true, value: { awb: t.awb, carrierName: "Courier", status: t.status, events: t.events, etaDate: t.etaDate } };
  },

  async cancel(ctx, ref) {
    const id = parseSfRef(ref.providerOrderRef, modeOf(ctx)).trackingId || ref.awb;
    if (!id) return fail("validation", "No tracking id to cancel");
    const r = await call(ctx, "DELETE", `/api/v1/package/cancel?tracking_id=${encodeURIComponent(id)}`);
    if (!r.ok) return r;
    return { ok: true, value: { acknowledged: true } };
  },

  parseTrackingWebhook: parseShypfyWebhook,

  ndrAction: (ctx, ref, action) => goswiftNdrAction(call, ctx, ref, action),
};

/** Raw serviceability reply for Admin → Rate check (the token travels only in the header). */
export async function shypfyRaw(ctx: ProviderContext, req: QuoteRequest) {
  if (req.mode === "B2B") return { rates: "B2B rates come from the courier-wise contract card (Delhivery / Xpressbees / Movin) — no Shypfy call" };
  const r = await call(ctx, "POST", "/data/v3/serviceability", shypfyRateBody(req));
  return { rates: (r.ok ? JSON.stringify(r.value.json) : `ERROR: ${r.error.message}`).slice(0, 6000) };
}

/** Manifest PDF link for up to 100 tracking ids (POST /data/v2/generate/manifest). */
export async function shypfyManifest(ctx: ProviderContext, trackingIds: string[]): Promise<Result<{ number: string | null; url: string }>> {
  const r = await call(ctx, "POST", "/data/v2/generate/manifest", { ids: trackingIds.slice(0, 100) });
  if (!r.ok) return r;
  const url = firstString(r.value.json, ["manifestDownloadUrl"]);
  if (!url || !/^https:\/\//i.test(url)) return fail("upstream", "Courier partner returned no manifest link", true);
  return { ok: true, value: { number: firstString(r.value.json, ["manifestNumber"]), url } };
}
