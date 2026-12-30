import "server-only";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { cache } from "react";
import { getDb, schema } from "@/server/db/client";
import { orgSetting, saveOrgSetting } from "@/server/couriers";
import { audit } from "@/server/audit";
import { CLIENT_MARGIN_PROVIDERS, GLOBAL_MARKUP_KEY, hasClientMarkup, type MarkupRow } from "@/server/pricing/engine";
import { PLAN_KEYS, PLAN_LABEL, PLANS_BEST_FIRST, PLANS_ON, type PlanInfoView, type PlanKey, type PlanMargins, type PlanRule } from "@/lib/plans";

export { PLAN_KEYS, PLAN_LABEL, type PlanKey };

/**
 * Customer plans (owner 2026-12-03; four plans since 2026-12-04). Every rate is offered at four prices — Bronze,
 * Silver, Gold, Platinum — on the website calculator, the portal calculator and at booking; the customer picks per shipment.
 *   Platinum = the owner's per-provider margins (the old "Gold"); first 10 shipments on any recharge (min ₹500), then ₹5,000.
 *   Gold     = Platinum + 5 points on every provider (between Silver and Platinum); first 20, then ₹5,000.
 *   Silver   = Platinum + 10 points; first 30, then ₹5,000.
 *   Bronze   = Silver + 10 points; no condition (recharge any amount and ship).
 * Each booking records its plan (quotes.priced.plan) and counts toward that plan's trial. Once a plan's trial is used,
 * every wallet recharge on the account must be at least that plan's minimum (owner 2026-12-03, accountMinRecharge).
 * One recharge of the minimum (any time) activates a plan for good; Admin can set an account's plan without it
 * (setStaffPlan). The account's plan badge = its best active plan; automatic bookings (bulk, API, auto-assign) use it.
 * A client's own % (Admin → Customers → Pricing), the Flat plan and "Standard" accounts get one price, no plan choice.
 */
export interface PlansConfig {
  /** Platinum margin per provider key (CLIENT_MARGIN_PROVIDERS) and "*" for any other provider, in bps. */
  platinum: PlanMargins;
  /** Gold = Platinum + goldAddBps; Silver = Platinum + silverAddBps; Bronze = Silver + bronzeAddBps. */
  goldAddBps: number;
  silverAddBps: number;
  bronzeAddBps: number;
  /** minRechargePaise 0 = no condition (always active). */
  rules: Record<PlanKey, PlanRule>;
  launchedAt: string;
}

export const PLANS_DEFAULT: PlansConfig = {
  platinum: { [GLOBAL_MARKUP_KEY]: 500, shipmozo: 500, velocity: 2500, delhivery_b2b: 1000, delhivery_b2c: 1000, shiporax: 3000, shiprocket: 1000, shypfy: 1000, dtdc: 2000, blitzshipz: 2000, shipmozo_plus: 2000, fship: 2000, bluedart: 2000 },
  goldAddBps: 500,
  silverAddBps: 1000,
  bronzeAddBps: 1000,
  rules: {
    platinum: { trialShipments: 10, minRechargePaise: 5_000_00 },
    gold: { trialShipments: 20, minRechargePaise: 5_000_00 },
    silver: { trialShipments: 30, minRechargePaise: 5_000_00 },
    bronze: { trialShipments: 0, minRechargePaise: 0 },
  },
  launchedAt: "2026-12-02T18:30:00.000Z", // 3 Dec 2026, 00:00 IST
};

export async function plansConfig(): Promise<{ value: PlansConfig; version: number }> {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, "customer_plans"));
  let v = (row?.value ?? {}) as Partial<PlansConfig> & { gold?: PlanMargins };
  // saved before the four plans (migration 0067 moves it): the old "gold" margins and rule are Platinum's
  if (!v.platinum && v.gold) {
    const { gold, ...rest } = v;
    const rules = { ...(rest.rules ?? {}) } as Partial<Record<PlanKey, PlanRule>>;
    if (rules.gold) { rules.platinum = rules.gold; delete rules.gold; }
    v = { ...rest, platinum: gold, rules: rules as Record<PlanKey, PlanRule> };
  }
  const rules = {} as Record<PlanKey, PlanRule>;
  for (const k of PLAN_KEYS) rules[k] = { ...PLANS_DEFAULT.rules[k], ...(v.rules?.[k] ?? {}) };
  return {
    version: row?.version ?? 0,
    value: { ...PLANS_DEFAULT, ...v, platinum: { ...PLANS_DEFAULT.platinum, ...(v.platinum ?? {}) }, rules },
  };
}

/** Extra margin over Platinum for a plan, in bps. */
export function planAddBps(cfg: PlansConfig, plan: PlanKey): number {
  return plan === "platinum" ? 0 : plan === "gold" ? cfg.goldAddBps : plan === "silver" ? cfg.silverAddBps : cfg.silverAddBps + cfg.bronzeAddBps;
}

/** Margin per provider for a plan: Platinum as saved, plus the plan's step. */
export function planMargins(cfg: PlansConfig, plan: PlanKey): PlanMargins {
  const add = planAddBps(cfg, plan);
  const out: PlanMargins = {};
  for (const k of [GLOBAL_MARKUP_KEY, ...new Set(CLIENT_MARGIN_PROVIDERS.map((p) => p.adapter))]) out[k] = (cfg.platinum[k] ?? cfg.platinum[GLOBAL_MARKUP_KEY] ?? 0) + add;
  return out;
}

/** org_settings "plan": on the plans or on the old Standard prices, and plans Admin activated without a recharge. */
export type OrgPlanSetting = { mode: "plans" | "standard"; activated?: Partial<Record<PlanKey, string>>; by?: string; at?: string };
type LegacySetting = { plan?: string; activatedAt?: string | null };

async function orgPlanSetting(orgId: string): Promise<OrgPlanSetting> {
  const s = await orgSetting<OrgPlanSetting & LegacySetting>(orgId, "plan");
  if (!s) return { mode: "plans" };
  if (s.mode === "plans" || s.mode === "standard") return s;
  // first version of plans (one plan per account): "standard" stays; a staff activation carries over to that plan
  if (s.plan === "standard") return { mode: "standard" };
  const act: Partial<Record<PlanKey, string>> = {};
  const legacy = s.plan === "gold" ? "platinum" : s.plan; // the old Gold is Platinum
  if (s.activatedAt && (PLAN_KEYS as readonly string[]).includes(legacy ?? "")) act[legacy as PlanKey] = s.activatedAt;
  return { mode: "plans", activated: act };
}

export interface PlanState {
  plan: PlanKey; label: string; rule: PlanRule;
  /** Shipments booked on this plan (failed / cancelled not counted). */
  used: number;
  trialLeft: number;
  activated: boolean;
  activatedBy: "recharge" | "staff" | "no_condition" | null;
  canBook: boolean;
}
export interface PlanBook {
  /** false = one price (Standard account, client's own %, or the Flat plan): no plan choice. */
  offered: boolean;
  mode: "plans" | "standard";
  personal: boolean;
  plans: Record<PlanKey, PlanState>;
  /** The best plan already active — the account's plan badge; automatic bookings and the default choice use it. */
  defaultPlan: PlanKey;
  /** The plan Admin set for the account (null = none set: only what the customer's recharges activated). */
  staffPlan: PlanKey | null;
  bestRechargePaise: number;
}

/** Everything about one account's plans: per-plan countdown and activation. */
export const planBook = cache(async (orgId: string, rows?: MarkupRow[]): Promise<PlanBook> => {
  const db = await getDb();
  const planOf = sql<string>`${schema.quotes.priced}->>'plan'`;
  const [set, cfg, used, best, markupRows, flatPlan] = await Promise.all([orgPlanSetting(orgId), plansConfig(), db.select({ plan: planOf, n: sql<number>`count(*)::int` })
    .from(schema.shipments).innerJoin(schema.quotes, eq(schema.quotes.id, schema.shipments.quoteId))
    .where(and(eq(schema.shipments.orgId, orgId), notInArray(schema.shipments.bookingStatus, ["failed", "cancelled"]), sql`${schema.quotes.priced}->>'plan' is not null`))
    .groupBy(planOf),
    db.select({ m: sql<number>`coalesce(max(${schema.ledgerEntries.amountPaise}), 0)::bigint` }).from(schema.ledgerEntries)
      .innerJoin(schema.wallets, eq(schema.wallets.id, schema.ledgerEntries.walletId))
      .where(and(eq(schema.wallets.orgId, orgId), eq(schema.ledgerEntries.kind, "recharge_credit"))),
    rows ?? import("@/server/quotes/service").then((m) => m.loadMarkupRows()),
    orgSetting<{ enabled?: boolean }>(orgId, "flat_plan")]);
  const bestRechargePaise = Number(best[0]?.m ?? 0);
  const plans = {} as Record<PlanKey, PlanState>;
  for (const k of PLAN_KEYS) {
    const rule = cfg.value.rules[k];
    const n = used.find((u) => u.plan === k)?.n ?? 0;
    const free = rule.minRechargePaise <= 0;
    const by = free ? "no_condition" as const : set.activated?.[k] ? "staff" as const : bestRechargePaise >= rule.minRechargePaise ? "recharge" as const : null;
    const trialLeft = free ? 0 : Math.max(0, rule.trialShipments - n);
    plans[k] = { plan: k, label: PLAN_LABEL[k], rule, used: n, trialLeft, activated: !!by, activatedBy: by, canBook: !!by || trialLeft > 0 };
  }
  const personal = hasClientMarkup(markupRows, orgId);
  const flat = !!flatPlan?.enabled;
  return {
    offered: PLANS_ON && set.mode === "plans" && !personal && !flat, mode: set.mode, personal, plans, bestRechargePaise,
    defaultPlan: PLANS_BEST_FIRST.find((k) => plans[k].activated) ?? "bronze",
    staffPlan: PLANS_BEST_FIRST.find((k) => set.activated?.[k]) ?? null,
  };
});

/** Plan margins for this account's single price (null = Standard: provider defaults). A client's own % still wins in pickMarkup. */
export async function planPricing(orgId: string | null, preview?: PlanKey): Promise<{ plan: PlanKey; margins: PlanMargins; version: number } | null> {
  if (!PLANS_ON) return null; // plans switched off (owner 2026-12-04): provider defaults / the client's own %
  const cfg = await plansConfig();
  let plan: PlanKey | null = preview ?? null;
  if (!plan && orgId) {
    const set = await orgPlanSetting(orgId);
    if (set.mode === "standard") return null;
    plan = (await planBook(orgId)).defaultPlan;
  }
  if (!plan) return null;
  return { plan, margins: planMargins(cfg.value, plan), version: cfg.version };
}

/** The account's plan for its own Rate Chart and home page: its default (best active) plan, or "standard". */
export async function orgPlan(orgId: string): Promise<{ plan: PlanKey | "standard" }> {
  const set = await orgPlanSetting(orgId);
  if (!PLANS_ON) return { plan: "standard" };
  return { plan: set.mode === "standard" ? "standard" : (await planBook(orgId)).defaultPlan };
}

/** The plan badge shown on the account (profile, menu, dashboard, My Plan): null = one price (own % / Flat / Standard). */
export async function accountPlanBadge(orgId: string): Promise<PlanKey | null> {
  const b = await planBook(orgId).catch(() => null);
  return b?.offered ? b.defaultPlan : null;
}

const rupees = (p: number) => `₹${(p / 100).toLocaleString("en-IN")}`;

/** Booking gate for a quote priced on a plan: that plan's trial used and no qualifying recharge → recharge first. */
export async function planBookingGate(orgId: string, plan: PlanKey | null | undefined): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!PLANS_ON || !plan || !(PLAN_KEYS as readonly string[]).includes(plan)) return { ok: true };
  const st = (await planBook(orgId)).plans[plan];
  if (st.canBook) return { ok: true };
  return { ok: false, message: `Your ${st.rule.trialShipments} ${st.label} trial shipments are used. Recharge your wallet with ${rupees(st.rule.minRechargePaise)} or more in one recharge to keep booking at ${st.label} prices — or book this shipment on another plan.` };
}

/**
 * Smallest wallet recharge this account may make (owner 2026-12-03): after a plan's trial shipments are used (Platinum 10,
 * Gold 20, Silver 30), every recharge must be at least that plan's minimum (₹5,000). 0 = only the normal payment limits.
 */
export async function accountMinRecharge(orgId: string): Promise<{ minPaise: number; plan: PlanKey | null; message: string | null }> {
  const b = await planBook(orgId).catch(() => null);
  if (!b?.offered) return { minPaise: 0, plan: null, message: null };
  let best: PlanState | null = null;
  for (const st of Object.values(b.plans)) {
    if (st.rule.minRechargePaise <= 0 || st.rule.trialShipments <= 0 || st.used < st.rule.trialShipments) continue;
    if (!best || st.rule.minRechargePaise > best.rule.minRechargePaise) best = st;
  }
  if (!best) return { minPaise: 0, plan: null, message: null };
  return { minPaise: best.rule.minRechargePaise, plan: best.plan, message: `Your ${best.rule.trialShipments} ${best.label} trial shipments are used, so each wallet recharge must be ${rupees(best.rule.minRechargePaise)} or more.` };
}

/** Admin: put the account on the plans (Bronze / Silver / Gold / Platinum choice) or keep it on the old Standard prices. */
export async function setOrgPlanMode(orgId: string, mode: "plans" | "standard", actorUserId: string) {
  const cur = await orgPlanSetting(orgId);
  await saveOrgSetting(orgId, "plan", { ...cur, mode, by: actorUserId, at: new Date().toISOString() } satisfies OrgPlanSetting, actorUserId);
  await saveOrgSetting(orgId, "price_list_cache", {});
  await audit({ actorUserId, actorKind: "staff", orgId, action: "plan.mode", details: { from: cur.mode, to: mode } });
}

/** Admin: activate a plan without the recharge (or undo that). */
export async function setPlanActivated(orgId: string, plan: PlanKey, on: boolean, actorUserId: string) {
  const cur = await orgPlanSetting(orgId);
  const activated = { ...(cur.activated ?? {}) };
  if (on) activated[plan] = new Date().toISOString(); else delete activated[plan];
  await saveOrgSetting(orgId, "plan", { ...cur, activated } satisfies OrgPlanSetting, actorUserId);
  await saveOrgSetting(orgId, "price_list_cache", {});
  await audit({ actorUserId, actorKind: "staff", orgId, action: on ? "plan.activated_by_staff" : "plan.activation_removed", details: { plan } });
}

/**
 * Admin: set the account's plan (owner 2026-12-04). That plan is open without the recharge and becomes the account's
 * badge. Bronze = no plan set by Admin (plans the customer activates with a recharge still count). Replaces any earlier
 * Admin choice and puts a Standard account back on the plans.
 */
export async function setStaffPlan(orgId: string, plan: PlanKey, actorUserId: string) {
  const cur = await orgPlanSetting(orgId);
  const from = PLANS_BEST_FIRST.find((k) => cur.activated?.[k]) ?? null;
  const activated: Partial<Record<PlanKey, string>> = plan === "bronze" ? {} : { [plan]: new Date().toISOString() };
  await saveOrgSetting(orgId, "plan", { ...cur, mode: "plans", activated, by: actorUserId, at: new Date().toISOString() } satisfies OrgPlanSetting, actorUserId);
  await saveOrgSetting(orgId, "price_list_cache", {});
  await audit({ actorUserId, actorKind: "staff", orgId, action: "plan.set_by_staff", details: { from, to: plan, modeWas: cur.mode } });
}

export async function savePlansConfig(next: PlansConfig, actorUserId: string) {
  const db = await getDb();
  const cur = await plansConfig();
  await db.insert(schema.pricingSettings).values({ key: "customer_plans", value: next })
    .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: next, version: sql`${schema.pricingSettings.version} + 1`, updatedAt: new Date() } });
  await audit({ actorUserId, actorKind: "staff", action: "plan.config_saved", details: { old: cur.value, new: next } });
}

/** What the calculator / booking screen shows about each plan (never provider names or %). */
export type PlanInfo = PlanInfoView;
export async function planInfo(orgId: string | null, book?: PlanBook): Promise<PlanInfo> {
  const cfg = (await plansConfig()).value;
  const b = book ?? (orgId ? await planBook(orgId) : null);
  const out = {} as PlanInfo;
  for (const k of PLAN_KEYS) {
    const r = cfg.rules[k];
    const st = b?.plans[k];
    out[k] = { label: PLAN_LABEL[k], trialShipments: r.trialShipments, minRechargePaise: r.minRechargePaise, ...(st ? { used: st.used, trialLeft: st.trialLeft, activated: st.activated, canBook: st.canBook } : {}) };
  }
  return out;
}
