import "server-only";
import { and, eq, gte, inArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { getQuotes, getSetting, loadMarkupRows, nonKycRule } from "@/server/quotes/service";
import { hasClientMarkup, pickMarkup } from "@/server/pricing/engine";
import { orgSetting, saveOrgSetting } from "@/server/couriers";
import { planPricing } from "@/server/plans";
import { PLAN_LABEL, type PlanKey } from "@/lib/plans";
import { DEFAULT_ZONE_MIX, type Zone, flatRate, rtoOf, withinStatePin, zoneMixFrom } from "@/lib/rate-chart";

/**
 * Shipment Price List (Rate Chart): the account's own selling rates — same engine as booking (the client's margin,
 * GST, courier availability) — for a sample destination per zone and standard weight slabs, B2C and B2B.
 * Every cell keeps the forward price, the RTO price and Vishwaship's cost of both, so the chart can show
 * Forward, RTO, Forward + RTO and the Flat (all-India average) rate, and the Flat rate can be held above cost.
 * Cached 12 h per account and mode because every cell is a live quote; quotes are NOT saved for booking.
 */
export type ChartMode = "B2C" | "B2B";

/** Sample destination per zone. "" = the pickup PIN itself, "state" = another city in the pickup's state. */
export const DEFAULT_ZONES = [
  { zone: "A", label: "Within city", pin: "" },
  { zone: "B", label: "Within state / region", pin: "state" },
  { zone: "C", label: "Metro to metro", pin: "400001" },
  { zone: "D", label: "Rest of India", pin: "302001" },
  { zone: "E", label: "North-East & J&K", pin: "781001" },
];
export const SLABS: Record<ChartMode, number[]> = { B2C: [500, 1000, 2000, 5000, 10000], B2B: [20000, 50000, 100000, 200000] };
/** Bumped when the cached list's shape or pricing basis changes, so older caches are rebuilt. 4: per-provider default margins (2026-12-03). 5: Flat = average + safety margin, not the costliest zone (2026-12-07). */
const LIST_VERSION = 5;

/** One weight × zone: client price and Vishwaship cost, forward and RTO, in paise incl. GST. */
export interface Cell { fwd: number; fwdCost: number; rto: number; rtoCost: number }
export interface PriceRow {
  carrierCode: string; carrierName: string; serviceName: string; mode: string;
  /** zone → slab grams → cell */
  zones: Record<string, Record<number, Cell>>;
  /** slab grams → flat (all-India) price, the average it came from and the safety floor (average cost + margin) */
  flat: Record<number, { flat: number; average: number; floor: number }>;
  codFee: number | null; codPct?: number | null; eta: number | null;
}
export interface PriceList {
  mode: ChartMode; generatedAt: string; origin: string; zones: Array<{ zone: string; label: string; pin: string }>; slabs: number[]; rows: PriceRow[];
  markupPct: number; personalized: boolean; effectiveFrom: string | null; gstPct: number; nonKyc?: boolean;
  /** Plan the prices follow ("Bronze" / "Silver" / "Gold"; absent = standard) and whether it is a preview of another plan. */
  planLabel?: string; planTag?: string; preview?: boolean;
  /** Zone weights used for the Flat rate, and whether they come from the client's own orders. */
  zoneMix: Record<Zone, number>; mixFromOrders: boolean; v?: number;
}
type Cache = Partial<Record<string, PriceList>>;

/** The client's zone mix from the last 90 days of orders, else the admin default. */
export async function zoneMix(orgId: string, fallbackOrigin: string): Promise<{ mix: Record<Zone, number>; fromOrders: boolean }> {
  const db = await getDb();
  const since = new Date(Date.now() - 90 * 86400_000);
  const orders = await db.select({ consignee: schema.orders.consignee, pickup: schema.orders.pickupSnapshot }).from(schema.orders)
    .where(and(eq(schema.orders.orgId, orgId), gte(schema.orders.createdAt, since), inArray(schema.orders.status, ["booked", "ready", "cod_hold", "booking"]))).limit(5000);
  const lanes = orders.map((o) => ({ origin: String((o.pickup as { pincode?: string } | null)?.pincode ?? fallbackOrigin), dest: String((o.consignee as { pincode?: string }).pincode ?? "") }));
  const own = zoneMixFrom(lanes);
  if (own) return { mix: own, fromOrders: true };
  return { mix: (await getSetting<Record<Zone, number>>("price_list_zone_mix", DEFAULT_ZONE_MIX)).value, fromOrders: false };
}

/** previewPlan: the same chart at another plan's prices (Bronze / Silver / Gold), for comparing plans. */
export async function priceList(orgId: string, refresh = false, mode: ChartMode = "B2C", previewPlan?: PlanKey): Promise<PriceList | { error: string }> {
  const cache = (await orgSetting<Cache & { generatedAt?: string }>(orgId, "price_list_cache")) ?? {};
  const slot = previewPlan ? `${mode}:${previewPlan}` : mode;
  const cached = cache[slot];
  const nonKyc = previewPlan ? null : await nonKycRule(orgId);
  const plan = await planPricing(orgId, previewPlan);
  const planTag = plan ? `${plan.plan}:${plan.version}` : "standard";
  // the margin changes when KYC is approved or the plan changes: a list cached under the other margin is rebuilt
  if (!refresh && cached && Date.now() - new Date(cached.generatedAt).getTime() < 12 * 3600_000 && !!cached.nonKyc === !!nonKyc && cached.v === LIST_VERSION && cached.planTag === planTag) return cached;
  const db = await getDb();
  const [wh] = await db.select().from(schema.warehouses).where(and(eq(schema.warehouses.orgId, orgId), eq(schema.warehouses.active, true), eq(schema.warehouses.isDefault, true)));
  const [anyWh] = wh ? [wh] : await db.select().from(schema.warehouses).where(and(eq(schema.warehouses.orgId, orgId), eq(schema.warehouses.active, true)));
  if (!anyWh) return { error: "Add a pickup warehouse first — rates depend on where you ship from." };
  const origin = anyWh.pincode;
  const zones = (await getSetting("price_list_zones_v2", DEFAULT_ZONES)).value
    .map((z) => ({ ...z, dest: z.pin === "state" ? withinStatePin(origin) : z.pin || origin }))
    .filter((z): z is typeof z & { dest: string } => !!z.dest);
  const slabs = SLABS[mode];
  const gst = await getSetting<number>("gst_bps", 1800);
  // B2C: a small parcel; B2B: a carton whose volume stays under its weight (so the slab weight is charged)
  const pkg = (g: number) => mode === "B2C"
    ? [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: g }]
    : [{ count: 1, lengthMm: 400, breadthMm: 400, heightMm: 400, actualWeightGrams: g }];
  const rows = new Map<string, PriceRow>();
  const rowFor = (o: { carrierCode: string; carrierName: string; serviceName: string; mode: string; etaDays?: number }) => {
    const k = `${o.carrierCode}|${o.serviceName}`;
    let r = rows.get(k);
    if (!r) { r = { carrierCode: o.carrierCode, carrierName: o.carrierName, serviceName: o.serviceName, mode: o.mode, zones: {}, flat: {}, codFee: null, eta: o.etaDays ?? null }; rows.set(k, r); }
    return r;
  };

  for (const z of zones) {
    const results = await Promise.all(slabs.map((g) => getQuotes({ mode, originPincode: origin, destinationPincode: z.dest, paymentType: "prepaid", declaredValue: 100_000, direction: "forward", packages: pkg(g) }, orgId, { persist: false, flat: false, plan: previewPlan })));
    results.forEach(({ offers }, i) => {
      for (const o of offers) {
        const r = rowFor(o);
        const rto = rtoOf(o.lines, o.gstBps);
        const fwdCost = Math.round((o.costPreTax * (10_000 + o.gstBps)) / 10_000);
        (r.zones[z.zone] ??= {})[slabs[i]] = { fwd: o.total, fwdCost, rto: rto.sell, rtoCost: rto.cost };
      }
    });
    // COD charge per courier, shown like "₹30 or 1.5%": the flat minimum from a small COD order (₹100) and the
    // percentage from a large one (₹20,000), when the fee grows with the amount. First zone is enough.
    if (z === zones[0]) {
      const codFees = async (codPaise: number) => {
        const { offers: cod } = await getQuotes({ mode, originPincode: origin, destinationPincode: z.dest, paymentType: "cod", codAmount: codPaise, declaredValue: codPaise, direction: "forward", packages: pkg(slabs[0]) }, orgId, { persist: false, flat: false, plan: previewPlan });
        return new Map(cod.map((o) => [`${o.carrierCode}|${o.serviceName}`, o.lines.filter((l) => l.code === "cod_fee").reduce((t, l) => t + l.sellPreTax, 0)]));
      };
      const [small, large] = await Promise.all([codFees(10_000), codFees(2_000_000)]);
      for (const [k, flat] of small) {
        const r = rows.get(k);
        if (!r) continue;
        const big = large.get(k) ?? 0;
        r.codFee = flat || null;
        r.codPct = big > flat + 100 ? Math.round((big / 2_000_000) * 10_000) / 100 : null;
      }
    }
  }

  const { mix, fromOrders } = await zoneMix(orgId, origin);
  for (const r of rows.values()) {
    for (const g of slabs) {
      const cells = Object.entries(r.zones).flatMap(([zone, c]) => (c[g] ? [{ zone: zone as Zone, sell: c[g].fwd, cost: c[g].fwdCost }] : []));
      const f = flatRate(cells, mix);
      if (f) r.flat[g] = f;
    }
  }

  // every cell above is priced per provider (client's own % → provider default → global); this is the headline figure
  const markupRows = await loadMarkupRows();
  const m = nonKyc ?? pickMarkup(markupRows, "shipmozo", mode, previewPlan ? null : orgId, new Date(), plan);
  const ov = !previewPlan && hasClientMarkup(markupRows, orgId) ? markupRows.filter((o) => o.orgId === orgId && !o.clearedAt).sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())[0] : undefined;
  const list: PriceList = {
    mode, generatedAt: new Date().toISOString(), origin, zones: zones.map(({ zone, label, dest }) => ({ zone, label, pin: dest })), slabs,
    rows: [...rows.values()].sort((a, b) => a.carrierName.localeCompare(b.carrierName) || a.serviceName.localeCompare(b.serviceName)),
    markupPct: m.bps / 100, personalized: !nonKyc && !!ov, nonKyc: !!nonKyc, effectiveFrom: ov ? ov.effectiveFrom.toISOString() : null,
    gstPct: gst.value / 100, zoneMix: mix, mixFromOrders: fromOrders, v: LIST_VERSION,
    planLabel: plan ? PLAN_LABEL[plan.plan] : undefined, planTag, preview: !!previewPlan,
  };
  await saveOrgSetting(orgId, "price_list_cache", { ...cache, generatedAt: undefined, [slot]: list });
  return list;
}
