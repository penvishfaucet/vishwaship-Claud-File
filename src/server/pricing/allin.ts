import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { audit } from "@/server/audit";
import { ALLIN_SLABS, ALLIN_SPEEDS, type AllinCard, type AllinConfig, type AllinSpeed, allinCost, allinCourierKey, allinSpeed, courierCell, suggestCell, validAllin } from "@/lib/allin";
import { DEFAULT_ZONE_MIX, type Zone, zoneSamplePins } from "@/lib/rate-chart";

/**
 * Flat All-in plan (owner 2026-12-18), see src/lib/allin.ts. One card for everyone (pricing setting "allin_card"),
 * switched on per account (org setting "allin_plan"). The card is worked out from live courier costs (recalcAllinCard)
 * and can be corrected by hand in Admin → Pricing; every change is audited.
 */
export const ALLIN_KEY = "allin_card";
/** Pickup the card is worked out from: Vishwaship's own city (Haridwar). Other pickups are protected per shipment. */
export const ALLIN_ORIGIN = "249403";
const ZONES: Array<{ zone: Zone; pin?: string }> = [{ zone: "A" }, { zone: "B" }, { zone: "C", pin: "400001" }, { zone: "D", pin: "302001" }, { zone: "E", pin: "781001" }];

export async function allinCard(): Promise<AllinCard> {
  const { getSetting } = await import("@/server/quotes/service");
  const v = (await getSetting<Partial<AllinCard> | null>(ALLIN_KEY, null)).value;
  const gst = (await getSetting<number>("gst_bps", 1800)).value;
  return { config: validAllin(v?.config), cells: v?.cells ?? {}, byCourier: v?.byCourier ?? {}, gstBps: v?.gstBps ?? gst, origin: v?.origin ?? ALLIN_ORIGIN, generatedAt: v?.generatedAt ?? null, by: v?.by ?? null };
}

async function writeCard(card: AllinCard, actorUserId: string, action: string, details: Record<string, unknown>) {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, ALLIN_KEY));
  if (row) await db.update(schema.pricingSettings).set({ value: card, version: row.version + 1, updatedAt: new Date() }).where(eq(schema.pricingSettings.key, ALLIN_KEY));
  else await db.insert(schema.pricingSettings).values({ key: ALLIN_KEY, value: card });
  await audit({ actorUserId, actorKind: "staff", action, targetType: "setting", targetId: ALLIN_KEY, details });
}

/**
 * Work the card out again from today's courier costs: for every zone sample and slab a live COD quote at the included
 * COD amount (so the courier's COD charge is in the cost), every partner and service; per courier and speed the
 * cheapest partner; then src/lib/allin.ts suggestCell. Saved at once (the old card is in the audit log).
 */
export async function recalcAllinCard(input: Partial<AllinConfig>, actorUserId: string): Promise<AllinCard> {
  const { getQuotes, getSetting } = await import("@/server/quotes/service");
  const old = await allinCard();
  const cfg = validAllin({ ...old.config, ...input });
  const gst = (await getSetting<number>("gst_bps", 1800)).value;
  const origin = ALLIN_ORIGIN;
  // the average is weighted by where parcels really go (owner 2026-12-18: most go to zone D, "Rest of India") — never
  // the dearest zone; from a non-metro pickup the metro-to-metro share counts as zone D (as the Rate Chart does)
  const mix0 = (await getSetting<Record<Zone, number>>("price_list_zone_mix", DEFAULT_ZONE_MIX)).value;
  const mix: Record<string, number> = { ...mix0 };
  if (!zoneSamplePins(origin, "C", "400001").length) { mix.D = (mix.D ?? 0) + (mix.C ?? 0); mix.C = 0; }
  // slab → speed → courier → zone → all-in cost
  const costs: Record<number, Record<AllinSpeed, Record<string, Record<string, number>>>> = {};
  for (const z of ZONES) {
    const dest = zoneSamplePins(origin, z.zone, z.pin)[0];
    if (!dest) continue;
    const res = await Promise.all(ALLIN_SLABS.map((g) => getQuotes({
      mode: "B2C", originPincode: origin, destinationPincode: dest, paymentType: "cod", codAmount: cfg.codCapPaise, declaredValue: cfg.codCapPaise, direction: "forward",
      packages: [{ count: 1, lengthMm: 100, breadthMm: 100, heightMm: 100, actualWeightGrams: g }],
    }, null, { persist: false, flat: false, partnerPick: false }).catch(() => ({ offers: [] }))));
    res.forEach(({ offers }, i) => {
      const slab = ALLIN_SLABS[i];
      for (const o of offers) {
        if (o.pending) continue;
        const sp = allinSpeed(o.serviceName);
        const c = allinCost(o, cfg);
        const bySpeed = (costs[slab] ??= { surface: {}, express: {} })[sp];
        const cur = (bySpeed[o.carrierName] ??= {})[z.zone];
        if (cur == null || c < cur) bySpeed[o.carrierName][z.zone] = c;
      }
    });
  }
  const cells: AllinCard["cells"] = {};
  for (const slab of ALLIN_SLABS) for (const sp of ALLIN_SPEEDS) {
    const cell = costs[slab] ? suggestCell(costs[slab][sp], mix, cfg, gst) : null;
    if (cell) (cells[String(slab)] ??= {})[sp] = cell;
  }
  // every courier its own one price for all of India (owner 2026-12-18), from its cheapest partner per zone
  const byCourier: NonNullable<AllinCard["byCourier"]> = {};
  for (const slab of ALLIN_SLABS) for (const sp of ALLIN_SPEEDS) for (const [name, zones] of Object.entries(costs[slab]?.[sp] ?? {})) {
    const cc = courierCell(zones, mix, cfg, gst);
    if (!cc) continue;
    const k = allinCourierKey(name);
    if (!k) continue;
    ((byCourier[k] ??= { name, cells: {} }).cells[String(slab)] ??= {})[sp] = cc;
  }
  // a heavier slab never costs less than a lighter one of the same courier and speed (only ever raised, never lowered)
  for (const co of Object.values(byCourier)) for (const sp of ALLIN_SPEEDS) {
    let prev = 0;
    for (const slab of ALLIN_SLABS) {
      const cc = co.cells[String(slab)]?.[sp];
      if (!cc) continue;
      if (cc.pricePaise < prev) cc.pricePaise = prev;
      prev = cc.pricePaise;
    }
  }
  for (const sp of ALLIN_SPEEDS) {
    let prev = 0;
    for (const slab of ALLIN_SLABS) {
      const c = cells[String(slab)]?.[sp];
      if (!c) continue;
      if (c.pricePaise < prev) c.pricePaise = prev;
      prev = c.pricePaise;
    }
  }
  const card: AllinCard = { config: cfg, cells, byCourier, gstBps: gst, origin, generatedAt: new Date().toISOString(), by: actorUserId };
  await writeCard(card, actorUserId, "pricing.allin_recalculated", { before: old, after: card });
  return card;
}

/** Owner's hand edits: card prices (₹ incl. GST, 0 / empty = not offered), per-courier prices (courier key → slab → speed) and settings. */
export async function saveAllinCard(prices: Record<string, Partial<Record<AllinSpeed, number | null>>>, input: Partial<AllinConfig>, actorUserId: string, courierPrices: Record<string, Record<string, Partial<Record<AllinSpeed, number | null>>>> = {}): Promise<AllinCard> {
  const old = await allinCard();
  const cells: AllinCard["cells"] = JSON.parse(JSON.stringify(old.cells));
  for (const slab of ALLIN_SLABS) for (const sp of ALLIN_SPEEDS) {
    const v = prices[String(slab)]?.[sp];
    if (v === undefined) continue;
    const paise = Math.round(Number(v) * 100);
    if (!Number.isFinite(paise) || paise <= 0) { if (cells[String(slab)]) delete cells[String(slab)][sp]; continue; }
    if (paise > 10_000_000) throw new Error("A card price must be below ₹1,00,000");
    const c = cells[String(slab)]?.[sp];
    (cells[String(slab)] ??= {})[sp] = { pricePaise: Math.ceil(paise / 100) * 100, basisCostPaise: c?.basisCostPaise ?? 0, couriers: c?.couriers ?? [], partial: c?.partial ?? [] };
  }
  const byCourier: NonNullable<AllinCard["byCourier"]> = JSON.parse(JSON.stringify(old.byCourier ?? {}));
  for (const [k, slabs] of Object.entries(courierPrices)) {
    const co = byCourier[k];
    if (!co) continue;
    for (const slab of ALLIN_SLABS) for (const sp of ALLIN_SPEEDS) {
      const v = slabs[String(slab)]?.[sp];
      if (v === undefined) continue;
      const paise = Math.round(Number(v) * 100);
      if (!Number.isFinite(paise) || paise <= 0) { if (co.cells[String(slab)]) delete co.cells[String(slab)][sp]; continue; }
      if (paise > 10_000_000) throw new Error("A card price must be below ₹1,00,000");
      const c = co.cells[String(slab)]?.[sp];
      (co.cells[String(slab)] ??= {})[sp] = { pricePaise: Math.ceil(paise / 100) * 100, basisCostPaise: c?.basisCostPaise ?? 0 };
    }
  }
  const card: AllinCard = { ...old, config: validAllin({ ...old.config, ...input }), cells, byCourier };
  await writeCard(card, actorUserId, "pricing.allin_saved", { before: old, after: card });
  return card;
}

/** Is the account on the Flat All-in plan? */
export async function allinOn(orgId: string): Promise<boolean> {
  const { orgSetting } = await import("@/server/couriers");
  return !!(await orgSetting<{ enabled?: boolean }>(orgId, "allin_plan"))?.enabled;
}

/** The card when the account is on the plan and the card has prices, else null (normal prices). */
export async function allinFor(orgId: string): Promise<AllinCard | null> {
  if (!(await allinOn(orgId))) return null;
  const card = await allinCard();
  return Object.keys(card.cells).length ? card : null;
}

export async function setAllinPlan(orgId: string, on: boolean, actorUserId: string) {
  const { saveOrgSetting } = await import("@/server/couriers");
  if (on && !Object.keys((await allinCard()).cells).length) throw new Error("Work out the Flat All-in card first (Admin → Pricing → Flat All-in plan).");
  await saveOrgSetting(orgId, "allin_plan", { enabled: on, at: new Date().toISOString(), by: actorUserId }, actorUserId);
  await audit({ actorUserId, actorKind: "staff", orgId, action: on ? "pricing.allin_on" : "pricing.allin_off", targetType: "org", targetId: orgId, details: {} });
}

/** Accounts on the plan (Admin → Pricing). */
export async function allinAccounts(): Promise<Array<{ orgId: string; name: string }>> {
  const db = await getDb();
  const rows = await db.select({ orgId: schema.orgSettings.orgId, value: schema.orgSettings.value, name: schema.orgs.businessName })
    .from(schema.orgSettings).innerJoin(schema.orgs, eq(schema.orgs.id, schema.orgSettings.orgId)).where(eq(schema.orgSettings.key, "allin_plan"));
  return rows.filter((r) => (r.value as { enabled?: boolean } | null)?.enabled).map((r) => ({ orgId: r.orgId, name: r.name ?? r.orgId }));
}
