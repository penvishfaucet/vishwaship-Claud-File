import "server-only";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { hasRole } from "@/server/auth/rbac";
import { ROLE_COL } from "@/server/auth/role-column";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { pctOf } from "@/lib/money";
import { getSetting } from "@/server/quotes/service";

/**
 * Sales team commission (Admin → CRM → Sales Team; salesman: CRM → My Earnings).
 *  - A CRM lead is given to a salesman (by hand, or automatically in turn). When the lead signs up, the customer
 *    account is tied to that salesman (orgs.sales_user_id) from that moment.
 *  - Commission (owner 2026-12-11) = a % of the customer's FREIGHT on each delivered shipment — sales executive 0.5%,
 *    sales manager 1% by default — plus the optional profit share below; the total per shipment is never more than
 *    Vishwaship's profit on it (nothing on a loss).
 *  - (older rule, still available) a share (%) of Vishwaship's profit on each DELIVERED shipment of that customer, booked within
 *    `months` of the sign-up, plus an optional one-time bonus after the customer's first delivered shipment.
 *    Profit is the Profit & Loss figure (charged − cost − GST payable). A shipment with no profit earns nothing, so the
 *    commission can never be more than what Vishwaship made. Cancelled / RTO / undelivered shipments earn nothing.
 *  - A shipment counts `holdDays` after delivery (weight disputes and courier revisions have settled by then).
 *  - Commission is a cost in Profit & Loss on the day it is earned.
 *  - The salesman asks for a payout of his balance; the owner pays by UPI / bank and marks it paid with the UTR.
 *  - Franchise customers are left out (their margin already goes to the franchise).
 */
export class SalesError extends Error {}

export type SalesSettings = {
  /** Share of profit per delivered shipment, in basis points (1000 = 10%). */
  shareBps: number;
  /** % of the customer's freight per delivered shipment, sales executive (50 = 0.5%). */
  freightBps: number;
  /** Same for a sales manager (100 = 1%). */
  mgrFreightBps: number;
  /** One-time bonus per converted customer (after its first delivered shipment). */
  bonusPaise: number;
  /** Shipments booked within this many months of the sign-up earn commission. */
  months: number;
  /** Days after delivery before a shipment counts. */
  holdDays: number;
  /** Smallest payout a salesman can ask for. */
  minPayoutPaise: number;
  /** New leads without an owner go to the sales team in turn. */
  autoAssign: boolean;
};
export const SALES_KEY = "sales_commission";
export const SALES_DEFAULT: SalesSettings = { shareBps: 0, freightBps: 50, mgrFreightBps: 100, bonusPaise: 0, months: 3, holdDays: 7, minPayoutPaise: 50_000, autoAssign: false };

export async function salesSettings(): Promise<SalesSettings> {
  return { ...SALES_DEFAULT, ...(await getSetting<Partial<SalesSettings>>(SALES_KEY, SALES_DEFAULT)).value };
}

type Rep = typeof schema.salesReps.$inferSelect;
export type Terms = { shareBps: number; bonusPaise: number; months: number };
/** A salesman's own terms where set, else the default. */
export const termsFor = (rep: Pick<Rep, "shareBps" | "bonusPaise" | "months"> | null | undefined, s: SalesSettings): Terms => ({
  shareBps: rep?.shareBps ?? s.shareBps, bonusPaise: rep?.bonusPaise ?? s.bonusPaise, months: rep?.months ?? s.months,
});
/** Commission on one shipment: freight % + profit share, never more than the profit, nothing on a loss. */
export function commissionFor(freightPaise: number, profitPaise: number, freightBps: number, shareBps: number) {
  if (profitPaise <= 0) return 0;
  const total = (freightPaise > 0 && freightBps > 0 ? pctOf(freightPaise, freightBps) : 0) + shareFor(profitPaise, shareBps);
  return Math.min(total, profitPaise);
}
/** Commission on one shipment: a share of the profit, nothing on a loss. */
export const shareFor = (profitPaise: number, bps: number) => (profitPaise > 0 && bps > 0 ? pctOf(profitPaise, bps) : 0);
const addMonths = (d: Date, m: number) => { const x = new Date(d); x.setUTCMonth(x.getUTCMonth() + m); return x; };

const num = (v: unknown, lo: number, hi: number, what: string) => {
  const n = Number(String(v ?? "").trim() || 0);
  if (!Number.isFinite(n) || n < lo || n > hi) throw new SalesError(`${what}: enter a number between ${lo} and ${hi}`);
  return n;
};

export async function saveSalesSettings(actor: string, input: Record<string, unknown>) {
  const value: SalesSettings = {
    shareBps: Math.round(num(input.sharePct, 0, 50, "Profit share %") * 100),
    freightBps: Math.round(num(input.freightPct ?? 0.5, 0, 5, "Executive % of freight") * 100),
    mgrFreightBps: Math.round(num(input.mgrFreightPct ?? 1, 0, 5, "Manager % of freight") * 100),
    bonusPaise: Math.round(num(input.bonusRupees, 0, 10_000, "Bonus ₹") * 100),
    months: Math.round(num(input.months, 1, 60, "Months")),
    holdDays: Math.round(num(input.holdDays, 0, 60, "Hold days")),
    minPayoutPaise: Math.round(num(input.minPayoutRupees, 0, 100_000, "Minimum payout ₹") * 100),
    autoAssign: input.autoAssign === "on" || input.autoAssign === true,
  };
  const db = await getDb();
  const [cur] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, SALES_KEY));
  await db.insert(schema.pricingSettings).values({ key: SALES_KEY, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, version: (cur?.version ?? 0) + 1, updatedAt: new Date() } });
  await audit({ actorUserId: actor, actorKind: "staff", action: "sales.settings", targetType: "setting", targetId: SALES_KEY, details: value });
}

/** Owner sets one salesman's own terms (blank = the default) and whether he gets leads automatically. */
export async function saveRepTerms(actor: string, userId: string, input: Record<string, unknown>) {
  const blank = (v: unknown) => String(v ?? "").trim() === "";
  const next = {
    shareBps: blank(input.sharePct) ? null : Math.round(num(input.sharePct, 0, 50, "Profit share %") * 100),
    bonusPaise: blank(input.bonusRupees) ? null : Math.round(num(input.bonusRupees, 0, 10_000, "Bonus ₹") * 100),
    months: blank(input.months) ? null : Math.round(num(input.months, 1, 60, "Months")),
    autoAssign: input.autoAssign === "on" || input.autoAssign === true,
    updatedAt: new Date(),
  };
  const db = await getDb();
  await db.insert(schema.salesReps).values({ userId, ...next }).onConflictDoUpdate({ target: schema.salesReps.userId, set: next });
  await audit({ actorUserId: actor, actorKind: "staff", action: "sales.rep_terms", targetType: "user", targetId: userId, details: { shareBps: next.shareBps, bonusPaise: next.bonusPaise, months: next.months, autoAssign: next.autoAssign } });
}

/** The salesman's own payout details (UPI ID and the name on it). */
export async function savePayoutDetails(userId: string, upiId: string, accountName: string) {
  const upi = upiId.trim().toLowerCase(), name = accountName.trim().slice(0, 80);
  if (!/^[a-z0-9._-]{2,}@[a-z0-9.-]{2,}$/.test(upi)) throw new SalesError("UPI ID looks wrong (example: name@okhdfcbank)");
  if (name.length < 2) throw new SalesError("Enter the name on the UPI / bank account");
  const db = await getDb();
  await db.insert(schema.salesReps).values({ userId, upiId: upi, accountName: name }).onConflictDoUpdate({ target: schema.salesReps.userId, set: { upiId: upi, accountName: name, updatedAt: new Date() } });
  await audit({ actorUserId: userId, actorKind: "staff", action: "sales.payout_details", targetType: "user", targetId: userId, details: {} });
}

// ---------------- leads → salesman ----------------
/** Active sales staff who take leads automatically. */
export async function autoAssignPool() {
  const db = await getDb();
  const staff = (await db.select({ id: schema.users.id, role: ROLE_COL }).from(schema.users)
    .where(and(eq(schema.users.kind, "staff"), eq(schema.users.active, true)))).filter((u) => hasRole(u.role, "sales"));
  if (!staff.length) return [];
  const reps = await db.select().from(schema.salesReps).where(inArray(schema.salesReps.userId, staff.map((u) => u.id)));
  return staff.filter((u) => reps.find((r) => r.userId === u.id)?.autoAssign !== false).map((u) => u.id);
}

/** Whose turn it is: the salesman who got a lead longest ago (null when auto-assign is off or there is no sales staff). */
export async function nextSalesman(): Promise<string | null> {
  if (!(await salesSettings()).autoAssign) return null;
  const pool = await autoAssignPool();
  if (!pool.length) return null;
  const db = await getDb();
  const last = await db.select({ userId: schema.crmLeads.assignedTo, at: sql<Date | null>`max(${schema.crmLeads.createdAt})` }).from(schema.crmLeads)
    .where(inArray(schema.crmLeads.assignedTo, pool)).groupBy(schema.crmLeads.assignedTo);
  const at = (id: string) => { const v = last.find((x) => x.userId === id)?.at; return v ? new Date(v).getTime() : 0; };
  return [...pool].sort((a, b) => at(a) - at(b) || a.localeCompare(b))[0];
}

/** Signed-up leads that have a salesman → the customer account is his from now on. Franchise customers are left out. */
export async function linkSalesOwners(now = new Date()) {
  const db = await getDb();
  const rows = await db.select({ orgId: schema.orgs.id, userId: schema.crmLeads.assignedTo, leadId: schema.crmLeads.id }).from(schema.crmLeads)
    .innerJoin(schema.orgs, eq(schema.orgs.id, schema.crmLeads.orgId))
    .innerJoin(schema.users, and(eq(schema.users.id, schema.crmLeads.assignedTo), eq(schema.users.kind, "staff"), eq(schema.users.active, true)))
    .where(and(isNull(schema.orgs.salesUserId), isNull(schema.orgs.franchiseId))).limit(200);
  let n = 0;
  for (const r of rows) {
    if (!r.userId) continue;
    const done = await db.update(schema.orgs).set({ salesUserId: r.userId, salesFrom: now }).where(and(eq(schema.orgs.id, r.orgId), isNull(schema.orgs.salesUserId))).returning({ id: schema.orgs.id });
    if (done.length) { n++; await audit({ actorUserId: null, actorKind: "system", orgId: r.orgId, action: "sales.customer_linked", targetType: "user", targetId: r.userId, details: { leadId: r.leadId } }); }
  }
  return n;
}

/** Owner moves a customer to another salesman (or to nobody). Earned commission stays with whoever earned it. */
export async function setCustomerSalesman(actor: string, orgId: string, userId: string | null) {
  const db = await getDb();
  await db.update(schema.orgs).set(userId ? { salesUserId: userId, salesFrom: sql`coalesce(${schema.orgs.salesFrom}, now())` } : { salesUserId: null }).where(eq(schema.orgs.id, orgId));
  await audit({ actorUserId: actor, actorKind: "staff", orgId, action: "sales.customer_salesman", targetType: "user", targetId: userId ?? "-", details: {} });
}

// ---------------- commission ----------------
/** Delivered shipments of salesmen's customers → commission lines. Idempotent (one line per shipment, one bonus per customer). */
export async function accrueSalesCommissions(now = new Date()) {
  await linkSalesOwners(now);
  const s = await salesSettings();
  const db = await getDb();
  const orgs = await db.select({ id: schema.orgs.id, userId: schema.orgs.salesUserId, from: schema.orgs.salesFrom }).from(schema.orgs)
    .where(and(sql`${schema.orgs.salesUserId} is not null`, sql`${schema.orgs.salesFrom} is not null`, isNull(schema.orgs.franchiseId)));
  if (!orgs.length) return 0;
  const reps = await db.select().from(schema.salesReps).where(inArray(schema.salesReps.userId, [...new Set(orgs.map((o) => o.userId!))]));
  const { pnlShipments } = await import("@/server/finance/pnl");
  const settled = new Date(now.getTime() - s.holdDays * 86400_000);
  let made = 0;
  for (const o of orgs) {
    const t = termsFor(reps.find((r) => r.userId === o.userId), s);
    const rep = reps.find((r) => r.userId === o.userId);
    const fBps = rep?.isManager ? s.mgrFreightBps : s.freightBps;
    if (!t.shareBps && !t.bonusPaise && !fBps) continue;
    const until = addMonths(o.from!, t.months);
    const due = await db.select({ id: schema.shipments.id, createdAt: schema.shipments.createdAt, deliveredAt: schema.shipments.deliveredAt }).from(schema.shipments)
      .leftJoin(schema.salesCommissions, eq(schema.salesCommissions.shipmentId, schema.shipments.id))
      .where(and(eq(schema.shipments.orgId, o.id), eq(schema.shipments.status, "delivered"), eq(schema.shipments.bookingStatus, "confirmed"),
        sql`${schema.shipments.deliveredAt} <= ${settled}`, sql`${schema.shipments.createdAt} >= ${o.from!}`, sql`${schema.shipments.createdAt} < ${until}`,
        isNull(schema.salesCommissions.id))).limit(500);
    if (!due.length) continue;
    const times = due.map((d) => d.createdAt.getTime());
    const { rows } = await pnlShipments({ from: new Date(Math.min(...times)), to: new Date(Math.max(...times)) }, o.id);
    const profit = new Map(rows.map((r) => [r.id, r.profit]));
    const freight = new Map(rows.map((r) => [r.id, r.chFreight]));
    for (const d of due) {
      const basis = profit.get(d.id);
      if (basis == null) continue;
      const ins = await db.insert(schema.salesCommissions).values({ id: newId("scm"), userId: o.userId!, orgId: o.id, shipmentId: d.id, kind: "share", basisPaise: basis, bps: fBps + t.shareBps, amountPaise: commissionFor(freight.get(d.id) ?? 0, basis, fBps, t.shareBps), earnedAt: now })
        .onConflictDoNothing().returning({ id: schema.salesCommissions.id });
      made += ins.length;
    }
    if (t.bonusPaise > 0) {
      const ins = await db.insert(schema.salesCommissions).values({ id: newId("scm"), userId: o.userId!, orgId: o.id, shipmentId: null, kind: "bonus", amountPaise: t.bonusPaise, earnedAt: now })
        .onConflictDoNothing().returning({ id: schema.salesCommissions.id });
      made += ins.length;
    }
  }
  return made;
}

/** Owner cancels a wrong commission line (it leaves the salesman's balance and Profit & Loss). */
export async function voidCommission(actor: string, id: string, reason: string) {
  const db = await getDb();
  await db.update(schema.salesCommissions).set({ status: "void", voidReason: reason.trim().slice(0, 200) || "Cancelled" }).where(eq(schema.salesCommissions.id, id));
  await audit({ actorUserId: actor, actorKind: "staff", action: "sales.commission_void", targetType: "sales_commission", targetId: id, details: { reason } });
}

type Q = Record<string, unknown>;
const rowsOf = (r: unknown) => (((r as { rows?: Q[] }).rows ?? (r as Q[])) as Q[]);
const n = (v: unknown) => Number(v ?? 0) || 0;

/** Sales commission earned per customer in a period: a cost in Profit & Loss. */
export async function commissionByOrg(range: { from: Date; to: Date } | null, orgId?: string) {
  const db = await getDb();
  const res = await db.execute(sql`select org_id, coalesce(sum(amount_paise), 0)::bigint as amt from sales_commissions where status = 'earned'
    ${range ? sql`and earned_at >= ${range.from} and earned_at <= ${range.to}` : sql``} ${orgId ? sql`and org_id = ${orgId}` : sql``} group by org_id`);
  return new Map(rowsOf(res).map((x) => [String(x.org_id), n(x.amt)]));
}

export type RepMoney = { earned: number; bonus: number; paid: number; requested: number; balance: number; thisMonth: number };
/** Earned, paid, asked for and still available, per salesman. */
export async function repMoney(userIds: string[], now = new Date()): Promise<Map<string, RepMoney>> {
  const out = new Map<string, RepMoney>(userIds.map((id) => [id, { earned: 0, bonus: 0, paid: 0, requested: 0, balance: 0, thisMonth: 0 }]));
  if (!userIds.length) return out;
  const db = await getDb();
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  const monthStart = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), 1) - 5.5 * 3600_000);
  const [c, p] = await Promise.all([
    db.select({ userId: schema.salesCommissions.userId, earned: sql<number>`coalesce(sum(${schema.salesCommissions.amountPaise}), 0)::bigint`,
      bonus: sql<number>`coalesce(sum(${schema.salesCommissions.amountPaise}) filter (where ${schema.salesCommissions.kind} = 'bonus'), 0)::bigint`,
      month: sql<number>`coalesce(sum(${schema.salesCommissions.amountPaise}) filter (where ${schema.salesCommissions.earnedAt} >= ${monthStart}), 0)::bigint` })
      .from(schema.salesCommissions).where(and(inArray(schema.salesCommissions.userId, userIds), eq(schema.salesCommissions.status, "earned"))).groupBy(schema.salesCommissions.userId),
    db.select({ userId: schema.salesPayouts.userId, paid: sql<number>`coalesce(sum(${schema.salesPayouts.amountPaise}) filter (where ${schema.salesPayouts.status} = 'paid'), 0)::bigint`,
      requested: sql<number>`coalesce(sum(${schema.salesPayouts.amountPaise}) filter (where ${schema.salesPayouts.status} = 'requested'), 0)::bigint` })
      .from(schema.salesPayouts).where(inArray(schema.salesPayouts.userId, userIds)).groupBy(schema.salesPayouts.userId),
  ]);
  for (const r of c) { const m = out.get(r.userId)!; m.earned = n(r.earned); m.bonus = n(r.bonus); m.thisMonth = n(r.month); }
  for (const r of p) { const m = out.get(r.userId)!; m.paid = n(r.paid); m.requested = n(r.requested); }
  for (const m of out.values()) m.balance = m.earned - m.paid - m.requested;
  return out;
}

export type RepLeads = { total: number; open: number; signedUp: number; lost: number; customers: number; shipping: number };
/** Lead and customer counts per salesman. shipping = customers with at least one commission line. */
export async function repLeads(userIds: string[]): Promise<Map<string, RepLeads>> {
  const out = new Map<string, RepLeads>(userIds.map((id) => [id, { total: 0, open: 0, signedUp: 0, lost: 0, customers: 0, shipping: 0 }]));
  if (!userIds.length) return out;
  const db = await getDb();
  const L = schema.crmLeads;
  const [l, o, sh] = await Promise.all([
    db.select({ userId: L.assignedTo, total: sql<number>`count(*)::int`, signedUp: sql<number>`count(*) filter (where ${L.status} = 'signed_up')::int`,
      lost: sql<number>`count(*) filter (where ${L.status} in ('lost', 'not_interested'))::int` }).from(L).where(inArray(L.assignedTo, userIds)).groupBy(L.assignedTo),
    db.select({ userId: schema.orgs.salesUserId, c: sql<number>`count(*)::int` }).from(schema.orgs).where(inArray(schema.orgs.salesUserId, userIds)).groupBy(schema.orgs.salesUserId),
    db.select({ userId: schema.salesCommissions.userId, c: sql<number>`count(distinct ${schema.salesCommissions.orgId})::int` }).from(schema.salesCommissions)
      .where(and(inArray(schema.salesCommissions.userId, userIds), eq(schema.salesCommissions.status, "earned"))).groupBy(schema.salesCommissions.userId),
  ]);
  for (const r of l) { const m = out.get(r.userId!)!; m.total = n(r.total); m.signedUp = n(r.signedUp); m.lost = n(r.lost); m.open = m.total - m.signedUp - m.lost; }
  for (const r of o) out.get(r.userId!)!.customers = n(r.c);
  for (const r of sh) out.get(r.userId)!.shipping = n(r.c);
  return out;
}

/** The salesman's customers with what each has earned him. */
export async function repCustomers(userId: string) {
  const db = await getDb();
  const res = await db.execute(sql`
    select o.id, coalesce(nullif(o.business_name, ''), o.name) as name, o.sales_from,
      (select count(*)::int from sales_commissions c where c.org_id = o.id and c.user_id = ${userId} and c.kind = 'share' and c.status = 'earned') as shipments,
      (select coalesce(sum(c.amount_paise), 0)::bigint from sales_commissions c where c.org_id = o.id and c.user_id = ${userId} and c.status = 'earned') as earned
    from orgs o where o.sales_user_id = ${userId} order by o.sales_from desc nulls last limit 300`);
  return rowsOf(res).map((x) => ({ orgId: String(x.id), name: String(x.name), since: x.sales_from ? new Date(x.sales_from as string) : null, shipments: n(x.shipments), earned: n(x.earned) }));
}

/** Latest commission lines of a salesman (zero lines — loss shipments — are left out). */
export async function repLines(userId: string, limit = 100) {
  const db = await getDb();
  const res = await db.execute(sql`
    select c.id, c.kind, c.amount_paise, c.basis_paise, c.bps, c.earned_at, c.status, s.awb, coalesce(nullif(o.business_name, ''), o.name) as org
    from sales_commissions c left join shipments s on s.id = c.shipment_id left join orgs o on o.id = c.org_id
    where c.user_id = ${userId} and c.amount_paise > 0 order by c.earned_at desc, c.id desc limit ${limit}`);
  return rowsOf(res).map((x) => ({ id: String(x.id), kind: String(x.kind), amount: n(x.amount_paise), basis: n(x.basis_paise), bps: n(x.bps), earnedAt: new Date(x.earned_at as string), status: String(x.status), awb: (x.awb as string | null) ?? null, org: String(x.org ?? "") }));
}

// ---------------- payouts ----------------
export async function repPayouts(userId?: string, limit = 100) {
  const db = await getDb();
  return db.select().from(schema.salesPayouts).where(userId ? eq(schema.salesPayouts.userId, userId) : undefined).orderBy(desc(schema.salesPayouts.requestedAt)).limit(limit);
}

/** The salesman asks for money from his balance. One open request at a time. */
export async function requestPayout(userId: string, amountRupees: unknown) {
  const s = await salesSettings();
  const amount = Math.round(num(amountRupees, 1, 10_000_000, "Amount ₹") * 100);
  const db = await getDb();
  const [rep] = await db.select().from(schema.salesReps).where(eq(schema.salesReps.userId, userId));
  if (!rep?.upiId) throw new SalesError("Save your UPI ID first — the payout is sent there");
  const m = (await repMoney([userId])).get(userId)!;
  if (m.requested > 0) throw new SalesError("You already have a payout request waiting");
  if (amount < s.minPayoutPaise) throw new SalesError(`Minimum payout is ₹${(s.minPayoutPaise / 100).toLocaleString("en-IN")}`);
  if (amount > m.balance) throw new SalesError(`You can ask for up to ₹${(m.balance / 100).toLocaleString("en-IN")}`);
  const id = newId("spo");
  await db.insert(schema.salesPayouts).values({ id, userId, amountPaise: amount, upiId: rep.upiId, accountName: rep.accountName });
  await audit({ actorUserId: userId, actorKind: "staff", action: "sales.payout_request", targetType: "sales_payout", targetId: id, details: { amountPaise: amount } });
  return id;
}

/** Owner marks a request paid (with the UTR / UPI reference) or rejects it (the money goes back to the balance). */
export async function decidePayout(actor: string, id: string, decision: "paid" | "rejected", utr: string, note: string) {
  if (decision === "paid" && utr.trim().length < 4) throw new SalesError("Enter the UTR / UPI reference of the payment");
  const db = await getDb();
  const done = await db.update(schema.salesPayouts).set({ status: decision, utr: utr.trim() || null, note: note.trim().slice(0, 200) || null, decidedBy: actor, decidedAt: new Date() })
    .where(and(eq(schema.salesPayouts.id, id), eq(schema.salesPayouts.status, "requested"))).returning({ id: schema.salesPayouts.id, amountPaise: schema.salesPayouts.amountPaise, userId: schema.salesPayouts.userId });
  if (!done.length) throw new SalesError("This request was already decided");
  await audit({ actorUserId: actor, actorKind: "staff", action: `sales.payout_${decision}`, targetType: "sales_payout", targetId: id, details: { amountPaise: done[0].amountPaise, userId: done[0].userId } });
}

/** Everyone who works leads, with their terms, lead counts and money (Sales Team page). */
export async function salesTeam() {
  const { crmStaff } = await import("./leads");
  const [staff, s] = await Promise.all([crmStaff(), salesSettings()]);
  const ids = staff.map((u) => u.id);
  const db = await getDb();
  const [reps, money, leads] = await Promise.all([
    ids.length ? db.select().from(schema.salesReps).where(inArray(schema.salesReps.userId, ids)) : Promise.resolve([] as Rep[]),
    repMoney(ids), repLeads(ids),
  ]);
  return { settings: s, team: staff.map((u) => { const rep = reps.find((r) => r.userId === u.id) ?? null; return { ...u, rep, terms: termsFor(rep, s), money: money.get(u.id)!, leads: leads.get(u.id)! }; }) };
}
