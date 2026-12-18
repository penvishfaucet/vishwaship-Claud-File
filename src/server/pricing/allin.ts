import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { audit } from "@/server/audit";
import { ALLIN_SLABS, ALLIN_SPEEDS, type AllinCard, type AllinConfig, type AllinSpeed, allinCardCost, allinCodFee, allinCourierKey, allinRtoCost, allinSpeed, courierCell, suggestCell, validAllin, withMargin } from "@/lib/allin";
import { DEFAULT_ZONE_MIX, type Zone, zoneSamplePins } from "@/lib/rate-chart";

/**
 * Flat plans (owner 2026-12-18), see src/lib/allin.ts. Several NAMED plans, like the price lists: each has its own
 * settings (profit %, COD included or separate, RTO included or separate …) and its own card worked out from live
 * courier costs, can be corrected by hand in Admin → Pricing, and is switched on per account (org setting
 * "allin_plan" = { enabled, planId }). Every change is audited.
 * Storage: pricing setting "allin_plans" (id → card). The first plan ("allin", "Flat All-in") used to live in
 * "allin_card" alone; it is read from there until it is saved again.
 */
export const ALLIN_KEY = "allin_card";
export const PLANS_KEY = "allin_plans";
export const FIRST_PLAN = "allin";
/** Pickup the card is worked out from: Vishwaship's own city (Haridwar). Other pickups are protected per shipment. */
export const ALLIN_ORIGIN = "249403";
const ZONES: Array<{ zone: Zone; pin?: string }> = [{ zone: "A" }, { zone: "B" }, { zone: "C", pin: "400001" }, { zone: "D", pin: "302001" }, { zone: "E", pin: "781001" }];

async function gstBps() { const { getSetting } = await import("@/server/quotes/service"); return (await getSetting<number>("gst_bps", 1800)).value; }

function normal(id: string, v: Partial<AllinCard> | null | undefined, gst: number): AllinCard {
  return { id, name: v?.name || (id === FIRST_PLAN ? "Flat All-in" : id), config: validAllin(v?.config), cells: v?.cells ?? {}, byCourier: v?.byCourier ?? {}, gstBps: v?.gstBps ?? gst, origin: v?.origin ?? ALLIN_ORIGIN, generatedAt: v?.generatedAt ?? null, by: v?.by ?? null };
}

/** Every Flat plan, oldest first (the first plan always listed). */
export async function allinPlans(): Promise<AllinCard[]> {
  const { getSetting } = await import("@/server/quotes/service");
  const gst = await gstBps();
  const all = { ...((await getSetting<Record<string, Partial<AllinCard>> | null>(PLANS_KEY, null)).value ?? {}) };
  if (!all[FIRST_PLAN]) all[FIRST_PLAN] = (await getSetting<Partial<AllinCard> | null>(ALLIN_KEY, null)).value ?? {};
  return [FIRST_PLAN, ...Object.keys(all).filter((k) => k !== FIRST_PLAN)].map((id) => normal(id, all[id], gst));
}

/** One plan's card (an empty, unnamed card for an unknown id). */
export async function allinCard(planId: string = FIRST_PLAN): Promise<AllinCard> {
  return (await allinPlans()).find((p) => p.id === planId) ?? { ...normal(planId, null, await gstBps()), name: "" };
}

async function writeCard(card: AllinCard, actorUserId: string, action: string, details: Record<string, unknown>) {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, PLANS_KEY));
  const plans: Record<string, AllinCard> = { ...((row?.value as Record<string, AllinCard> | null) ?? {}) };
  if (!plans[FIRST_PLAN] && card.id !== FIRST_PLAN) plans[FIRST_PLAN] = await allinCard(FIRST_PLAN); // keep the first plan when the store is created
  plans[card.id!] = card;
  if (row) await db.update(schema.pricingSettings).set({ value: plans, version: row.version + 1, updatedAt: new Date() }).where(eq(schema.pricingSettings.key, PLANS_KEY));
  else await db.insert(schema.pricingSettings).values({ key: PLANS_KEY, value: plans });
  await audit({ actorUserId, actorKind: "staff", action, targetType: "setting", targetId: `${PLANS_KEY}:${card.id}`, details });
}

/** New named plan with its settings; its card is worked out at once. */
export async function createAllinPlan(name: string, input: Partial<AllinConfig>, actorUserId: string): Promise<AllinCard> {
  const n = name.trim().slice(0, 60);
  if (n.length < 2) throw new Error("Give the plan a name (at least 2 letters).");
  const plans = await allinPlans();
  if (plans.some((p) => p.name!.toLowerCase() === n.toLowerCase())) throw new Error(`A Flat plan named "${n}" already exists.`);
  const id = `fp_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await writeCard(normal(id, { name: n, config: validAllin(input) }, await gstBps()), actorUserId, "pricing.allin_plan_created", { name: n, config: input });
  return recalcAllinCard(input, actorUserId, id);
}

export async function renameAllinPlan(planId: string, name: string, actorUserId: string) {
  const n = name.trim().slice(0, 60);
  if (n.length < 2) throw new Error("Give the plan a name (at least 2 letters).");
  const plans = await allinPlans();
  if (plans.some((p) => p.id !== planId && p.name!.toLowerCase() === n.toLowerCase())) throw new Error(`A Flat plan named "${n}" already exists.`);
  const card = plans.find((p) => p.id === planId);
  if (!card) throw new Error("Plan not found");
  if (card.name === n) return;
  await writeCard({ ...card, name: n }, actorUserId, "pricing.allin_plan_renamed", { from: card.name, to: n });
}

/** Delete a plan nobody is on (the first plan stays). */
export async function deleteAllinPlan(planId: string, actorUserId: string) {
  if (planId === FIRST_PLAN) throw new Error("The first Flat plan cannot be deleted - change its prices instead.");
  const on = (await allinAccounts()).filter((a) => a.planId === planId);
  if (on.length) throw new Error(`${on.length} customer(s) are on this plan - switch them to another plan first.`);
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, PLANS_KEY));
  const plans: Record<string, AllinCard> = { ...((row?.value as Record<string, AllinCard> | null) ?? {}) };
  const old = plans[planId];
  if (!row || !old) throw new Error("Plan not found");
  delete plans[planId];
  await db.update(schema.pricingSettings).set({ value: plans, version: row.version + 1, updatedAt: new Date() }).where(eq(schema.pricingSettings.key, PLANS_KEY));
  await audit({ actorUserId, actorKind: "staff", action: "pricing.allin_plan_deleted", targetType: "setting", targetId: `${PLANS_KEY}:${planId}`, details: { before: old } });
}

/**
 * Work a plan's card out again from today's courier costs: for every zone sample and slab a live COD quote at the
 * included COD amount (so the courier's COD charge is known), every partner and service; per courier and speed the
 * cheapest partner; then src/lib/allin.ts suggestCell / courierCell. With COD separate the card covers the cost
 * without the COD fee and each courier gets a flat COD charge; with RTO separate there is no RTO reserve in the price
 * and each courier gets an RTO price per slab. Saved at once (the old card is in the audit log).
 */
export async function recalcAllinCard(input: Partial<AllinConfig>, actorUserId: string, planId: string = FIRST_PLAN): Promise<AllinCard> {
  const { getQuotes, getSetting } = await import("@/server/quotes/service");
  const old = await allinCard(planId);
  if (!old.name) throw new Error("Plan not found");
  const cfg = validAllin({ ...old.config, ...input });
  const gst = await gstBps();
  const origin = ALLIN_ORIGIN;
  // the average is weighted by where parcels really go (owner 2026-12-18: most go to zone D, "Rest of India") — never
  // the dearest zone; from a non-metro pickup the metro-to-metro share counts as zone D (as the Rate Chart does)
  const mix0 = (await getSetting<Record<Zone, number>>("price_list_zone_mix", DEFAULT_ZONE_MIX)).value;
  const mix: Record<string, number> = { ...mix0 };
  if (!zoneSamplePins(origin, "C", "400001").length) { mix.D = (mix.D ?? 0) + (mix.C ?? 0); mix.C = 0; }
  // slab → speed → courier → zone → card cost / RTO cost; courier → zone → COD fee (from the cheapest partner)
  type Z = Record<string, number>;
  const costs: Record<number, Record<AllinSpeed, Record<string, Z>>> = {};
  const rto: Record<number, Record<AllinSpeed, Record<string, Z>>> = {};
  const cod: Record<string, Z> = {};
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
        const c = allinCardCost(o, cfg);
        const bySpeed = (costs[slab] ??= { surface: {}, express: {} })[sp];
        const cur = (bySpeed[o.carrierName] ??= {})[z.zone];
        if (cur == null || c < cur) {
          bySpeed[o.carrierName][z.zone] = c;
          ((rto[slab] ??= { surface: {}, express: {} })[sp][o.carrierName] ??= {})[z.zone] = allinRtoCost(o.lines);
        }
        if (slab === ALLIN_SLABS[0]) { const f = allinCodFee(o.lines); const k = (cod[o.carrierName] ??= {}); if (f > 0 && (k[z.zone] == null || f < k[z.zone])) k[z.zone] = f; }
      }
    });
  }
  const avg = (z: Z) => { const e = Object.entries(z).filter(([, c]) => c > 0); const w = e.reduce((t, [k]) => t + (mix[k] ?? 0), 0); return e.length ? (w > 0 ? e.reduce((t, [k, c]) => t + c * (mix[k] ?? 0), 0) / w : e.reduce((t, [, c]) => t + c, 0) / e.length) : 0; };
  const cells: AllinCard["cells"] = {};
  for (const slab of ALLIN_SLABS) for (const sp of ALLIN_SPEEDS) {
    const cell = costs[slab] ? suggestCell(costs[slab][sp], mix, cfg, gst) : null;
    if (cell) (cells[String(slab)] ??= {})[sp] = cell;
  }
  // every courier its own one price for all of India, from its cheapest partner per zone
  const byCourier: NonNullable<AllinCard["byCourier"]> = {};
  for (const slab of ALLIN_SLABS) for (const sp of ALLIN_SPEEDS) for (const [name, zones] of Object.entries(costs[slab]?.[sp] ?? {})) {
    const cc = courierCell(zones, mix, cfg, gst);
    const k = allinCourierKey(name);
    if (!cc || !k) continue;
    if (!cfg.includeRto) { const r = avg(rto[slab]?.[sp]?.[name] ?? {}); if (r > 0) cc.rtoPaise = withMargin(r, cfg.marginBps, gst); }
    ((byCourier[k] ??= { name, cells: {} }).cells[String(slab)] ??= {})[sp] = cc;
  }
  if (!cfg.includeCod) for (const [name, z] of Object.entries(cod)) { const c = avg(z); const co = byCourier[allinCourierKey(name)]; if (co && c > 0) co.codPaise = withMargin(c, cfg.marginBps, gst); }
  // a heavier slab never costs less than a lighter one of the same courier and speed (only ever raised, never lowered)
  const rise = (get: (slab: number) => { v: number; set: (v: number) => void } | null) => {
    let prev = 0;
    for (const slab of ALLIN_SLABS) { const x = get(slab); if (!x) continue; if (x.v < prev) x.set(prev); prev = Math.max(prev, x.v); }
  };
  for (const co of Object.values(byCourier)) for (const sp of ALLIN_SPEEDS) {
    rise((g) => { const c = co.cells[String(g)]?.[sp]; return c ? { v: c.pricePaise, set: (v) => { c.pricePaise = v; } } : null; });
    rise((g) => { const c = co.cells[String(g)]?.[sp]; return c?.rtoPaise ? { v: c.rtoPaise, set: (v) => { c.rtoPaise = v; } } : null; });
  }
  for (const sp of ALLIN_SPEEDS) rise((g) => { const c = cells[String(g)]?.[sp]; return c ? { v: c.pricePaise, set: (v) => { c.pricePaise = v; } } : null; });
  const card: AllinCard = { id: planId, name: old.name, config: cfg, cells, byCourier, gstBps: gst, origin, generatedAt: new Date().toISOString(), by: actorUserId };
  await writeCard(card, actorUserId, "pricing.allin_recalculated", { before: old, after: card });
  return card;
}

type Prices = Record<string, Partial<Record<AllinSpeed, number | null>>>;
/** Owner's hand edits: slab prices (₹ incl. GST, 0 / empty = not offered), per-courier prices (courier key → slab → speed),
 * per-courier COD charges (₹), and settings. */
export async function saveAllinCard(prices: Prices, input: Partial<AllinConfig>, actorUserId: string, courierPrices: Record<string, Prices> = {}, planId: string = FIRST_PLAN, codPrices: Record<string, number | null> = {}): Promise<AllinCard> {
  const old = await allinCard(planId);
  if (!old.name) throw new Error("Plan not found");
  const cells: AllinCard["cells"] = JSON.parse(JSON.stringify(old.cells));
  const paiseOf = (v: number | null) => { const p = Math.round(Number(v) * 100); if (v === null || !Number.isFinite(p) || p <= 0) return null; if (p > 10_000_000) throw new Error("A card price must be below ₹1,00,000"); return Math.ceil(p / 100) * 100; };
  for (const slab of ALLIN_SLABS) for (const sp of ALLIN_SPEEDS) {
    const v = prices[String(slab)]?.[sp];
    if (v === undefined) continue;
    const paise = paiseOf(v);
    if (paise == null) { if (cells[String(slab)]) delete cells[String(slab)][sp]; continue; }
    const c = cells[String(slab)]?.[sp];
    (cells[String(slab)] ??= {})[sp] = { pricePaise: paise, basisCostPaise: c?.basisCostPaise ?? 0, couriers: c?.couriers ?? [], partial: c?.partial ?? [] };
  }
  const byCourier: NonNullable<AllinCard["byCourier"]> = JSON.parse(JSON.stringify(old.byCourier ?? {}));
  for (const [k, slabs] of Object.entries(courierPrices)) {
    const co = byCourier[k];
    if (!co) continue;
    for (const slab of ALLIN_SLABS) for (const sp of ALLIN_SPEEDS) {
      const v = slabs[String(slab)]?.[sp];
      if (v === undefined) continue;
      const paise = paiseOf(v);
      if (paise == null) { if (co.cells[String(slab)]) delete co.cells[String(slab)][sp]; continue; }
      const c = co.cells[String(slab)]?.[sp];
      (co.cells[String(slab)] ??= {})[sp] = { ...c, pricePaise: paise, basisCostPaise: c?.basisCostPaise ?? 0 };
    }
  }
  for (const [k, v] of Object.entries(codPrices)) { const co = byCourier[k]; if (!co) continue; const p = paiseOf(v); if (p == null) delete co.codPaise; else co.codPaise = p; }
  const card: AllinCard = { ...old, config: validAllin({ ...old.config, ...input }), cells, byCourier };
  await writeCard(card, actorUserId, "pricing.allin_saved", { before: old, after: card });
  return card;
}

type OrgPlan = { enabled?: boolean; planId?: string };
async function orgPlan(orgId: string): Promise<OrgPlan | null> {
  const { orgSetting } = await import("@/server/couriers");
  return orgSetting<OrgPlan>(orgId, "allin_plan");
}

/** Is the account on a Flat plan? */
export async function allinOn(orgId: string): Promise<boolean> { return !!(await orgPlan(orgId))?.enabled; }
/** The account's Flat plan id (on or off): its last chosen plan, else the first. */
export async function allinPlanOf(orgId: string): Promise<string> { return (await orgPlan(orgId))?.planId || FIRST_PLAN; }

/** The account's plan card when it is on a plan that has prices, else null (normal prices). */
export async function allinFor(orgId: string): Promise<AllinCard | null> {
  const o = await orgPlan(orgId);
  if (!o?.enabled) return null;
  const card = await allinCard(o.planId || FIRST_PLAN);
  return card.name && Object.keys(card.cells).length ? card : null;
}

export async function setAllinPlan(orgId: string, on: boolean, actorUserId: string, planId?: string) {
  const { saveOrgSetting } = await import("@/server/couriers");
  const id = planId || (await allinPlanOf(orgId));
  const card = await allinCard(id);
  if (on && !card.name) throw new Error("That Flat plan no longer exists - choose another.");
  if (on && !Object.keys(card.cells).length) throw new Error("Work out the Flat plan's card first (Admin → Pricing → Flat plans).");
  await saveOrgSetting(orgId, "allin_plan", { enabled: on, planId: id, at: new Date().toISOString(), by: actorUserId }, actorUserId);
  await audit({ actorUserId, actorKind: "staff", orgId, action: on ? "pricing.allin_on" : "pricing.allin_off", targetType: "org", targetId: orgId, details: { planId: id, planName: card.name } });
}

/** Accounts on a Flat plan (Admin → Pricing). */
export async function allinAccounts(): Promise<Array<{ orgId: string; name: string; planId: string }>> {
  const db = await getDb();
  const rows = await db.select({ orgId: schema.orgSettings.orgId, value: schema.orgSettings.value, name: schema.orgs.businessName })
    .from(schema.orgSettings).innerJoin(schema.orgs, eq(schema.orgs.id, schema.orgSettings.orgId)).where(eq(schema.orgSettings.key, "allin_plan"));
  return rows.filter((r) => (r.value as OrgPlan | null)?.enabled).map((r) => ({ orgId: r.orgId, name: r.name ?? r.orgId, planId: (r.value as OrgPlan).planId || FIRST_PLAN }));
}
