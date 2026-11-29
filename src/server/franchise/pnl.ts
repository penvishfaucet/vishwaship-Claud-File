import "server-only";
import { and, desc, eq, gte, isNull, lte, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { pctOf } from "@/lib/money";
import type { PnlRange } from "@/server/finance/pnl";

/**
 * Profit and loss on every shipment, split between Vishwaship and the franchise (owner 2026-11-29).
 * All amounts pre-GST, from the price snapshot saved at booking (quotes.priced) — a later rate change never reprices.
 *
 *   customer freight  = what the customer was charged (sellingSubtotal)
 *   franchise buy     = Vishwaship's price to the franchise = courier cost + base markup (on the markup-eligible part)
 *   carrier cost      = the courier's confirmed charge, else the quoted cost (then the line is "provisional")
 *   franchise margin  = customer freight − franchise buy        (the franchise's commission on this shipment)
 *   Vishwaship margin = franchise buy − carrier cost
 * Direct customers (no franchise): the whole margin is Vishwaship's.
 * Cancelled shipments are left out. The franchise view never carries the carrier cost or Vishwaship's margin.
 */
export type ShipPnl = {
  shipmentId: string; orgId: string; business: string; franchiseId: string | null; orderNumber: string; awb: string | null; carrierName: string;
  status: string; createdAt: Date; deliveredAt: Date | null;
  revenuePaise: number; buyPaise: number; carrierCostPaise: number; quotedCostPaise: number;
  franchiseMarginPaise: number; vishwashipMarginPaise: number; provisional: boolean;
};
export type FranchiseShipPnl = Omit<ShipPnl, "carrierCostPaise" | "quotedCostPaise" | "vishwashipMarginPaise">;

type Priced = { sellingSubtotal?: number; eligibleCostPreTax?: number; passThroughPreTax?: number; costPreTax?: number };

/** One shipment's split. baseBps null = franchise commission not set up (or a direct customer): the franchise earns nothing. */
export function splitShipment(p: Priced, s: { costPaise: number; carrierChargePaise: number | null }, baseBps: number | null) {
  const revenue = Number(p.sellingSubtotal ?? 0);
  const eligible = Number(p.eligibleCostPreTax ?? 0), pass = Number(p.passThroughPreTax ?? 0);
  const quoted = Number(p.costPreTax ?? s.costPaise);
  const carrier = s.carrierChargePaise ?? quoted;
  const buy = baseBps == null ? revenue : eligible + pctOf(eligible, baseBps) + pass;
  return { revenuePaise: revenue, buyPaise: buy, carrierCostPaise: carrier, quotedCostPaise: quoted, franchiseMarginPaise: revenue - buy, vishwashipMarginPaise: buy - carrier, provisional: s.carrierChargePaise == null };
}

/** Shipments with their split, for one franchise, all franchise customers, or direct customers. Newest first. */
export async function shipmentPnl(opts: { range: PnlRange; franchiseId?: string; scope?: "franchise" | "direct" | "all"; orgId?: string; limit?: number }): Promise<ShipPnl[]> {
  const db = await getDb();
  const scope = opts.franchiseId ? "franchise" : opts.scope ?? "all";
  const rows = await db.select({
    shipmentId: schema.shipments.id, orgId: schema.shipments.orgId, business: schema.orgs.businessName, franchiseId: schema.shipments.franchiseId,
    orderNumber: schema.orders.orderNumber, awb: schema.shipments.awb, carrierName: schema.shipments.carrierName, status: schema.shipments.status,
    createdAt: schema.shipments.createdAt, deliveredAt: schema.shipments.deliveredAt, costPaise: schema.shipments.costPaise, carrierChargePaise: schema.shipments.carrierChargePaise,
    priced: schema.quotes.priced, baseBps: schema.franchises.baseMarkupBps,
  }).from(schema.shipments)
    .innerJoin(schema.orgs, eq(schema.orgs.id, schema.shipments.orgId))
    .innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId))
    .innerJoin(schema.quotes, eq(schema.quotes.id, schema.shipments.quoteId))
    .leftJoin(schema.franchises, eq(schema.franchises.id, schema.shipments.franchiseId))
    .where(and(
      eq(schema.shipments.bookingStatus, "confirmed"), ne(schema.shipments.status, "cancelled"),
      opts.range ? gte(schema.shipments.createdAt, opts.range.from) : undefined, opts.range ? lte(schema.shipments.createdAt, opts.range.to) : undefined,
      opts.franchiseId ? eq(schema.shipments.franchiseId, opts.franchiseId) : scope === "franchise" ? sql`${schema.shipments.franchiseId} is not null` : scope === "direct" ? isNull(schema.shipments.franchiseId) : undefined,
      opts.orgId ? eq(schema.shipments.orgId, opts.orgId) : undefined,
    ))
    .orderBy(desc(schema.shipments.createdAt)).limit(Math.min(opts.limit ?? 5000, 20000));
  return rows.map((r) => {
    // ownership at booking time (stamped on the shipment): a customer who moved keeps its old shipments with the old owner
    const fr = r.franchiseId;
    const split = splitShipment(r.priced as Priced, r, fr ? r.baseBps : null);
    return {
      shipmentId: r.shipmentId, orgId: r.orgId, business: r.business, franchiseId: fr, orderNumber: r.orderNumber, awb: r.awb, carrierName: r.carrierName,
      status: r.status, createdAt: r.createdAt, deliveredAt: r.deliveredAt, ...split,
    };
  });
}

export type PnlTotals = { shipments: number; revenuePaise: number; buyPaise: number; carrierCostPaise: number; franchiseMarginPaise: number; vishwashipMarginPaise: number; provisional: number; lossShipments: number };
export function totals(rows: Array<Pick<ShipPnl, "revenuePaise" | "buyPaise" | "carrierCostPaise" | "franchiseMarginPaise" | "vishwashipMarginPaise" | "provisional">>): PnlTotals {
  const t: PnlTotals = { shipments: rows.length, revenuePaise: 0, buyPaise: 0, carrierCostPaise: 0, franchiseMarginPaise: 0, vishwashipMarginPaise: 0, provisional: 0, lossShipments: 0 };
  for (const r of rows) {
    t.revenuePaise += r.revenuePaise; t.buyPaise += r.buyPaise; t.carrierCostPaise += r.carrierCostPaise;
    t.franchiseMarginPaise += r.franchiseMarginPaise; t.vishwashipMarginPaise += r.vishwashipMarginPaise;
    if (r.provisional) t.provisional++;
    if (r.franchiseMarginPaise < 0 || r.vishwashipMarginPaise < 0) t.lossShipments++;
  }
  return t;
}

/** The franchise's own view: no carrier cost, no Vishwaship margin. */
export async function franchisePnl(franchiseId: string, range: PnlRange) {
  const rows = (await shipmentPnl({ range, franchiseId })).filter((r) => r.franchiseId === franchiseId);
  const ships: FranchiseShipPnl[] = rows.map(({ carrierCostPaise: _c, quotedCostPaise: _q, vishwashipMarginPaise: _v, ...r }) => r);
  const t = totals(rows);
  const expenses = await expensesOf(franchiseId, range);
  const expensePaise = expenses.reduce((s, e) => s + e.amountPaise, 0);
  // earned (delivered) commission + incentive in the period — what is actually payable
  const db = await getDb();
  const [earned] = await db.select({ amt: sql<number>`coalesce(sum(${schema.franchiseCommissions.amountPaise}), 0)::bigint`, n: sql<number>`count(distinct ${schema.franchiseCommissions.shipmentId})::int`, inc: sql<number>`coalesce(sum(${schema.franchiseCommissions.amountPaise}) filter (where ${schema.franchiseCommissions.kind} = 'incentive'), 0)::bigint` })
    .from(schema.franchiseCommissions).where(and(eq(schema.franchiseCommissions.franchiseId, franchiseId), ne(schema.franchiseCommissions.status, "void"),
      range ? gte(schema.franchiseCommissions.deliveredAt, range.from) : undefined, range ? lte(schema.franchiseCommissions.deliveredAt, range.to) : undefined));
  const earnedPaise = Number(earned?.amt ?? 0);
  return {
    ships, expenses,
    totals: { shipments: t.shipments, revenuePaise: t.revenuePaise, buyPaise: t.buyPaise, marginPaise: t.franchiseMarginPaise, lossShipments: ships.filter((s) => s.franchiseMarginPaise < 0).length,
      provisional: t.provisional, earnedPaise, incentivePaise: Number(earned?.inc ?? 0), earnedShipments: Number(earned?.n ?? 0), expensePaise, netPaise: earnedPaise - expensePaise },
  };
}

/** Admin network view: direct business, franchise business and combined, plus one row per franchise. */
export async function networkPnl(range: PnlRange) {
  const db = await getDb();
  const rows = await shipmentPnl({ range, scope: "all", limit: 20000 });
  const direct = rows.filter((r) => !r.franchiseId), fr = rows.filter((r) => r.franchiseId);
  const franchises = await db.select({ id: schema.franchises.id, code: schema.franchises.code, name: schema.franchises.businessName, status: schema.franchises.status, baseBps: schema.franchises.baseMarkupBps }).from(schema.franchises).orderBy(schema.franchises.code);
  const custCounts = await db.select({ fid: schema.orgs.franchiseId, n: sql<number>`count(*)::int`, kyc: sql<number>`count(*) filter (where ${schema.orgs.kycStatus} = 'approved')::int` })
    .from(schema.orgs).where(sql`${schema.orgs.franchiseId} is not null`).groupBy(schema.orgs.franchiseId);
  const inc = await db.select({ fid: schema.franchiseCommissions.franchiseId, amt: sql<number>`coalesce(sum(${schema.franchiseCommissions.amountPaise}), 0)::bigint` })
    .from(schema.franchiseCommissions).where(and(eq(schema.franchiseCommissions.kind, "incentive"), ne(schema.franchiseCommissions.status, "void"),
      range ? gte(schema.franchiseCommissions.deliveredAt, range.from) : undefined, range ? lte(schema.franchiseCommissions.deliveredAt, range.to) : undefined))
    .groupBy(schema.franchiseCommissions.franchiseId);
  const per = franchises.map((f) => {
    const mine = fr.filter((r) => r.franchiseId === f.id);
    const c = custCounts.find((x) => x.fid === f.id);
    const t = totals(mine);
    const incentivePaise = Number(inc.find((x) => x.fid === f.id)?.amt ?? 0);
    return { ...f, customers: c?.n ?? 0, kycApproved: c?.kyc ?? 0, activeShippers: new Set(mine.map((r) => r.orgId)).size, ...t, incentivePaise, vishwashipNetPaise: t.vishwashipMarginPaise - incentivePaise };
  });
  const incentivePaise = per.reduce((s, f) => s + f.incentivePaise, 0);
  const loss = rows.filter((r) => r.franchiseMarginPaise < 0 || r.vishwashipMarginPaise < 0).slice(0, 100);
  return { direct: totals(direct), franchise: totals(fr), combined: totals(rows), incentivePaise, per, loss, capped: rows.length >= 20000 };
}

// ---------------- franchise expenses (manual, for the franchise's net P&L) ----------------
export const EXPENSE_CATEGORIES = { rent: "Rent", salary: "Staff salary", ads: "Advertising (outside Meta sync)", travel: "Travel / fuel", packing: "Packing material", utilities: "Electricity / internet", other: "Other" } as const;
export const ExpenseInput = z.object({
  category: z.enum(Object.keys(EXPENSE_CATEGORIES) as [keyof typeof EXPENSE_CATEGORIES, ...Array<keyof typeof EXPENSE_CATEGORIES>]),
  spentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Pick the date"),
  amountRupees: z.coerce.number().positive("Enter the amount").max(10_000_000, "Amount too large"),
  note: z.string().trim().max(200).default(""),
  campaignId: z.string().max(40).nullish().transform((v) => v || null),
});

export async function addExpense(actorUserId: string, franchiseId: string, input: z.input<typeof ExpenseInput>) {
  const e = ExpenseInput.parse(input);
  const db = await getDb();
  if (e.campaignId) {
    const [c] = await db.select({ id: schema.franchiseCampaigns.id }).from(schema.franchiseCampaigns).where(and(eq(schema.franchiseCampaigns.id, e.campaignId), eq(schema.franchiseCampaigns.franchiseId, franchiseId)));
    if (!c) throw new Error("Campaign not found");
    // spend synced from Meta for this campaign: adding it by hand too would count it twice
    if (e.category === "ads" && (await (await import("./marketing")).campaignHasMetaSpend(e.campaignId))) throw new Error("Campaign not found or its spend already comes from Meta Ads (do not add it by hand)");
  }
  const id = newId("fex");
  await db.insert(schema.franchiseExpenses).values({ id, franchiseId, campaignId: e.campaignId, category: e.category, spentOn: new Date(`${e.spentOn}T12:00:00+05:30`), amountPaise: Math.round(e.amountRupees * 100), note: e.note, source: "manual", createdBy: actorUserId });
  await audit({ actorUserId, actorKind: "franchise", action: "franchise.expense_add", targetType: "franchise", targetId: franchiseId, details: { id, category: e.category, amountPaise: Math.round(e.amountRupees * 100) } });
  return id;
}

/** Delete one of this franchise's own expenses (soft delete, kept for the audit trail). */
export async function deleteExpense(actorUserId: string, franchiseId: string, id: string) {
  const db = await getDb();
  const r = await db.update(schema.franchiseExpenses).set({ deletedAt: new Date() })
    .where(and(eq(schema.franchiseExpenses.id, id), eq(schema.franchiseExpenses.franchiseId, franchiseId), eq(schema.franchiseExpenses.source, "manual"), isNull(schema.franchiseExpenses.deletedAt))).returning({ id: schema.franchiseExpenses.id });
  if (r.length) await audit({ actorUserId, actorKind: "franchise", action: "franchise.expense_delete", targetType: "franchise", targetId: franchiseId, details: { id } });
  return r.length > 0;
}

export async function expensesOf(franchiseId: string, range: PnlRange) {
  const db = await getDb();
  return db.select().from(schema.franchiseExpenses)
    .where(and(eq(schema.franchiseExpenses.franchiseId, franchiseId), isNull(schema.franchiseExpenses.deletedAt),
      range ? gte(schema.franchiseExpenses.spentOn, range.from) : undefined, range ? lte(schema.franchiseExpenses.spentOn, range.to) : undefined))
    .orderBy(desc(schema.franchiseExpenses.spentOn)).limit(500);
}

