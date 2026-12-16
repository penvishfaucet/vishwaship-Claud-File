/**
 * Pickup Guarantee + "Call me" (owner 2026-12-17), switched on per customer (modules "pickup_guarantee" and "call_me").
 * Pure rules shared by the server, the portal and the tests. Times are IST.
 */

/** The courier had the whole day: from 6 PM on the pickup day an uncollected parcel counts as a missed pickup. */
export const PICKUP_DUE_HOUR = 18;
/** The seller is asked between 9 AM and 9 PM, once a day, at most three times per shipment. */
export const ASK_FROM_HOUR = 9, ASK_TO_HOUR = 21, MAX_ASKS = 3;
/** Our team calls within this many working hours (Mon–Sat, 10 AM – 7 PM). */
export const CALL_WITHIN_HOURS = 2, CALL_OPEN_HOUR = 10, CALL_CLOSE_HOUR = 19;

const IST_MS = 5.5 * 3600_000;
/** A Date whose UTC fields read as Indian clock time. */
export const istClock = (d: Date) => new Date(d.getTime() + IST_MS);
const fromIst = (d: Date) => new Date(d.getTime() - IST_MS);

/** "2026-12-17" → the moment the pickup counts as missed (6 PM IST that day). */
export const pickupDueAt = (day: string) => new Date(`${day}T${String(PICKUP_DUE_HOUR).padStart(2, "0")}:00:00+05:30`);

export const canAskNow = (now: Date) => { const h = istClock(now).getUTCHours(); return h >= ASK_FROM_HOUR && h < ASK_TO_HOUR; };

/** When our team must have called: CALL_WITHIN_HOURS of working time after the request. */
export function callDueAt(now: Date): Date {
  const t = istClock(now);
  const open = () => t.setUTCHours(CALL_OPEN_HOUR, 0, 0, 0);
  const nextDay = () => { t.setUTCDate(t.getUTCDate() + 1); open(); };
  let left = CALL_WITHIN_HOURS * 3600_000;
  for (;;) {
    if (t.getUTCDay() === 0 || t.getUTCHours() >= CALL_CLOSE_HOUR) { nextDay(); continue; }
    if (t.getUTCHours() < CALL_OPEN_HOUR) open();
    const close = new Date(t); close.setUTCHours(CALL_CLOSE_HOUR, 0, 0, 0);
    const today = close.getTime() - t.getTime();
    if (left <= today) return fromIst(new Date(t.getTime() + left));
    left -= today;
    nextDay();
  }
}

export const CALL_TOPICS = [
  { key: "pickup", label: "Pickup not done" },
  { key: "delivery", label: "Delivery late / wrong update" },
  { key: "billing", label: "Wallet, weight or COD" },
  { key: "other", label: "Something else" },
] as const;
export type CallTopic = (typeof CALL_TOPICS)[number]["key"];
export const callTopicLabel = (k: string) => CALL_TOPICS.find((t) => t.key === k)?.label ?? "Something else";

export type GuaranteeStatus = "watch" | "asked" | "picked_said" | "switching" | "switched" | "needs_choice" | "needs_team" | "done";

/** How well a courier collects from one pickup PIN. pct is null until there is enough history to say. */
export type PickupScore = { due: number; picked: number; pct: number | null; scope: "pin" | "area" };
