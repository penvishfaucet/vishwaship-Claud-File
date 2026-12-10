import "server-only";
import { and, eq, gte, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { NO_TARGETS, type Targets, cleanTargets, monthEnd, monthOf, monthStart, overall, rank } from "@/lib/sales360-targets";
import { type Stage, STAGES } from "@/lib/sales360";
import { type Actor, S360Error, isMgr, salesPeople } from "./core";

/** Sales360 → Targets (phase 5). Targets per person per month (or a team default); progress from records only. */
const QUALIFIED_ON: Stage[] = STAGES.map((s) => s.key).filter((k) => !["new", "assigned", "attempted", "contacted", "lost"].includes(k)) as Stage[];

export async function targetsFor(month: string, userIds: string[]): Promise<Map<string, Targets & { own: boolean }>> {
  const db = await getDb();
  const T = schema.salesTargets;
  const rows = await db.select().from(T).where(eq(T.month, month));
  const team = rows.find((r) => r.userId === null);
  const out = new Map<string, Targets & { own: boolean }>();
  for (const u of userIds) {
    const r = rows.find((x) => x.userId === u) ?? team;
    out.set(u, { ...(r ? cleanTargets(r) : NO_TARGETS), own: !!rows.find((x) => x.userId === u) });
  }
  return out;
}

export async function teamDefault(month: string): Promise<Targets> {
  const db = await getDb();
  const [r] = await db.select().from(schema.salesTargets).where(and(eq(schema.salesTargets.month, month), isNull(schema.salesTargets.userId)));
  return r ? cleanTargets(r) : NO_TARGETS;
}

/** Manager / owner: set a person's targets (userId) or the team default (userId null); "clear" removes a person's own. */
export async function setTargets(a: Actor, month: string, userId: string | null, input: Partial<Record<keyof Targets, unknown>> | "clear") {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can set targets", "forbidden");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new S360Error("Pick the month");
  if (month < monthOf(new Date(Date.now() - 40 * 86400_000))) throw new S360Error("Past months cannot be changed");
  if (userId && !(await salesPeople()).some((p) => p.id === userId)) throw new S360Error("Pick a staff member with CRM access");
  const db = await getDb();
  const T = schema.salesTargets;
  const where = and(eq(T.month, month), userId ? eq(T.userId, userId) : isNull(T.userId));
  if (input === "clear") {
    if (!userId) throw new S360Error("The team default cannot be removed; set it to 0");
    await db.delete(T).where(where);
  } else {
    const v = cleanTargets(input);
    const [ex] = await db.select({ id: T.id }).from(T).where(where);
    if (ex) await db.update(T).set({ ...v, setBy: a.userId, updatedAt: new Date() }).where(eq(T.id, ex.id));
    else await db.insert(T).values({ id: newId("stg"), userId, month, ...v, setBy: a.userId });
  }
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.targets", targetType: "sales_target", targetId: `${month}:${userId ?? "team"}`, details: { input } });
}

export type Progress = { userId: string; callsToday: number; qualified: number; conversions: number; rechargePaise: number };

/** Verified numbers for people in a month (calls: today IST in the current month, else the month's daily average). */
export async function progress(month: string, userIds: string[], now = new Date()): Promise<Map<string, Progress & { callsMonth: number }>> {
  const out = new Map(userIds.map((u) => [u, { userId: u, callsToday: 0, callsMonth: 0, qualified: 0, conversions: 0, rechargePaise: 0 }]));
  if (!userIds.length) return out;
  const db = await getDb();
  const from = monthStart(month), to = monthEnd(month);
  const A = schema.crmActivities, L = schema.crmLeads, R = schema.recharges, O = schema.orgs;
  const dayStart = new Date(Math.floor((now.getTime() + 5.5 * 3600_000) / 86400_000) * 86400_000 - 5.5 * 3600_000);
  const calls = await db.select({ u: A.byUserId, month: sql<number>`count(*)::int`, today: sql<number>`count(*) filter (where ${A.createdAt} >= ${dayStart})::int` })
    .from(A).where(and(eq(A.kind, "call"), inArray(A.byUserId, userIds), gte(A.createdAt, from), lt(A.createdAt, to))).groupBy(A.byUserId);
  // qualified: distinct leads of the person moved to Qualified-or-later this month (stage changes are on the timeline)
  const qual = await db.select({ u: L.assignedTo, n: sql<number>`count(distinct ${L.id})::int` }).from(A).innerJoin(L, eq(L.id, A.leadId))
    .where(and(eq(A.kind, "status"), inArray(L.assignedTo, userIds), gte(A.createdAt, from), lt(A.createdAt, to), sql`${A.meta}->>'to' in (${sql.join(QUALIFIED_ON.map((s) => sql`${s}`), sql`, `)})`))
    .groupBy(L.assignedTo);
  const conv = await db.select({ u: L.assignedTo, n: sql<number>`count(*)::int` }).from(L)
    .where(and(eq(L.stage, "converted"), inArray(L.assignedTo, userIds), gte(L.stageChangedAt, from), lt(L.stageChangedAt, to))).groupBy(L.assignedTo);
  const rech = await db.select({ u: O.salesUserId, n: sql<number>`coalesce(sum(${R.amountPaise}), 0)::bigint` }).from(R).innerJoin(O, eq(O.id, R.orgId))
    .where(and(eq(R.status, "credited"), ne(R.method, "demo"), inArray(O.salesUserId, userIds), gte(sql`coalesce(${R.paidAt}, ${R.createdAt})`, from), lt(sql`coalesce(${R.paidAt}, ${R.createdAt})`, to)))
    .groupBy(O.salesUserId);
  for (const c of calls) { const p = c.u && out.get(c.u); if (p) { p.callsMonth = Number(c.month); p.callsToday = Number(c.today); } }
  for (const q of qual) { const p = q.u && out.get(q.u); if (p) p.qualified = Number(q.n); }
  for (const c of conv) { const p = c.u && out.get(c.u); if (p) p.conversions = Number(c.n); }
  for (const r of rech) { const p = r.u && out.get(r.u); if (p) p.rechargePaise = Number(r.n); }
  return out;
}

/** The whole Targets screen: my cards, the leaderboard, earned incentive (profit share) per person. */
export async function board(a: Actor, month: string, now = new Date()) {
  const people = (await salesPeople()).filter((p) => p.role !== "finance");
  const ids = people.map((p) => p.id);
  const [t, pr] = await Promise.all([targetsFor(month, ids), progress(month, ids, now)]);
  const { repMoney } = await import("@/server/crm/sales");
  const money = await repMoney(ids, now);
  const rows = rank(people.map((p) => {
    const done = pr.get(p.id)!, tg = t.get(p.id)!;
    return { ...done, userId: p.id, name: p.name, isManager: p.isManager, targets: tg, progress: overall(done, tg), earnedThisMonth: money.get(p.id)?.thisMonth ?? 0 };
  }));
  return { rows, me: rows.find((r) => r.userId === a.userId) ?? null, team: await teamDefault(month) };
}
