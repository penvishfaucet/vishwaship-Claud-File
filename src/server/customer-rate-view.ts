import "server-only";
import { type RtoCoverConfig, DEFAULT_RTO_COVER, adjustedMargins, netRate, validCover } from "@/lib/rate-studio";
import { type ChartMode, type PriceList, cachedPriceList, priceList } from "@/server/price-list";
import { type StudioChart, cheapestByCourier, clientRateState, defaultMarginTable, loadSnapshot, priceSnapshot, readSnapshot } from "@/server/rate-studio";
import { type LinkPricing, partnerPickOn, rtoCoverFor } from "@/server/quotes/service";
import type { CustomerRateLink } from "@/server/customer-rate-links";

export type RatePlan = "zone" | "flat" | "net";
export interface CourierRates {
  carrierName: string;
  /** zone → slab grams → lowest price of this courier (paise incl. GST) */
  fwd: Record<string, Record<number, number>>;
  rto: Record<string, Record<number, number>>;
  net: Record<string, Record<number, number>>;
  flat: Record<number, number>;
  cod: string | null;
}
export interface ModeRates { mode: ChartMode; origin: string; zones: Array<{ zone: string; label: string }>; slabs: number[]; rows: CourierRates[]; updatedAt: string }
export interface CustomRateView { plan: RatePlan; cover: RtoCoverConfig | null; ownPrices: boolean; b2c: ModeRates | null; b2b: ModeRates | null; loading: boolean;
  /** a link with no account: its margin change on the default rates (bps) */ adjBps?: number }

const building = new Set<string>();
/** Rebuild the account's Rate Chart in the background (one at a time per account and mode). */
export function warmPriceList(orgId: string, mode: ChartMode) {
  const k = `${orgId}:${mode}`;
  if (building.has(k)) return;
  building.add(k);
  void priceList(orgId, true, mode).catch((e) => console.error("[custom-rates]", (e as Error).message)).finally(() => building.delete(k));
}

const min = (a: number | undefined, b: number) => (a == null || b < a ? b : a);
const rs = (p: number) => (p % 100 === 0 ? String(p / 100) : (p / 100).toFixed(2));

/** Lowest price per courier (all its services) for every zone and weight, as on the Admin Rate Chart PDF. */
function byCourier(pl: PriceList, cover: RtoCoverConfig | null): ModeRates {
  const map = new Map<string, CourierRates>();
  const codAt = new Map<string, number>();
  for (const r of pl.rows) {
    let c = map.get(r.carrierName);
    if (!c) { c = { carrierName: r.carrierName, fwd: {}, rto: {}, net: {}, flat: {}, cod: null }; map.set(r.carrierName, c); }
    for (const [z, bySlab] of Object.entries(r.zones)) for (const [g, cell] of Object.entries(bySlab)) {
      const slab = Number(g);
      (c.fwd[z] ??= {})[slab] = min(c.fwd[z][slab], cell.fwd);
      (c.rto[z] ??= {})[slab] = min(c.rto[z][slab], cell.rto);
      if (cover) (c.net[z] ??= {})[slab] = min(c.net[z][slab], netRate(cell.fwd, cell.rtoCost, cover));
    }
    for (const [g, f] of Object.entries(r.flat)) c.flat[Number(g)] = min(c.flat[Number(g)], f.flat);
    // COD charge of the courier's cheapest service (the one its lowest price is booked on), as on the Admin PDF
    const head = r.zones[pl.zones[0]?.zone]?.[pl.slabs[0]]?.fwd;
    if (r.codFee != null && head != null && head < (codAt.get(r.carrierName) ?? Infinity)) { codAt.set(r.carrierName, head); c.cod = `Rs.${rs(r.codFee)}${r.codPct != null ? ` or ${r.codPct}%` : ""}`; }
    else if (r.codFee != null && !c.cod) c.cod = `Rs.${rs(r.codFee)}${r.codPct != null ? ` or ${r.codPct}%` : ""}`;
  }
  const rows = [...map.values()].filter((c) => Object.keys(c.fwd).length)
    .sort((a, b) => (a.fwd[pl.zones[0]?.zone]?.[pl.slabs[0]] ?? 1e12) - (b.fwd[pl.zones[0]?.zone]?.[pl.slabs[0]] ?? 1e12) || a.carrierName.localeCompare(b.carrierName));
  return { mode: pl.mode, origin: pl.origin, zones: pl.zones.map((z) => ({ zone: z.zone, label: z.label })), slabs: pl.slabs, rows, updatedAt: pl.generatedAt };
}

/**
 * The rates activated on a customer account, for its customised rate page: its own Rate Chart (the same prices as its
 * booking and Rate Calculator), lowest per courier. Read from the saved chart so the page opens fast; a missing or
 * old chart is rebuilt in the background (`loading` until the first one is ready).
 */
export async function customRateView(orgId: string): Promise<CustomRateView> {
  const [st, cover, b2c, b2b] = await Promise.all([clientRateState(orgId), rtoCoverFor(orgId), cachedPriceList(orgId, "B2C"), cachedPriceList(orgId, "B2B")]);
  if (!b2c || b2c.stale) warmPriceList(orgId, "B2C");
  if (!b2b || b2b.stale) warmPriceList(orgId, "B2B");
  const plan: RatePlan = cover ? "net" : st.flat ? "flat" : "zone";
  return {
    plan, cover, ownPrices: Object.keys(st.ownMargins).length > 0,
    b2c: b2c ? byCourier(b2c.list, cover) : null,
    b2b: b2b ? byCourier(b2b.list, null) : null,
    loading: !b2c,
  };
}

// ---- Links with no account (owner 2026-12-08): default rates ± points, at the plan the owner chose ----

const snapping = new Set<string>();
/** Fetch the courier costs for this pickup PIN in the background (the Rate Charts live-rate snapshot, about a minute). */
export function warmSnapshot(mode: ChartMode, origin: string) {
  const k = `${mode}:${origin}`;
  if (snapping.has(k)) return;
  snapping.add(k);
  void loadSnapshot(mode, origin, null).then((r) => { if ("error" in r) console.error("[custom-rates]", r.error); })
    .catch((e) => console.error("[custom-rates]", (e as Error).message)).finally(() => snapping.delete(k));
}

/**
 * The margins a link starts from (owner 2026-12-12): its price list (Admin → Pricing → Price lists) as saved now — a list
 * edit reaches its links, as it reaches its accounts — or the list as it was when the link was made if it was deleted;
 * no list = the default rates. The link's extra points go on top (adjustedMargins).
 */
async function linkBaseTable(l: CustomerRateLink) {
  if (!l.listId) return defaultMarginTable();
  const live = (await (await import("@/server/pricing/price-lists")).priceLists()).find((x) => x.id === l.listId);
  return { ...(live?.margins ?? l.listMargins ?? (await defaultMarginTable())) };
}

const linkCover = (l: CustomerRateLink): RtoCoverConfig | null => (l.plan === "net" ? validCover({ coverBps: l.coverBps ?? DEFAULT_RTO_COVER.coverBps, marginBps: DEFAULT_RTO_COVER.marginBps }) : null);

/** The link's prices from the saved snapshot (exactly the Admin Rate Charts / PDF math), or null while it is fetched. */
export async function linkChart(l: CustomerRateLink, mode: ChartMode): Promise<StudioChart | null> {
  if (!l.origin) return null;
  const snap = await readSnapshot(mode, l.origin, null);
  if (!snap) { warmSnapshot(mode, l.origin); return null; }
  return { ...priceSnapshot(snap, adjustedMargins(await linkBaseTable(l), l.adjBps ?? 0), linkCover(l) ?? DEFAULT_RTO_COVER), partnerPick: await partnerPickOn(null) };
}

/** Lowest price per courier, as on the Rate Studio PDFs (cheapestByCourier). */
function chartRates(c: StudioChart, withNet: boolean): ModeRates {
  const fwd = cheapestByCourier(c.rows, "fwd", c.partnerPick), rto = cheapestByCourier(c.rows, "rto", c.partnerPick), net = withNet ? cheapestByCourier(c.rows, "net", c.partnerPick) : [];
  const grid = (row: (typeof fwd)[number] | undefined, k: "fwd" | "rto" | "net") => {
    const out: Record<string, Record<number, number>> = {};
    for (const [z, bySlab] of Object.entries(row?.cells ?? {})) for (const [g, cell] of Object.entries(bySlab)) (out[z] ??= {})[Number(g)] = cell[k];
    return out;
  };
  const z0 = c.snap.zones[0]?.zone, s0 = c.snap.slabs[0];
  const rows: CourierRates[] = fwd.filter((r) => Object.keys(r.cells).length).map((r) => ({
    carrierName: r.carrierName,
    fwd: grid(r, "fwd"), rto: grid(rto.find((x) => x.carrierName === r.carrierName), "rto"), net: grid(net.find((x) => x.carrierName === r.carrierName), "net"),
    flat: Object.fromEntries(Object.entries(r.flat).map(([g, f]) => [Number(g), f.flat])),
    cod: r.codFee != null ? `Rs.${rs(r.codFee)}${r.codPct != null ? ` or ${r.codPct}%` : ""}` : null,
  })).sort((a, b) => (a.fwd[z0]?.[s0] ?? 1e12) - (b.fwd[z0]?.[s0] ?? 1e12) || a.carrierName.localeCompare(b.carrierName));
  return { mode: c.snap.mode, origin: c.snap.origin, zones: c.snap.zones.map((z) => ({ zone: z.zone, label: z.label })), slabs: c.snap.slabs, rows, updatedAt: c.snap.fetchedAt };
}

/** The page's rates for a link: an account's activated rates, or (no account) the default rates ± the link's points. */
export async function linkRateView(l: CustomerRateLink): Promise<CustomRateView> {
  if (l.orgId) return customRateView(l.orgId);
  const plan: RatePlan = l.plan ?? "zone";
  const [b2c, b2b] = await Promise.all([linkChart(l, "B2C"), linkChart(l, "B2B")]);
  return { plan, cover: linkCover(l), ownPrices: false, adjBps: l.adjBps ?? 0, b2c: b2c ? chartRates(b2c, plan === "net") : null, b2b: b2b ? chartRates(b2b, false) : null, loading: !b2c };
}

/** Calculator and zone search for a link with no account: the same margin table, Flat list or RTO cover as its page. */
export async function linkPricing(l: CustomerRateLink): Promise<LinkPricing> {
  const table = adjustedMargins(await linkBaseTable(l), l.adjBps ?? 0);
  if (l.plan === "flat") {
    const c = await linkChart(l, "B2C");
    return { table, flat: c ? { slabs: c.snap.slabs, rows: c.rows } : null };
  }
  return { table, cover: linkCover(l) };
}
