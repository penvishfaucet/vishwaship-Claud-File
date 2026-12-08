import "server-only";
import { type RtoCoverConfig, netRate } from "@/lib/rate-studio";
import { type ChartMode, type PriceList, cachedPriceList, priceList } from "@/server/price-list";
import { clientRateState } from "@/server/rate-studio";
import { rtoCoverFor } from "@/server/quotes/service";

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
export interface CustomRateView { plan: RatePlan; cover: RtoCoverConfig | null; ownPrices: boolean; b2c: ModeRates | null; b2b: ModeRates | null; loading: boolean }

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
