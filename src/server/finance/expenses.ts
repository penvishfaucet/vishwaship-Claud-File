import { and, desc, eq, gte, lte, ne, notInArray } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import type { PnlRange } from "./pnl";

/**
 * Business expenses outside shipments — Meta ads, salaries, rent and so on. Profit & Loss deducts them after the
 * shipment profit. Hand-entered rows hold what was paid (incl. any GST). Meta ads come by themselves from the ad
 * account (source "meta", see meta-ads.ts): the spend before tax plus its 18% GST, kept apart. That GST is a cost
 * unless the owner's GSTIN is on the Meta ad account (then it is input credit). The WhatsApp bill comes the same way
 * (source "meta_wa"). A hand-entered bill may name its GST: then the amount is stored before GST, the GST apart, and —
 * when the bill is in Vishwaship's GSTIN — that GST is input credit (lowers GST payable, not a cost). Courier and
 * AI-calling costs and sales commission are counted automatically elsewhere and must not be entered here.
 */
export const META_ADS_CATEGORY = "Meta ads (Facebook / Instagram)";
/** The WhatsApp bill from Meta (source "meta_wa", see meta-whatsapp-spend.ts) — never entered by hand. */
export const WHATSAPP_CATEGORY = "WhatsApp messages (Meta bill)";
/** Rows read from Meta by themselves: replaced on every sync, never added or removed by hand. */
export const SYNCED_SOURCES = ["meta", "meta_wa"] as const;
export const META_GST_BPS = 1800;
export const EXPENSE_CATEGORIES = [META_ADS_CATEGORY, "Google ads", "Other marketing", "Staff salary", "Office rent", "Software & tools", "Packaging & material", "Travel", "Other"] as const;

export class ExpenseError extends Error {}

export type Expense = typeof schema.businessExpenses.$inferSelect;

export async function addExpense(actor: string, input: { category: string; date: string; amountRupees: number; note?: string; gstRupees?: number; gstCredit?: boolean; title?: string; vendor?: string; billingPeriod?: string; paymentMethod?: string; invoiceNumber?: string; paymentStatus?: "paid" | "unpaid"; fileKey?: string }): Promise<string> {
  const category = input.category.trim().slice(0, 60);
  if (!category) throw new ExpenseError("category");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new ExpenseError("date");
  const spentOn = new Date(`${input.date}T12:00:00+05:30`);
  if (Number.isNaN(spentOn.getTime()) || spentOn.getTime() > Date.now() + 86400_000) throw new ExpenseError("date");
  const paidPaise = Math.round(input.amountRupees * 100);
  if (!(paidPaise > 0 && paidPaise <= 10_00_00_000_00)) throw new ExpenseError("amount");
  // "Amount paid" includes the GST; the GST named on the bill is kept apart
  const gstPaise = Math.round((input.gstRupees ?? 0) * 100);
  if (!(gstPaise >= 0 && gstPaise < paidPaise)) throw new ExpenseError("gst");
  if (category === WHATSAPP_CATEGORY) throw new ExpenseError("category"); // comes from Meta by itself
  const amountPaise = paidPaise - gstPaise, gstCredit = gstPaise > 0 && !!input.gstCredit;
  await openMonth(spentOn);
  const db = await getDb();
  const id = newId("exp"), t = (v: string | undefined, max: number) => v?.trim().slice(0, max) || null;
  await db.insert(schema.businessExpenses).values({ id, category, spentOn, amountPaise, gstPaise, gstCredit, note: t(input.note, 200), title: t(input.title, 100), vendor: t(input.vendor, 100), billingPeriod: t(input.billingPeriod, 60),
    paymentMethod: t(input.paymentMethod, 40), invoiceNumber: t(input.invoiceNumber, 60), paymentStatus: input.paymentStatus ?? "paid", fileKey: input.fileKey ?? null, createdBy: actor });
  await audit({ actorUserId: actor, actorKind: "staff", action: "expense.add", targetType: "expense", targetId: id, details: { category, date: input.date, amountPaise, gstPaise, gstCredit } });
  return id;
}

/** A closed month takes no new expense and loses none: the correction goes in the open month. */
export async function openMonth(at: Date) {
  const { periodOf } = await import("@/lib/fin");
  const [p] = await (await getDb()).select({ s: schema.finPeriods.status }).from(schema.finPeriods).where(eq(schema.finPeriods.period, periodOf(at)));
  if (p?.s === "locked") throw new ExpenseError("closed");
}

/** Only hand-entered rows can be removed; Meta (ads / WhatsApp) rows are replaced by the next sync. */
export async function deleteExpense(actor: string, id: string): Promise<void> {
  const db = await getDb();
  const [cur] = await db.select().from(schema.businessExpenses).where(eq(schema.businessExpenses.id, id));
  if (!cur) return;
  await openMonth(cur.spentOn);
  // a recurring row would come back at the next run: stop or change the recurring bill instead
  if (cur.scheduleId) throw new ExpenseError("recurring");
  const [row] = await db.delete(schema.businessExpenses).where(and(eq(schema.businessExpenses.id, id), notInArray(schema.businessExpenses.source, [...SYNCED_SOURCES]))).returning();
  if (row) await audit({ actorUserId: actor, actorKind: "staff", action: "expense.delete", targetType: "expense", targetId: id, details: { category: row.category, amountPaise: row.amountPaise } });
}

/** Meta Ads spend connection as Profit & Loss shows it. */
export async function metaAdsStatus(): Promise<{ on: boolean; gstCredit: boolean; syncedAt: Date | null; error: string | null }> {
  const db = await getDb();
  const [r] = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.adapter, "meta_ads"), ne(schema.providerAccounts.status, "archived"))).limit(1);
  const cfg = (r?.configPublic as { values?: Record<string, string>; adsSyncedAt?: number; adsError?: string | null } | null) ?? {};
  return { on: r?.status === "enabled", gstCredit: cfg.values?.gstCredit === "yes", syncedAt: typeof cfg.adsSyncedAt === "number" ? new Date(cfg.adsSyncedAt * 1000) : null, error: cfg.adsError ?? null };
}

/** Is the owner's GSTIN on the WhatsApp billing (Admin → API Keys & Services → Meta WhatsApp → "yes")? */
async function waGstCreditOn(): Promise<boolean> {
  const db = await getDb();
  const [r] = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.adapter, "meta_whatsapp"), ne(schema.providerAccounts.status, "archived"))).limit(1);
  return (r?.configPublic as { values?: Record<string, string> } | null)?.values?.gstCredit === "yes";
}

export type ExpenseSummary = {
  rows: Expense[];
  /** Per category: amount (before the separate GST) and that GST. */
  byCategory: Array<{ category: string; paise: number; gstPaise: number }>;
  /** GST paid on the expenses (Meta ads, WhatsApp bill, bills with GST). */
  gstPaise: number;
  /** Of that GST: input credit (bill in Vishwaship's GSTIN — lowers GST payable) and the rest, which is a cost. */
  gstCreditPaise: number; gstCostPaise: number;
  /** GST by where it came from, for the GST box. */
  gstBySource: Array<{ label: string; gstPaise: number; credit: boolean }>;
  /** Meta ad account: its GST is input credit. */
  gstCredit: boolean;
  /** WhatsApp bill: its GST is input credit. */
  waGstCredit: boolean;
  /** What comes off the profit: amounts + the GST that is not input credit. */
  total: number;
};

/** Is this row's GST input credit? Synced rows follow the current setting on their Meta account. */
export const rowGstCredit = (r: Pick<Expense, "source" | "gstCredit">, flags: { ads: boolean; wa: boolean }) =>
  r.source === "meta" ? flags.ads : r.source === "meta_wa" ? flags.wa : r.gstCredit;

/** Expenses in the period (all time when range is null), newest first. */
export async function expensesIn(range: PnlRange): Promise<ExpenseSummary> {
  const db = await getDb();
  const t = schema.businessExpenses;
  const [rows, meta, wa] = await Promise.all([
    db.select().from(t).where(range ? and(gte(t.spentOn, range.from), lte(t.spentOn, range.to)) : undefined).orderBy(desc(t.spentOn), desc(t.createdAt)),
    metaAdsStatus(),
    waGstCreditOn(),
  ]);
  const flags = { ads: meta.gstCredit, wa };
  const m = new Map<string, { paise: number; gstPaise: number }>();
  for (const r of rows) { const c = m.get(r.category) ?? { paise: 0, gstPaise: 0 }; c.paise += r.amountPaise; c.gstPaise += r.gstPaise; m.set(r.category, c); }
  const byCategory = [...m].map(([category, v]) => ({ category, ...v })).sort((a, b) => b.paise - a.paise);
  const amount = rows.reduce((s, r) => s + r.amountPaise, 0), gstPaise = rows.reduce((s, r) => s + r.gstPaise, 0);
  const gstCreditPaise = rows.reduce((s, r) => s + (rowGstCredit(r, flags) ? r.gstPaise : 0), 0);
  const src = new Map<string, { gstPaise: number; credit: boolean }>();
  for (const r of rows) {
    if (!r.gstPaise) continue;
    const credit = rowGstCredit(r, flags);
    const label = r.source === "meta" ? "GST on Meta ads (18%)" : r.source === "meta_wa" ? "GST on the WhatsApp bill (18%)" : credit ? "GST on other bills (input credit)" : "GST on other bills";
    const x = src.get(label) ?? { gstPaise: 0, credit }; x.gstPaise += r.gstPaise; src.set(label, x);
  }
  const gstBySource = [...src].map(([label, v]) => ({ label, ...v }));
  return { rows, byCategory, gstPaise, gstCreditPaise, gstCostPaise: gstPaise - gstCreditPaise, gstBySource, gstCredit: meta.gstCredit, waGstCredit: wa, total: amount + gstPaise - gstCreditPaise };
}
