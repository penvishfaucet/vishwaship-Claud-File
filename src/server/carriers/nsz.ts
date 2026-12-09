import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Non-serviceable zones (NSZ) learned from bookings. Delhivery B2B can quote a lane and then reject the
 * booking with "Destination Center is NSZ". When that happens we remember the destination PIN for that
 * courier integration for a while, so it is not offered there again and the customer is not sent into
 * the same failure. Stored in pricing_settings under `nsz_pins:<adapter>` as { pin: ISO time }.
 */
export const NSZ_DAYS = 15;
const NSZ_RE = /\bNSZ\b|non[-\s]?serviceable\s+zone/i;
const key = (adapter: string) => `nsz_pins:${adapter}`;

/** True when a courier's error says the destination is a non-serviceable zone. */
export const isNszError = (message: string) => NSZ_RE.test(message);

/** Customer-facing message for an NSZ rejection (no raw courier text). */
export const nszMessage = (carrier: string, pin: string) =>
  `${carrier} cannot deliver to PIN ${pin} right now: its delivery centre for this PIN is a non-serviceable zone (NSZ). Nothing was charged — please choose another courier for this order.`;

async function load(adapter: string): Promise<Record<string, string>> {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, key(adapter)));
  return (row?.value as Record<string, string> | undefined) ?? {};
}

/** Remember a PIN as NSZ for this integration (older entries are dropped). */
export async function rememberNsz(adapter: string, pin: string, now = new Date()) {
  const cutoff = now.getTime() - NSZ_DAYS * 86_400_000;
  const kept = Object.fromEntries(Object.entries(await load(adapter)).filter(([, at]) => Date.parse(at) > cutoff));
  kept[pin] = now.toISOString();
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: key(adapter), value: kept })
    .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: kept, updatedAt: now } });
}

/** True when this integration rejected this PIN as NSZ within the last NSZ_DAYS days. */
export async function isNszPin(adapter: string, pin: string, now = new Date()) {
  const at = (await load(adapter))[pin];
  return !!at && now.getTime() - Date.parse(at) < NSZ_DAYS * 86_400_000;
}

/**
 * Serviceability rejections at booking, per courier (owner 2026-12-07). A courier partner can return a rate and then
 * refuse the booking, e.g. "Delhivery - Error due to serviceability for pincode: 121003". That courier on that
 * integration is then left out of the rates for that PIN (pickup or delivery side) for NSZ_DAYS days, so the
 * customer is never offered it there again. Other couriers of the same partner are still offered.
 * Stored in pricing_settings under `unserviceable:<adapter>` as { "<carrierCode>|<o|d>|<pin>": ISO time }.
 */
export type PinSide = "o" | "d";
// Courier wordings seen or documented for "this PIN is not served": not serviceable, does not deliver / serve, pickup not
// available, out of (service | delivery) area, no courier (partner) available for the PIN, delivery not available at a PIN.
const SERVICEABILITY_RE = new RegExp([
  String.raw`serviceab`, String.raw`not\s+(?:deliver|servic|serv(?:e|ed)\b)`, String.raw`pick\s*up\s+(?:is\s+)?not\s+available`,
  String.raw`out\s+of\s+(?:service|delivery|coverage)\s+area`, String.raw`no\s+courier(?:\s+partner)?s?\s+(?:is\s+|are\s+)?available`,
  String.raw`delivery\s+(?:is\s+)?not\s+available`, String.raw`pin\s*code\s+(?:is\s+)?not\s+(?:covered|supported|available)`,
].join("|"), "i");
const ukey = (adapter: string) => `unserviceable:${adapter}`;
const ucell = (carrierCode: string, side: PinSide, pin: string) => `${carrierCode}|${side}|${pin}`;

/** True when a booking error says the courier does not serve a PIN (delivery, pickup or NSZ). */
export const isServiceabilityError = (message: string) => isNszError(message) || SERVICEABILITY_RE.test(message);

/** Which PIN the error is about: the pickup PIN when only it is named, otherwise the delivery PIN. */
export function rejectedPin(message: string, pickupPin: string, deliveryPin: string): { side: PinSide; pin: string } {
  const named = new Set([...message.matchAll(/(?<!\d)[1-9]\d{5}(?!\d)/g)].map((m) => m[0]));
  return named.has(pickupPin) && !named.has(deliveryPin) ? { side: "o", pin: pickupPin } : { side: "d", pin: deliveryPin };
}

/** Customer-facing message for a serviceability rejection (no raw courier text). */
export const serviceabilityMessage = (carrier: string, side: PinSide, pin: string) =>
  `${carrier} cannot ${side === "o" ? "pick up from" : "deliver to"} PIN ${pin} right now. Nothing was charged — it is now marked with a warning in the rates for this PIN. Please choose another courier.`;

async function loadU(adapter: string): Promise<Record<string, string>> {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, ukey(adapter)));
  return (row?.value as Record<string, string> | undefined) ?? {};
}

/** Remember that this courier on this integration refused this PIN (older entries are dropped). */
export async function rememberUnserviceable(adapter: string, carrierCode: string, side: PinSide, pin: string, now = new Date()) {
  const cutoff = now.getTime() - NSZ_DAYS * 86_400_000;
  const kept = Object.fromEntries(Object.entries(await loadU(adapter)).filter(([, at]) => Date.parse(at) > cutoff));
  kept[ucell(carrierCode, side, pin)] = now.toISOString();
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: ukey(adapter), value: kept })
    .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: kept, updatedAt: now } });
}

/** For one quote: is this courier of this integration known not to serve the pickup or the delivery PIN? */
export async function unserviceableCheck(adapter: string, originPin: string, deliveryPin: string, now = new Date()) {
  const cells = await loadU(adapter);
  const fresh = (k: string) => { const at = cells[k]; return !!at && now.getTime() - Date.parse(at) < NSZ_DAYS * 86_400_000; };
  return (carrierCode: string) => fresh(ucell(carrierCode, "o", originPin)) || fresh(ucell(carrierCode, "d", deliveryPin));
}
