/**
 * The courier's pickup request ID (Delhivery "PUR", 9 digits) if `ref` really is one. `shipments.pickup_ref` also holds
 * placeholders written at booking: the word "scheduled" (Velocity / Shiprocket: "pickup was auto-scheduled") and the AWB
 * or another long shipment number echoed back by an aggregator (Shipmozo reference_id / awb_number). Neither is a
 * pickup ID, so neither is shown as one (owner 2026-12-13: "PUR shows 14 digits / 'scheduled'").
 */
export function realPickupId(ref: string | null | undefined, ...shipmentNumbers: Array<string | null | undefined>): string | null {
  const v = String(ref ?? "").replace(/^(?:reference|ref|pickup|token|pur|pr)\s*(?:no|id|number)?\.?\s*[:#-]?\s*/i, "").trim();
  if (!v || v.length < 4 || v.length > 24 || !/\d/.test(v)) return null; // "scheduled", "yes", "true", empty
  const norm = (x: string) => x.replace(/\s+/g, "").toUpperCase();
  if (shipmentNumbers.some((n) => n && (norm(n) === norm(v) || norm(n).includes(norm(v)) || norm(v).includes(norm(n))))) return null;
  if (/^\d{12,}$/.test(v)) return null; // AWB-length number: pickup IDs are shorter (Delhivery PUR = 9 digits)
  return v;
}

/**
 * Whether "Get pickup ID" may run: booked, waiting for pickup, and either no pickup yet or one of our own pickup
 * requests. A pickup the courier partner scheduled by itself at booking (Velocity / Shipmozo auto pickup) has no
 * request of ours: asking again could book a second pickup, so the button is not offered.
 */
export function canGetPickupId(s: { bookingStatus: string; status: string; awb: string | null; pickupStatus: string; pickupRequestId?: string | null }): boolean {
  return s.bookingStatus === "confirmed" && ["booked", "pickup_pending"].includes(s.status) && !!s.awb && (s.pickupStatus === "not_scheduled" || !!s.pickupRequestId);
}
