import "server-only";
import { and, eq, gte, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { orgSetting, saveOrgSetting } from "@/server/couriers";
import { audit } from "@/server/audit";
import { CLIENT_MARGIN_PROVIDERS, GLOBAL_MARKUP_KEY } from "@/server/pricing/engine";
import { PLAN_KEYS, PLAN_LABEL, type PlanKey, type PlanMargins, type PlanRule } from "@/lib/plans";

export { PLAN_KEYS, PLAN_LABEL, type PlanKey };

/**
 * Customer plans (owner 2026-12-03): Gold = the owner's per-provider margins; Silver = Gold + 10 points on every
 * provider; Bronze = Silver + 10 points. New sign-ups and accounts without approved KYC are on Bronze; Admin moves a
 * customer to Silver / Gold after a call. Each plan allows a number of trial shipments, then needs one wallet
 * recharge of at least its minimum to stay active. A client's own % (Admin → Customers → Pricing) beats the plan.
 * "standard" = accounts that were KYC-approved before plans started: the provider defaults, no conditions, until
 * Admin gives them a plan.
 */
export interface PlansConfig {
  /** Gold margin per provider key (CLIENT_MARGIN_PROVIDERS) and "*" for any other provider, in bps. */
  gold: PlanMargins;
  silverAddBps: number;
  bronzeAddBps: number;
  rules: Record<PlanKey, PlanRule>;
  /** Trial shipments of accounts that had no plan before this time are counted from here. */
  launchedAt: string;
}

export const PLANS_DEFAULT: PlansConfig = {
  gold: { [GLOBAL_MARKUP_KEY]: 500, shipmozo: 500, velocity: 2500, delhivery_b2b: 1000, delhivery_b2c: 1000, shiporax: 3000, shiprocket: 1000 },
  silverAddBps: 1000,
  bronzeAddBps: 1000,
  rules: {
    gold: { trialShipments: 10, minRechargePaise: 10_000_00 },
    silver: { trialShipments: 10, minRechargePaise: 10_000_00 },
    bronze: { trialShipments: 30, minRechargePaise: 5_000_00 },
  },
  launchedAt: "2026-12-02T18:30:00.000Z", // 3 Dec 2026, 00:00 IST
};

export async function plansConfig(): Promise<{ value: PlansConfig; version: number }> {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, "customer_plans"));
  const s = { value: (row?.value ?? {}) as Partial<PlansConfig>, version: row?.version ?? 0 };
  const v = s.value;
  return {
    version: s.version,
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

export type OrgPlanSetting = {
  plan: PlanKey | "standard"; since: string; by?: string; activatedAt?: string | null; activatedBy?: string | null;
  /** When each plan's trial first started for this account: switching plans never gives the same trial twice. */
  trials?: Partial<Record<PlanKey, string>>;
};

/** Start of the trial (and of the recharge window) for the customer's current plan. */
export const trialStart = (p: OrgPlanSetting) => (p.plan !== "standard" && p.trials?.[p.plan]) || p.since;

/** The customer's plan. No setting = Bronze, counted from sign-up or from the plans launch, whichever is later. */
export async function orgPlan(orgId: string): Promise<OrgPlanSetting> {
  const s = await orgSetting<OrgPlanSetting>(orgId, "plan");
  if (s?.plan === "standard" || (s?.plan && PLAN_KEYS.includes(s.plan))) return s;
  const db = await getDb();
  const [o] = await db.select({ createdAt: schema.orgs.createdAt }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  const { value } = await plansConfig();
  const launch = new Date(value.launchedAt);
  const since = o && o.createdAt > launch ? o.createdAt : launch;
  return { plan: "bronze", since: since.toISOString() };
}

/** Plan margins to price this customer's quotes with (null = no plan: the provider defaults). */
export async function planPricing(orgId: string | null, preview?: PlanKey): Promise<{ plan: PlanKey; margins: PlanMargins; version: number } | null> {
  const cfg = await plansConfig();
  const plan = preview ?? (orgId ? (await orgPlan(orgId)).plan : null);
  if (!plan || plan === "standard") return null;
  return { plan, margins: planMargins(cfg.value, plan), version: cfg.version };
}

export interface PlanStatus {
  plan: PlanKey | "standard";
  label: string;
  since: string;
  rule: PlanRule | null;
  shipmentsOnPlan: number;
  trialLeft: number;
  activated: boolean;
  activatedAt: string | null;
  /** The largest single recharge that counts toward activation (paise). */
  bestRechargePaise: number;
  canBook: boolean;
}

export async function planStatus(orgId: string): Promise<PlanStatus> {
  return statusFor(orgId, await orgPlan(orgId));
}

/** What each plan would look like if the customer chose it now (trial left, already active by a recharge). */
export async function planChoices(orgId: string): Promise<Record<PlanKey, PlanStatus>> {
  const cur = await orgPlan(orgId);
  const trials = trialsOf(cur);
  const now = new Date().toISOString();
  const out = {} as Record<PlanKey, PlanStatus>;
  for (const k of PLAN_KEYS) {
    out[k] = k === cur.plan ? await statusFor(orgId, cur)
      : await statusFor(orgId, { plan: k, since: now, trials: { ...trials, [k]: trials[k] ?? now }, activatedAt: null });
  }
  return out;
}

async function statusFor(orgId: string, p: OrgPlanSetting): Promise<PlanStatus> {
  if (p.plan === "standard") return { plan: "standard", label: "Standard", since: p.since, rule: null, shipmentsOnPlan: 0, trialLeft: 0, activated: true, activatedAt: null, bestRechargePaise: 0, canBook: true };
  const cfg = (await plansConfig()).value;
  const rule = cfg.rules[p.plan];
  const since = new Date(trialStart(p));
  const db = await getDb();
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.shipments)
    .where(and(eq(schema.shipments.orgId, orgId), gte(schema.shipments.createdAt, since), notInArray(schema.shipments.bookingStatus, ["failed", "cancelled"])));
  // Bronze: any recharge since sign-up counts; Silver / Gold: a recharge made after moving to the plan
  const [w] = await db.select({ id: schema.wallets.id }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  const [best] = w ? await db.select({ m: sql<number>`coalesce(max(${schema.ledgerEntries.amountPaise}), 0)::bigint` }).from(schema.ledgerEntries)
    .where(and(eq(schema.ledgerEntries.walletId, w.id), eq(schema.ledgerEntries.kind, "recharge_credit"), ...(p.plan === "bronze" ? [] : [gte(schema.ledgerEntries.createdAt, since)]))) : [{ m: 0 }];
  const bestRechargePaise = Number(best?.m ?? 0);
  const activated = !!p.activatedAt || bestRechargePaise >= rule.minRechargePaise;
  const trialLeft = Math.max(0, rule.trialShipments - n);
  return { plan: p.plan, label: PLAN_LABEL[p.plan], since: since.toISOString(), rule, shipmentsOnPlan: n, trialLeft, activated, activatedAt: p.activatedAt ?? null, bestRechargePaise, canBook: activated || trialLeft > 0 };
}

const rupees = (p: number) => `₹${(p / 100).toLocaleString("en-IN")}`;

/** Booking gate: trial shipments used and no qualifying recharge yet → the customer must recharge to continue. */
export async function planBookingGate(orgId: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const s = await planStatus(orgId);
  if (s.canBook || !s.rule) return { ok: true };
  return { ok: false, message: `Your ${s.label} plan's ${s.rule.trialShipments} trial shipments are used. Recharge your wallet with ${rupees(s.rule.minRechargePaise)} or more in one recharge to activate the ${s.label} plan and keep shipping.` };
}

/** Trials so far, with the plan being left recorded (a default Bronze account has none saved yet). */
function trialsOf(prev: OrgPlanSetting): Partial<Record<PlanKey, string>> {
  const t = { ...(prev.trials ?? {}) };
  if (prev.plan !== "standard" && !t[prev.plan]) t[prev.plan] = prev.since;
  return t;
}

/** Admin: move a customer to a plan — a fresh trial and activation from now (staff decide). */
export async function setOrgPlan(orgId: string, plan: PlanKey | "standard", actorUserId: string) {
  const prev = await orgPlan(orgId);
  const now = new Date().toISOString();
  const trials = trialsOf(prev);
  if (plan !== "standard") trials[plan] = now;
  const v: OrgPlanSetting = { plan, since: now, by: actorUserId, activatedAt: null, activatedBy: null, trials };
  await saveOrgSetting(orgId, "plan", v, actorUserId);
  await audit({ actorUserId, actorKind: "staff", orgId, action: "plan.set", details: { from: prev.plan, to: plan } });
}

/**
 * Customer: choose and activate a plan themselves (My Plan / Recharge). Its trial starts now only the first time;
 * choosing it again later continues the earlier trial, so switching back and forth never gives new trial shipments.
 */
export async function choosePlan(orgId: string, plan: PlanKey, userId: string): Promise<PlanStatus> {
  const prev = await orgPlan(orgId);
  if (prev.plan !== plan) {
    const now = new Date().toISOString();
    const trials = trialsOf(prev);
    if (!trials[plan]) trials[plan] = now;
    await saveOrgSetting(orgId, "plan", { plan, since: now, by: `customer:${userId}`, activatedAt: null, activatedBy: null, trials } satisfies OrgPlanSetting, userId);
    await saveOrgSetting(orgId, "price_list_cache", {});
    await audit({ actorUserId: userId, actorKind: "customer", orgId, action: "plan.chosen_by_customer", details: { from: prev.plan, to: plan } });
  }
  return planStatus(orgId);
}

/** Admin: activate the plan without the recharge (or undo that). */
export async function setPlanActivated(orgId: string, on: boolean, actorUserId: string) {
  const p = await orgPlan(orgId);
  await saveOrgSetting(orgId, "plan", { ...p, activatedAt: on ? new Date().toISOString() : null, activatedBy: on ? actorUserId : null }, actorUserId);
  await audit({ actorUserId, actorKind: "staff", orgId, action: on ? "plan.activated_by_staff" : "plan.activation_removed", details: { plan: p.plan } });
}

export async function savePlansConfig(next: PlansConfig, actorUserId: string) {
  const db = await getDb();
  const cur = await plansConfig();
  await db.insert(schema.pricingSettings).values({ key: "customer_plans", value: next })
    .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: next, version: sql`${schema.pricingSettings.version} + 1`, updatedAt: new Date() } });
  await audit({ actorUserId, actorKind: "staff", action: "plan.config_saved", details: { old: cur.value, new: next } });
}
