import "server-only";
import { and, count, desc, eq, gte, inArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";

/** Admin-managed Early COD terms. `version` changes whenever terms change; subscriptions keep the version they accepted. */
export interface EarlyCodTerms { enabled: boolean; feeBps: number; cycleDays: number; standardCycleDays: number; minDelivered: number; requireKyc: boolean; version: number }
export const EARLY_COD_DEFAULTS: EarlyCodTerms = { enabled: true, feeBps: 150, cycleDays: 2, standardCycleDays: 7, minDelivered: 0, requireKyc: true, version: 1 };
export const earlyCodTerms = async () => ({ ...EARLY_COD_DEFAULTS, ...(await getSetting<Partial<EarlyCodTerms>>("early_cod_terms", EARLY_COD_DEFAULTS)).value }) as EarlyCodTerms;

/**
 * Who may have Early COD (owner 2026-12-05): nobody by default, the owner's own accounts included. Vishwaship turns it on
 * per account (Admin). An account may ask for it (support ticket) once it is 3 months old and has dispatched on average
 * 500 orders a month over the last 3 months (1,500 in 90 days); otherwise it is told it is not eligible yet.
 */
export const EARLY_COD_RULE = { days: 90, months: 3, perMonth: 500 } as const;
const DAY = 86_400_000;

/** The accounts Vishwaship turned Early COD on for (Admin; a per-account switch, never a plan or global default). */
export async function earlyCodApprovedOrgs(orgIds?: string[], q?: Pick<Awaited<ReturnType<typeof getDb>>, "select">): Promise<Set<string>> {
  if (orgIds && !orgIds.length) return new Set();
  const db = q ?? (await getDb());
  const F = schema.featureOverrides;
  const rows = await db.select({ orgId: F.orgId }).from(F).where(and(eq(F.module, "early_cod"), eq(F.enabled, true), ...(orgIds ? [inArray(F.orgId, orgIds)] : [])));
  return new Set(rows.map((r) => r.orgId).filter((x): x is string => !!x));
}

/**
 * Whether the account is shown Early COD at all. Only accounts Vishwaship turned it on for, and never an account that
 * has (or had) a Shopify store connected: Shopify App Store rule 1.1.16 forbids an app that offers faster payment of
 * receivables for a fee, so merchants who use the Shopify app are not offered it anywhere in the portal.
 */
export async function earlyCodOffered(orgId: string): Promise<boolean> {
  if (!(await earlyCodApprovedOrgs([orgId])).has(orgId)) return false;
  const db = await getDb();
  const C = schema.storeConnections;
  const [shop] = await db.select({ id: C.id }).from(C).where(and(eq(C.orgId, orgId), eq(C.platform, "shopify"))).limit(1);
  return !shop;
}

/** How the account stands against the rule: account age and orders dispatched in the last 3 months. */
export async function earlyCodVolume(orgId: string, now = new Date()) {
  const db = await getDb();
  const [org] = await db.select({ createdAt: schema.orgs.createdAt }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  const S = schema.shipments;
  const [n] = await db.select({ n: count() }).from(S).where(and(eq(S.orgId, orgId), eq(S.bookingStatus, "confirmed"), gte(S.createdAt, new Date(now.getTime() - EARLY_COD_RULE.days * DAY))));
  const ageDays = org ? Math.floor((now.getTime() - org.createdAt.getTime()) / DAY) : 0;
  const dispatched = Number(n?.n ?? 0);
  const avgPerMonth = Math.floor(dispatched / EARLY_COD_RULE.months);
  const qualifies = ageDays >= EARLY_COD_RULE.days && avgPerMonth >= EARLY_COD_RULE.perMonth;
  return { ageDays, dispatched, avgPerMonth, qualifies };
}

/** The rule in words, for the customer when they do not meet it. */
export function notEligibleText(v: { ageDays: number; avgPerMonth: number }) {
  const why = [
    ...(v.ageDays < EARLY_COD_RULE.days ? [`your account is ${v.ageDays} day(s) old (3 months needed)`] : []),
    ...(v.avgPerMonth < EARLY_COD_RULE.perMonth ? [`you dispatched ${v.avgPerMonth} orders a month on average in the last 3 months (${EARLY_COD_RULE.perMonth} needed)`] : []),
  ];
  return `You are not eligible for Early COD yet: ${why.join(" and ")}. Early COD is available to accounts older than 3 months that dispatch on average ${EARLY_COD_RULE.perMonth} or more orders a month.`;
}

export async function earlyCodState(orgId: string, now = new Date()) {
  const db = await getDb();
  const terms = await earlyCodTerms();
  const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, orgId));
  const approved = (await earlyCodApprovedOrgs([orgId])).has(orgId);
  const [sub0] = await db.select().from(schema.earlyCodSubscriptions).where(and(eq(schema.earlyCodSubscriptions.orgId, orgId), eq(schema.earlyCodSubscriptions.status, "active"))).orderBy(desc(schema.earlyCodSubscriptions.startedAt)).limit(1);
  const sub = approved ? sub0 : undefined; // an account Vishwaship turned off gets no early payout
  const volume = await earlyCodVolume(orgId, now);
  const delivered = await db.select({ s: schema.shipments, o: schema.orders, item: schema.codRemittanceItems }).from(schema.shipments)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
    .leftJoin(schema.codRemittanceItems, eq(schema.codRemittanceItems.shipmentId, schema.shipments.id))
    .where(and(eq(schema.shipments.orgId, orgId), gte(schema.orders.codAmountPaise, 1), eq(schema.shipments.status, "delivered")));
  const reasons: string[] = [];
  if (!approved) reasons.push("Early COD is turned on by Vishwaship only for approved accounts.");
  if (!terms.enabled) reasons.push("Early COD is not open for new subscriptions right now.");
  if (terms.requireKyc && org?.kycStatus !== "approved") reasons.push("Complete KYC (approved) to receive COD payouts.");
  if (delivered.length < terms.minDelivered) reasons.push(`At least ${terms.minDelivered} delivered COD shipments are needed (you have ${delivered.length}).`);
  const feeBps = sub?.feeBps ?? terms.feeBps;
  const cycle = sub?.cycleDays ?? terms.cycleDays;
  const qualifying = delivered.filter((d) => !d.item).map((d) => {
    const at = d.s.lastEventAt ?? d.s.createdAt;
    const fee = Math.round((d.o.codAmountPaise * feeBps) / 10_000);
    return { shipmentId: d.s.id, orderId: d.o.id, orderNumber: d.o.orderNumber, awb: d.s.awb, deliveredAt: at, cod: d.o.codAmountPaise, fee, net: d.o.codAmountPaise - fee,
      payoutAt: sub ? new Date(at.getTime() + cycle * 86400_000) : nextWedSat(at) };
  });
  return { terms, sub: sub ?? null, approved, volume, eligible: reasons.length === 0, reasons, qualifying, termsChanged: !!sub && sub.termsVersion !== terms.version };
}

/** Standard payout day (cod/payouts.ts): the first Wednesday / Saturday (IST) after the delivery day, at the earliest. */
function nextWedSat(delivered: Date) {
  const ist = new Date(delivered.getTime() + 5.5 * 3600_000);
  let d = Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) + DAY;
  while (![3, 6].includes(new Date(d).getUTCDay())) d += DAY;
  return new Date(d);
}
