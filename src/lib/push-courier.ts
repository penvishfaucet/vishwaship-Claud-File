/**
 * Owner 2026-12-26: our own Delhivery account ("Delhivery B2C") is the courier we push. Wherever a customer sees courier
 * rates it is highlighted in green with a "Recommended" badge. The list stays strictly cheapest first
 * (src/lib/offer-order.ts), prices do not change, and Auto-Assign keeps its own rules.
 *
 * "Fastest delivery" is added only when it is true for the list on the screen: Delhivery B2C has a delivery time and no
 * other courier shows fewer days. The days stand on every card, so the badge must never contradict them.
 */
export const PUSH_PROVIDER = "delhivery_b2c";
export const isPushProvider = (provider?: string | null) => provider === PUSH_PROVIDER;

/** Server offers carry `provider`, presented ones `push`. */
type Pushable = { provider?: string | null; push?: boolean | null; pending?: unknown; warning?: unknown; etaDays?: number | null; total: number };

/** The offer to highlight: bookable and not refused at this PIN before; null when Delhivery B2C does not serve the shipment. */
export function pushedOffer<T extends Pushable>(list: readonly T[]): T | null {
  const ours = list.filter((o) => (o.push || isPushProvider(o.provider)) && !o.pending && !o.warning);
  return ours.length ? ours.reduce((m, o) => (o.total < m.total ? o : m)) : null;
}

const days = (o: Pushable) => (typeof o.etaDays === "number" && o.etaDays > 0 ? o.etaDays : null);

export function pushLabel<T extends Pushable>(o: T, list: readonly T[]): string {
  const mine = days(o);
  const fastest = mine !== null && list.every((x) => { const d = days(x); return x.pending || d === null || d >= mine; });
  return fastest ? "Recommended · Fastest delivery" : "Recommended";
}

/** The first `n` cards, always with the highlighted one (in its own price position: after the cheaper ones). */
export function firstWithPush<T extends Pushable>(list: T[], n: number): T[] {
  const p = pushedOffer(list);
  return p && list.indexOf(p) >= n ? [...list.slice(0, n - 1), p] : list.slice(0, n);
}
