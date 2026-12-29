import { isShipmozo } from "@/lib/shipmozo-accounts";
import { applySecure, secureAdapter, secureAllowed } from "@/lib/secure";
import { modeAllowed, paymentConfig, payerSplit, type PayerSplit } from "@/server/payment-modes";
import { shipmozoB2cTakesB2b } from "@/server/providers/shipmozo-rules";
import { FOD_COD_ADAPTERS } from "@/lib/payment";
import type { PaymentMode } from "@/server/providers/types";
import "server-only";
import type { InferSelectModel } from "drizzle-orm";
import { and, eq, inArray, ne } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import {
  type ComponentCode, type ComponentRule, type MarkupRow, type MarkupRule, type MarkupSettings, type PricedQuote,
  ALL_ELIGIBLE_COMPONENT_RULES, DEFAULT_COMPONENT_RULES, DELHIVERY_B2B_COMPONENT_RULES, GLOBAL_MARKUP_KEY, hasClientMarkup, pickMarkup, priceQuote, sellsBelowCost, withBaseUplift,
} from "@/server/pricing/engine";
import { mostProfitableOffer, pickMostProfitable, serviceClass } from "@/lib/partner-pick";
import { adapterFor, providerContext } from "@/server/providers/registry";
import { canTakeBookings } from "@/server/carriers/verification";
import { CARRIER_SPECS, partnerCodeFor } from "@/server/carriers/specs";
import { hideProviders } from "@/server/customer-safe";
import { carrierKey } from "@/lib/carrier-key";
import { isNszPin, unserviceableCheck } from "@/server/carriers/nsz";
import type { QuoteRequest } from "@/server/providers/types";
import type { ProviderQuote } from "@/server/pricing/engine";
import { PLANS_ON } from "@/lib/plans";

/**
 * COD / FOD charge as its own line (owner 2026-12-02): when a courier returns one combined amount for a COD or FOD
 * shipment, the same courier's prepaid quote for the same parcel is asked at the same time and the difference is
 * split out of the freight as "COD charge" / "FOD charge". The total does not change; the margin (freight %) applies
 * to it like every other component. A courier that already itemises the charge is left as it is.
 */
export function splitPaymentCharge(q: ProviderQuote, prepaid: ProviderQuote | undefined, req: Pick<QuoteRequest, "paymentType" | "codAmount">): ProviderQuote {
  const cod = req.paymentType === "cod" || (req.codAmount ?? 0) > 0, fod = req.paymentType === "fod";
  if (!prepaid || (!cod && !fod) || prepaid.taxInclusive !== q.taxInclusive) return q;
  const hasCod = q.components.some((c) => c.code === "cod_fee"), hasFod = q.components.some((c) => /\bfod\b/i.test(c.label));
  if ((!cod || hasCod) && (!fod || hasFod)) return q;
  const sum = (x: ProviderQuote) => x.components.reduce((t, c) => t + c.amount, 0);
  const diff = sum(q) - sum(prepaid);
  if (!(diff > 0)) return q;
  const label = cod && fod && !hasCod && !hasFod ? "COD + FOD charge" : fod && !hasFod ? "FOD charge" : "COD charge";
  const code = label === "FOD charge" ? ("other" as const) : ("cod_fee" as const);
  // The charge already came as its own line under another name (Shipmozo: "Overhead charges", absent from the prepaid
  // quote): rename that line — taking it out of the freight as well would show the charge twice and the freight too low.
  const inPrepaid = (c: ProviderQuote["components"][number]) => prepaid.components.some((p) => p.code === c.code && p.label === c.label);
  const own = q.components.find((c) => c.code !== "freight" && !inPrepaid(c) && Math.abs(c.amount - diff) <= 1);
  if (own) return { ...q, components: q.components.map((c) => (c === own ? { ...c, code, label } : c)) };
  const freight = [...q.components].filter((c) => c.code === "freight").sort((a, b) => b.amount - a.amount)[0];
  if (!freight || freight.amount - diff <= 0) return q;
  return { ...q, components: [...q.components.map((c) => (c === freight ? { ...c, amount: c.amount - diff } : c)), { code, label, amount: diff }] };
}
import { applyFlatPlan, flatSlab } from "@/lib/rate-chart";
import { type RtoCoverConfig, applyRtoCover, validCover } from "@/lib/rate-studio";
import type { PriceList } from "@/server/price-list";

export const QUOTE_TTL_MS = 30 * 60 * 1000;
/** Each provider gets its own budget; a slow provider never holds back the others' verified quotes. */
export const QUOTE_TIMEOUT_MS = 12_000;

type Account = InferSelectModel<typeof schema.providerAccounts>;

export async function loadMarkupRows(): Promise<MarkupRow[]> {
  const db = await getDb();
  return (await db.select().from(schema.markupRules)).map((r) => ({ id: r.id, provider: r.provider, orgId: r.orgId, bps: r.bps, version: r.version, effectiveFrom: r.effectiveFrom, clearedAt: r.clearedAt }));
}

/** Accounts whose KYC is not approved yet: one margin on every rate (Admin → Pricing → Non-KYC margin). */
export type NonKycMarkup = { enabled: boolean; bps: number };
// Owner 2026-12-03: new and non-KYC accounts see the default rates (provider defaults) — this rule is off unless Admin switches it on.
export const NON_KYC_DEFAULT: NonKycMarkup = { enabled: false, bps: 3000 };

/**
 * The non-KYC margin rule for this account, or null when its KYC is approved (or the rule is off / public).
 * Owner 2026-11-28: rates Admin activates for this customer (a customer markup) apply before KYC too —
 * KYC is needed to book the first shipment, not to see the activated rates.
 */
export async function nonKycRule(orgId: string | null): Promise<MarkupRule | null> {
  if (!orgId) return null;
  const db = await getDb();
  const [o] = await db.select({ kyc: schema.orgs.kycStatus }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  if (!o || o.kyc === "approved") return null;
  if (hasClientMarkup(await loadMarkupRows(), orgId)) return null;
  const s = await getSetting<NonKycMarkup>("non_kyc_markup", NON_KYC_DEFAULT);
  const v = { ...NON_KYC_DEFAULT, ...s.value };
  return v.enabled ? { bps: v.bps, source: "non_kyc", ruleId: "non_kyc_markup", ruleVersion: s.version } : null;
}

/** The markup a quote from this provider/service gets for this customer (null = public). */
export async function effectiveMarkup(adapter: string, mode: "B2C" | "B2B", orgId: string | null): Promise<MarkupRule> {
  const { planPricing } = await import("@/server/plans");
  return (await nonKycRule(orgId)) ?? pickMarkup(await loadMarkupRows(), adapter, mode, orgId, new Date(), await planPricing(orgId));
}

/** Legacy shape (global + customer rows) used by the customer pricing card and price list. */
export async function loadMarkupSettings(): Promise<MarkupSettings> {
  const rows = (await loadMarkupRows()).filter((r) => r.provider === GLOBAL_MARKUP_KEY);
  const g = pickMarkup(rows, "-", "B2C", null);
  return {
    global: { bps: g.bps, ruleId: g.ruleId, version: g.ruleVersion },
    overrides: rows.filter((r) => r.orgId !== null).map((r) => ({ orgId: r.orgId!, bps: r.bps, ruleId: r.id, version: r.version, effectiveFrom: r.effectiveFrom, clearedAt: r.clearedAt })),
  };
}

export async function getSetting<T>(key: string, fallback: T): Promise<{ value: T; version: number }> {
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, key));
  return row ? { value: row.value as T, version: row.version } : { value: fallback, version: 0 };
}

export interface QuoteOffer extends PricedQuote {
  payer: PayerSplit;
  pricingSource: string;
  paymentMode: PaymentMode;
  quoteId: string;
  expiresAt: string;
  isDemo: boolean;
  /** Offered only to pilot customers while Admin verifies the integration. */
  isPilot?: boolean;
  providerAccountId: string;
  /** Courier partner code of the provider account this rate came from (e.g. VISW001B2C). */
  partnerCode: string | null;
  /** The courier's scores for the delivery PIN (0–5) when a courier partner's rate reply carries them. */
  scores?: import("@/server/pricing/engine").CourierScores;
  /** Plan this price is on (Bronze / Silver / Gold); booking it counts toward that plan's trial. */
  plan?: import("@/lib/plans").PlanKey;
  /** The same service at every plan's price (calculator / booking screen), each with its own quote to book. */
  plans?: Partial<Record<import("@/lib/plans").PlanKey, QuoteOffer>>;
  /** Booking's "Recommended" pick: the most profitable offer in the list (src/lib/partner-pick.ts). */
  recommended?: boolean;
  /** This courier refused this PIN at an earlier booking: still offered (owner: every courier a partner returns is shown), listed last with this note. */
  warning?: string;
}

/**
 * Admin → Pricing → "Most profitable partner" (owner 2026-12-11): on for the accounts listed, or for everyone (logged-in
 * accounts and the public calculator) with `all`. At launch only Maa Sharda Trading Company (migration 0101).
 */
export const PARTNER_PICK_KEY = "partner_pick";
export type PartnerPickSetting = { all: boolean; orgIds: string[] };
export const PARTNER_PICK_DEFAULT: PartnerPickSetting = { all: false, orgIds: [] };
export async function partnerPickSetting(): Promise<PartnerPickSetting> {
  const v = (await getSetting<Partial<PartnerPickSetting>>(PARTNER_PICK_KEY, PARTNER_PICK_DEFAULT)).value ?? {};
  return { all: v.all === true, orgIds: Array.isArray(v.orgIds) ? v.orgIds.filter((x): x is string => typeof x === "string") : [] };
}
/** Is the pick on for this account (null = the public calculator / rate links)? */
export async function partnerPickOn(orgId: string | null): Promise<boolean> {
  const s = await partnerPickSetting();
  return s.all || (!!orgId && s.orgIds.includes(orgId));
}
/** Switch the pick for everyone or one account; audited. */
export async function savePartnerPick(change: { all?: boolean; orgId?: string; on?: boolean }, actorUserId: string) {
  const before = await partnerPickSetting();
  const after: PartnerPickSetting = { all: change.all ?? before.all, orgIds: [...before.orgIds] };
  if (change.orgId) after.orgIds = change.on ? [...new Set([...after.orgIds, change.orgId])] : after.orgIds.filter((x) => x !== change.orgId);
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, PARTNER_PICK_KEY));
  if (row) await db.update(schema.pricingSettings).set({ value: after, version: row.version + 1, updatedAt: new Date() }).where(eq(schema.pricingSettings.key, PARTNER_PICK_KEY));
  else await db.insert(schema.pricingSettings).values({ key: PARTNER_PICK_KEY, value: after });
  const { audit } = await import("@/server/audit");
  await audit({ actorUserId, actorKind: "staff", orgId: change.orgId ?? null, action: "pricing.partner_pick", targetType: change.orgId ? "org" : "setting", targetId: change.orgId ?? PARTNER_PICK_KEY, details: { before, after } });
  return after;
}

/** Which component rules a provider uses (Admin can override per provider via pricing_settings). */
function defaultRules(adapter: string, global: Record<ComponentCode, ComponentRule>) {
  if (isShipmozo(adapter)) return ALL_ELIGIBLE_COMPONENT_RULES;
  if (adapter === "delhivery_b2b") return DELHIVERY_B2B_COMPONENT_RULES;
  return global;
}

/** Accounts that may quote for this customer: Active ones, plus accounts in verification for their pilot customers. */
async function quotingAccounts(orgId: string | null, only?: string, includeRestricted = false) {
  const db = await getDb();
  // Shipora X: only for customers the owner switched on, or a personal rate link that includes it
  const { RESTRICTED_ADAPTERS, shiporaOrgIds } = await import("@/server/quotes/restricted");
  const restrictedOk = includeRestricted || (!!orgId && (await shiporaOrgIds()).includes(orgId));
  const rows = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.category, "shipping"), ne(schema.providerAccounts.status, "archived")));
  return rows.filter((a) => {
    if (only && a.id !== only) return false;
    if (RESTRICTED_ADAPTERS.includes(a.adapter) && !restrictedOk) return false;
    if (!adapterFor(a)?.implemented.includes("book")) return false; // never show a rate the customer cannot book (e.g. Shipora X until order-create is documented)
    if (a.status === "enabled") return canTakeBookings(a); // never quote an unverified service, even if switched on
    if (a.status !== "disabled" || !orgId || !a.secretsEnc) return false; // paused accounts never quote
    const pilots = ((a.configPublic as Record<string, unknown>)?.pilotOrgIds as string[] | undefined) ?? [];
    return pilots.includes(orgId);
  });
}

export function accountServes(a: Account, mode: "B2C" | "B2B", req?: Pick<QuoteRequest, "packages">) {
  const cfg = (a.configPublic as Record<string, unknown>) ?? {};
  const svc = cfg.service;
  if (svc !== "B2C" && svc !== "B2B") return true;
  if (svc === mode) return true;
  // A heavy (B2B-class) parcel can also go by the B2C couriers of a Shipmozo account (TCI Express, Blue Dart, Ekart,
  // Xpressbees, Amazon, Delhivery heavy …, as the Shipmozo panel shows them) — when that account can book it:
  // one box, or several once its multi-carton (MPS) booking is verified.
  if (isShipmozo(a.adapter) && svc === "B2C" && mode === "B2B" && req) return shipmozoB2cTakesB2b(req, cfg);
  return false;
}


function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${label} did not respond within ${Math.round(ms / 1000)} s`)), ms);
    p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
  });
}

/**
 * Get priced offers from every quoting shipping account, in parallel with an independent timeout each.
 * `orgId` MUST come from the authenticated session/API key (null for the public calculator).
 */
/** Outcome of one shipping service for one quote request (public calculator shows these per service). */
export type ServiceStatus = {
  accountId: string; adapter: string; mode: "B2C" | "B2B";
  /** ok = returned rates; no_service = answered but does not serve this route/shipment; failed = timeout/error (retry); skipped = not offered for this payment mode */
  status: "ok" | "no_service" | "failed" | "skipped";
  category?: string; message?: string; count: number;
};

/** Flat (all-India) price per courier service and weight slab: a client's Rate Chart, or a link's Rate Studio chart. */
type FlatList = { slabs: number[]; rows: Array<{ carrierCode: string; serviceName: string; flat: Record<number, { flat: number }> }> };
export interface LinkPricing { table: Record<string, number>; flat?: FlatList | null; cover?: import("@/lib/rate-studio").RtoCoverConfig | null; /** Flat All-in card (portal plan picker, owner 2026-12-18). */ allin?: import("@/lib/allin").AllinCard | null }

/** The markup booking would use with this margin table as a client's own margins (Rate Studio), safety uplift on top. */
export function tableMarkup(table: Record<string, number>, adapter: string, mode: "B2C" | "B2B") {
  const rows: MarkupRow[] = Object.entries(table).map(([provider, bps]) => ({ id: `table:${provider}`, provider, orgId: TABLE_ORG, bps, version: 1, effectiveFrom: new Date(0) }));
  return withBaseUplift(adapter, pickMarkup(rows, adapter, mode, TABLE_ORG), mode);
}
const TABLE_ORG = "__margin_table__";

/** Account can book at carrier's risk with a live rate that includes it (Delhivery's offline rate card has no carrier-risk FOV). */
function secureOn(acct: Account) {
  if (!secureAdapter(acct.adapter)) return false;
  const cfg = (acct.configPublic ?? {}) as Record<string, unknown>;
  if (acct.adapter === "delhivery_b2b" && cfg.rateSource === "rate_card") return false;
  if (isShipmozo(acct.adapter) && cfg.service !== "B2B") return false;
  return true;
}

/** Courier answers already asked for in this request, by account and shipment. */
export type CourierAnswers = Map<string, Promise<Awaited<ReturnType<import("@/server/providers/types").ShippingAdapter["quote"]>>>>;

export async function getQuotes(req: QuoteRequest, orgId: string | null, opts: { persist?: boolean; onlyAccountId?: string; /** Franchise Rate List / rate link: exact margin on the courier cost instead of the markup rules (null = the rules). */ markupBps?: number | null; /** Personal Franchise Rate link with Shipora X switched on. */ includeRestricted?: boolean; /** false = never the Flat plan price (the Rate Chart builds from zone prices). */ flat?: boolean; /** Price at this plan (Bronze / Silver / Gold): the customer's choice, or a Rate Chart preview. */ plan?: import("@/lib/plans").PlanKey; /** Also price every plan (calculator and booking screen). */ withPlans?: boolean; /** Franchise Rate List ads landing page (owner 2026-12-05): exact margin per adapter on the courier's own rate — no base uplift, no rules, no plans. */ adapterMarginBps?: { default: number; byAdapter: Record<string, number> }; /** Customised rate link for a prospect (owner 2026-12-08): the Rate Studio margin table (with the safety uplift, as on its PDF), and its Flat price list or Forward + RTO cover when that plan was chosen. */ linkPricing?: LinkPricing; /** false = cost lookups (Rate Studio, zone check): every partner's service, not only the most profitable one. */ partnerPick?: boolean; /** Several plans priced for one shipment (plan comparison): the couriers' answers, shared so each courier is asked once. */ answers?: CourierAnswers } = {}): Promise<{ offers: QuoteOffer[]; errors: string[]; statuses: ServiceStatus[] }> {
  const persist = opts.persist ?? true;
  const allowed = await (await import("@/server/couriers")).courierFilter(orgId);
  const db = await getDb();
  const accounts = (await quotingAccounts(orgId, opts.onlyAccountId, opts.includeRestricted)).filter((a) => accountServes(a, req.mode, req));
  const gst = await getSetting<number>("gst_bps", 1800);
  const rules = await getSetting("component_rules", DEFAULT_COMPONENT_RULES);
  const markupRows = await loadMarkupRows();
  const nonKyc = opts.plan ? null : await nonKycRule(orgId);
  // Bronze / Silver / Gold: the customer's plan margins (a client's own % still comes first)
  const plansMod = await import("@/server/plans");
  const lp = opts.linkPricing;
  const fixedMargin = opts.markupBps != null || !!opts.adapterMarginBps || !!lp;
  const plan = fixedMargin ? null : await plansMod.planPricing(orgId, opts.plan);
  // every plan's price for each service: the website calculator, and accounts on the plans (not Standard / own % / Flat)
  const planCfg = await plansMod.plansConfig();
  // Flat All-in plan (owner 2026-12-18, src/lib/allin.ts): one all-India price per slab, COD + RTO included
  const b2cFwd = req.mode === "B2C" && (req.direction ?? "forward") === "forward" && req.paymentType !== "fod";
  const allin = lp ? (b2cFwd ? lp.allin ?? null : null) : orgId && !fixedMargin && !opts.plan && opts.flat !== false && b2cFwd ? await (await import("@/server/pricing/allin")).allinFor(orgId) : null;
  const withPlans = !allin && !!opts.withPlans && PLANS_ON && !fixedMargin && !opts.plan && (orgId ? (await plansMod.planBook(orgId, markupRows)).offered : true);
  // Flat plan (Admin → customer → Pricing): B2C forward bookings pay the all-India Flat rate of the Rate Chart
  const b2cForward = req.mode === "B2C" && (req.direction ?? "forward") === "forward" && req.paymentType !== "fod";
  const flat: FlatList | null = allin ? null : lp ? (b2cForward ? lp.flat ?? null : null) : orgId && !fixedMargin && !opts.plan && !withPlans && opts.flat !== false && req.mode === "B2C" && (req.direction ?? "forward") === "forward" && req.paymentType !== "fod" ? await flatPlanList(orgId) : null;
  // Forward + RTO plan (Admin → Rate Charts → activate): B2C forward bookings carry the RTO cover premium
  const cover = allin ? null : lp ? (b2cForward ? lp.cover ?? null : null) : orgId && !fixedMargin && !opts.plan && !withPlans && opts.flat !== false && req.mode === "B2C" && (req.direction ?? "forward") === "forward" && req.paymentType !== "fod" ? await rtoCoverFor(orgId) : null;
  const now = new Date();
  // Vishwaship Secure: B2B forward only, invoice value up to ₹5 lakh
  const secureReq = req.mode === "B2B" && req.rov === "carrier";
  if (secureReq && !secureAllowed(req.declaredValue ?? 0)) return { offers: [], errors: [`Vishwaship Secure covers invoice values up to ₹5,00,000 per docket. Choose Owner's Risk for this shipment.`], statuses: [] };

  const results = await Promise.all(accounts.map(async (acct) => {
    const offers: QuoteOffer[] = [];
    // Customer-facing name: aggregator accounts appear only by partner code (never "Shipmozo" / "Shipora X").
    const spec = CARRIER_SPECS[acct.adapter];
    const label = spec?.route === "aggregator" ? (partnerCodeFor(acct.adapter, acct.configPublic as Record<string, unknown>) ?? "Courier partner") : String((acct.configPublic as Record<string, unknown>)?.brandName ?? acct.label);
    const adapter = adapterFor(acct);
    const st = (status: ServiceStatus["status"], message?: string, category?: string): ServiceStatus => ({ accountId: acct.id, adapter: acct.adapter, mode: req.mode, status, message: message ? hideProviders(message) : undefined, category, count: offers.length });
    if (!adapter) return { offers, error: `${label}: integration pending`, status: st("failed", "integration pending", "unsupported") };
    // Vishwaship Secure (B2B, carrier's risk): only couriers we can book at carrier's risk whose live rate includes it
    if (secureReq && !secureOn(acct)) return { offers, error: null, status: st("skipped", "Vishwaship Secure is not available with this courier", "secure") };
    const pay = paymentConfig(acct, adapter);
    const allowedMode = modeAllowed(pay, req.paymentType);
    if (!allowedMode.ok) return { offers, error: pay.fodStatus === "not_supported" && req.paymentType === "fod" ? null : `${label}: ${allowedMode.reason}`, status: st("skipped", allowedMode.reason, "payment_mode") };
    // FOD + COD: only couriers that collect cash on a FOD shipment (Delhivery B2B — Shipmozo does not)
    if (req.paymentType === "fod" && (req.codAmount ?? 0) > 0 && (!FOD_COD_ADAPTERS.includes(acct.adapter) || !pay.cod)) return { offers, error: null, status: st("skipped", "COD on FOD is not offered", "payment_mode") };
    // Owner rule (2026-12-08, again 2026-12-14): every courier a partner returns is offered. One that refused this PIN at
    // an earlier booking (NSZ or serviceability) is still shown, with a warning, listed after the others and never auto-picked.
    // (Hiding it lost Mahima Handicraft every Delhivery service to 683579 although Shipmozo returned six of them.)
    const nszPin = await isNszPin(acct.adapter, req.destinationPincode).catch(() => false);
    const refused = await unserviceableCheck(acct.adapter, req.originPincode, req.destinationPincode).catch(() => () => false);
    const warnFor = (carrierCode: string) => nszPin
      ? `An earlier booking to PIN ${req.destinationPincode} was refused by this courier (non-serviceable zone). Booking may fail again — nothing is charged if it does.`
      : refused(carrierCode) ? `An earlier booking on this route was refused by this courier (PIN not serviceable). Booking may fail again — nothing is charged if it does.` : undefined;
    const ask = (r: QuoteRequest) => {
      const key = `${acct.id}|${JSON.stringify(r)}`;
      const known = opts.answers?.get(key);
      if (known) return known;
      const p = providerContext(acct).then((c) => withTimeout(adapter.quote(c, r), QUOTE_TIMEOUT_MS, label));
      opts.answers?.set(key, p);
      return p;
    };
    let res;
    // COD / FOD: the prepaid quote for the same parcel, asked at the same time, separates the COD / FOD charge
    const needBase = req.paymentType === "cod" || req.paymentType === "fod" || (req.codAmount ?? 0) > 0;
    const basePromise = needBase
      ? ask({ ...req, paymentType: "prepaid", codAmount: 0 }).catch(() => null)
      : Promise.resolve(null);
    try {
      res = await ask(req);
    } catch (e) {
      return { offers, error: `${label}: rate unavailable — ${(e as Error).message}`.slice(0, 200), status: st("failed", (e as Error).message, "timeout") };
    }
    if (!res.ok) {
      const c = res.error.category;
      const kind: ServiceStatus["status"] = c === "unsupported" || c === "not_serviceable" || c === "validation" ? "no_service" : "failed";
      return { offers, error: c === "unsupported" ? null : `${label}: ${res.error.message}`, status: st(kind, res.error.message, c) };
    }

    // KYC not approved yet → the non-KYC margin on every courier and service; approved → the normal rules
    // Velocity (owner 2026-12-04): its rate + 10% first, then the margin on top — folded into one markup
    const am = opts.adapterMarginBps;
    const markup = lp ? tableMarkup(lp.table, acct.adapter, req.mode) : am ? { bps: am.byAdapter[acct.adapter] ?? am.default, source: "global" as const, ruleId: "landing_margin", ruleVersion: 0 } : withBaseUplift(acct.adapter, opts.markupBps != null
      ? { bps: opts.markupBps, source: "global" as const, ruleId: "franchise_rate_list", ruleVersion: 0 }
      : nonKyc ?? pickMarkup(markupRows, acct.adapter, req.mode, opts.plan ? null : orgId, now, plan), req.mode); // a preview shows the plan itself
    const partnerCode = partnerCodeFor(acct.adapter, acct.configPublic as Record<string, unknown>);
    // Owner rule (2026-11-19): margin on the whole verified carrier subtotal (freight + fuel + docket + ODA + FOD + other)
    // for every courier and service; GST once on the result. Older per-provider overrides are no longer applied.
    const provRules = { value: ALL_ELIGIBLE_COMPONENT_RULES, version: 2 };
    const base = await basePromise;
    const baseQuotes = base && base.ok ? base.value : [];
    for (const q0 of res.value) {
      if (!allowed(q0.carrierCode)) continue; // switched off by Admin or by this customer (Manage Courier)
      const q = splitPaymentCharge(q0, baseQuotes.find((b) => b.carrierCode === q0.carrierCode && b.serviceName === q0.serviceName), req);
      let priced = priceQuote(q, markup, { gstBps: gst.value, componentRules: provRules.value, componentRulesVersion: provRules.version });
      if (flat) {
        const row = flat.rows.find((r) => r.carrierCode === q.carrierCode && r.serviceName === q.serviceName);
        const slab = row ? flatSlab(flat.slabs, priced.chargeableWeightGrams) : null;
        const f = row && slab != null ? row.flat[slab] : undefined;
        if (f) priced = { ...applyFlatPlan(priced, f.flat), flatPlan: { slabGrams: slab!, flatPaise: f.flat } };
      }
      if (allin) {
        // on the plan: the card price for its slab and speed, only when this very shipment keeps the minimum margin
        // after the partner's bill, its COD charge and the RTO reserve (never a loss); above the last slab: normal price
        const { allinSlab, allinSpeed, allinCodExtra, allinCodFee, allinCourierKey, allinFits, allinPriceFor, allinProtectedPrice, allinRtoCost, applyAllin, preTax, withMargin } = await import("@/lib/allin");
        const slab = allinSlab(priced.chargeableWeightGrams);
        if (slab != null) {
          const speed = allinSpeed(q.serviceName);
          // the courier's own all-India price (Xpressbees flat, Delhivery flat …), else the slab price
          const price = allinPriceFor(allin, q.carrierName, slab, speed);
          const extra = req.paymentType === "cod" ? allinCodExtra(req.codAmount ?? 0, allin.config) : 0;
          if (price == null) continue;
          const cell = { pricePaise: price };
          // named Flat plans (owner 2026-12-18): COD separate = the courier's flat COD charge on a COD order; RTO separate
          // = the courier's RTO price for the slab, charged only if the parcel comes back (never below cost + least profit)
          const co = allin.byCourier?.[allinCourierKey(q.carrierName)];
          const codPaise = req.paymentType === "cod" && allin.config.includeCod === false
            ? co?.codPaise ?? withMargin(allinCodFee(priced.lines), allin.config.marginBps, priced.gstBps) : 0;
          const rtoSellPaise = allin.config.includeRto === false
            ? Math.max(co?.cells[String(slab)]?.[speed]?.rtoPaise ?? withMargin(allinRtoCost(priced.lines), allin.config.marginBps, priced.gstBps), withMargin(allinRtoCost(priced.lines), allin.config.minMarginBps, priced.gstBps)) : undefined;
          const x = { codPaise, rtoSellPaise, planId: allin.id, planName: allin.name };
          const codPre = extra + (codPaise ? preTax(codPaise, priced.gstBps) : 0);
          // a courier that does not fit the card price on this lane is kept aside at its own protected price, and shown
          // only when no courier of that speed fits (a remote lane must still be bookable, never at a loss)
          priced = allinFits(priced, cell.pricePaise, codPre, allin.config)
            ? applyAllin(priced, cell.pricePaise, slab, speed, extra, allin.config, false, x)
            : applyAllin(priced, Math.max(cell.pricePaise, allinProtectedPrice(priced, codPre, allin.config)), slab, speed, extra, allin.config, true, x);
        }
      }
      if (cover) priced = applyRtoCover(priced, cover);
      if (secureReq) priced = applySecure(priced, req.declaredValue ?? 0);
      const payer = payerSplit(priced, req.paymentType, pay.fodBasis, gst.value);
      const pricingSource = q.providerQuoteRef?.split(":")[0] ?? acct.adapter;
      const quoteId = newId("qt");
      const expiresAt = new Date(now.getTime() + QUOTE_TTL_MS);
      const isPilot = acct.status !== "enabled";
      const onPlan = markup.source === "plan" && plan ? plan.plan : undefined;
      const save = async (id: string, p: typeof priced, py: typeof payer, mk: typeof markup, pl: typeof onPlan) => {
        if (persist && (orgId || !pl || pl === onPlan)) await db.insert(schema.quotes).values({
          id, orgId, providerAccountId: acct.id, provider: acct.adapter, carrierCode: q.carrierCode,
          serviceName: q.serviceName, mode: q.mode, request: req,
          priced: { ...p, providerQuoteRef: q.providerQuoteRef, payer: py, pricingSource, paymentMode: req.paymentType, markupKey: mk.source, isPilot, partnerCode, providerComponents: q.components, providerTaxInclusive: q.taxInclusive, ...(pl ? { plan: pl } : {}) },
          totalPaise: p.total, expiresAt,
        });
      };
      const warning = warnFor(q0.carrierCode);
      const offer: QuoteOffer = { ...priced, ...(q.scores ? { scores: q.scores } : {}), ...(warning ? { warning } : {}), quoteId, expiresAt: expiresAt.toISOString(), isDemo: acct.adapter === "demo", isPilot, payer, pricingSource, paymentMode: req.paymentType, providerAccountId: acct.id, partnerCode, ...(onPlan ? { plan: onPlan } : {}) };
      await save(quoteId, priced, payer, markup, onPlan);
      if (withPlans) {
        // Bronze / Silver / Gold for this service: each its own bookable quote (website: shown only, not saved)
        offer.plans = {};
        for (const k of plansMod.PLAN_KEYS) {
          const mk = withBaseUplift(acct.adapter, pickMarkup(markupRows, acct.adapter, req.mode, null, now, { plan: k, margins: plansMod.planMargins(planCfg.value, k), version: planCfg.version }), req.mode);
          if (k === onPlan) { offer.plans[k] = offer; continue; }
          const pk0 = priceQuote(q, mk, { gstBps: gst.value, componentRules: provRules.value, componentRulesVersion: provRules.version });
          const pk = secureReq ? applySecure(pk0, req.declaredValue ?? 0) : pk0;
          const yk = payerSplit(pk, req.paymentType, pay.fodBasis, gst.value);
          const idk = orgId ? newId("qt") : `${quoteId}-${k}`;
          offer.plans[k] = { ...pk, ...(warning ? { warning } : {}), quoteId: idk, expiresAt: expiresAt.toISOString(), isDemo: acct.adapter === "demo", isPilot, payer: yk, pricingSource, paymentMode: req.paymentType, providerAccountId: acct.id, partnerCode, plan: k };
          if (orgId) await save(idk, pk, yk, mk, k);
        }
      }
      offers.push(offer);
    }
    return { offers, error: null as string | null, status: st(offers.length ? "ok" : "no_service", offers.length ? undefined : "no courier for this shipment", offers.length ? undefined : "not_serviceable") };
  }));

  // never offer a price below Vishwaship's cost (booking refuses it anyway)
  const all = results.flatMap((r) => r.offers).filter((o) => !sellsBelowCost(o));
  let picked: QuoteOffer[];
  const pickOn = opts.partnerPick !== false && (await partnerPickOn(orgId));
  if (allin && opts.partnerPick !== false) {
    // Flat All-in: every courier at its one price — once per courier and speed, from the partner whose bill is lowest
    // right now (so a Delhivery booking goes to whichever partner gives Delhivery cheapest behind it);
    // remote-lane prices only for a speed where no courier fits the card price (then the cheapest such offer alone)
    const fitSpeeds = new Set(all.filter((o) => o.allin && !o.allin.remote).map((o) => o.allin!.speed));
    const remote = new Map<string, QuoteOffer>();
    for (const o of all) if (o.allin?.remote && !fitSpeeds.has(o.allin.speed)) { const r = remote.get(o.allin.speed); if (!r || o.total < r.total) remote.set(o.allin.speed, o); }
    const best = new Map<string, QuoteOffer>();
    const { allinCourierKey } = await import("@/lib/allin");
    for (const o of [...all.filter((x) => !x.allin?.remote), ...remote.values()].sort((a, b) => Number(!!a.warning) - Number(!!b.warning) || a.costPreTax - b.costPreTax)) {
      const k = o.allin ? `${allinCourierKey(o.carrierName) || carrierKey(o.carrierCode)}|${o.allin.speed}` : `${carrierKey(o.carrierCode)}|${o.serviceName}|${o.chargeableWeightGrams}`;
      if (!best.has(k)) best.set(k, o);
    }
    picked = [...best.values()];
  } else if (pickOn) {
    // owner 2026-12-11: the same courier service from several partners → only the partner that earns Vishwaship the most
    // (among partners without a refusal warning; a warned offer stays only when no other partner has that service)
    // Our own courier accounts (Delhivery B2B, Delhivery B2C …) are never hidden by it: on a COD order "Delhivery B2B Surface
    // (LTL)" 5,368 gave way to a partner's "Delhivery B2B LTL" 7,193, though the Rate Calculator (prepaid) showed it
    // (Ekkam, owner 2026-12-28: every courier the calculator shows must also stand in the booking)
    const own = all.filter((o) => CARRIER_SPECS[o.provider]?.route === "direct");
    const partners = all.filter((o) => !own.includes(o));
    const clean = pickMostProfitable(partners.filter((o) => !o.warning));
    const covered = new Set(clean.map(serviceClass));
    picked = [...own, ...clean, ...pickMostProfitable(partners.filter((o) => o.warning && !covered.has(serviceClass(o))))];
  } else {
    // the same courier service from two accounts (e.g. "Delhivery Heavy MPS" on both Shipmozo accounts): the cheaper one,
    // preferring the account without a refusal warning
    const best = new Map<string, QuoteOffer>();
    for (const o of [...all].sort((a, b) => Number(!!a.warning) - Number(!!b.warning) || a.total - b.total)) {
      const k = `${o.carrierCode}|${o.serviceName.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()}|${o.paymentMode}`;
      if (!best.has(k)) best.set(k, o);
    }
    picked = [...best.values()];
  }
  // strictly cheapest first, what the customer pays (owner 2026-12-14, src/lib/offer-order.ts); refusal warnings last
  const offers = picked.sort((await import("@/lib/offer-order")).byCustomerPrice);
  // "Recommended" (booking): the most profitable offer per rupee — on the default margins the cheapest Velocity service
  // (only where the pick is on; elsewhere "Recommended" stays the cheapest Velocity service, as before)
  const top = pickOn ? mostProfitableOffer(offers.filter((o) => !o.warning)) : null;
  if (top) top.recommended = true;
  // a courier's scores for this PIN hold whichever partner's rate won: copy them to the same courier's other offers
  const scoreOf = new Map<string, NonNullable<QuoteOffer["scores"]>>();
  for (const o of results.flatMap((r) => r.offers)) if (o.scores && !scoreOf.has(carrierKey(o.carrierCode))) scoreOf.set(carrierKey(o.carrierCode), o.scores);
  for (const o of offers) if (!o.scores && scoreOf.has(carrierKey(o.carrierCode))) o.scores = scoreOf.get(carrierKey(o.carrierCode));
  const errors = results.map((r) => r.error).filter((e): e is string => !!e).map(hideProviders);
  // Say so instead of an empty list when no courier service is switched on for this shipment type.
  if (secureReq && !offers.length && !opts.onlyAccountId) errors.push("No courier offers Vishwaship Secure (carrier's risk) on this route right now. Choose Owner's Risk to see every courier.");
  if (!offers.length && !errors.length && !opts.onlyAccountId) errors.push(`${req.mode} rates are not available right now — no ${req.mode} courier service is active yet. Please try again later.`);
  return { offers, errors, statuses: results.map((r) => r.status) };
}

/** Load a saved quote for booking; honours the original rule while valid. */
export async function loadQuoteForBooking(quoteId: string, orgId: string) {
  const db = await getDb();
  const [q] = await db.select().from(schema.quotes).where(and(eq(schema.quotes.id, quoteId), eq(schema.quotes.orgId, orgId)));
  if (!q) return { ok: false as const, reason: "not_found" as const };
  if (q.expiresAt.getTime() < Date.now()) return { ok: false as const, reason: "expired" as const };
  return { ok: true as const, quote: q };
}

export async function quotesByIds(ids: string[]) {
  const db = await getDb();
  return ids.length ? db.select().from(schema.quotes).where(inArray(schema.quotes.id, ids)) : [];
}

/** Same provider account + carrier + service (+ Shipmozo courier_id) as an earlier quote. */
export function sameService(a: { carrierCode: string; serviceName: string; providerQuoteRef?: string }, b: { carrierCode: string; serviceName: string; providerQuoteRef?: string }) {
  const id = (r?: string) => (r?.startsWith("shipmozo_api:") ? r.split(":")[1] : null);
  if (id(a.providerQuoteRef) || id(b.providerQuoteRef)) return id(a.providerQuoteRef) === id(b.providerQuoteRef);
  return a.carrierCode === b.carrierCode && a.serviceName === b.serviceName;
}

/** The client's Forward + RTO plan (RTO cover) settings, or null when it is off. */
export async function rtoCoverFor(orgId: string): Promise<RtoCoverConfig | null> {
  const { orgSetting } = await import("@/server/couriers");
  const s = await orgSetting<{ enabled?: boolean } & Partial<RtoCoverConfig>>(orgId, "rto_cover");
  return s?.enabled ? validCover(s) : null;
}

/** The client's Flat plan price list (their B2C Rate Chart), or null when the plan is off or no chart is built yet. */
export async function flatPlanList(orgId: string): Promise<PriceList | null> {
  const { orgSetting } = await import("@/server/couriers");
  const plan = await orgSetting<{ enabled?: boolean }>(orgId, "flat_plan");
  if (!plan?.enabled) return null;
  const cache = await orgSetting<{ B2C?: PriceList }>(orgId, "price_list_cache");
  const list = cache?.B2C;
  return list && (list.v ?? 0) >= 3 && Array.isArray(list.rows) ? list : null;
}
