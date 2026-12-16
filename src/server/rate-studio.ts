import "server-only";
import { and, eq, gte, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { audit } from "@/server/audit";
import { orgSetting, saveOrgSetting } from "@/server/couriers";
import { getQuotes, getSetting, loadMarkupRows, partnerPickOn } from "@/server/quotes/service";
import { ALL_ELIGIBLE_COMPONENT_RULES, CLIENT_MARGIN_PROVIDERS, GLOBAL_MARKUP_KEY, type MarkupRow, type ProviderQuote, pickMarkup, priceQuote, withBaseUplift } from "@/server/pricing/engine";
import { DEFAULT_ZONES, SLABS, type ChartMode, zoneMix } from "@/server/price-list";
import { saveClientMargins } from "@/server/pricing/rules";
import { DEFAULT_ZONE_MIX, type Zone, flatRate, isMetroPin, rtoOf, zoneSamplePins } from "@/lib/rate-chart";
import { carrierKey } from "@/lib/carrier-key";
import { serviceClass } from "@/lib/partner-pick";
import { isFeaturedProvider } from "@/lib/featured";
import { type MarginTable, type RtoCoverConfig, DEFAULT_RTO_COVER, adjustedMargins, netRate, suggestCoverBps } from "@/lib/rate-studio";

/**
 * Rate Chart Studio (Admin → Rate Charts). One live snapshot of courier COSTS per pickup PIN (+ client) and mode,
 * then every margin the owner tries is priced instantly from it with the booking engine itself (priceQuote,
 * pickMarkup, withBaseUplift) — no new courier calls, and exactly the prices booking gives once the margins are
 * activated on the client (they are saved as the client's own margins, the same lookup).
 */

const SNAP_VERSION = 5; // 5: NCR is one city (zone A), zone B = the region around it; 4: no zone C from a non-metro pickup; 3: zone B label "within state / region"; 2: backup sample PINs per zone (every courier shows every zone it serves)
const SNAP_TTL_MS = 12 * 3600_000;
/** Backup-PIN rounds start only within this time, so loading the live rates stays inside the page's 120 s limit. */
const LOAD_BUDGET_MS = 60_000;
/** Fake client id used to run the client-margin lookup on a margin table that is not saved yet. */
const PREVIEW_ORG = "__rate_studio__";

interface SnapRow {
  key: string; adapter: string; carrierCode: string; carrierName: string; serviceName: string; eta: number | null;
  /** zone → slab grams → the courier's cost quote (pre-tax components) */
  cells: Record<string, Record<number, ProviderQuote>>;
  /** COD quotes for a small (₹100) and a large (₹20,000) COD order, first zone, first slab: for "₹30 or 1.5%". */
  codSmall?: ProviderQuote; codLarge?: ProviderQuote;
}
export interface StudioSnapshot {
  v: number; mode: ChartMode; origin: string; orgId: string | null; fetchedAt: string; gstBps: number;
  /** pin: the zone's main sample PIN; pins: it and the backups asked for couriers that do not serve it */
  zones: Array<{ zone: string; label: string; pin: string; pins?: string[] }>; slabs: number[];
  mix: Record<Zone, number>; mixFromOrders: boolean;
  rows: SnapRow[];
}

const snapKey = (mode: ChartMode, origin: string, orgId: string | null) => `rate_studio:${mode}:${origin}:${orgId ?? "-"}`;

/** Cost-only copy of a priced offer: its pre-tax cost lines, as a provider quote the engine can price again. */
function costQuote(o: { carrierCode: string; carrierName: string; serviceName: string; mode: "B2C" | "B2B"; etaDays?: number; chargeableWeightGrams: number; lines: Array<{ code: ProviderQuote["components"][number]["code"]; label: string; costPreTax: number }> }, adapter: string): ProviderQuote {
  return {
    provider: adapter, carrierCode: o.carrierCode, carrierName: o.carrierName, serviceName: o.serviceName, mode: o.mode, etaDays: o.etaDays,
    components: o.lines.map((l) => ({ code: l.code, label: l.label, amount: l.costPreTax })), taxInclusive: false, taxRateBps: 0, chargeableWeightGrams: o.chargeableWeightGrams,
  };
}

export async function readSnapshot(mode: ChartMode, origin: string, orgId: string | null): Promise<StudioSnapshot | null> {
  const s = (await getSetting<StudioSnapshot | null>(snapKey(mode, origin, orgId), null)).value;
  return s && s.v === SNAP_VERSION && Date.now() - new Date(s.fetchedAt).getTime() < SNAP_TTL_MS ? s : null;
}

/**
 * Ask every courier once for this pickup PIN (and client: their couriers, pilots and zone mix) — 5 zones × the slabs,
 * prepaid, plus two COD quotes. Costs only; saved for 12 h. Takes up to a minute.
 */
export async function loadSnapshot(mode: ChartMode, origin: string, orgId: string | null): Promise<StudioSnapshot | { error: string }> {
  if (!/^[1-9]\d{5}$/.test(origin)) return { error: "Enter a 6-digit pickup PIN code." };
  // every zone A-E is a column (owner 2026-12-08), except zone C (metro to metro) from a non-metro pickup: no lane is in it
  const zones = (await getSetting("price_list_zones_v2", DEFAULT_ZONES)).value
    .filter((z) => z.zone !== "C" || isMetroPin(origin))
    .map((z) => { const pins = zoneSamplePins(origin, z.zone as Zone, z.pin === "state" ? undefined : z.pin); return { zone: z.zone, label: z.zone === "B" && z.label === "Within state" ? "Within state / region" : z.label, pin: pins[0] ?? "", pins }; }); // no sample PIN = "-"
  const slabs = SLABS[mode];
  const gst = (await getSetting<number>("gst_bps", 1800)).value;
  const pkg = (g: number) => mode === "B2C"
    ? [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: g }]
    : [{ count: 1, lengthMm: 400, breadthMm: 400, heightMm: 400, actualWeightGrams: g }];
  const db = await getDb();
  const accts = new Map((await db.select({ id: schema.providerAccounts.id, adapter: schema.providerAccounts.adapter }).from(schema.providerAccounts)).map((a) => [a.id, a.adapter]));
  const rows = new Map<string, SnapRow>();
  // markupBps 0: the offer lines carry the courier's own cost (costPreTax); the margin is put on later
  const ask = (dest: string, g: number, cod?: number) => getQuotes({ mode, originPincode: origin, destinationPincode: dest, paymentType: cod ? "cod" : "prepaid", ...(cod ? { codAmount: cod } : {}), declaredValue: cod ?? 100_000, direction: "forward", packages: pkg(g) }, orgId, { persist: false, flat: false, markupBps: 0, partnerPick: false });
  const put = (zone: string, results: Array<{ offers: Awaited<ReturnType<typeof ask>>["offers"] }>, need?: Set<string>) => results.forEach(({ offers }, i) => {
    for (const o of offers) {
      if (need && !need.has(`${carrierKey(o.carrierCode)}|${slabs[i]}`)) continue; // a backup PIN fills only a courier's gaps
      const adapter = accts.get(o.providerAccountId) ?? o.pricingSource;
      const key = `${o.carrierCode}|${o.serviceName}`;
      let r = rows.get(key);
      if (!r) { r = { key, adapter, carrierCode: o.carrierCode, carrierName: o.carrierName, serviceName: o.serviceName, eta: o.etaDays ?? null, cells: {} }; rows.set(key, r); }
      (r.cells[zone] ??= {})[slabs[i]] = costQuote(o, adapter);
    }
  });
  // at most 10 courier rate checks at a time; backups stop after LOAD_BUDGET_MS so loading stays inside the page limit
  const started = Date.now();
  let running = 0; const queue: Array<() => void> = [];
  const limited = <T,>(fn: () => Promise<T>) => new Promise<T>((resolve, reject) => {
    const go = () => { running++; fn().then(resolve, reject).finally(() => { running--; queue.shift()?.(); }); };
    if (running < 10) go(); else queue.push(go);
  });
  const askAll = (pin: string) => Promise.all(slabs.map((g) => limited(() => ask(pin, g))));
  const first = zones[0];
  const [firstPass, cod] = await Promise.all([
    Promise.all(zones.map((z) => (z.pin ? askAll(z.pin) : Promise.resolve(null)))),
    first?.pin ? Promise.all([limited(() => ask(first.pin, slabs[0], 10_000)), limited(() => ask(first.pin, slabs[0], 2_000_000))]) : Promise.resolve(null),
  ]);
  zones.forEach((z, i) => { const res = firstPass[i]; if (res) put(z.zone, res); });
  if (cod) {
    const [small, large] = cod;
    for (const o of small.offers) { const r = rows.get(`${o.carrierCode}|${o.serviceName}`); if (r) r.codSmall = costQuote(o, r.adapter); }
    for (const o of large.offers) { const r = rows.get(`${o.carrierCode}|${o.serviceName}`); if (r) r.codLarge = costQuote(o, r.adapter); }
  }
  // owner 2026-12-08: no courier left blank in a zone just because it skips one sample PIN — ask the zone's backups
  // for the courier + weight pairs it quotes in another zone but has no price for in this one (all zones together)
  const gaps = (zone: string) => {
    const have = new Set<string>(), want = new Set<string>();
    for (const r of rows.values()) for (const [z, bySlab] of Object.entries(r.cells)) for (const g of Object.keys(bySlab)) (z === zone ? have : want).add(`${carrierKey(r.carrierCode)}|${g}`);
    return new Set([...want].filter((k) => !have.has(k)));
  };
  for (let round = 1; round <= 3 && Date.now() - started < LOAD_BUDGET_MS; round++) {
    const asks = zones.map((z) => ({ z, pin: z.pins?.[round], need: gaps(z.zone) })).filter((x) => x.pin && x.need.size);
    if (!asks.length) break;
    const results = await Promise.all(asks.map((x) => askAll(x.pin!)));
    asks.forEach((x, i) => put(x.z.zone, results[i], x.need));
  }
  if (!rows.size) return { error: `No courier quoted from PIN ${origin} right now. Check the PIN, or try again in a few minutes.` };
  const m0 = orgId ? await zoneMix(orgId, origin) : { mix: (await getSetting<Record<Zone, number>>("price_list_zone_mix", DEFAULT_ZONE_MIX)).value, fromOrders: false };
  // no zone C from a non-metro pickup: its share of the mix goes to D (rest of India), where those metros are
  const m = isMetroPin(origin) ? m0 : { ...m0, mix: { ...m0.mix, C: 0, D: (m0.mix.D ?? 0) + (m0.mix.C ?? 0) } };
  const snap: StudioSnapshot = {
    v: SNAP_VERSION, mode, origin, orgId, fetchedAt: new Date().toISOString(), gstBps: gst, zones, slabs, mix: m.mix, mixFromOrders: m.fromOrders,
    rows: [...rows.values()].sort((a, b) => a.carrierName.localeCompare(b.carrierName) || a.serviceName.localeCompare(b.serviceName)),
  };
  await db.insert(schema.pricingSettings).values({ key: snapKey(mode, origin, orgId), value: snap })
    .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: snap, updatedAt: new Date() } });
  return snap;
}

/** Today's default margin per client-margin key (Admin → Pricing provider defaults; "*" = global default). */
export async function defaultMarginTable(rows?: MarkupRow[]): Promise<MarginTable> {
  const r = rows ?? (await loadMarkupRows());
  const out: MarginTable = { [GLOBAL_MARKUP_KEY]: pickMarkup(r, "__other__", "B2C", null).bps };
  for (const p of CLIENT_MARGIN_PROVIDERS) out[p.key] = pickMarkup(r, p.adapter, p.mode, null).bps;
  return out;
}

/** The markup booking would use for this courier once the table is the client's own margins (same lookup). */
function markupFor(table: MarginTable, adapter: string, mode: "B2C" | "B2B") {
  const synth: MarkupRow[] = Object.entries(table).map(([provider, bps]) => ({ id: `studio:${provider}`, provider, orgId: PREVIEW_ORG, bps, version: 1, effectiveFrom: new Date(0) }));
  return withBaseUplift(adapter, pickMarkup(synth, adapter, mode, PREVIEW_ORG), mode);
}

/** One weight × zone in the studio, paise incl. GST. net = Forward + RTO cover price. */
export interface StudioCell { fwd: number; fwdCost: number; rto: number; rtoCost: number; net: number }
export interface StudioRow {
  carrierCode: string; carrierName: string; serviceName: string; adapter: string; marginPct: number;
  cells: Record<string, Record<number, StudioCell>>;
  flat: Record<number, { flat: number; average: number; floor: number }>;
  codFee: number | null; codPct: number | null;
}
export interface StudioCheck { cells: number; minFwdProfit: number; minRtoProfit: number; minFlatProfit: number; belowCost: number }
export interface StudioChart { snap: StudioSnapshot; table: MarginTable; cover: RtoCoverConfig; rows: StudioRow[]; check: StudioCheck; /** Admin → Pricing → Most profitable partner (false = off). */ partnerPick?: boolean }

/** Price the whole snapshot at a margin table — the booking engine, cell by cell. */
/** Which price a client chart shows: forward, Forward + RTO net, RTO, or the all-India flat rate. */
/** fwdCost / rtoCost: Vishwaship's own cost (no margin) — the admin cost sheet. */
export type CheapMetric = "fwd" | "net" | "rto" | "flat" | "fwdCost" | "rtoCost";
/** One courier (Delhivery, Xpressbees, Amazon Shipping …) with its lowest price per zone and weight across all its services. */
export interface CourierRow {
  carrierName: string; services: string[]; marginPct: { min: number; max: number };
  cells: Record<string, Record<number, StudioCell & { service: string; adapter: string }>>;
  flat: Record<number, { flat: number; average: number; floor: number; service: string }>;
  codFee: number | null; codPct: number | null;
}

/**
 * Owner 2026-12-07: the client PDFs show one row per courier, not every service ("Delhivery Surface", "Delhivery
 * Express", three Amazon rows …). Each zone × weight takes the lowest price of that courier's services for the chart's
 * own figure (forward, net or RTO; flat per weight). Every figure is a real, bookable service's price, so it is never
 * below cost; the client books that service at that price.
 */
export function cheapestByCourier(rows: StudioRow[], metric: CheapMetric, partnerPick: boolean | undefined = true): CourierRow[] {
  const groups = new Map<string, StudioRow[]>();
  for (const r of rows) { const k = carrierKey(r.carrierCode); groups.set(k, [...(groups.get(k) ?? []), r]); }
  const pick = (c: StudioCell) => (metric === "rto" ? c.rto : metric === "net" ? c.net : metric === "fwdCost" ? c.fwdCost : metric === "rtoCost" ? c.rtoCost : c.fwd);
  // Owner 2026-12-11 (src/lib/partner-pick.ts): the same service from two partners → only the more profitable one may
  // set a client price, exactly as booking and the calculators show it. The admin cost sheets keep every partner.
  const profitPick = partnerPick && metric !== "fwdCost" && metric !== "rtoCost";
  const winners = (cands: Array<{ r: StudioRow; g: number; profit: number; price: number }>) => {
    if (!profitPick) return cands;
    const byClass = new Map<string, typeof cands>();
    for (const x of cands) {
      const k = serviceClass({ carrierCode: x.r.carrierCode, carrierName: x.r.carrierName, serviceName: x.r.serviceName, mode: "chart", chargeableWeightGrams: x.g, sellingSubtotal: 0, costPreTax: 0, total: 0 });
      byClass.set(k, [...(byClass.get(k) ?? []), x]);
    }
    return [...byClass.values()].flatMap((cl) => {
      if (new Set(cl.map((x) => x.r.adapter)).size < 2) return cl;
      const best = [...cl].sort((a, b) => b.profit - a.profit || Number(!isFeaturedProvider(a.r.adapter)) - Number(!isFeaturedProvider(b.r.adapter)) || a.price - b.price)[0];
      return cl.filter((x) => x.r.adapter === best.r.adapter);
    });
  };
  return [...groups.values()].map((rs) => {
    const cells: CourierRow["cells"] = {};
    const flat: CourierRow["flat"] = {};
    const zones = new Set(rs.flatMap((r) => Object.keys(r.cells)));
    for (const zone of zones) {
      const slabs = new Set(rs.flatMap((r) => Object.keys(r.cells[zone] ?? {}).map(Number)));
      for (const g of slabs) {
        const cands = rs.flatMap((r) => { const c = r.cells[zone]?.[g]; return c ? [{ r, g, c, profit: c.fwd - c.fwdCost, price: c.fwd }] : []; });
        for (const x of winners(cands) as typeof cands) {
          const cur = cells[zone]?.[g];
          if (!cur || pick(x.c) < pick(cur)) (cells[zone] ??= {})[g] = { ...x.c, service: x.r.serviceName, adapter: x.r.adapter };
        }
      }
    }
    const flatSlabs = new Set(rs.flatMap((r) => Object.keys(r.flat).map(Number)));
    for (const g of flatSlabs) {
      const cands = rs.flatMap((r) => { const f = r.flat[g]; return f ? [{ r, g, f, profit: f.flat - f.floor, price: f.flat }] : []; });
      for (const x of winners(cands) as typeof cands) { const cur = flat[g]; if (!cur || x.f.flat < cur.flat) flat[g] = { ...x.f, service: x.r.serviceName }; }
    }
    const cod = rs.filter((r) => r.codFee != null).sort((a, b) => a.codFee! - b.codFee!)[0];
    const m = rs.map((r) => r.marginPct);
    return { carrierName: rs[0].carrierName, services: rs.map((r) => r.serviceName), marginPct: { min: Math.min(...m), max: Math.max(...m) }, cells, flat, codFee: cod?.codFee ?? null, codPct: cod?.codPct ?? null };
  }).sort((a, b) => a.carrierName.localeCompare(b.carrierName));
}

export function priceSnapshot(snap: StudioSnapshot, table: MarginTable, cover: RtoCoverConfig): StudioChart {
  const opts = { gstBps: snap.gstBps, componentRules: ALL_ELIGIBLE_COMPONENT_RULES, componentRulesVersion: 2 };
  const check: StudioCheck = { cells: 0, minFwdProfit: Infinity, minRtoProfit: Infinity, minFlatProfit: Infinity, belowCost: 0 };
  const withGst = (x: number) => Math.round((x * (10_000 + snap.gstBps)) / 10_000);
  const rows: StudioRow[] = snap.rows.map((r) => {
    const mk = markupFor(table, r.adapter, snap.mode);
    const cells: StudioRow["cells"] = {};
    for (const [zone, bySlab] of Object.entries(r.cells)) {
      for (const [g, q] of Object.entries(bySlab)) {
        const p = priceQuote(q, mk, opts);
        const rto = rtoOf(p.lines, p.gstBps);
        const fwdCost = withGst(p.costPreTax);
        const c: StudioCell = { fwd: p.total, fwdCost, rto: rto.sell, rtoCost: rto.cost, net: netRate(p.total, rto.cost, cover) };
        (cells[zone] ??= {})[Number(g)] = c;
        check.cells++;
        check.minFwdProfit = Math.min(check.minFwdProfit, c.fwd - c.fwdCost);
        check.minRtoProfit = Math.min(check.minRtoProfit, c.rto - c.rtoCost);
        if (c.fwd < c.fwdCost || c.rto < c.rtoCost) check.belowCost++;
      }
    }
    const flat: StudioRow["flat"] = {};
    for (const g of snap.slabs) {
      const f = flatRate(Object.entries(cells).flatMap(([zone, c]) => (c[g] ? [{ zone: zone as Zone, sell: c[g].fwd, cost: c[g].fwdCost }] : [])), snap.mix);
      if (f) { flat[g] = f; check.minFlatProfit = Math.min(check.minFlatProfit, f.flat - f.floor); }
    }
    const codOf = (q?: ProviderQuote) => (q ? priceQuote(q, mk, opts).lines.filter((l) => l.code === "cod_fee").reduce((t, l) => t + l.sellPreTax, 0) : 0);
    const small = codOf(r.codSmall), big = codOf(r.codLarge);
    return {
      carrierCode: r.carrierCode, carrierName: r.carrierName, serviceName: r.serviceName, adapter: r.adapter, marginPct: (mk.marginBps ?? mk.bps) / 100, cells, flat,
      codFee: small || null, codPct: big > small + 100 ? Math.round((big / 2_000_000) * 10_000) / 100 : null,
    };
  });
  for (const k of ["minFwdProfit", "minRtoProfit", "minFlatProfit"] as const) if (!Number.isFinite(check[k])) check[k] = 0;
  return { snap, table, cover, rows, check };
}

export async function studioChart(mode: ChartMode, origin: string, orgId: string | null, adjBps: number, cover: RtoCoverConfig) {
  const snap = await readSnapshot(mode, origin, orgId);
  if (!snap) return null;
  return { ...priceSnapshot(snap, adjustedMargins(await defaultMarginTable(), adjBps), cover), partnerPick: await partnerPickOn(orgId) };
}

/** The client's RTO rate (returns ÷ delivered + returned) over the last 90 days, or null below 20 finished shipments. */
export async function clientRtoRate(orgId: string): Promise<{ rateBps: number; finished: number } | null> {
  const db = await getDb();
  const since = new Date(Date.now() - 90 * 86400_000);
  const rows = await db.select({ status: schema.shipments.status }).from(schema.shipments)
    .where(and(eq(schema.shipments.orgId, orgId), eq(schema.shipments.bookingStatus, "confirmed"), gte(schema.shipments.createdAt, since))).limit(20_000);
  const finished = rows.filter((r) => r.status === "delivered" || r.status.startsWith("rto"));
  if (finished.length < 20) return null;
  const rto = finished.filter((r) => r.status.startsWith("rto")).length;
  return { rateBps: Math.round((rto / finished.length) * 10_000), finished: finished.length };
}

/** Returns and finished (delivered + returned) confirmed shipments of the last 90 days — one client, or everyone. */
export async function rtoCounts(orgId: string | null): Promise<{ finished: number; rto: number }> {
  const db = await getDb();
  const since = new Date(Date.now() - 90 * 86400_000);
  const [r] = await db.select({
    finished: sql<number>`count(*) filter (where ${schema.shipments.status} = 'delivered' or ${schema.shipments.status} like 'rto%')::int`,
    rto: sql<number>`count(*) filter (where ${schema.shipments.status} like 'rto%')::int`,
  }).from(schema.shipments).where(and(eq(schema.shipments.bookingStatus, "confirmed"), gte(schema.shipments.createdAt, since), ...(orgId ? [eq(schema.shipments.orgId, orgId)] : [])));
  return { finished: Number(r?.finished ?? 0), rto: Number(r?.rto ?? 0) };
}

/**
 * The fair RTO % for a client's Forward + RTO rate: their own return rate blended with the platform's (see
 * suggestCoverBps), plus any shortfall of their cover pool to recover (or less, for a large surplus).
 */
export async function suggestedCover(orgId: string | null) {
  const [own, all] = await Promise.all([orgId ? rtoCounts(orgId) : Promise.resolve({ finished: 0, rto: 0 }), rtoCounts(null)]);
  const platformBps = all.finished >= 200 ? Math.round((all.rto / all.finished) * 10_000) : null;
  const ownBps = own.finished > 0 ? Math.round((own.rto / own.finished) * 10_000) : null;
  const pool = orgId ? await (await import("@/server/rto/charges")).rtoCoverPool(orgId) : null;
  const s = suggestCoverBps({ ownBps, n: own.finished, platformBps, poolPaise: pool?.poolPaise, premiums30Paise: pool?.premiums30Paise, exposure30Paise: pool?.exposure30Paise });
  return { ...s, ownBps, finished: own.finished, platformBps, pool };
}

/** A client's Forward + RTO % is reviewed this often from their real returns. */
export const COVER_REVIEW_DAYS = 30;

/**
 * Monthly review (background, hourly check): every client on the Forward + RTO plan whose % was set 30+ days ago gets
 * the fair % again — their real returns, plus any shortfall of the pool. The cover margin they were given stays.
 */
export async function reviewRtoCovers(now = new Date()) {
  const db = await getDb();
  const rows = await db.select().from(schema.orgSettings).where(and(eq(schema.orgSettings.key, "rto_cover"), sql`(${schema.orgSettings.value}->>'enabled')::boolean is true`));
  let changed = 0;
  for (const r of rows) {
    const v = r.value as { enabled: boolean; coverBps?: number; marginBps?: number; at?: string; reviewedAt?: string; auto?: boolean };
    if (v.auto === false) continue;
    const last = Date.parse(v.reviewedAt ?? v.at ?? "");
    if (Number.isFinite(last) && now.getTime() - last < COVER_REVIEW_DAYS * 86400_000) continue;
    const sug = await suggestedCover(r.orgId);
    const next = { ...v, coverBps: sug.coverBps, reviewedAt: now.toISOString() };
    await saveOrgSetting(r.orgId, "rto_cover", next);
    if (sug.coverBps !== v.coverBps) {
      changed++;
      await saveOrgSetting(r.orgId, "price_list_cache", {});
      await audit({ actorKind: "system", orgId: r.orgId, action: "pricing.rto_cover_reviewed", details: { from: v.coverBps ?? null, to: sug.coverBps, ownBps: sug.ownBps, finished: sug.finished, platformBps: sug.platformBps, recoveryBps: sug.recoveryBps, poolPaise: sug.pool?.poolPaise ?? null } });
    }
  }
  return { checked: rows.length, changed };
}

/** What the client has active today: own margins, Flat plan, Forward + RTO plan. */
export async function clientRateState(orgId: string) {
  const db = await getDb();
  const [own, flatPlan, cover, studio] = await Promise.all([
    db.select().from(schema.markupRules).where(and(eq(schema.markupRules.orgId, orgId), isNull(schema.markupRules.clearedAt))),
    orgSetting<{ enabled?: boolean }>(orgId, "flat_plan"),
    orgSetting<{ enabled?: boolean } & Partial<RtoCoverConfig> & { adjBps?: number; at?: string }>(orgId, "rto_cover"),
    orgSetting<{ adjBps: number; at: string; origin: string }>(orgId, "rate_studio"),
  ]);
  const flat = !!flatPlan?.enabled;
  return { ownMargins: Object.fromEntries(own.map((r) => [r.provider, r.bps])), flat, cover: cover?.enabled ? cover : null, studio };
}

/**
 * Switch the studio's prices on for a client: the margin table becomes their own margins (every key, other own keys
 * cleared, so nothing older wins), Flat plan and Forward + RTO plan on or off. Their Rate Chart cache is rebuilt.
 */
export async function activateStudioRates(orgId: string, a: { adjBps: number; flat: boolean; cover: RtoCoverConfig | null; origin: string }, actorUserId: string) {
  const db = await getDb();
  const table = adjustedMargins(await defaultMarginTable(), a.adjBps);
  const active = await db.select({ provider: schema.markupRules.provider }).from(schema.markupRules).where(and(eq(schema.markupRules.orgId, orgId), isNull(schema.markupRules.clearedAt)));
  const stale = [...new Set(active.map((r) => r.provider))].filter((k) => !(k in table));
  const changed = await saveClientMargins(orgId, [...Object.entries(table).map(([key, bps]) => ({ key, bps })), ...stale.map((key) => ({ key, bps: null }))], actorUserId);
  const at = new Date().toISOString();
  await saveOrgSetting(orgId, "flat_plan", { enabled: a.flat, at }, actorUserId);
  await saveOrgSetting(orgId, "rto_cover", a.cover ? { enabled: true, ...a.cover, at, reviewedAt: at } : { enabled: false, at }, actorUserId);
  await saveOrgSetting(orgId, "rate_studio", { adjBps: a.adjBps, origin: a.origin, at, by: actorUserId }, actorUserId);
  await saveOrgSetting(orgId, "price_list_cache", {});
  await audit({ actorUserId, actorKind: "staff", orgId, action: "pricing.rate_studio_activated", details: { adjBps: a.adjBps, table, changed, flat: a.flat, cover: a.cover, origin: a.origin } });
  // the Flat prices come from the client's B2C Rate Chart: build it now so bookings use it
  void (await import("@/server/price-list")).priceList(orgId, true, "B2C").catch((e) => console.error("[rate-studio] rate chart", (e as Error).message));
  return { table, changed };
}

/**
 * Does this client's account price at exactly the chart's margins? True only when their own margin for every key equals
 * the table (own margins beat plans and defaults at booking), so the PDF figures are the figures they will see.
 */
export async function accountMatch(orgId: string, adjBps: number): Promise<{ match: boolean; differ: string[] }> {
  const [defaults, { ownMargins }] = await Promise.all([defaultMarginTable(), clientRateState(orgId)]);
  return matchMargins(defaults, ownMargins, adjBps);
}
function matchMargins(defaults: Record<string, number>, ownMargins: Record<string, number>, adjBps: number): { match: boolean; differ: string[] } {
  const table = adjustedMargins(defaults, adjBps);
  // what the account is charged now: its own % for the provider, else its one % for all, else the default
  const charged = (k: string) => ownMargins[k] ?? ownMargins[GLOBAL_MARKUP_KEY] ?? defaults[k];
  const differ = Object.entries(table).filter(([k, bps]) => charged(k) !== bps).map(([k]) => (k === GLOBAL_MARKUP_KEY ? "others" : k));
  return { match: differ.length === 0, differ };
}

/**
 * Accounts whose prices are not the default chart's (owner 2026-12-08: the default PDF = every account's booking and
 * calculator, unless rates were activated for that account): own margins that differ from today's defaults, Flat plan
 * or Forward + RTO plan. `activated` = set from Rate Charts on purpose; otherwise an older leftover.
 */
export async function accountsOffDefault(): Promise<Array<{ orgId: string; name: string; differ: string[]; own: Record<string, number>; flat: boolean; cover: boolean; activated: { adjBps: number; at: string } | null }>> {
  const db = await getDb();
  // 4 queries for all customers together (2026-12-17: it was 9 per customer, so the page took longer with every sign-up)
  const [customers, defaults, rules, settings] = await Promise.all([
    studioCustomers(), defaultMarginTable(),
    db.select({ orgId: schema.markupRules.orgId, provider: schema.markupRules.provider, bps: schema.markupRules.bps }).from(schema.markupRules).where(and(isNotNull(schema.markupRules.orgId), isNull(schema.markupRules.clearedAt))),
    db.select({ orgId: schema.orgSettings.orgId, key: schema.orgSettings.key, value: schema.orgSettings.value }).from(schema.orgSettings).where(inArray(schema.orgSettings.key, ["flat_plan", "rto_cover", "rate_studio"])),
  ]);
  const ownBy = new Map<string, Record<string, number>>();
  for (const r of rules) ownBy.set(r.orgId!, { ...ownBy.get(r.orgId!), [r.provider]: r.bps });
  const setBy = new Map(settings.map((s) => [`${s.orgId}|${s.key}`, s.value]));
  const out = [];
  for (const c of customers) {
    const own = ownBy.get(c.id) ?? {};
    const on = (key: string) => !!(setBy.get(`${c.id}|${key}`) as { enabled?: boolean } | undefined)?.enabled;
    const flat = on("flat_plan"), cover = on("rto_cover");
    const studio = setBy.get(`${c.id}|rate_studio`) as { adjBps?: number; at: string } | undefined;
    const m = matchMargins(defaults, own, 0);
    if (m.match && !flat && !cover) continue;
    out.push({ orgId: c.id, name: c.name, differ: m.differ, own, flat, cover, activated: studio?.adjBps != null ? { adjBps: studio.adjBps, at: studio.at } : null });
  }
  return out;
}

/** Put an account back on the default prices: own margins cleared, Flat and Forward + RTO plans off. */
export async function resetToDefaultRates(orgId: string, actorUserId: string) {
  const db = await getDb();
  const active = await db.select({ provider: schema.markupRules.provider }).from(schema.markupRules).where(and(eq(schema.markupRules.orgId, orgId), isNull(schema.markupRules.clearedAt)));
  const changed = await saveClientMargins(orgId, [...new Set(active.map((r) => r.provider))].map((key) => ({ key, bps: null })), actorUserId);
  const at = new Date().toISOString();
  await saveOrgSetting(orgId, "flat_plan", { enabled: false, at }, actorUserId);
  await saveOrgSetting(orgId, "rto_cover", { enabled: false, at }, actorUserId);
  await saveOrgSetting(orgId, "rate_studio", { clearedAt: at, by: actorUserId }, actorUserId);
  await saveOrgSetting(orgId, "price_list_cache", {});
  await audit({ actorUserId, actorKind: "staff", orgId, action: "pricing.reset_to_default", details: { cleared: changed } });
  return changed;
}

/** Customers for the studio's "prepare for" list (active first, by name). */
export async function studioCustomers() {
  const db = await getDb();
  const orgs = await db.select({ id: schema.orgs.id, name: schema.orgs.businessName, status: schema.orgs.status }).from(schema.orgs).limit(3000);
  return orgs.sort((a, b) => (a.status === b.status ? a.name.localeCompare(b.name) : a.status === "active" ? -1 : 1));
}

/** Default pickup PIN of a client (their default warehouse, else any active one). */
export async function clientOrigin(orgId: string): Promise<string | null> {
  const db = await getDb();
  const whs = await db.select({ pin: schema.warehouses.pincode, def: schema.warehouses.isDefault }).from(schema.warehouses).where(and(eq(schema.warehouses.orgId, orgId), eq(schema.warehouses.active, true)));
  return (whs.find((w) => w.def) ?? whs[0])?.pin ?? null;
}

export interface StudioParams { mode: ChartMode; origin: string; orgId: string | null; adjBps: number; cover: RtoCoverConfig; preparedFor: string }

/** Page / PDF query → studio settings. adj, cover and cm are in percent ("5", "-2.5"). */
export async function parseStudioParams(sp: Record<string, string | undefined>): Promise<StudioParams & { orgName: string | null }> {
  const num = (v: string | undefined, d: number) => (v != null && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : d);
  const mode: ChartMode = sp.mode === "B2B" ? "B2B" : "B2C";
  let orgId: string | null = sp.org && /^[\w-]{3,64}$/.test(sp.org) ? sp.org : null;
  let orgName: string | null = null;
  if (orgId) {
    const db = await getDb();
    const [o] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
    if (o) orgName = o.name; else orgId = null;
  }
  const typed = (sp.origin ?? "").trim();
  const origin = /^[1-9]\d{5}$/.test(typed) ? typed : (orgId ? await clientOrigin(orgId) : null) ?? (await import("@/server/franchise-rates/live-list")).LIVE_ORIGIN.pin;
  const { validCover } = await import("@/lib/rate-studio");
  // a client whose rates were activated opens at those same rates, so the PDF shows exactly what their account shows
  const saved = orgId ? await orgSetting<{ adjBps?: number }>(orgId, "rate_studio") : null;
  const savedCover = orgId ? await orgSetting<{ enabled?: boolean; coverBps?: number; marginBps?: number }>(orgId, "rto_cover") : null;
  // no saved plan: the fair % from this client's own returns (or the platform's, for a general chart)
  const coverDef = savedCover?.enabled ? savedCover : { coverBps: (await suggestedCover(orgId)).coverBps, marginBps: DEFAULT_RTO_COVER.marginBps };
  return {
    mode, origin, orgId, orgName,
    adjBps: Math.round(Math.max(-100, Math.min(100, num(sp.adj, (saved?.adjBps ?? 0) / 100))) * 100),
    cover: validCover({ coverBps: Math.round(num(sp.cover, (coverDef.coverBps ?? DEFAULT_RTO_COVER.coverBps) / 100) * 100), marginBps: Math.round(num(sp.cm, (coverDef.marginBps ?? DEFAULT_RTO_COVER.marginBps) / 100) * 100) }),
    preparedFor: (sp.for ?? "").trim().slice(0, 80) || orgName || "Our valued client",
  };
}

/** Back to a query string (links to the PDFs and between page states). */
export function studioQuery(p: StudioParams, extra: Record<string, string> = {}) {
  return new URLSearchParams({ mode: p.mode, origin: p.origin, ...(p.orgId ? { org: p.orgId } : {}), adj: String(p.adjBps / 100), cover: String(p.cover.coverBps / 100), cm: String(p.cover.marginBps / 100), for: p.preparedFor, ...extra }).toString();
}
