/**
 * Owner 2026-12-11: booking recommends / pre-selects the best Velocity service when there is one — Velocity carries the
 * best margin. Prices are not changed by this. Customers never see the partner's name: offers only carry `featured: true`.
 * Owner 2026-12-14: Velocity is NO LONGER listed first. Every rate list is strictly cheapest first
 * (src/lib/offer-order.ts); "featured" only gives the "Recommended" badge and the auto-pick below.
 */
export const FEATURED_PROVIDERS: readonly string[] = ["velocity"];

export const isFeaturedProvider = (provider?: string | null) => !!provider && FEATURED_PROVIDERS.includes(provider);

type Featurable = { provider?: string | null; featured?: boolean | null };
/** True for an offer from a featured partner (server offers carry `provider`, presented ones `featured`). */
export const isFeatured = (o: Featurable) => !!o.featured || isFeaturedProvider(o.provider);

/** Sort key: featured offers before the others; use as the first key of a comparator. */
export const featuredRank = (o: Featurable) => (isFeatured(o) ? 0 : 1);

/** Featured first, then by total — only for auto-picking ONE offer (auto-assign), never to order a list. */
export const byFeaturedThenTotal = <T extends Featurable & { total: number }>(a: T, b: T) => featuredRank(a) - featuredRank(b) || a.total - b.total;
