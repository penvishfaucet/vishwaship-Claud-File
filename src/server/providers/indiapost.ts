import type { ProviderQuote, ProviderQuoteComponent } from "@/server/pricing/engine";
import { amountToPaise, firstString, jsonOrNull } from "./delhivery-common";
import {
  type BookResult, type NormalizedStatus, type ProviderContext, type PushedUpdate, type QuoteRequest, type Result, type ShippingAdapter,
  type TrackingEvent, unsupported, weightFields,
} from "./types";

/**
 * India Post (direct, CEPT "beextcustomer" API) — "India Post – External Integrations – Approach Document"
 * (UAT_Domestic_Customer_Integration_approach_document-9.docx, updated 14.10.2026, mailed by CEPT 2026-12-31).
 *
 *   Base     https://test.cept.gov.in/beextcustomer (UAT). The production host is issued with the production
 *            credentials after UAT sign-off and IP whitelisting — it is approved in carriers/specs.ts only then.
 *   Auth     POST /v1/access/login { username, password } → data{ access_token, expires_in } — the token's own expires_in is followed
 *            (the document says 10 hours; 15 min until October 2026), sent as `Authorization: Bearer`. Cached per account until 1 min before expiry, renewed once on a 401.
 *   Pincode  GET /v1/pincode-search?pincode=&office-type=post → [{ office_id, office_name, office_type_code,
 *            delivery_office_flag, is_rolled_out }] — a booking / NDD office must have delivery_office_flag true and
 *            office_type_code ≠ BPO.
 *   Tariff   GET /v1/speed-post/tariffs?product-code=SP&weight(g, integer)&source-pincode&destination-pincode&length&width&height(cm)
 *            GET /v1/business-parcel-tariff/calculate?product-code=BP&…
 *            GET /v1/ddd-ndd-tariff/calculate?product-code=24_SPEEDPOST_DOC|48_SPEEDPOST_DOC&…&source-office-id&destination-office-id
 *            GET /v1/parspl-tariff/calculate?product-code=24_SPP_PARSPL&…&source-office-id&destination-office-id
 *            → { base_tariff | price, vas_charges (number or {code: amount}), cgst, sgst, igst, total_tax, final_amount,
 *              chargeable_weight, assured_delivery_day }. Pre-tax = final_amount − total_tax; Vishwaship adds GST once.
 *   Book     POST /process-articles/{bulk_customer_id} { articles: [...] } → valid_articles[] / error_articles[].
 *            The barcode (AWB) is ours: allocated from the series India Post assigned (S10 check digit).
 *   Track    POST /v1/tracking/bulk { bulk: [≤500 barcodes] } → data[{ booking_details, tracking_details[], del_status }]
 *   Webhook  { article_number, event_code, event_description, event_date, event_time, event_office_name, … }
 *   Sizes    Documents: up to 500 g, 42 × 29 × 2 cm. Parcels: at least 14 × 9 × 1 cm, at most 150 cm a side.
 *   Times    Tracking dates end in "Z" but are Indian time: the document shows one booking as 23:24:16+05:30 and 23:24:16Z.
 *   No cancel, label-by-barcode lookup, NDR or booking-lookup API in the document.
 *
 * Units: Vishwaship grams / mm / paise → India Post grams (whole numbers), cm, rupees.
 * providerOrderRef = "<barcode>/<mail_booking_dom_id>".
 */
export const INDIAPOST_BASE = { test: "https://test.cept.gov.in/beextcustomer", live: "" } as const;

type Cat = "auth" | "validation" | "upstream" | "timeout" | "not_found" | "rate_limited" | "not_serviceable" | "ambiguous" | "unsupported";
type Fail = { ok: false; error: { category: Cat; message: string; retryable: boolean } };
const fail = (category: Cat, message: string, retryable = false): Fail => ({ ok: false, error: { category, message: message.slice(0, 300), retryable } });

/** India Post products Vishwaship can quote and book (article_type in the booking API). */
export const IP_PRODUCTS = {
  SP: { name: "Speed Post", path: "/v1/speed-post/tariffs", code: "SP", contract: "contractSpeedPost", ndd: false, maxGrams: 35_000 },
  BP: { name: "Business Parcel", path: "/v1/business-parcel-tariff/calculate", code: "BP", contract: "contractBusinessParcel", ndd: false, maxGrams: 35_000 },
  "24_SPEEDPOST_DOC": { name: "Speed Post 24 hr (document)", path: "/v1/ddd-ndd-tariff/calculate", code: "24_SPEEDPOST_DOC", contract: "contract24Doc", ndd: true, maxGrams: 500 },
  "48_SPEEDPOST_DOC": { name: "Speed Post 48 hr (document)", path: "/v1/ddd-ndd-tariff/calculate", code: "48_SPEEDPOST_DOC", contract: "contract48Doc", ndd: true, maxGrams: 500 },
  "24_SPP_PARSPL": { name: "Speed Post 24 hr (parcel)", path: "/v1/parspl-tariff/calculate", code: "24_SPP_PARSPL", contract: "contract24Parcel", ndd: true, maxGrams: 5_000 },
} as const;
export type IpProduct = keyof typeof IP_PRODUCTS;

/** Account fields saved in Admin (non-secret, per environment): customer id, contract ids, barcode series, office. */
export function ipFields(ctx: Pick<ProviderContext, "config" | "mode">): Record<string, string> {
  const all = (ctx.config.accountFields ?? {}) as Record<string, Record<string, string>>;
  return all[ctx.mode] ?? {};
}

const base = (ctx: ProviderContext) => {
  const own = (ctx.config.baseUrl as Record<string, string> | undefined)?.[ctx.mode];
  return (own || INDIAPOST_BASE[ctx.mode]).replace(/\/+$/, "");
};

/* ---------------- token ---------------- */

const tokens = new Map<string, { token: string; until: number }>();
/** Tests only. */
export const _resetIndiaPostTokens = () => tokens.clear();

/** Logins in flight, so parallel tariff calls share one token request. */
const inflight = new Map<string, Promise<Result<string>>>();

async function login(ctx: ProviderContext, force = false): Promise<Result<string>> {
  const key = `${ctx.accountId}:${ctx.mode}`;
  const hit = tokens.get(key);
  if (!force && hit && hit.until > Date.now()) return { ok: true, value: hit.token };
  const running = inflight.get(key);
  if (running) return running;
  const p = doLogin(ctx, key).finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function doLogin(ctx: ProviderContext, key: string): Promise<Result<string>> {
  const username = ctx.secrets.username?.trim(), password = ctx.secrets.password ?? "";
  if (!username || !password) return fail("auth", "India Post API username / password not configured");
  if (!base(ctx)) return fail("auth", "India Post production API address is not approved yet");
  let r: Response;
  try {
    r = await ctx.fetch(`${base(ctx)}/v1/access/login`, {
      method: "POST", timeoutMs: 12_000, headers: { accept: "application/json", "content-type": "application/json" }, body: JSON.stringify({ username, password }),
    });
  } catch (e) { return fail("timeout", `India Post did not respond: ${(e as Error).message}`, true); }
  const j = (await jsonOrNull(r)) as Record<string, unknown> | null;
  const token = firstString(j, ["data.access_token", "access_token"]);
  if (r.status === 401 || r.status === 403 || (r.ok && j?.success === false)) return fail("auth", `India Post rejected the login: ${ipError(j) ?? `HTTP ${r.status}`}`);
  if (r.status >= 500) return fail("upstream", `India Post login error HTTP ${r.status}`, true);
  if (!token) return fail("auth", `India Post login returned no access token${ipError(j) ? `: ${ipError(j)}` : ` (HTTP ${r.status})`}`);
  const secs = Number(firstString(j, ["data.expires_in", "expires_in"]) ?? 900);
  tokens.set(key, { token, until: Date.now() + Math.max(60, (Number.isFinite(secs) && secs > 0 ? secs : 900) - 60) * 1000 });
  return { ok: true, value: token };
}

const ipError = (j: unknown): string | null => {
  if (!j || typeof j !== "object") return null;
  const errs = (j as Record<string, unknown>).errors;
  if (Array.isArray(errs) && errs.length) {
    const e0 = errs[0] as unknown;
    const m = typeof e0 === "string" ? e0 : firstString(e0, ["msg", "message"]);
    if (m) return m.slice(0, 240);
  }
  return (firstString(j, ["message", "error", "error_description", "data.message"]) ?? null)?.slice(0, 240) ?? null;
};

async function call(ctx: ProviderContext, path: string, opts: { method?: "GET" | "POST"; body?: unknown; timeoutMs?: number; raw?: boolean } = {}): Promise<Result<unknown>> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const t = await login(ctx, attempt > 0);
    if (!t.ok) return t;
    let r: Response;
    try {
      r = await ctx.fetch(`${base(ctx)}${path}`, {
        method: opts.method ?? "GET", timeoutMs: opts.timeoutMs ?? 12_000,
        headers: { authorization: `Bearer ${t.value}`, accept: opts.raw ? "application/pdf, application/json" : "application/json", ...(opts.body !== undefined ? { "content-type": "application/json" } : {}) },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });
    } catch (e) { return fail("timeout", `India Post did not respond: ${(e as Error).message}`, true); }
    if (r.status === 401 && attempt === 0) { tokens.delete(`${ctx.accountId}:${ctx.mode}`); continue; }
    const j = await jsonOrNull(r);
    if (r.status === 401 || r.status === 403) return fail("auth", `India Post refused the request: ${ipError(j) ?? `HTTP ${r.status}`}`);
    if (r.status === 429) return fail("rate_limited", "India Post rate limit reached — try again shortly", true);
    if (r.status >= 500) return fail("upstream", `India Post error HTTP ${r.status}${ipError(j) ? `: ${ipError(j)}` : ""}`, true);
    if (r.status === 404) return fail("not_found", ipError(j) ?? "Not found");
    if (r.status >= 400) return fail("validation", ipError(j) ?? `HTTP ${r.status}`);
    if (j === null) return fail("upstream", `India Post returned an unreadable response (HTTP ${r.status})`, true);
    if (typeof j === "object" && !Array.isArray(j) && (j as Record<string, unknown>).success === false) return fail("validation", ipError(j) ?? "India Post refused the request");
    return { ok: true, value: j };
  }
  return fail("auth", "India Post refused the token");
}

/* ---------------- pure helpers (unit-tested) ---------------- */

const num = (v: unknown) => { const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[,₹\s]/g, "")) : NaN; return Number.isFinite(n) ? n : NaN; };
const cm = (mm: number) => Math.max(0, Math.round(mm) / 10);
const digits10 = (s: string) => s.replace(/\D/g, "").slice(-10);
const clean = (s: string | null | undefined, max = 80) => String(s ?? "").replace(/[<>"`]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
/** India Post accepts mobile numbers of 10 digits that start with 6, 7, 8 or 9. */
const isMobile = (s: string) => /^[6-9]\d{9}$/.test(s);
/** India Post rejects text fields shorter than 3 characters. */
const atLeast3 = (s: string, fallback: string) => (s.length >= 3 ? s : fallback);

/** UPU S10 check digit for an 8-digit serial (weights 8 6 4 2 3 5 9 7; 10 → 0, 11 → 5). */
export function s10CheckDigit(serial: string): number {
  const w = [8, 6, 4, 2, 3, 5, 9, 7];
  const d = serial.padStart(8, "0").slice(-8).split("").map(Number);
  const c = 11 - (d.reduce((t, x, i) => t + x * w[i], 0) % 11);
  return c === 10 ? 0 : c === 11 ? 5 : c;
}

/** "ET21433001" (or "ET21433001XIN") → { prefix: "ET", serial: 21433001 }. */
export function parseSeries(v: string | undefined | null): { prefix: string; serial: number } | null {
  const m = String(v ?? "").trim().toUpperCase().match(/^([A-Z]{2})(\d{8})(?:[0-9X]IN)?$/);
  return m ? { prefix: m[1], serial: Number(m[2]) } : null;
}

export function s10Barcode(prefix: string, serial: number): string {
  const s = String(serial).padStart(8, "0");
  return `${prefix}${s}${s10CheckDigit(s)}IN`;
}

/** Which products to quote for one parcel (document products only up to 500 g; NDD only when switched on). */
export function productsFor(grams: number, ndd: boolean, enabled?: string[]): IpProduct[] {
  const all: IpProduct[] = ["SP", "BP", ...(ndd ? (["24_SPEEDPOST_DOC", "48_SPEEDPOST_DOC", "24_SPP_PARSPL"] as IpProduct[]) : [])];
  const allow = new Set((enabled ?? []).filter(Boolean));
  return all.filter((p) => grams <= IP_PRODUCTS[p].maxGrams && (!allow.size || allow.has(p)));
}

/** Longest side first, as India Post checks length, breadth and height separately; nothing is under 1 cm. */
export function articleSize(p: { lengthMm: number; breadthMm: number; heightMm: number }) {
  const [length, breadth, height] = [p.lengthMm, p.breadthMm, p.heightMm].sort((a, b) => b - a).map((mm) => Math.max(1, cm(mm)));
  return { length, breadth, height };
}

/** The booking article_type for one parcel, or why India Post does not take this size in that product. */
export function articleFor(product: IpProduct, p: QuoteRequest["packages"][number]): { type: string; doc: boolean } | { error: string } {
  const doc = /DOC$/.test(product) || (product === "SP" && p.actualWeightGrams <= 500);
  const { length, breadth, height } = articleSize(p);
  const name = IP_PRODUCTS[product].name;
  if (doc && (length > 42 || breadth > 29 || height > 2)) return { error: `${name} up to 500 g takes at most 42 × 29 × 2 cm` };
  if (!doc && (length < 14 || breadth < 9)) return { error: `${name} needs a parcel of at least 14 × 9 × 1 cm` };
  if (length > 150) return { error: `${name} takes at most 150 cm on a side` };
  return { type: product === "SP" ? (doc ? "SP_INLAND_DOC" : "SP_INLAND_PARCEL") : product === "BP" ? "BUSINESS_PARCEL" : product, doc };
}

/** The whole address in up to three lines of 80 characters; null when it does not fit (never cut silently). */
export function addressLines(line1: string, line2?: string): [string, string, string] | null {
  const text = [clean(line1, 1000), clean(line2, 1000)].filter(Boolean).join(", ");
  const lines: string[] = [];
  let rest = text;
  while (rest) {
    const cut = rest.length <= 80 ? rest.length : rest.lastIndexOf(" ", 80);
    lines.push(rest.slice(0, cut > 0 ? cut : 80).trim());
    rest = rest.slice(cut > 0 ? cut : 80).trim();
  }
  const out = lines.length <= 3 ? lines : text.length <= 240 ? [text.slice(0, 80), text.slice(80, 160), text.slice(160)].map((l) => l.trim()) : null;
  if (!out) return null;
  const pad = (l: string | undefined) => (l ? atLeast3(l, `${l} --`) : "");
  return [pad(out[0]) || "--", pad(out[1]), pad(out[2])];
}

export function tariffQuery(product: IpProduct, req: QuoteRequest, offices?: { from: string; to: string }): string {
  const p = req.packages[0], size = articleSize(p);
  const q = new URLSearchParams({
    "product-code": IP_PRODUCTS[product].code, weight: String(Math.max(1, Math.round(p.actualWeightGrams))),
    "source-pincode": req.originPincode, "destination-pincode": req.destinationPincode,
    length: String(size.length), width: String(size.breadth), height: String(size.height),
  });
  if (IP_PRODUCTS[product].ndd && offices) { q.set("source-office-id", offices.from); q.set("destination-office-id", offices.to); }
  if (product === "24_SPP_PARSPL" && req.paymentType === "cod" && req.codAmount) { q.set("COD", "COD"); q.set("CODVALUE", String(Math.round(req.codAmount / 100))); }
  return `${IP_PRODUCTS[product].path}?${q.toString()}`;
}

/** One tariff reply → priced quote (pre-tax: final_amount − total_tax, VAS shown as its own line). */
export function parseIndiaPostTariff(product: IpProduct, j: Record<string, unknown>, actualGrams: number): ProviderQuote | { error: string } {
  const final = num(j.final_amount), tax = num(j.total_tax);
  const vasRaw = j.vas_charges;
  const vas = typeof vasRaw === "object" && vasRaw ? Object.values(vasRaw as Record<string, unknown>).reduce<number>((t, v) => t + (num(v) > 0 ? num(v) : 0), 0) : num(vasRaw) > 0 ? num(vasRaw) : 0;
  const cod = typeof vasRaw === "object" && vasRaw ? num((vasRaw as Record<string, unknown>).CODVAL) : NaN;
  let pre = Number.isFinite(final) && final > 0 ? final - (Number.isFinite(tax) ? tax : 0) : NaN;
  if (!(pre > 0)) { const b = num(j.price ?? j.base_tariff); pre = b > 0 ? b + vas : NaN; }
  if (!(pre > 0)) return { error: `${IP_PRODUCTS[product].name}: no positive tariff` };
  const components: ProviderQuoteComponent[] = [];
  const freight = pre - vas;
  if (vas > 0 && freight > 0) {
    components.push({ code: "freight", label: "Freight", amount: amountToPaise(freight) });
    if (cod > 0) components.push({ code: "cod_fee", label: "COD charge", amount: amountToPaise(cod) });
    if (vas - (cod > 0 ? cod : 0) > 0.004) components.push({ code: "other", label: "Value-added services", amount: amountToPaise(vas - (cod > 0 ? cod : 0)) });
  } else components.push({ code: "freight", label: "Freight", amount: amountToPaise(pre) });
  const day = firstString(j, ["assured_delivery_day"]);
  const ms = day ? new Date(`${day}T18:00:00+05:30`).getTime() : NaN;
  const etaDays = Number.isFinite(ms) ? Math.max(1, Math.ceil((ms - Date.now()) / 86400_000)) : undefined;
  const charged = num(j.chargeable_weight);
  return {
    provider: "indiapost", carrierCode: "india-post", carrierName: "India Post", serviceName: IP_PRODUCTS[product].name, mode: "B2C",
    etaDays: etaDays && etaDays < 30 ? etaDays : undefined, components, taxInclusive: false, taxRateBps: 1800,
    chargeableWeightGrams: Math.max(charged > 0 ? Math.round(charged) : 0, Math.round(actualGrams)),
    providerQuoteRef: `indiapost:${product}`,
  };
}

/** A post office that can take / deliver bookings (the guide: delivery_office_flag true and not a BPO). */
export function pickOffice(rows: unknown): string | null {
  const list = (Array.isArray(rows) ? rows : Array.isArray((rows as Record<string, unknown> | null)?.data) ? (rows as Record<string, unknown>).data : []) as Array<Record<string, unknown>>;
  const ok = list.filter((o) => (o.delivery_office_flag === true || o.delivery_office_flag === "true") && String(o.office_type_code ?? "").toUpperCase() !== "BPO" && o.is_rolled_out !== false);
  const hit = ok.find((o) => /H\.?O\b|HPO|GPO/i.test(`${o.office_type_code} ${o.office_name}`)) ?? ok[0];
  const id = hit ? String(hit.office_id ?? "").replace(/\D/g, "") : "";
  return /^\d{8}$/.test(id) ? id : null;
}

/** The events listed in the document (tracking API and webhook), by their exact names. */
const IP_EVENTS: Record<string, NormalizedStatus> = {
  "pickup request raised": "pickup_pending", "pickup assigned": "pickup_pending",
  // only the postman's pickup visit is cancelled, not the parcel
  "item pickup cancelled": "pickup_pending",
  "item pickedup": "picked_up", "item inducted": "picked_up", "item booked": "picked_up",
  "item bagged": "in_transit", "item dispatched": "in_transit", "bag dispatch": "in_transit", "bag received": "in_transit", "item received": "in_transit",
  "item redirected": "in_transit", "item received at destination": "at_delivery_center",
  "item invoiced": "out_for_delivery", "taken out for delivery": "out_for_delivery",
  "item kept on hold": "ndr", "item returned to sender": "rto_in_transit",
  "item delivered": "delivered", "item delivered(addressee)": "delivered", "item delivered(sender)": "rto_delivered",
};

/** India Post event text (or webhook event_code) → Vishwaship status. Unknown text stays "booked"; the remark counts only then. */
export function mapIndiaPostEvent(raw: string, rts = false, remark = ""): NormalizedStatus {
  const known = IP_EVENTS[raw.toLowerCase().replace(/\s+/g, " ").replace(/ ?\( ?/g, "(").replace(/ \)/g, ")").trim()];
  if (known) return !rts ? known : known === "delivered" || known === "rto_delivered" ? "rto_delivered" : "rto_in_transit";
  const s = `${raw} ${remark}`.toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return "booked";
  if (/pickup cancel/.test(s)) return "pickup_pending";
  if (/cancel/.test(s)) return "cancelled";
  if (rts || /\brts\b|return to sender|returned to sender|redirect.*sender/.test(s)) return /deliver/.test(s) && !/not deliver|undeliver/.test(s) ? "rto_delivered" : "rto_in_transit";
  if (/out for delivery|taken out for delivery|sent out for delivery|item out for delivery/.test(s)) return "out_for_delivery";
  if (/not delivered|undeliver|kept on hold|on hold|intimation|addressee|refused|door locked|no such|attempt/.test(s)) return "ndr";
  if (/(^| )delivered|item delivery|delivery confirmed/.test(s)) return "delivered";
  if (/received at destination|destination office|at delivery office/.test(s)) return "at_delivery_center";
  if (/pickup request|pickup scheduled|pickup raised|pickup assigned/.test(s)) return "pickup_pending";
  if (/picked up|pickup done|item booked|item book|booked at|booking/.test(s)) return "picked_up";
  if (/dispatch|bag|received|bagged|transit|despatch|arrival|arrived|forwarded|manifest/.test(s)) return "in_transit";
  if (/\blost\b|missing/.test(s)) return "lost";
  return "booked";
}

/** IST "YYYY-MM-DD" + "HH:mm:ss", or ISO → ISO UTC. */
const at = (date: string | null, time?: string | null) => {
  if (!date) return null;
  const d = date.trim();
  const iso = /T/.test(d) ? d : `${d}T${(time ?? "00:00:00").trim() || "00:00:00"}${/[zZ]|[+-]\d{2}:?\d{2}$/.test(time ?? "") ? "" : "+05:30"}`;
  const ms = new Date(iso).getTime();
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
};

export function parseIndiaPostTrack(j: unknown, awb: string) {
  const data = (Array.isArray((j as Record<string, unknown> | null)?.data) ? (j as Record<string, unknown>).data : []) as Array<Record<string, unknown>>;
  const row = data.find((d) => firstString(d, ["booking_details.article_number"])?.toUpperCase() === awb.toUpperCase()) ?? (data.length === 1 ? data[0] : undefined);
  if (!row) return null;
  const events: TrackingEvent[] = [];
  for (const e of (Array.isArray(row.tracking_details) ? row.tracking_details : []) as Array<Record<string, unknown>>) {
    const raw = firstString(e, ["event"]) ?? "";
    const when = at(firstString(e, ["date"])?.replace(/Z$/i, "+05:30") ?? null); // Indian time, although marked "Z"
    if (!raw || !when) continue;
    const remark = firstString(e, ["remarks"]);
    events.push({ status: mapIndiaPostEvent(raw, e.rts === true, remark ?? ""), rawStatus: raw.slice(0, 200), location: firstString(e, ["office"]) ?? undefined, occurredAt: when, ...(remark ? { remark: remark.slice(0, 200) } : {}) });
  }
  events.sort((a, b) => a.occurredAt.localeCompare(b.occurredAt));
  const del = firstString(row, ["del_status.del_status", "del_status"]) ?? "";
  let status = events.at(-1)?.status ?? "booked";
  if (/^delivered$/i.test(del.trim()) && status !== "rto_delivered") status = "delivered";
  return { awb: firstString(row, ["booking_details.article_number"]) ?? awb, status, events, row };
}

export function parseIndiaPostWebhook(body: unknown): Result<PushedUpdate[]> {
  const list = Array.isArray(body) ? body : [body];
  const out: PushedUpdate[] = [];
  for (const b of list) {
    const o = (b ?? {}) as Record<string, unknown>;
    const awb = String(o.article_number ?? "").trim().toUpperCase();
    const desc = String(o.event_description ?? o.event_code ?? "").trim();
    const when = at(firstString(o, ["event_date"]), firstString(o, ["event_time"]));
    if (!awb || !desc || !when) continue;
    const reason = String(o.non_delivery_reason ?? "").trim();
    out.push({ awb, events: [{ status: mapIndiaPostEvent(desc, false, `${o.event_code ?? ""} ${reason}`), rawStatus: desc.slice(0, 120), occurredAt: when, location: firstString(o, ["event_office_name"]) ?? undefined, ...(reason ? { remark: reason.slice(0, 200) } : {}) }] });
  }
  return out.length ? { ok: true, value: out } : fail("validation", "Expected article_number, event_description and event_date");
}

/* ---------------- offices (cached 24 h) ---------------- */

const officeCache = new Map<string, { id: string | null; until: number }>();
async function officeFor(ctx: ProviderContext, pincode: string): Promise<Result<string | null>> {
  const k = `${ctx.mode}:${pincode}`;
  const c = officeCache.get(k);
  if (c && c.until > Date.now()) return { ok: true, value: c.id };
  const r = await call(ctx, `/v1/pincode-search?${new URLSearchParams({ pincode, "office-type": "post" })}`);
  if (!r.ok) return r.error.category === "not_found" || r.error.category === "validation" ? { ok: true, value: null } : r;
  const id = pickOffice(r.value);
  officeCache.set(k, { id, until: Date.now() + 24 * 3600_000 });
  return { ok: true, value: id };
}

/* ---------------- adapter ---------------- */

export const indiaPostAdapter: ShippingAdapter = {
  key: "indiapost",
  displayName: "India Post",
  implemented: ["authenticate", "health", "serviceability", "quote", "book", "track", "inbound_events"],
  paymentModes: ["prepaid"],
  pickupScope: "shipment",

  async health(ctx) {
    const t = await login(ctx, true);
    if (!t.ok) return t;
    const f = ipFields(ctx);
    const missing = [!/^\d{10}$/.test(f.customerId ?? "") && "customer id", !parseSeries(f.barcodeFrom) && "barcode series"].filter(Boolean);
    return { ok: true, value: { message: `India Post login accepted (token issued)${missing.length ? ` — before booking, also save the ${missing.join(" and ")}` : ""}` } };
  },

  async quote(ctx, req) {
    if (req.mode !== "B2C" || req.paymentType === "fod" || req.direction === "reverse") return { ok: true, value: [] };
    if (req.packages.reduce((t, p) => t + p.count, 0) !== 1) return { ok: true, value: [] }; // one article per booking
    const grams = req.packages[0].actualWeightGrams;
    const products = productsFor(grams, ctx.config.ndd === true, ctx.config.products as string[] | undefined)
      // COD: only the 24 hr parcel tariff documents COD; the others are prepaid only.
      .filter((p) => req.paymentType !== "cod" || p === "24_SPP_PARSPL")
      // a size India Post refuses at booking is not offered at all
      .filter((p) => !("error" in articleFor(p, req.packages[0])));
    if (!products.length) return { ok: true, value: [] };
    let offices: { from: string; to: string } | undefined;
    if (products.some((p) => IP_PRODUCTS[p].ndd)) {
      const [a, b] = await Promise.all([officeFor(ctx, req.originPincode), officeFor(ctx, req.destinationPincode)]);
      if (a.ok && b.ok && a.value && b.value) offices = { from: a.value, to: b.value };
    }
    const runs = await Promise.all(products.filter((p) => !IP_PRODUCTS[p].ndd || offices).map(async (p) => {
      const r = await call(ctx, tariffQuery(p, req, offices));
      if (!r.ok) return { p, err: r.error };
      const q = parseIndiaPostTariff(p, r.value as Record<string, unknown>, grams);
      return "error" in q ? { p, err: { category: "upstream" as const, message: q.error, retryable: false } } : { p, q };
    }));
    const quotes = runs.flatMap((x) => ("q" in x && x.q ? [x.q] : []));
    if (quotes.length) return { ok: true, value: quotes };
    const errs = runs.flatMap((x) => ("err" in x && x.err ? [x.err] : []));
    const auth = errs.find((e) => e.category === "auth" || e.category === "timeout" || e.category === "upstream");
    if (auth) return { ok: false, error: auth };
    return fail("not_serviceable", `India Post has no tariff from ${req.originPincode} to ${req.destinationPincode} for this shipment${errs[0] ? `: ${errs[0].message}` : ""}`);
  },

  /**
   * process-articles with one article. The barcode is taken from India Post's assigned series (never invented outside
   * it); the drop-off office is the delivery post office of the pickup PIN unless Admin saved a fixed office id.
   */
  async book(ctx, req) {
    const [kind, productKey] = (req.quote.providerQuoteRef ?? "").split(":");
    const product = productKey as IpProduct;
    if (kind !== "indiapost" || !IP_PRODUCTS[product]) return fail("validation", "This quote has no India Post product — refresh rates");
    if (req.packages.reduce((t, p) => t + p.count, 0) !== 1) return fail("validation", "India Post books one article per order");
    if (req.paymentType !== "prepaid" && !(product === "24_SPP_PARSPL" && req.paymentType === "cod")) return fail("validation", "India Post: this product is prepaid only");
    const f = ipFields(ctx);
    const customerId = (f.customerId ?? "").replace(/\D/g, "");
    // sandbox: one test contract covers every product (document of 14.10.2026); production uses each product's own
    const contract = (f[IP_PRODUCTS[product].contract] || (ctx.mode === "test" ? f.contractSpeedPost : "") || "").replace(/\D/g, "");
    if (!/^\d{10}$/.test(customerId)) return fail("validation", "India Post customer id (10 digits) is not saved for this account");
    if (!/^\d{8}$/.test(contract)) return fail("validation", `India Post contract id for ${IP_PRODUCTS[product].name} is not saved for this account`);
    const p = req.packages[0];
    const article = articleFor(product, p);
    if ("error" in article) return fail("validation", `India Post: ${article.error}`);
    const senderMobile = digits10(req.pickup.mobile), receiverMobile = digits10(req.consignee.mobile);
    if (!isMobile(senderMobile)) return fail("validation", "India Post needs a 10-digit pickup mobile number that starts with 6, 7, 8 or 9");
    if (!isMobile(receiverMobile)) return fail("validation", "India Post needs a 10-digit receiver mobile number that starts with 6, 7, 8 or 9");
    const s = addressLines(req.pickup.line1, req.pickup.line2), c = addressLines(req.consignee.line1, req.consignee.line2);
    if (!s || !c) return fail("validation", `India Post takes an address of up to 240 characters — shorten the ${s ? "delivery" : "pickup"} address`);
    let officeId = (f.dropoffOfficeId ?? "").replace(/\D/g, "");
    if (!/^\d{8}$/.test(officeId)) {
      const o = await officeFor(ctx, req.pickup.pincode);
      if (!o.ok) return o;
      if (!o.value) return fail("validation", `India Post has no booking office for pickup PIN ${req.pickup.pincode} — save a drop-off office id`);
      officeId = o.value;
    }
    const { allocateIndiaPostBarcode } = await import("./indiapost-barcodes");
    const barcode = await allocateIndiaPostBarcode(ctx.accountId, ctx.mode, f.barcodeFrom, f.barcodeTo);
    if (!barcode.ok) return barcode;
    const size = articleSize(p);
    const cod = req.paymentType === "cod";
    const payload = {
      bulk_customer_id: customerId, contract_id: contract, barcode_no: barcode.value, pickup_or_dropoff: "DROPOFF", pickup_dropoff_office_id: Number(officeId),
      article_type: article.type, physical_weight: Math.max(1, Math.round(p.actualWeightGrams)), shape_of_article: article.doc ? "DOC" : "NROL",
      length: size.length, breadth_diameter: size.breadth, height: size.height,
      sender_name: atLeast3(clean(req.pickup.name), "Sender"), sender_company: atLeast3(clean(req.pickup.name), "Sender"),
      sender_add_line_1: s[0], sender_add_line_2: s[1], sender_add_line_3: s[2], sender_city: atLeast3(clean(req.pickup.city), clean(req.pickup.state) || "City"), sender_state: clean(req.pickup.state),
      sender_pincode: req.pickup.pincode, sender_emailid: req.pickup.email && req.pickup.email.length >= 3 ? clean(req.pickup.email) : "", sender_mobile_no: senderMobile,
      receiver_name: atLeast3(clean(req.consignee.name), "Receiver"), receiver_company: atLeast3(clean(req.consignee.name), "Receiver"),
      receiver_add_line_1: c[0], receiver_add_line_2: c[1], receiver_add_line_3: c[2], receiver_city: atLeast3(clean(req.consignee.city), clean(req.consignee.state) || "City"), receiver_state: clean(req.consignee.state),
      receiver_pincode: req.consignee.pincode, receiver_emailid: req.consignee.email && req.consignee.email.length >= 3 ? clean(req.consignee.email) : "", receiver_mobile_no: receiverMobile,
      alt_address_flag: "FALSE", pickup_address_flag: "FALSE", drop_off_pincode: req.pickup.pincode,
      codr_cod: cod ? "COD" : "", value_for_codr_cod: cod ? (req.codAmount / 100).toFixed(2) : "",
      ack: "FALSE", reg: "FALSE", otp: product === "24_SPP_PARSPL" ? "TRUE" : "FALSE", bulk_reference: clean(req.vishwashipOrderId, 50),
    };
    const r = await call(ctx, `/process-articles/${customerId}`, { method: "POST", body: { articles: [payload] }, timeoutMs: 30_000 });
    if (!r.ok) {
      if (r.error.category === "timeout" || r.error.category === "upstream") return { ok: false, error: { ...r.error, category: "ambiguous", message: `${r.error.message} (barcode ${barcode.value} — check it in India Post tracking before booking again)` } };
      return r;
    }
    const j = r.value as Record<string, unknown>;
    const bad = ((Array.isArray(j.error_articles) ? j.error_articles : []) as Array<Record<string, unknown>>).find((x) => String(x.barcode_no ?? "") === barcode.value);
    if (bad) return fail("validation", `India Post refused the article: ${((bad.errors as unknown[]) ?? []).map(String).join("; ").slice(0, 240) || "validation error"}`);
    const good = ((Array.isArray(j.valid_articles) ? j.valid_articles : []) as Array<Record<string, unknown>>).find((x) => String(x.barcode_no ?? "") === barcode.value);
    if (!good) return fail("ambiguous", `India Post did not confirm barcode ${barcode.value}`, true);
    const charge = num(good.calculated_tariff);
    const value: BookResult = {
      providerOrderRef: `${barcode.value}/${firstString(j, ["mail_booking_dom_id"]) ?? firstString(j, ["batch_id"]) ?? ""}`,
      awb: barcode.value, lrNumber: null, state: "confirmed", labelAvailable: true, pickupScheduled: false,
      ...(charge > 0 ? { carrierChargePaise: amountToPaise(charge) } : {}),
    };
    return { ok: true, value };
  },

  // No booking lookup in the document: a timed-out booking is "ambiguous" and checked by tracking its barcode.
  async lookupBooking() { return { ok: true, value: null }; },

  // The document's label API needs the full booking payload; the Vishwaship label carries the S10 barcode instead.
  async label() { return unsupported("label (Vishwaship prints the label with the India Post barcode)"); },

  async schedulePickup() { return unsupported("pickup (articles are dropped off at the booking post office)"); },

  async track(ctx, awb) {
    const r = await call(ctx, "/v1/tracking/bulk", { method: "POST", body: { bulk: [awb] } });
    if (!r.ok) return r;
    const t = parseIndiaPostTrack(r.value, awb);
    if (!t || !t.events.length) return fail("not_found", "No India Post tracking data yet", true);
    return { ok: true, value: { awb: t.awb, carrierName: "India Post", status: t.status, events: t.events, weightFields: weightFields(t.row.booking_details) } };
  },

  async cancel() { return unsupported("cancel (India Post has no cancellation API — an article not handed over is simply not booked)"); },

  parseTrackingWebhook: parseIndiaPostWebhook,

  async ndrAction() { return unsupported("NDR actions (not in the India Post document)"); },
};

/** Raw tariff replies for Admin → Rate check (the token travels only in the header). */
export async function indiaPostRaw(ctx: ProviderContext, req: QuoteRequest) {
  const out: Record<string, string> = {};
  for (const p of productsFor(req.packages[0]?.actualWeightGrams ?? 0, false)) {
    const r = await call(ctx, tariffQuery(p, req));
    out[p] = (r.ok ? JSON.stringify(r.value) : `ERROR: ${r.error.message}`).slice(0, 2500);
  }
  return out;
}
