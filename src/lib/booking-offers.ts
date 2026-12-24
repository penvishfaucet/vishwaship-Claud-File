/**
 * Owner 2026-12-24: a light parcel (below the B2B weight) is quoted as B2C, but customers must also see and book the
 * real B2B (LTL cargo) services on it, as the Rate Calculator shows them (e.g. "Movin B2B LTL Air" on 5 kg).
 *
 * Only services the B2C list does not have are added:
 *  - an account that already answered the B2C request is left out. Asked as B2B, the same courier comes back with the
 *    B2B margin (lower), so it would undercut its own B2C price;
 *  - the same courier service from another account keeps its B2C price.
 */
type Addable = { carrierCode: string; serviceName: string; providerAccountId?: string | null };

const serviceOf = (o: Addable) => `${o.carrierCode}|${o.serviceName.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}`;

export function addB2bOffers<T extends Addable>(b2c: readonly T[], b2b: readonly T[], b2cAccountIds: Iterable<string>): T[] {
  const accounts = new Set<string>([...b2cAccountIds, ...b2c.map((o) => o.providerAccountId ?? "").filter(Boolean)]);
  const have = new Set(b2c.map(serviceOf));
  return [...b2c, ...b2b.filter((o) => !accounts.has(o.providerAccountId ?? "") && !have.has(serviceOf(o)))];
}

/** B2B services may be added: a forward B2C order. (FOD, Secure and reverse have their own rules.) */
export const canAddB2b = (r: { mode: string; direction?: string | null; paymentType: string }) =>
  r.mode === "B2C" && (r.direction ?? "forward") === "forward" && r.paymentType !== "fod";

/** The order's type for booking this quote: a B2B service picked on a B2C order makes it a B2B order. */
export const bookingMode = (order: { mode: string; direction?: string | null; paymentType: string }, quoteMode: string | undefined) =>
  quoteMode === "B2B" && canAddB2b(order) ? "B2B" : order.mode;
