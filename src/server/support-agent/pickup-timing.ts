import "server-only";
import { nextPickupDate } from "@/server/carriers/automation";
import { istClock } from "@/lib/pickup-guarantee";
import { PICKUP_WATCH_HOURS } from "@/lib/support-agent";
import type { ShipmentFacts } from "./context";

/**
 * When a pickup is due (owner 2026-12-22). A booking made at 7:24 PM is collected the next day: a customer who asks for an
 * early pickup is told that day, and the courier partner is written to only when the pickup day went by without a scan.
 */
const H = 3600_000;
export const PRE_PICKUP = ["booked", "pickup_pending"];
export const PICKUP_FROM_HOUR = 9;

type Booking = { createdAt: Date; pickupDate: Date | null };
const istDay = (d: Date) => istClock(d).toISOString().slice(0, 10);
export const istAt = (day: string, hour: number) => new Date(`${day}T${String(hour).padStart(2, "0")}:00:00+05:30`);

/** The day the courier comes: today when booked before 2 PM, else the next working day. A courier's own date counts only when it is later. */
export function pickupDay(s: Booking) {
  const first = nextPickupDate(s.createdAt), set = s.pickupDate ? istDay(s.pickupDate) : first;
  return set > first ? set : first;
}

/** When a booking without a pickup scan is raised with the courier. */
export const pickupComplaintAt = (s: Booking) =>
  new Date(Math.max(s.createdAt.getTime(), istAt(pickupDay(s), PICKUP_FROM_HOUR).getTime()) + PICKUP_WATCH_HOURS * H);

export const pickupNotDue = (f: ShipmentFacts, now = new Date()) =>
  f.bookingStatus === "confirmed" && PRE_PICKUP.includes(f.status) && now < pickupComplaintAt({ createdAt: f.bookedAt, pickupDate: f.pickupDate });

/** For the AI: the pickup day to tell the customer. Null once the pickup is due, or done. */
export function pickupNote(f: ShipmentFacts, now = new Date()): string | null {
  if (!pickupNotDue(f, now)) return null;
  const day = pickupDay({ createdAt: f.bookedAt, pickupDate: f.pickupDate }), today = istDay(now);
  const long = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long", day: "2-digit", month: "short", year: "numeric" });
  const booked = f.bookedAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
  const when = day === today ? "today" : day === istDay(new Date(now.getTime() + 24 * H)) ? "tomorrow" : "a later day";
  return `PICKUP NOT DUE YET: booked on ${booked}; the pickup day of this booking is ${long(istAt(day, 12))} (${when}).${day > istDay(f.bookedAt) ? " It was not booked in time for a pickup on the booking day." : ""} If it is not collected on the pickup day, our system complains to the courier by itself.`;
}
