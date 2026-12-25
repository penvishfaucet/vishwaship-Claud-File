/**
 * Owner 2026-12-14: every list of courier rates (booking, bulk booking, all rate calculators, mobile app, rate list
 * links) is sorted strictly by the price the customer pays — cheapest at the top, dearest last. No partner, badge
 * ("Recommended", "Cheapest", "Fastest") or group moves a card out of that order. This replaces "Velocity first"
 * (2026-12-11, src/lib/featured.ts), which now only marks the "Recommended" badge.
 *
 * Owner 2026-12-26: one exception on the screens — our Delhivery B2C stands first (src/lib/push-courier.ts, sortForDisplay).
 *
 * Price = the offer's `total` (selling price incl. GST and every charge, the same number shown on the card; for FOD it
 * is what sender + receiver pay together). Offers that cannot be booked yet (rate pending) go after the priced ones,
 * and so do couriers that refused this PIN at an earlier booking (they carry a `warning`; shown, may fail again).
 * Ties: faster delivery first, then by name, so the order never jumps between two loads.
 */
export type Orderable = {
  total: number;
  pending?: unknown;
  warning?: unknown;
  etaDays?: number | null;
  carrierName?: string | null;
  serviceName?: string | null;
};

const eta = (o: Orderable) => (typeof o.etaDays === "number" && o.etaDays > 0 ? o.etaDays : 999);
const name = (o: Orderable) => `${o.carrierName ?? ""} ${o.serviceName ?? ""}`;

/** Comparator: bookable before pending, refusal-warned after the rest, then cheapest total first, then faster, then by name. */
export const byCustomerPrice = <T extends Orderable>(a: T, b: T) =>
  Number(!!a.pending) - Number(!!b.pending) || Number(!!a.warning) - Number(!!b.warning) || a.total - b.total || eta(a) - eta(b) || name(a).localeCompare(name(b));

/** A sorted copy (the input is left as it is). */
export const sortByCustomerPrice = <T extends Orderable>(list: readonly T[]): T[] => [...list].sort(byCustomerPrice);
