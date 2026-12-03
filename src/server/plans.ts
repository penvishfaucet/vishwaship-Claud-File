import "server-only";
import { and, eq, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { orgSetting, saveOrgSetting } from "@/server/couriers";
import { audit } from "@/server/audit";
import { CLIENT_MARGIN_PROVIDERS, GLOBAL_MARKUP_KEY, hasClientMarkup, type MarkupRow } from "@/server/pricing/engine";
import { PLAN_KEYS, PLAN_LABEL, type PlanInfoView, type PlanKey, type PlanMargins, type PlanRule } from "@/lib/plans";

export { PLAN_KEYS, PLAN_LABEL, type PlanKey };

/**
 * Customer plans (owner 2026-12-03). Every rate is offered at three prices — Bronze, Silver, Gold — on the website
 * calculator, the portal calculator and at booking; the customer picks the plan per shipment.
 *   Gold   = the owner's per-provider margins;   first 10 Gold shipments on any recharge (min ₹500), then ₹5,000.
 *   Silver = Gold + 10 points on every provider; first 30 Silver shipments, then one recharge ≥ ₹5,000.
 *   Bronze = Silver + 10 points;                 no condition (recharge any amount and ship).
 * Each booking records its plan (quotes.priced.plan) and counts toward that plan's trial. Once a plan's trial is used,
 * every wallet recharge on the account must be at least that plan's minimum (owner 2026-12-03, accountMinRecharge).
 * One recharge of the minimum (any time) activates a plan for good; Admin can activate one without it. Automatic bookings (bulk, API,
 * auto-assign) use the best plan already active. A client's own % (Admin → Customers → Pricing) or Flat plan stays
 * their main price, with the three plans next to it; only an account Admin moves to "Standard" gets one price.
 */
export interface PlansConfig {
  /** Gold margin per provider key (CLIENT_MARGIN_PROVIDERS) and "*" for any other provider, in bps. */
  gold: PlanMargins;
  silverAddBps: number;
  bronzeAddBps: number;
  /** minRechargePaise 0 = no condition (always active). */
  rules: Record<PlanKey, PlanRule>;
  launchedAt: string;
}

export const PLANS_DEFAULT: PlansConfig = {
  gold: { [GLOBAL_MARKUP_KEY]: 500, shipmozo: 500, velocity: 2500, delhivery_b2b: 1000, delhivery_b2c: 1000, shiporax: 3000, shiprocket: 1000 },
  silverAddBps: 1000,
  bronzeAddBps: 1000,
  rules: {
    gold: { trialShipments: 10, minRechargePaise: 5_000_00 },
    silver: { trialShipments: 30, minRechargePaise: 5_000_00 },
    bronze: { trialShipments: 0, minRechargePaise: 0 },
  },
  launchedAt: "2026-12-02T18:30:00.000Z", // 3 Dec 2026, 00:00 IST
};

export async function plansConfig(): Promise<{ value: PlansConfig; version: number }> {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, "customer_plans"));
  const v = (row?.value ?? {}) as Partial<PlansConfig>;
  return {
    version: row?.version ?? 0,
    value: {
      ...PLANS_DEFAULT, ...v,
      gold: { ...PLANS_DEFAULT.gold, ...(v.gold ?? {}) },
      rules: { gold: { ...PLANS_DEFAULT.rules.gold, ...(v.rules?.gold ?? {}) }, silver: { ...PLANS_DEFAULT.rules.silver, ...(v.rules?.silver ?? {}) }, bronze: { ...PLANS_DEFAULT.rules.bronze, ...(v.rules?.bronze ?? {}) } },
    },
  };
}

/** Margin per provider for a plan: Gold as saved, Silver = Gold + step, Bronze = Silver + step. */
export function planMargins(cfg: PlansConfig, plan: PlanKey): PlanMargins {
  const add = plan === "gold" ? 0 : plan === "silver" ? cfg.silverAddBps : cfg.silverAddBps + cfg.bronzeAddBps;
  const out: PlanMargins = {};
  for (const k of [GLOBAL_MARKUP_KEY, ...CLIENT_MARGIN_PROVIDERS.map((p) => p.key)]) out[k] = (cfg.gold[k] ?? cfg.gold[GLOBAL_MARKUP_KEY] ?? 0) + add;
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
  if (s.activatedAt && (PLAN_KEYS as readonly string[]).includes(s.plan ?? "")) act[s.plan as PlanKey] = s.activatedAt;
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
  /** false = Standard account (one price, no plan choice). A client's own % / Flat plan keeps its price and also gets the plans. */
  offered: boolean;
  mode: "plans" | "standard";
  personal: boolean;
  flat: boolean;
  plans: Record<PlanKey, PlanState>;
  /** The best plan already active — automatic bookings and the default choice use it. */
  defaultPlan: PlanKey;
  bestRechargePaise: number;
}

const BEST_FIRST: PlanKey[] = ["gold", "silver", "bronze"];

/** Everything about one account's plans: per-plan countdown and activation. */
export async function planBook(orgId: string, rows?: MarkupRow[]): Promise<PlanBook> {
  const [set, cfg] = await Promise.all([orgPlanSetting(orgId), plansConfig()]);
  const db = await getDb();
  const planOf = sql<string>`${schema.quotes.priced}->>'plan'`;
  const used = await db.select({ plan: planOf, n: sql<number>`count(*)::int` })
    .from(schema.shipments).innerJoin(schema.quotes, eq(schema.quotes.id, schema.shipments.quoteId))
    .where(and(eq(schema.shipments.orgId, orgId), notInArray(schema.shipments.bookingStatus, ["failed", "cancelled"]), sql`${schema.quotes.priced}->>'plan' is not null`))
    .groupBy(planOf);
  const [w] = await db.select({ id: schema.wallets.id }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  const [best] = w ? await db.select({ m: sql<number>`coalesce(max(${schema.ledgerEntries.amountPaise}), 0)::bigint` }).from(schema.ledgerEntries)
    .where(and(eq(schema.ledgerEntries.walletId, w.id), eq(schema.ledgerEntries.kind, "recharge_credit"))) : [{ m: 0 }];
  const bestRechargePaise = Number(best?.m ?? 0);
  const plans = {} as Record<PlanKey, PlanState>;
  for (const k of PLAN_KEYS) {
    const rule = cfg.value.rules[k];
    const n = used.find((u) => u.plan === k)?.n ?? 0;
    const free = rule.minRechargePaise <= 0;
    const by = free ? "no_condition" as const : set.activated?.[k] ? "staff" as const : bestRechargePaise >= rule.minRechargePaise ? "recharge" as const : null;
    const trialLeft = free ? 0 : Math.max(0, rule.trialShipments - n);
    plans[k] = { plan: k, label: PLAN_LABEL[k], rule, used: n, trialLeft, activated: !!by, activatedBy: by, canBook: !!by || trialLeft > 0 };
  }
  const markupRows = rows ?? (await (await import("@/server/quotes/service")).loadMarkupRows());
  const personal = hasClientMarkup(markupRows, orgId);
  const flat = !!(await orgSetting<{ enabled?: boolean }>(orgId, "flat_plan"))?.enabled;
  return {
    offered: set.mode === "plans", mode: set.mode, personal, flat, plans, bestRechargePaise,
    defaultPlan: BEST_FIRST.find((k) => plans[k].activated) ?? "bronze",
  };
}

/** Plan margins for this account's single price (null = Standard: provider defaults). A client's own % still wins in pickMarkup. */
export async function planPricing(orgId: string | null, preview?: PlanKey): Promise<{ plan: PlanKey; margins: PlanMargins; version: number } | null> {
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
  return { plan: set.mode === "standard" ? "standard" : (await planBook(orgId)).defaultPlan };
}

const rupees = (p: number) => `₹${(p / 100).toLocaleString("en-IN")}`;

/** Booking gate for a quote priced on a plan: that plan's trial used and no qualifying recharge → recharge first. */
export async function planBookingGate(orgId: string, plan: PlanKey | null | undefined): Promise<{ ok: true } | { ok: false; message: string }> {
  if (!plan || !(PLAN_KEYS as readonly string[]).includes(plan)) return { ok: true };
  const st = (await planBook(orgId)).plans[plan];
  if (st.canBook) return { ok: true };
  return { ok: false, message: `Your ${st.rule.trialShipments} ${st.label} trial shipments are used. Recharge your wallet with ${rupees(st.rule.minRechargePaise)} or more in one recharge to keep booking at ${st.label} prices — or book this shipment on another plan.` };
}

/**
 * Smallest wallet recharge this account may make (owner 2026-12-03): after a plan's trial shipments are used (Gold 10,
 * Silver 30), every recharge must be at least that plan's minimum (₹5,000). 0 = only the normal payment limits.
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

/** Admin: put the account on the plans (Bronze / Silver / Gold choice) or keep it on the old Standard prices. */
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
