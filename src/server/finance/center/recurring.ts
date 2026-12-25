import "server-only";
import { createHash } from "node:crypto";
import { desc, eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { FREQUENCIES, scheduleDue } from "@/lib/finance-center";
import { istYmd, periodOf } from "@/lib/fin";
import { parseAmount, parseDate } from "@/lib/partner-statement";
import { lockedPeriods } from "@/server/fin/ledger";
import { ExpenseError, WHATSAPP_CATEGORY, META_ADS_CATEGORY } from "../expenses";

/** Recurring bills and expense files. Every row has a key of its own, so running or uploading twice adds nothing. */
const T = schema.expenseSchedules, X = schema.businessExpenses;
export type Schedule = typeof T.$inferSelect;
export const schedules = async () => (await getDb()).select().from(T).orderBy(desc(T.active), T.title);
const isDay = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(d));

export async function addSchedule(actor: string, a: { title: string; category: string; vendor?: string; note?: string; amountPaise: number; gstPaise: number; gstCredit: boolean; frequency: string; spread: boolean; paymentMethod?: string; startsOn: string; endsOn?: string }) {
  if (!a.title.trim() || !a.category.trim() || !(a.frequency in FREQUENCIES)) throw new ExpenseError("Write a name, a category and how often it comes");
  if ([WHATSAPP_CATEGORY, META_ADS_CATEGORY].includes(a.category)) throw new ExpenseError("Meta ads and the WhatsApp bill come from Meta by themselves");
  if (!isDay(a.startsOn) || (a.endsOn && (!isDay(a.endsOn) || a.endsOn < a.startsOn))) throw new ExpenseError("Check the start and end dates");
  if (a.startsOn < `${Number(istYmd(new Date()).slice(0, 4)) - 2}-01-01`) throw new ExpenseError("Start within the last two years");
  if (!(a.amountPaise > 0) || a.gstPaise < 0) throw new ExpenseError("Enter an amount above zero");
  const id = newId("sch");
  await (await getDb()).insert(T).values({ id, title: a.title.trim().slice(0, 100), category: a.category.trim().slice(0, 60), vendor: a.vendor?.trim().slice(0, 100) || null, note: a.note?.trim().slice(0, 200) || null, amountPaise: a.amountPaise, gstPaise: a.gstPaise, gstCredit: a.gstPaise > 0 && a.gstCredit,
    frequency: a.frequency, spread: a.spread && ["quarterly", "annual"].includes(a.frequency), paymentMethod: a.paymentMethod?.trim().slice(0, 40) || null, startsOn: a.startsOn, endsOn: a.endsOn || null, createdBy: actor });
  await audit({ actorUserId: actor, actorKind: "staff", action: "expense.schedule_add", targetType: "expense_schedule", targetId: id, details: { title: a.title, amountPaise: a.amountPaise, frequency: a.frequency } });
  return { id, added: await runSchedules() };
}
/** Stop from today: what is already counted stays. (A changed price = stop this one and add a new one.) */
export async function stopSchedule(actor: string, id: string) {
  const db = await getDb();
  await runSchedules();
  const [r] = await db.update(T).set({ active: false, endsOn: istYmd(new Date()) }).where(eq(T.id, id)).returning({ id: T.id });
  if (!r) throw new ExpenseError("Recurring expense not found");
  await audit({ actorUserId: actor, actorKind: "staff", action: "expense.schedule_stop", targetType: "expense_schedule", targetId: id });
}
/** Write every row that has become due. A row for a closed month is dated the first open day and says so. */
export async function runSchedules(now = new Date()): Promise<number> {
  const db = await getDb(), today = istYmd(now), locked = await lockedPeriods();
  let added = 0;
  for (const s of await db.select().from(T)) {
    // a stopped bill is still looked at when its cost is spread: months already paid for keep coming
    if (!s.active && !s.spread) continue;
    const had = new Set((await db.select({ k: X.dedupeKey }).from(X).where(eq(X.scheduleId, s.id))).map((r) => r.k));
    const rows = scheduleDue(s, today).filter((d) => !had.has(`sch:${s.id}:${d.key}`)).map((d) => {
      const at = new Date(`${d.day}T12:00:00+05:30`), closed = locked.has(periodOf(at));
      return { id: newId("exp"), category: s.category, title: s.title, vendor: s.vendor, spentOn: closed ? now : at, amountPaise: d.amountPaise, gstPaise: d.gstPaise, gstCredit: s.gstCredit, source: "recurring", billingPeriod: d.period, paymentMethod: s.paymentMethod,
        note: closed ? `Belongs to ${periodOf(at)}, which is closed` : s.note, scheduleId: s.id, dedupeKey: `sch:${s.id}:${d.key}`, createdBy: s.createdBy };
    });
    for (let i = 0; i < rows.length; i += 200) added += (await db.insert(X).values(rows.slice(i, i + 200)).onConflictDoNothing().returning({ id: X.id })).length;
  }
  return added;
}

export async function markPaid(actor: string, id: string, method: string) {
  const [r] = await (await getDb()).update(X).set({ paymentStatus: "paid", ...(method ? { paymentMethod: method.slice(0, 40) } : {}) }).where(eq(X.id, id)).returning({ id: X.id });
  if (!r) throw new ExpenseError("Expense not found");
  await audit({ actorUserId: actor, actorKind: "staff", action: "expense.paid", targetType: "expense", targetId: id, details: { method } });
}

/** Rows of a CSV / Excel file. */
export async function readTable(name: string, buf: Buffer): Promise<unknown[][]> {
  if (/\.(csv|txt)$/i.test(name)) return (await import("@/server/orders/bulk")).parseCsv(buf.toString("utf8").replace(/^\uFEFF/, ""));
  if (!/\.xlsx$/i.test(name)) throw new ExpenseError("Upload an Excel (.xlsx) or CSV file");
  const wb = new (await import("exceljs")).default.Workbook();
  try { await wb.xlsx.load(buf as unknown as ArrayBuffer); } catch { throw new ExpenseError("This Excel file cannot be opened"); }
  const out: unknown[][] = [];
  wb.worksheets[0]?.eachRow({ includeEmpty: false }, (r) => out.push((r.values as unknown[]).slice(1).map((v) => (v && typeof v === "object" && !(v instanceof Date) ? (v as { result?: unknown; text?: unknown }).result ?? (v as { text?: unknown }).text ?? "" : v ?? ""))));
  return out;
}
export const EXPENSE_COLUMNS = ["Date", "Category", "Expense name", "Vendor", "Amount excluding GST", "GST amount", "GST claimable (yes/no)", "Invoice number", "Payment method", "Paid (yes/no)", "Remarks"];
const COL: Array<[string, RegExp]> = [["date", /date/i], ["category", /categor|head/i], ["gstOk", /claim|credit|recover/i], ["gst", /gst|tax amount/i], ["invoice", /invoice|bill no/i], ["paid", /^paid|payment status/i], ["method", /method|mode/i], ["amount", /amount|taxable/i], ["vendor", /vendor|supplier|party/i], ["title", /name|description|particular/i], ["note", /remark|note/i]];
export async function importExpenses(actor: string, name: string, buf: Buffer) {
  const [head = [], ...body] = await readTable(name, buf), at: Record<string, number> = {};
  // "Amount excluding GST" is the amount, not the GST
  head.forEach((h, i) => { const s = String(h).trim(), k = /amount.*(excl|before|without)/i.test(s) ? "amount" : COL.find(([, re]) => re.test(s))?.[0]; if (k && at[k] == null) at[k] = i; });
  if (at.date == null || at.amount == null || at.category == null) throw new ExpenseError(`The first row must have these headings: ${EXPENSE_COLUMNS.join(", ")}`);
  const locked = await lockedPeriods(), seen = new Map<string, number>(), rows: Array<typeof X.$inferInsert> = [], bad: string[] = [];
  body.forEach((r, i) => {
    const v = (k: string) => (at[k] == null ? "" : r[at[k]]), s = (k: string, max = 100) => String(v(k) ?? "").trim().slice(0, max) || null;
    if (r.every((c) => c === "" || c == null)) return;
    const d = v("date") instanceof Date ? (v("date") as Date) : parseDate(v("date")), amount = parseAmount(v("amount")), gst = parseAmount(v("gst")) ?? 0, category = s("category", 60);
    const why = !d ? "date" : +d > Date.now() + 86400_000 ? "date in the future" : !amount || amount <= 0 ? "amount" : !category ? "category" : [WHATSAPP_CATEGORY, META_ADS_CATEGORY].includes(category) ? "comes from Meta by itself" : gst < 0 ? "GST" : locked.has(periodOf(d)) ? "closed month" : "";
    if (why) { bad.push(`row ${i + 2}: ${why}`); return; }
    const spentOn = new Date(`${istYmd(d!)}T12:00:00+05:30`), k = [istYmd(d!), category, s("title"), s("vendor"), amount, gst, s("invoice")].join("|"), nth = seen.get(k) ?? 0;
    seen.set(k, nth + 1);
    rows.push({ id: newId("exp"), category: category!, title: s("title"), vendor: s("vendor"), spentOn, amountPaise: amount!, gstPaise: gst, gstCredit: gst > 0 && /^y/i.test(s("gstOk") ?? ""), invoiceNumber: s("invoice", 60), paymentMethod: s("method", 40), paymentStatus: /^(n|unpaid|due)/i.test(s("paid") ?? "") ? "unpaid" : "paid", note: s("note", 200), source: "import", createdBy: actor,
      dedupeKey: `imp:${createHash("sha256").update(`${k}|${nth}`).digest("hex").slice(0, 40)}` });
  });
  const db = await getDb(); let added = 0;
  for (let i = 0; i < rows.length; i += 200) added += (await db.insert(X).values(rows.slice(i, i + 200)).onConflictDoNothing().returning({ id: X.id })).length;
  await audit({ actorUserId: actor, actorKind: "staff", action: "expense.import", targetType: "file", targetId: name.slice(0, 80), details: { added, already: rows.length - added, bad: bad.length } });
  return `${added} expense(s) added${rows.length > added ? `, ${rows.length - added} already here` : ""}${bad.length ? `, ${bad.length} not added (${bad.slice(0, 4).join("; ")}${bad.length > 4 ? " …" : ""})` : ""}`;
}
