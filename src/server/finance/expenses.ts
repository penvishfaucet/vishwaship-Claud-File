import { and, desc, eq, gte, lte, ne } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import type { PnlRange } from "./pnl";

/**
 * Business expenses outside shipments — Meta ads, salaries, rent and so on. Profit & Loss deducts them after the
 * shipment profit. Hand-entered rows hold what was paid (incl. any GST). Meta ads come by themselves from the ad
 * account (source "meta", see meta-ads.ts): the spend before tax plus its 18% GST, kept apart. That GST is a cost
 * unless the owner's GSTIN is on the Meta ad account (then it is input credit). Courier, WhatsApp and AI-calling
 * costs and sales commission are counted automatically elsewhere and must not be entered here.
 */
export const META_ADS_CATEGORY = "Meta ads (Facebook / Instagram)";
export const META_GST_BPS = 1800;
export const EXPENSE_CATEGORIES = [META_ADS_CATEGORY, "Google ads", "Other marketing", "Staff salary", "Office rent", "Software & tools", "Packaging & material", "Travel", "Other"] as const;

export class ExpenseError extends Error {}

export type Expense = typeof schema.businessExpenses.$inferSelect;

export async function addExpense(actor: string, input: { category: string; date: string; amountRupees: number; note?: string }): Promise<string> {
  const category = input.category.trim().slice(0, 60);
  if (!category) throw new ExpenseError("category");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new ExpenseError("date");
  const spentOn = new Date(`${input.date}T12:00:00+05:30`);
  if (Number.isNaN(spentOn.getTime()) || spentOn.getTime() > Date.now() + 86400_000) throw new ExpenseError("date");
  const amountPaise = Math.round(input.amountRupees * 100);
  if (!(amountPaise > 0 && amountPaise <= 10_00_00_000_00)) throw new ExpenseError("amount");
  const db = await getDb();
  const id = newId("exp");
  await db.insert(schema.businessExpenses).values({ id, category, spentOn, amountPaise, note: input.note?.trim().slice(0, 200) || null, createdBy: actor });
  await audit({ actorUserId: actor, actorKind: "staff", action: "expense.add", targetType: "expense", targetId: id, details: { category, date: input.date, amountPaise } });
  return id;
}

/** Only hand-entered rows can be removed; Meta rows are replaced by the next sync. */
export async function deleteExpense(actor: string, id: string): Promise<void> {
  const db = await getDb();
  const [row] = await db.delete(schema.businessExpenses).where(and(eq(schema.businessExpenses.id, id), ne(schema.businessExpenses.source, "meta"))).returning();
  if (row) await audit({ actorUserId: actor, actorKind: "staff", action: "expense.delete", targetType: "expense", targetId: id, details: { category: row.category, amountPaise: row.amountPaise } });
}

/** Meta Ads spend connection as Profit & Loss shows it. */
export async function metaAdsStatus(): Promise<{ on: boolean; gstCredit: boolean; syncedAt: Date | null; error: string | null }> {
  const db = await getDb();
  const [r] = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.adapter, "meta_ads"), ne(schema.providerAccounts.status, "archived"))).limit(1);
  const cfg = (r?.configPublic as { values?: Record<string, string>; adsSyncedAt?: number; adsError?: string | null } | null) ?? {};
  return { on: r?.status === "enabled", gstCredit: cfg.values?.gstCredit === "yes", syncedAt: typeof cfg.adsSyncedAt === "number" ? new Date(cfg.adsSyncedAt * 1000) : null, error: cfg.adsError ?? null };
}

export type ExpenseSummary = {
  rows: Expense[];
  /** Per category: amount (before the separate GST) and that GST. */
  byCategory: Array<{ category: string; paise: number; gstPaise: number }>;
  /** GST paid on top (Meta ads). */
  gstPaise: number;
  /** True when that GST is input credit, so it is not a cost. */
  gstCredit: boolean;
  /** What comes off the profit: amounts + GST (unless it is input credit). */
  total: number;
};

/** Expenses in the period (all time when range is null), newest first. */
export async function expensesIn(range: PnlRange): Promise<ExpenseSummary> {
  const db = await getDb();
  const t = schema.businessExpenses;
  const [rows, meta] = await Promise.all([
    db.select().from(t).where(range ? and(gte(t.spentOn, range.from), lte(t.spentOn, range.to)) : undefined).orderBy(desc(t.spentOn), desc(t.createdAt)),
    metaAdsStatus(),
  ]);
  const m = new Map<string, { paise: number; gstPaise: number }>();
  for (const r of rows) { const c = m.get(r.category) ?? { paise: 0, gstPaise: 0 }; c.paise += r.amountPaise; c.gstPaise += r.gstPaise; m.set(r.category, c); }
  const byCategory = [...m].map(([category, v]) => ({ category, ...v })).sort((a, b) => b.paise - a.paise);
  const amount = rows.reduce((s, r) => s + r.amountPaise, 0), gstPaise = rows.reduce((s, r) => s + r.gstPaise, 0);
  return { rows, byCategory, gstPaise, gstCredit: meta.gstCredit, total: amount + (meta.gstCredit ? 0 : gstPaise) };
}
