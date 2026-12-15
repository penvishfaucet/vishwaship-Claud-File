import "server-only";
import { type SQL, and, asc, isNull, lte, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { CALL_LISTS, WAIT_FILTERS, type CallList, isCallList, isWait, waitDays } from "@/lib/sales360-calls";
import { type Actor, type LeadFilter, S360Error, isMgr, leadWhere, namesOf, s360Settings } from "./core";

const L = schema.crmLeads;
/** Same rule as callListOf() in lib/sales360-calls.ts (no parameters, so it can be grouped by). */
export const callListSql = sql<CallList>`case
  when ${L.callAttempts} <= 0 then 'none'
  when ${L.lastCallOutcome} in ('no_answer', 'busy', 'switched_off') then 'na'
  when ${L.lastCallOutcome} = 'callback' then 'later'
  else 'c' || least(5, ${L.callAttempts}) end`;
const noMessage = and(isNull(L.firstContactAt), isNull(L.firstMessagedAt))!;

/** `wait` only means something for leads never called, so it always narrows to them. */
export function callWhere(f: Pick<LeadFilter, "call" | "wait">, now = new Date()): SQL | undefined {
  const c: SQL[] = [];
  if (isCallList(f.call)) c.push(sql`${callListSql} = ${f.call}`);
  if (isWait(f.wait)) c.push(lte(L.callAttempts, 0), f.wait === "nc" ? noMessage : lte(L.createdAt, new Date(now.getTime() - waitDays(f.wait!) * 86400_000)));
  return c.length ? and(...c) : undefined;
}

export type CallCounts = { lists: Record<CallList, number>; wait: Record<string, number>; total: number };
const emptyLists = () => Object.fromEntries(CALL_LISTS.map((x) => [x.key, 0])) as Record<CallList, number>;

/** How many leads are in each call list, with the step and the other filters applied. */
export async function callCounts(a: Actor, f: LeadFilter, now = new Date()): Promise<CallCounts> {
  const db = await getDb();
  const st = a.s360 === "executive" ? await s360Settings() : null;
  const where = leadWhere(a, { ...f, call: undefined, wait: undefined }, now, { teamVisible: !!st?.teamVisible });
  const [rows, waits] = await Promise.all([
    db.select({ k: callListSql, n: sql<number>`count(*)::int` }).from(L).where(where).groupBy(callListSql),
    Promise.all(WAIT_FILTERS.map(async (w) => [w.key, Number((await db.select({ n: sql<number>`count(*)::int` }).from(L).where(and(where, callWhere({ wait: w.key }, now))))[0].n)] as const)),
  ]);
  const lists = emptyLists();
  for (const r of rows) lists[r.k] = Number(r.n);
  return { lists, wait: Object.fromEntries(waits), total: Object.values(lists).reduce((s, n) => s + n, 0) };
}

/** Call tracker: the lists per salesman (managers) and the leads waiting longest without any call. */
export async function callTracker(a: Actor, now = new Date()) {
  if (a.s360 === "finance") throw new S360Error("Not allowed", "forbidden");
  const db = await getDb();
  const open = { stage: "open" };
  const st = a.s360 === "executive" ? await s360Settings() : null;
  const where = leadWhere(a, open, now, { teamVisible: !!st?.teamVisible });
  const [counts, per, waiting] = await Promise.all([
    callCounts(a, open, now),
    isMgr(a) ? db.select({ u: L.assignedTo, k: callListSql, n: sql<number>`count(*)::int`, oldest: sql<Date | string>`min(${L.createdAt})` }).from(L).where(where).groupBy(L.assignedTo, callListSql) : Promise.resolve([]),
    db.select().from(L).where(and(where, lte(L.callAttempts, 0))).orderBy(asc(L.createdAt)).limit(25),
  ]);
  const names = await namesOf([...per.map((r) => r.u), ...waiting.map((l) => l.assignedTo)]);
  const by = new Map<string, { id: string; name: string; total: number; lists: Record<CallList, number>; oldest: Date | null }>();
  for (const r of per) {
    const id = r.u ?? "none";
    const p = by.get(id) ?? { id, name: r.u ? names.get(r.u) ?? "Former staff" : "Unassigned", total: 0, lists: emptyLists(), oldest: null };
    p.lists[r.k] = Number(r.n); p.total += Number(r.n);
    if (r.k === "none") p.oldest = new Date(r.oldest);
    by.set(id, p);
  }
  return { counts, people: [...by.values()].sort((x, y) => y.lists.none - x.lists.none || x.name.localeCompare(y.name)), waiting, names };
}
