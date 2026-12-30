import type { ProviderQuote } from "@/server/pricing/engine";
import { lookupPincode } from "@/server/pincode";
import { type BdEdl, type BdPlace, type BdService, bdRegion, bdSurcharges, ECOM_COD_MAX_PAISE, ecomZone, priceB2b, priceEcom } from "./bluedart-card";
import { firstString, jsonOrNull, rupees } from "./delhivery-common";
import { clean, digits10 } from "./shypfy";
import { type BookRequest, type LabelFormat, type NormalizedStatus, type ProviderContext, type QuoteRequest, type Result, type ShippingAdapter, type TrackingEvent, unsupported } from "./types";

/**
 * Blue Dart Direct (B2C e-com and B2B cargo) on the owner's own account: the API specs published on developer.dhl.com.
 *   Token    GET  /in/transportation/token/v1/login (ClientID, clientSecret) → JWTToken, sent on every call
 *   Booking  POST /in/transportation/waybill/v1/GenerateWayBill (registers the pickup too) · cancel …/CancelWaybill
 *   Transit  POST /in/transportation/transit/v1/GetDomesticTransitTimeForPinCodeandProduct (service check, ETA, EDL message)
 *   Tracking GET  /in/transportation/tracking/v1/shipment
 * There is no rate API: rates come from the contract card (bluedart-card.ts). The label PDF comes only in the booking reply,
 * so it is kept in private storage. Which product code / pack type selects each contract product is not documented: it is
 * entered in Service settings, and nothing can be booked until Admin ticks that Blue Dart confirmed it.
 */
export const BLUEDART_BASE = { test: "https://apigateway-sandbox.bluedart.com", live: "https://apigateway.bluedart.com" } as const;
const ROOT = "/in/transportation";

type Cat = "auth" | "validation" | "upstream" | "timeout" | "not_found" | "rate_limited" | "not_serviceable" | "ambiguous" | "unsupported";
const fail = (category: Cat, message: string, retryable = false) => ({ ok: false as const, error: { category, message: message.slice(0, 300), retryable } });
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const field = (ctx: ProviderContext, k: string) => String(((ctx.config.accountFields ?? {}) as Record<string, Record<string, string>>)[ctx.mode]?.[k] ?? "").trim();
const modeOf = (ctx: ProviderContext): "B2C" | "B2B" => (ctx.config.service === "B2B" ? "B2B" : "B2C");

/* ---------------- calls ---------------- */

const tokens = new Map<string, { at: number; id: string; secret: string; jwt: string }>();
const lanes = new Map<string, { at: number; v: Lane }>();
export const _resetBluedart = () => { tokens.clear(); lanes.clear(); };
const TOKEN_TTL = 20 * 3600_000; // Blue Dart's token lasts 24 hours

/** Blue Dart's own words: Status[].StatusInformation of a reply, or error-response / title of a gateway error. */
function reason(j: unknown): string | null {
  const o = obj(j), inner = Object.values(o).map(obj).find((x) => "IsError" in x || Array.isArray(x.Status)) ?? o;
  const er = o["error-response"];
  const list = [...(Array.isArray(inner.Status) ? inner.Status : []), ...(Array.isArray(er) ? er : [])].map((x) => firstString(x, ["StatusInformation", "Message", "ErrorMessage", "ErrorCode"])).filter(Boolean);
  const nested = Array.isArray(er) ? er.flatMap((x) => (Array.isArray(obj(x).Status) ? (obj(x).Status as unknown[]) : [])).map((x) => firstString(x, ["StatusInformation"])).filter(Boolean) : [];
  return [...nested, ...list].join("; ") || (typeof er === "string" ? er : null) || firstString(inner, ["ErrorMessage", "Status"]) || firstString(o, ["title", "message", "raw"]);
}
const net = (e: unknown) => {
  const m = `${(e as Error).name} ${(e as Error).message}`;
  return /timeout|abort/i.test(m) ? fail("timeout", "Blue Dart did not answer in time", true) : fail("upstream", "Blue Dart could not be reached", true);
};

async function token(ctx: ProviderContext): Promise<Result<string>> {
  const id = ctx.secrets.clientId?.trim() ?? "", secret = ctx.secrets.clientSecret?.trim() ?? "";
  if (!id || !secret) return fail("auth", "Blue Dart Client ID and Client Secret are not saved");
  const key = `${ctx.accountId}:${ctx.mode}`, hit = tokens.get(key);
  if (hit && hit.id === id && hit.secret === secret && Date.now() - hit.at < TOKEN_TTL) return { ok: true, value: hit.jwt };
  let r: Response;
  try { r = await ctx.fetch(`${BLUEDART_BASE[ctx.mode]}${ROOT}/token/v1/login`, { method: "GET", timeoutMs: 8_000, headers: { ClientID: id, clientSecret: secret, accept: "application/json" } }); }
  catch (e) { return net(e); }
  const j = await jsonOrNull(r);
  const jwt = firstString(j, ["JWTToken", "jwtToken", "token"]);
  if (r.ok && jwt) { tokens.set(key, { at: Date.now(), id, secret, jwt }); return { ok: true, value: jwt }; }
  if (r.status === 429) return fail("rate_limited", "Blue Dart rate limit reached — try again shortly", true);
  if (r.status >= 500) return fail("upstream", `Blue Dart login error ${r.status}`, true);
  return fail("auth", "Blue Dart refused the Client ID / Client Secret");
}

async function call(ctx: ProviderContext, method: "GET" | "POST", path: string, body?: unknown, timeoutMs = 15_000): Promise<Result<unknown>> {
  for (let attempt = 0; ; attempt++) {
    const t = await token(ctx);
    if (!t.ok) return t;
    let r: Response;
    try { r = await ctx.fetch(`${BLUEDART_BASE[ctx.mode]}${ROOT}${path}`, { method, timeoutMs, headers: { JWTToken: t.value, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); }
    catch (e) { return net(e); }
    // an expired token is refused before anything is processed, so the one repeat is safe for a booking too
    if (r.status === 401 && attempt === 0) { tokens.delete(`${ctx.accountId}:${ctx.mode}`); continue; }
    let j: unknown;
    try { j = await jsonOrNull(r); } catch (e) { return net(e); }
    if (r.ok) return { ok: true, value: j };
    const why = reason(j);
    if (r.status === 401 || r.status === 403) return fail("auth", why ? `Blue Dart refused the login: ${why}` : "Blue Dart refused the login");
    if (r.status === 429) return fail("rate_limited", "Blue Dart rate limit reached — try again shortly", true);
    if (r.status >= 500) return fail("upstream", why ? `Blue Dart error ${r.status}: ${why}` : `Blue Dart error ${r.status}`, true);
    return fail(r.status === 404 ? "not_found" : "validation", why ? `Blue Dart: ${why}` : `Blue Dart refused the request (${r.status})`);
  }
}
const profile = (ctx: ProviderContext) => ({ LoginID: ctx.secrets.loginId?.trim() ?? "", LicenceKey: ctx.secrets.licenseKey?.trim() ?? "", Api_type: "S" });
const missing = (ctx: ProviderContext) => [
  ...([["clientId", "Client ID"], ["clientSecret", "Client Secret"], ["loginId", "Login ID"], ["licenseKey", "licence key"]] as const).filter(([k]) => !ctx.secrets[k]?.trim()).map(([, l]) => l),
  ...([["customerCode", "customer code"], ["areaCode", "area code"]] as const).filter(([k]) => !field(ctx, k)).map(([, l]) => l),
];

/* ---------------- products ---------------- */

export type BdProduct = { key: BdService; label: string; productCode: string; subProduct: (cod: boolean) => string; packType: string };
/** Codes per service (Service settings). Defaults are the published ones: A = Apex (air), E = Surface; P / C = e-tail prepaid / COD. */
export function bdProducts(cfg: Record<string, unknown>): BdProduct[] {
  const b2b = cfg.service === "B2B";
  const code = (k: string, dflt: string) => { const v = String(cfg[k] ?? "").trim().toUpperCase(); return /^[A-Z0-9]{1,2}$/.test(v) ? v : dflt; };
  const one = (key: BdService, p: string, dflt: string): BdProduct => ({ key, label: key === "AIR" ? "Blue Dart Air" : "Blue Dart Surface", productCode: code(`bdProduct${p}`, dflt), packType: code(`bdPack${p}`, ""), subProduct: (cod) => (b2b ? "" : cod ? "C" : "P") });
  return [...(cfg.bdAir === false ? [] : [one("AIR", "Air", "A")]), ...(cfg.bdSurface === false ? [] : [one("SURFACE", "Surface", "E")])];
}
export const bdConfirmed = (cfg: Record<string, unknown>) => cfg.bdCodesConfirmed === true;

/* ---------------- rates ---------------- */

const istDay = (d = new Date()) => new Date(d.getTime() + 5.5 * 3600_000);
/** The pickup day: today before 2 pm IST, else the next day; never a Sunday. As Blue Dart's /Date(ms)/ at 16:00 IST. */
export function bdPickup(now = new Date()) {
  const d = istDay(now);
  if (d.getUTCHours() >= 14) d.setUTCDate(d.getUTCDate() + 1);
  if (d.getUTCDay() === 0) d.setUTCDate(d.getUTCDate() + 1);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 10, 30);
}
const jsDate = (ms: number) => `/Date(${ms})/`;

/** served null = Blue Dart did not answer; edl null = not known. */
export type Lane = { served: boolean | null; why?: string; etaDays?: number; edl: BdEdl | null };
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** "27-MAY-22", "30-Dec-2026" (+ "14:05") in IST → ms. */
export function bdDate(date: unknown, time?: unknown): number | null {
  const m = /^\s*(\d{1,2})[-\s]([A-Za-z]{3})[a-z]*[-\s](\d{2,4})/.exec(String(date ?? ""));
  if (!m) return null;
  const mon = MONTHS.indexOf(m[2].toLowerCase());
  if (mon < 0) return null;
  const t = /(\d{1,2}):?(\d{2})/.exec(String(time ?? "")) ?? ["", "0", "0"];
  return Date.UTC(Number(m[3]) + (m[3].length === 2 ? 2000 : 0), mon, Number(m[1]), Number(t[1]), Number(t[2])) - 5.5 * 3600_000;
}
export function parseLane(j: unknown, pickupMs: number): Lane {
  const o = obj(obj(j).GetDomesticTransitTimeForPinCodeandProductResult ?? j);
  if (o.IsError === true) {
    const why = firstString(o, ["ErrorMessage"]) ?? reason(j) ?? "";
    // only a clear "not served" answer closes the lane; a licence or system message does not
    return /serviceab|not (served|available)|no service|invalid.{0,20}pin|pin.{0,20}(invalid|not found)|not found/i.test(why) ? { served: false, why, edl: null } : { served: null, why, edl: null };
  }
  const due = bdDate(o.ExpectedDateDelivery);
  if (o.IsError !== false && due === null) return { served: null, edl: null };
  const msg = String(o.EDLMessage ?? "").trim();
  const km = /(\d+(?:\.\d+)?)\s*(?:km|kilomet)/i.exec(msg);
  const edl: BdEdl | null = !("EDLMessage" in o) ? null : !msg || /^(no|na|n\/a|nil|none|valid|success)\.?$|not? (an? )?(edl|extended)/i.test(msg) ? { edl: false } : { edl: true, km: km ? Number(km[1]) : null };
  const days = due === null ? null : Math.ceil((due - pickupMs) / 86400_000);
  return { served: true, edl, ...(days !== null && days > 0 && days < 60 ? { etaDays: days } : {}) };
}
async function lane(ctx: ProviderContext, req: { originPincode: string; destinationPincode: string }, p: BdProduct, cod: boolean): Promise<Lane> {
  const ms = bdPickup();
  const key = [ctx.accountId, ctx.mode, req.originPincode, req.destinationPincode, p.productCode, p.subProduct(cod), ms].join("|");
  const hit = lanes.get(key);
  if (hit && Date.now() - hit.at < 6 * 3600_000) return hit.v;
  const r = await call(ctx, "POST", "/transit/v1/GetDomesticTransitTimeForPinCodeandProduct", { pPinCodeFrom: req.originPincode, pPinCodeTo: req.destinationPincode, pProductCode: p.productCode, pSubProductCode: p.subProduct(cod), pPudate: jsDate(ms), pPickupTime: "16:00", profile: profile(ctx) }, 5_000);
  // Blue Dart also puts business errors in a 400 reply
  const v: Lane = r.ok ? parseLane(r.value, ms) : r.error.category === "validation" ? parseLane({ IsError: true, ErrorMessage: r.error.message }, ms) : { served: null, why: r.error.message, edl: null };
  if (v.served !== null) { if (lanes.size > 20_000) lanes.clear(); lanes.set(key, { at: Date.now(), v }); }
  return v;
}

/** State and district of a PIN; the offline state guess when the directory is slow. */
async function place(pin: string): Promise<BdPlace> {
  let t: ReturnType<typeof setTimeout> | undefined;
  const r = await Promise.race([lookupPincode(pin).catch(() => null), new Promise<null>((res) => { t = setTimeout(() => res(null), 4000); })]);
  clearTimeout(t);
  if (r?.status === "found") return { pin, state: r.state, district: r.source === "india_post" ? r.city : null };
  return { pin, state: (await import("@/lib/pincodes")).guessPincode(pin).state ?? null };
}

async function quoteAll(ctx: ProviderContext, req: QuoteRequest): Promise<Result<ProviderQuote[]>> {
  const sur = bdSurcharges(ctx.config);
  if (!sur.ok) return fail("validation", sur.reason);
  const cod = req.paymentType === "cod";
  if (cod && (req.codAmount ?? 0) > ECOM_COD_MAX_PAISE) return { ok: true, value: [] };
  const products = bdProducts(ctx.config);
  const [from, to, ls] = await Promise.all([place(req.originPincode), place(req.destinationPincode), Promise.all(products.map((p) => lane(ctx, req, p, cod)))]);
  if (!bdRegion(from) || !bdRegion(to)) return fail("not_serviceable", `Blue Dart rates do not cover PIN ${!bdRegion(from) ? req.originPincode : req.destinationPincode}`);
  if (ls.length && ls.every((l) => l.served === false)) return fail("not_serviceable", `Blue Dart does not serve ${req.originPincode} to ${req.destinationPincode}`);
  const oda = req.mode === "B2B" && ls.some((l) => l.served !== false && l.edl === null) ? await (await import("./oda-check")).odaStatus(req.destinationPincode, 10_000).catch(() => null) : null;
  const value = products.flatMap((p, i): ProviderQuote[] => {
    const l = ls[i];
    if (l.served === false) return [];
    const common = { provider: "bluedart", carrierCode: "blue-dart", carrierName: "Blue Dart", serviceName: p.label, mode: req.mode, etaDays: l.etaDays, taxInclusive: false, taxRateBps: 1800, providerQuoteRef: `bluedart:${p.key}` };
    const block = !bdConfirmed(ctx.config) ? "Blue Dart has not confirmed the product codes for this account" : undefined;
    if (req.mode === "B2C") {
      const q = priceEcom(p.key, ecomZone(from, to)!, req.packages[0], sur.value, { codPaise: cod ? req.codAmount ?? 0 : 0, valuePaise: req.declaredValue ?? 0 });
      return [{ ...common, components: q.components, chargeableWeightGrams: q.chargeableGrams, ...(block ? { pending: block } : {}) }];
    }
    // extended delivery unknown to Blue Dart's reply: the remote-area list of our other B2B courier clears a PIN, nothing else does
    const q = priceB2b(p.key, from, to, req.packages, sur.value, { valuePaise: req.declaredValue ?? 0, edl: l.edl ?? (oda === false ? { edl: false } : { edl: true, km: null }) });
    const pending = block ?? q?.pending;
    return q ? [{ ...common, components: q.components, chargeableWeightGrams: q.chargeableGrams, ...(pending ? { pending } : {}) }] : [];
  });
  return { ok: true, value };
}
const boxesOf = (req: { packages: Array<{ count: number }> }) => req.packages.reduce((t, p) => t + p.count, 0);
/** Outside what the contract / API covers: no rate, no error. */
const offered = (ctx: ProviderContext, req: QuoteRequest) =>
  req.mode === modeOf(ctx) && req.direction !== "reverse" && req.paymentType !== "fod" && req.rov !== "carrier" && (req.mode === "B2B" ? req.paymentType === "prepaid" : boxesOf(req) === 1);

/* ---------------- booking ---------------- */

const safe = (s: string | null | undefined, max = 190) => clean(String(s ?? "").replace(/[&#%;\\|]/g, " "), max);
/** Address lines of at most 30 characters, cut between words. */
export function lines30(text: string, n = 3): string[] {
  const out: string[] = [];
  for (const w0 of text.split(" ").filter(Boolean)) for (const w of w0.match(/.{1,30}/g) ?? []) {
    const last = out.length - 1;
    if (last >= 0 && `${out[last]} ${w}`.length <= 30) out[last] += ` ${w}`; else out.push(w);
  }
  return Array.from({ length: n }, (_, i) => out[i] ?? "");
}
/** Unique reference of a booking (letters and digits; the end of our id is its random part). */
export const bdRef = (orderId: string) => orderId.replace(/[^A-Za-z0-9]/g, "").slice(-20).toUpperCase();
const cm = (mm: number) => Math.max(1, Math.ceil(mm / 10));

export function bluedartBody(ctx: ProviderContext, req: BookRequest, p: BdProduct, now = new Date()) {
  const cod = req.paymentType === "cod", ms = bdPickup(now), value = Math.max(1, rupees(req.declaredValue));
  const full = (a: BookRequest["consignee"]) => safe([a.line1, a.line2, a.city, a.state].filter(Boolean).join(", "), 200);
  const [c1, c2, c3] = lines30(full(req.consignee)), [s1, s2, s3] = lines30(full(req.pickup));
  const what = lines30(safe(req.products.map((x) => x.name).filter(Boolean).join(", ") || "Goods", 90));
  const kg = req.packages.reduce((t, x) => t + x.actualWeightGrams * x.count, 0) / 1000;
  const invoice = safe(req.invoiceNumber || req.orderNumber, 50), invoiceMs = (req.invoiceDate ?? now).getTime();
  const name = safe(req.pickup.name, 30), mobile = digits10(req.pickup.mobile), gst = req.sellerGstin?.trim();
  return {
    Request: {
      Consignee: { ConsigneeName: safe(req.consignee.name, 30), ConsigneeAttention: safe(req.consignee.name, 30), ConsigneeAddress1: c1, ConsigneeAddress2: c2, ConsigneeAddress3: c3, ConsigneeFullAddress: full(req.consignee),
        ConsigneePincode: req.consignee.pincode, ConsigneeMobile: digits10(req.consignee.mobile), ConsigneeEmailID: safe(req.consignee.email, 50) },
      Returnadds: { ReturnAddress1: s1, ReturnAddress2: s2, ReturnAddress3: s3, ReturnPincode: req.pickup.pincode, ReturnContact: name, ReturnMobile: mobile },
      Services: {
        ProductCode: p.productCode, SubProductCode: p.subProduct(cod), PackType: p.packType, ProductType: 1,
        PieceCount: boxesOf(req), ActualWeight: Number(kg.toFixed(3)), CreditReferenceNo: bdRef(req.vishwashipOrderId),
        DeclaredValue: value, CollectableAmount: cod ? rupees(req.codAmount) : 0, InvoiceNo: invoice.replace(/[^A-Za-z0-9/-]/g, "").slice(-10),
        Dimensions: req.packages.map((x) => ({ Length: cm(x.lengthMm), Breadth: cm(x.breadthMm), Height: cm(x.heightMm), Count: x.count })),
        Commodity: { CommodityDetail1: what[0], CommodityDetail2: what[1], CommodityDetail3: what[2] },
        PickupDate: jsDate(ms), PickupTime: "1600", RegisterPickup: true, IsReversePickup: false, PDFOutputNotRequired: false,
        ...(req.ewayBill ? { itemdtl: [{ InvoiceNumber: invoice, InvoiceDate: jsDate(invoiceMs), eWaybillNumber: req.ewayBill, eWaybillDate: jsDate(invoiceMs), ItemID: "1", ItemName: what[0], ItemValue: value, TotalValue: value, HSCode: req.products.find((x) => x.hsn)?.hsn ?? "", ...(gst ? { SellerGSTNNumber: gst } : {}) }], itemCount: 1 } : {}),
      },
      Shipper: { OriginArea: field(ctx, "areaCode").toUpperCase(), CustomerCode: field(ctx, "customerCode"), CustomerName: name, Sender: name, CustomerAddress1: s1, CustomerAddress2: s2, CustomerAddress3: s3,
        CustomerPincode: req.pickup.pincode, CustomerMobile: mobile, CustomerEmailID: "", ...(gst ? { CustomerGSTNumber: gst } : {}), IsToPayCustomer: false, VendorCode: "" },
    },
    Profile: profile(ctx),
  };
}

/** AWBPrintContent: base64 text or an array of byte values. */
export function labelBytes(v: unknown): Uint8Array | null {
  let b: Buffer | null = null;
  if (typeof v === "string" && v.length > 100) b = Buffer.from(v, "base64");
  else if (Array.isArray(v) && v.length > 100 && v.every((n) => Number.isInteger(n) && n >= -128 && n <= 255)) b = Buffer.from(v.map((n) => (n as number) & 255));
  return b && b.subarray(0, 1024).includes("%PDF-") ? new Uint8Array(b) : null;
}
const labelKey = (ctx: ProviderContext, awb: string) => `courier-labels/bluedart/${ctx.mode}-${awb.replace(/[^A-Za-z0-9]/g, "")}.pdf`;

/* ---------------- tracking ---------------- */

export function bluedartStatus(raw: string): NormalizedStatus {
  const s = raw.toLowerCase().replace(/[^a-z0-9/]+/g, " ").trim();
  if (/\blost\b/.test(s)) return "lost";
  if (/(shipment|waybill|awb|pickup|booking) (has been |is |was )?cancel/.test(s)) return /pickup/.test(s) ? "pickup_pending" : "cancelled";
  if (/\brto\b|return(ed|ing)? (back )?to (the )?(shipper|sender|origin|consignor)|redirected to (shipper|origin)/.test(s)) return /deliver(ed|y done)/.test(s) && !/undeliver|not deliver/.test(s) ? "rto_delivered" : /request|initiat|instruct|advise/.test(s) ? "rto_initiated" : "rto_in_transit";
  if (/not picked|pick ?up (has been |is )?(registered|scheduled|employee|not|re ?scheduled|failed|assigned|awaited|pending)|out for pick ?up|auto pickup|not ready for pick ?up/.test(s)) return "pickup_pending";
  if (/picked ?up|pick ?up (done|completed|successful)/.test(s)) return "picked_up";
  if (/undeliver|not delivered|delivery (attempt|fail)|attempted|refus|consignee.{0,25}(not|out|shift|unavail|closed|request)|not home|(door|premises|office|residence|house).{0,12}(locked|closed)|(address|contact|phone|telephone).{0,20}(incomplete|incorrect|wrong|not found|untrace|required|insufficient)|(incomplete|incorrect|wrong|insufficient) address|no such (consignee|person)|need department|cod.{0,12}not ready|amount not ready|customer not available/.test(s)) return "ndr";
  if (/out for delivery/.test(s)) return "out_for_delivery";
  if (/(to|not|will|cannot|could|can) be delivered/.test(s)) return "in_transit";
  if (/\bdelivered\b/.test(s)) return "delivered";
  if (/online shipment booked|shipment (data|details)|soft ?data|manifest|booked/.test(s)) return "booked";
  return "in_transit";
}

const text = (v: unknown, max = 160) => (typeof v === "string" || typeof v === "number" ? clean(String(v), max) : "");
export function parseBluedartTrack(j: unknown) {
  const sd = obj(obj(j).ShipmentData ?? j).Shipment;
  const s = obj(Array.isArray(sd) ? sd[0] : sd);
  const type = text(s.StatusType, 4).toUpperCase();
  const box = obj(s.Scans).ScanDetail ?? (Array.isArray(s.Scans) ? (s.Scans as unknown[]).map((x) => obj(x).ScanDetail ?? x) : []);
  const scans = (Array.isArray(box) ? box : [box]).map(obj);
  const events: TrackingEvent[] = scans.flatMap((e) => {
    const raw = text(e.Scan), at = bdDate(e.ScanDate, e.ScanTime);
    if (!raw || at === null) return [];
    return [{ status: bluedartStatus(raw), rawStatus: raw, occurredAt: new Date(at).toISOString(), ...(text(e.ScannedLocation, 80) ? { location: text(e.ScannedLocation, 80) } : {}) }];
  }).sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const raw = text(s.Status);
  // DL and RT are Blue Dart's own final words; every other StatusType covers many scans, so the words decide
  let status: NormalizedStatus | null = raw ? bluedartStatus(raw) : events.at(-1)?.status ?? null;
  if (type === "DL" && status && !status.startsWith("rto_")) status = "delivered";
  if (type === "RT" && status && !status.startsWith("rto_")) status = status === "delivered" ? "rto_delivered" : "rto_in_transit";
  if (type === "NF") status = null; // number not found
  const eta = bdDate(s.ExpectedDeliveryDate ?? s.ExpectedDelivery);
  return { awb: text(s.WaybillNo ?? s["@WaybillNo"], 40), ref: text(s.RefNo, 60), status, events, etaDate: eta === null ? undefined : new Date(eta).toISOString() };
}
const trackCall = (ctx: ProviderContext, n: string, by: "awb" | "ref" = "awb") =>
  call(ctx, "GET", `/tracking/v1/shipment?${new URLSearchParams({ handler: "tnt", action: "custawbquery", loginid: ctx.secrets.loginId?.trim() ?? "", awb: by, numbers: n, format: "json", lickey: ctx.secrets.licenseKey?.trim() ?? "", verno: "1", scan: "1" })}`);

/* ---------------- adapter ---------------- */

export const bluedartAdapter: ShippingAdapter = {
  key: "bluedart",
  displayName: "Blue Dart Direct",
  implemented: ["authenticate", "health", "serviceability", "quote", "book", "booking_lookup", "label", "track", "cancel"],
  paymentModes: ["prepaid", "cod"],
  pickupScope: "shipment",

  /** Token (Client ID / Secret), then one transit-time call, which reads the Login ID and licence key. */
  async health(ctx) {
    const no = missing(ctx);
    if (no.length) return fail("validation", `Save the Blue Dart ${no.join(", ")} first`);
    tokens.delete(`${ctx.accountId}:${ctx.mode}`);
    const t = await token(ctx);
    if (!t.ok) return t;
    const l = await lane(ctx, { originPincode: "110001", destinationPincode: "400001" }, { ...bdProducts({ ...ctx.config, bdAir: true })[0] }, false);
    if (l.served === null) return fail(/licen[cs]e|login|unauthori[sz]ed|profile/i.test(l.why ?? "") ? "auth" : "upstream", `Client ID accepted, but the Login ID / licence key check failed: ${l.why || "no clear answer"}`);
    return { ok: true, value: { message: "Blue Dart accepted the login" } };
  },

  async quote(ctx, req) {
    return offered(ctx, req) ? quoteAll(ctx, req) : { ok: true, value: [] };
  },

  async book(ctx, req) {
    if (req.mode !== modeOf(ctx)) return fail("validation", `This Blue Dart account books ${modeOf(ctx)} shipments only`);
    if (!offered(ctx, { mode: req.mode, originPincode: req.pickup.pincode, destinationPincode: req.consignee.pincode, paymentType: req.paymentType, packages: req.packages, rov: req.rov })) return fail("validation", req.mode === "B2B" ? "Blue Dart B2B is booked as Prepaid at owner's risk only" : "Blue Dart B2C books one prepaid or COD package per order");
    if (!bdConfirmed(ctx.config)) return fail("validation", "Blue Dart has not confirmed the product codes for this account");
    const no = missing(ctx);
    if (no.length) return fail("validation", `Blue Dart ${no.join(", ")} not saved for this account`);
    if (digits10(req.consignee.mobile).length !== 10) return fail("validation", "The delivery address needs a 10-digit mobile number");
    if (req.paymentType === "cod" && (req.codAmount <= 0 || req.codAmount > ECOM_COD_MAX_PAISE)) return fail("validation", "Blue Dart COD is limited to ₹50,000 per shipment");
    const p = bdProducts(ctx.config).find((x) => `bluedart:${x.key}` === req.quote.providerQuoteRef);
    if (!p) return fail("validation", "This quote is not from Blue Dart Direct — refresh rates");
    const check = `check Blue Dart for reference ${bdRef(req.vishwashipOrderId)} before booking again`;
    const r = await call(ctx, "POST", "/waybill/v1/GenerateWayBill", bluedartBody(ctx, req, p), 40_000);
    if (!r.ok) return r.error.category === "timeout" || r.error.category === "upstream" ? fail("ambiguous", `${r.error.message} — ${check}`, true) : r;
    const o = obj(obj(r.value).GenerateWayBillResult ?? r.value);
    const awb = firstString(o, ["AWBNo"]);
    if (!awb) return o.IsError === true ? fail("validation", `Blue Dart: ${reason(r.value) ?? "refused the booking"}`) : fail("ambiguous", `Blue Dart gave no waybill number — ${check}`, true);
    // the label comes only now: a storage problem must never undo a booking
    const pdf = labelBytes(o.AWBPrintContent);
    if (pdf) await import("@/server/storage").then((s) => s.putPrivate(labelKey(ctx, awb), Buffer.from(pdf))).catch((e) => console.error("[bluedart] label not saved", awb, (e as Error).message));
    const pickup = o.IsErrorInPU === true ? null : firstString(o, ["TokenNumber"]);
    return { ok: true, value: { providerOrderRef: awb, awb, state: "confirmed", labelAvailable: true, ...(pickup && pickup !== "0" ? { pickupRef: pickup } : {}) } };
  },

  /** Found by our reference in tracking. Not found is never "not booked": Blue Dart may show it only after the first scan, so the money stays on hold for staff. */
  async lookupBooking(ctx, ref) {
    const n = bdRef(ref.vishwashipOrderId);
    const r = await trackCall(ctx, n, "ref");
    if (!r.ok) return r;
    const t = parseBluedartTrack(r.value);
    if (t.awb && t.status && t.ref.toUpperCase() === n) return { ok: true, value: { providerOrderRef: t.awb, awb: t.awb, state: "confirmed", labelAvailable: true } };
    return fail("not_found", `Blue Dart does not show reference ${n} yet — check with Blue Dart before releasing or booking again`, true);
  },

  async label(ctx, ref, format) {
    const formatsAvailable: LabelFormat[] = ["thermal_4x6"];
    if (format !== "thermal_4x6") return { ok: true, value: { formatsAvailable } };
    const awb = ref.awb || ref.providerOrderRef;
    if (!awb) return fail("validation", "No waybill number yet");
    try { return { ok: true, value: { pdf: new Uint8Array(await (await import("@/server/storage")).getPrivate(labelKey(ctx, awb))), formatsAvailable } }; }
    catch { return fail("not_found", "Blue Dart's own label was not received with this booking"); }
  },

  async schedulePickup() { return unsupported("pickup request (the pickup is registered with the booking; a new one is asked from Blue Dart)"); },

  async track(ctx, awb) {
    const r = await trackCall(ctx, awb);
    if (!r.ok) return r;
    const t = parseBluedartTrack(r.value);
    if (!t.status) return fail("not_found", "No tracking data yet", true);
    return { ok: true, value: { awb: t.awb || awb, carrierName: "Blue Dart", status: t.status, events: t.events, ...(t.etaDate ? { etaDate: t.etaDate } : {}) } };
  },

  async cancel(ctx, ref) {
    const awb = ref.awb || ref.providerOrderRef;
    if (!awb) return fail("validation", "No waybill number to cancel");
    const r = await call(ctx, "POST", "/waybill/v1/CancelWaybill", { Request: { AWBNo: awb }, Profile: profile(ctx) }, 25_000);
    const done = (s: string | null) => /already.{0,12}cancel/i.test(s ?? "");
    if (!r.ok) return done(r.error.message) ? { ok: true, value: { acknowledged: true } } : r;
    const o = obj(obj(r.value).CancelWaybillResult ?? r.value), why = reason(r.value);
    if (o.IsError === false || done(why)) return { ok: true, value: { acknowledged: true } };
    return fail("validation", why ? `Blue Dart: ${why}` : "Blue Dart did not confirm the cancellation");
  },

  async ndrAction() { return unsupported("NDR action (write to Blue Dart customer care)"); },
};

/** How the card priced a lane and what Blue Dart said about it, for Admin → Rate check. Never contains a credential. */
export async function bluedartRaw(ctx: ProviderContext, req: QuoteRequest): Promise<Record<string, string>> {
  const [from, to] = await Promise.all([place(req.originPincode), place(req.destinationPincode)]);
  const sur = bdSurcharges(ctx.config);
  const ls = await Promise.all(bdProducts(ctx.config).map(async (p) => [`Blue Dart answer, ${p.label} (${p.productCode}${p.subProduct(req.paymentType === "cod")}${p.packType ? `, pack ${p.packType}` : ""})`, JSON.stringify(await lane(ctx, req, p, req.paymentType === "cod"))] as const));
  return { source: "Blue Dart contract card (read 2026-12-30) + monthly surcharges from Service settings", surcharges: sur.ok ? JSON.stringify(sur.value) : sur.reason, from: JSON.stringify({ ...from, region: bdRegion(from) }), to: JSON.stringify({ ...to, region: bdRegion(to) }), ...Object.fromEntries(ls) };
}
