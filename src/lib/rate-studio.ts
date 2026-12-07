/**
 * Rate Chart Studio math (pure, no server code). Owner 2026-12-07: Admin makes four client PDFs — the zone-wise Rate
 * Chart, the Flat (all-India) rate, the Forward + RTO net rate and the RTO charges — at the default margins plus or
 * minus a few points, and switches the very same prices on for a client who likes them. Never a loss:
 *
 *   1. Margins. Each courier's margin = its default (Admin → Pricing) + the adjustment, never below 0%. The provider's
 *      safety uplift (Velocity, Shypfy B2B) always stays on top, so a price is never below the courier's cost.
 *      Activation saves exactly this table as the client's own margins, so booking prices = the PDF prices.
 *
 *   2. Flat rate. The client's average over their zone mix, never below the average courier cost + 5%
 *      (src/lib/rate-chart.ts flatRate); at booking a lane costlier than the flat price is charged at its cost.
 *
 *   3. Forward + RTO ("RTO cover"). Each forward shipment carries a small premium:
 *        premium = RTO cost × cover% × (1 + cover margin%)
 *      Every premium goes into the client's RTO cover pool. When a parcel returns, its RTO cost is taken from the
 *      pool and the client pays nothing more — but only while the pool holds that cost. When the pool is short the
 *      RTO is charged at the normal RTO rate. So the waived RTOs can never cost more than the premiums collected.
 *      The client wins too: RTO at about cost (no normal margin on it), one known price per parcel, no surprise bills
 *      for returns up to the cover %.
 */
import { ceilRupee, rtoOf } from "./rate-chart";

/** Client margin keys (CLIENT_MARGIN_PROVIDERS keys) plus "*" for any other courier partner → bps. */
export type MarginTable = Record<string, number>;

/** Largest adjustment Admin can type, in percentage points (bps), either way. */
export const MAX_ADJ_BPS = 10_000;

/** Default margins + adjustment, each kept ≥ 0% (never below cost). */
export function adjustedMargins(defaults: MarginTable, adjBps: number): MarginTable {
  const a = Math.max(-MAX_ADJ_BPS, Math.min(MAX_ADJ_BPS, Math.round(adjBps)));
  const out: MarginTable = {};
  for (const [k, v] of Object.entries(defaults)) out[k] = Math.max(0, Math.min(50_000, v + a));
  return out;
}

export interface RtoCoverConfig {
  /** Share of shipments whose RTO the premium is sized for (2000 = 20%). */
  coverBps: number;
  /** Margin on the cover premium (1000 = 10%): a buffer for RTO bills above the estimate. */
  marginBps: number;
}
export const DEFAULT_RTO_COVER: RtoCoverConfig = { coverBps: 2000, marginBps: 1000 };
export const COVER_LIMITS = { coverMin: 500, coverMax: 6000, marginMin: 0, marginMax: 5000 };

export function validCover(c: Partial<RtoCoverConfig> | null | undefined): RtoCoverConfig {
  const n = (v: unknown, d: number, lo: number, hi: number) => (Number.isFinite(Number(v)) ? Math.max(lo, Math.min(hi, Math.round(Number(v)))) : d);
  return {
    coverBps: n(c?.coverBps, DEFAULT_RTO_COVER.coverBps, COVER_LIMITS.coverMin, COVER_LIMITS.coverMax),
    marginBps: n(c?.marginBps, DEFAULT_RTO_COVER.marginBps, COVER_LIMITS.marginMin, COVER_LIMITS.marginMax),
  };
}

/** Premium for one shipment from its RTO cost (any unit, e.g. paise pre-tax), rounded up to the paisa. */
export function coverPremium(rtoCost: number, c: RtoCoverConfig): number {
  if (!(rtoCost > 0)) return 0;
  return Math.ceil((rtoCost * c.coverBps * (10_000 + c.marginBps)) / 100_000_000);
}

/** Chart cell for the Forward + RTO net rate, incl. GST, whole rupees rounded up. */
export function netRate(fwdInclGst: number, rtoCostInclGst: number, c: RtoCoverConfig): number {
  return ceilRupee(fwdInclGst + coverPremium(rtoCostInclGst, c));
}

/** Pool rule: an RTO is covered only when the pool holds its whole cost. */
export function coverDecision(poolPaise: number, rtoCostPaise: number): { covered: boolean; usePaise: number } {
  return rtoCostPaise > 0 && poolPaise >= rtoCostPaise ? { covered: true, usePaise: rtoCostPaise } : { covered: false, usePaise: 0 };
}

/** Recorded on a priced quote booked with RTO cover (quotes.priced.rtoCover). Pre-tax paise. */
export interface RtoCoverStamp { premiumPrePaise: number; rtoCostPrePaise: number; coverBps: number; marginBps: number }

type Priced = { lines: Array<{ code: string; label: string; costPreTax: number; sellPreTax: number; markupEligible: boolean }>; sellingSubtotal: number; gst: number; total: number; gstBps: number };

/**
 * Booking with RTO cover: add the premium as its own line ("RTO cover", no cost to Vishwaship at booking), GST once on
 * the new subtotal. The premium is sized on this very shipment's RTO cost (its RTO line, else forward freight + fuel).
 */
export function applyRtoCover<T extends Priced>(p: T, c: RtoCoverConfig): T & { rtoCover: RtoCoverStamp } {
  const rtoCostPre = rtoOf(p.lines, 0).cost;
  const premium = coverPremium(rtoCostPre, c);
  const subtotal = p.sellingSubtotal + premium;
  const gst = Math.round((subtotal * p.gstBps) / 10_000);
  return {
    ...p,
    lines: [...p.lines, { code: "other", label: "RTO cover (Forward + RTO)", costPreTax: 0, sellPreTax: premium, markupEligible: false } as T["lines"][number]] as T["lines"],
    sellingSubtotal: subtotal, gst, total: subtotal + gst,
    rtoCover: { premiumPrePaise: premium, rtoCostPrePaise: rtoCostPre, coverBps: c.coverBps, marginBps: c.marginBps },
  };
}

/**
 * What the client saves (+) or pays extra (−) per 100 shipments on the cover, at their own RTO rate, versus paying the
 * normal RTO price on each return. Shown in Admin to pick a fair cover % for a client.
 */
export function clientSavingPer100(rtoSell: number, rtoCost: number, rtoRateBps: number, c: RtoCoverConfig): number {
  const normal = (rtoSell * rtoRateBps) / 100; // returns per 100 × RTO price
  const cover = 100 * coverPremium(rtoCost, c);
  return Math.round(normal - cover);
}
