import "server-only";
import type { Driver, Stop } from "@/lib/same-day";
import { safeFetch } from "@/server/security/safe-fetch";

/** Porter For Enterprise API (guide of December 2026). Money: minor_amount is paise. */
export type PorterConn = { mode: "live" | "test"; apiKey: string };
const HOST = { live: "pfe-apigw.porter.in", test: "pfe-apigw-uat.porter.in" } as const;

/**
 * rejected = Porter answered no (or was never reached): nothing exists there.
 * unknown  = no clear answer after the request was sent: an order MAY exist. Never treat it as "not booked".
 */
export type PorterResult<T> = { ok: true; value: T } | { ok: false; kind: "rejected" | "unknown"; code: string; message: string };

export type PorterQuote = { vehicleType: string; label: string; etaMins: number | null; farePaise: number; capacityKg: number | null; sizeCm: string | null };
export type PorterTrack = { porterOrderId: string; status: "open" | "accepted" | "live" | "ended" | "cancelled"; driver: Driver | null; actualFarePaise: number | null; acceptedAt: Date | null; startedAt: Date | null; endedAt: Date | null };

type J = Record<string, unknown>;
const obj = (v: unknown): J => (v && typeof v === "object" ? (v as J) : {});
const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const NOT_SENT = ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"];

async function call(c: PorterConn, method: "GET" | "POST", path: string, body?: unknown): Promise<PorterResult<J>> {
  let res: Response, text: string;
  try {
    res = await safeFetch(`https://${HOST[c.mode]}${path}`, { method, headers: { "X-API-KEY": c.apiKey, "content-type": "application/json", accept: "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), timeoutMs: 20_000, allowedHosts: [HOST[c.mode]] });
    text = await res.text();
  } catch (e) {
    const code = String((e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code ?? "");
    return { ok: false, kind: NOT_SENT.includes(code) ? "rejected" : "unknown", code: "no_answer", message: "Porter did not answer" };
  }
  let j: J | null = null;
  try { j = obj(JSON.parse(text)); } catch { /* not JSON */ }
  if (res.ok) return j ? { ok: true, value: j } : { ok: false, kind: "unknown", code: "bad_answer", message: "Porter sent an answer we could not read" };
  const code = str(j?.type) ?? `http_${res.status}`;
  const clear = res.status >= 400 && res.status < 500 && res.status !== 408 && code !== "duplicate_request";
  return { ok: false, kind: clear ? "rejected" : "unknown", code, message: (str(j?.message) ?? `Porter answered ${res.status}`).replace(/\s+/g, " ").slice(0, 300) };
}

const minor = (v: unknown) => { const n = num(obj(v).minor_amount); return n == null ? null : Math.round(n); };
const phone = (m: string) => `+91${m}`;

export async function porterQuote(c: PorterConn, a: { pickup: { lat: number; lng: number }; drop: { lat: number; lng: number }; name: string; mobile: string }): Promise<PorterResult<PorterQuote[]>> {
  const r = await call(c, "POST", "/v1/get_quote", { pickup_details: { lat: a.pickup.lat, lng: a.pickup.lng }, drop_details: { lat: a.drop.lat, lng: a.drop.lng }, customer: { name: a.name, mobile: { country_code: "+91", number: a.mobile } } });
  if (!r.ok) return r;
  const list = Array.isArray(r.value.vehicles) ? r.value.vehicles.map(obj) : [];
  return { ok: true, value: list.flatMap((v): PorterQuote[] => {
    const farePaise = minor(v.fare), vehicleType = str(v.vehicle_type);
    if (!farePaise || farePaise <= 0 || !vehicleType || str(obj(v.fare).currency) !== "INR") return [];
    const eta = obj(v.eta), s = obj(v.size), side = (k: string) => num(obj(s[k]).value);
    const size = [side("length"), side("breadth"), side("height")];
    return [{ vehicleType, label: str(v.type) ?? vehicleType, etaMins: num(eta.value) == null ? null : Math.round(num(eta.value)!), farePaise, capacityKg: num(obj(v.capacity).value), sizeCm: size.every((x) => x != null) ? `${size.join(" × ")} cm` : null }];
  }) };
}

const address = (s: Stop, city: string) => ({ address: {
  street_address1: s.line1, ...(s.line2 ? { street_address2: s.line2 } : {}), ...(s.landmark ? { landmark: s.landmark } : {}), city, pincode: s.pincode, country: "India", lat: s.lat, lng: s.lng,
  contact_details: { name: s.name, phone_number: phone(s.mobile) },
} });

export async function porterCreate(c: PorterConn, o: { requestId: string; vehicleType: string; city: string; pickup: Stop; drop: Stop; goods: string; note: string | null; reference: string }): Promise<PorterResult<{ porterOrderId: string; trackingUrl: string | null; estimatedPickupAt: Date | null }>> {
  const r = await call(c, "POST", "/v1/orders/create", {
    request_id: o.requestId, vehicle_type: o.vehicleType,
    delivery_instructions: { instructions_list: [{ type: "text", description: [`Goods: ${o.goods}`, o.note].filter(Boolean).join(". ") }] },
    pickup_details: address(o.pickup, o.city), drop_details: address(o.drop, o.city), additional_comments: o.reference,
  });
  if (!r.ok) return r;
  const porterOrderId = str(r.value.order_id);
  if (!porterOrderId) return { ok: false, kind: "unknown", code: "no_order_id", message: "Porter accepted the request but sent no order number" };
  const url = str(r.value.tracking_url);
  return { ok: true, value: { porterOrderId, trackingUrl: url && /^https:\/\//.test(url) ? url : null, estimatedPickupAt: when(r.value.estimated_pickup_time) } };
}

/** Epoch seconds (milliseconds are accepted too). */
function when(v: unknown): Date | null {
  const n = num(v);
  return n && n > 1e9 ? new Date(n > 1e11 ? n : n * 1000) : null;
}

export async function porterTrack(c: PorterConn, porterOrderId: string): Promise<PorterResult<PorterTrack>> {
  const r = await call(c, "GET", `/v1.1/orders/${encodeURIComponent(porterOrderId)}`);
  if (!r.ok) return r;
  const status = str(r.value.status)?.toLowerCase() as PorterTrack["status"];
  if (!["open", "accepted", "live", "ended", "cancelled"].includes(status) || str(r.value.order_id) !== porterOrderId) return { ok: false, kind: "unknown", code: "bad_answer", message: "Porter sent an unknown order status" };
  const p = r.value.partner_info ? obj(r.value.partner_info) : null, t = obj(r.value.order_timings), loc = obj(p?.location);
  return { ok: true, value: { porterOrderId, status, actualFarePaise: minor(obj(r.value.fare_details).actual_fare_details),
    driver: p ? { name: str(p.name), vehicleNumber: str(p.vehicle_number), mobile: str(obj(p.mobile).mobile_number), lat: num(loc.lat), lng: num(loc.long) } : null,
    acceptedAt: when(t.order_accepted_time), startedAt: when(t.order_started_time), endedAt: when(t.order_ended_time) } };
}

export const porterCancel = (c: PorterConn, porterOrderId: string) => call(c, "POST", `/v1/orders/${encodeURIComponent(porterOrderId)}/cancel`);

/** What the customer reads when Porter says no. */
export function customerReason(code: string, message: string): string {
  switch (code) {
    case "different_city_error": return "Pickup and delivery are in different cities. Same Day works only inside one city.";
    case "restricted_location": return "This place is not served right now, or the vehicle is not allowed there at this time.";
    case "vehicle_not_found": return /driver/i.test(message) ? "No driver is free near the pickup right now. Please try again after some time." : "No vehicle is available in this area.";
    case "vehicle_not_enabled": return "This vehicle is not available yet. Please choose another one.";
    case "similar_order_exception": return "A very similar delivery was booked a moment ago. Please check your Same Day list before booking again.";
    case "http_429": return "Too many requests right now. Please wait a minute and try again.";
    case "no_answer": case "bad_answer": return "Could not get an answer right now. Please try again in a minute.";
    default: return "Same Day Delivery could not be booked right now. Please try again later.";
  }
}
/** Problems only we can fix: the team gets an alert. */
export const ownerProblem = (code: string) => ["insufficient_wallet_balance", "missing_auth_token", "auth_token_invalid", "http_401", "http_403", "vehicle_not_enabled"].includes(code);
