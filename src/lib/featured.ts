/**
 * Owner 2026-12-11: Velocity's services are listed FIRST in every rate list a customer sees (website and portal
 * calculators, booking, Franchise Rate List), and booking recommends / pre-selects the best Velocity service when
 * there is one — Velocity carries the best margin. Prices are not changed by this. Inside each group the order stays
 * as before (cheapest first). Customers never see the partner's name: offers only carry `featured: true`.
 */
export const FEATURED_PROVIDERS: readonly string[] = ["velocity"];

export const isFeaturedProvider = (provider?: string | null) => !!provider && FEATURED_PROVIDERS.includes(provider);

type Featurable = { provider?: string | null; featured?: boolean | null };
/** True for an offer from a featured partner (server offers carry `provider`, presented ones `featured`). */
export const isFeatured = (o: Featurable) => !!o.featured || isFeaturedProvider(o.provider);

/** Sort key: featured offers before the others; use as the first key of a comparator. */
export const featuredRank = (o: Featurable) => (isFeatured(o) ? 0 : 1);

/** Featured first, then by total (the usual cheapest-first order). */
export const byFeaturedThenTotal = <T extends Featurable & { total: number }>(a: T, b: T) => featuredRank(a) - featuredRank(b) || a.total - b.total;
