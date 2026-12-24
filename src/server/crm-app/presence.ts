import "server-only";
import { and, desc, eq, gte, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { recordHeartbeat, istDay } from "@/server/crm/presence";
import { type Actor, S360Error, salesPeople } from "@/server/sales360/core";
import { OPEN_STAGES } from "@/lib/sales360";
import { CONNECTED_OUTCOMES } from "@/lib/crm";
import { LIVE_LABEL, type LiveState, idleMinutes, isWorkStatus, liveState } from "@/lib/crm-app";
import { ROLE_TITLE, crmAppSettings, needAdmin, startOfIstDay, startOfIstMonth } from "./base";
import { SHOWN } from "@/server/crm/shown";

/**
 * Presence for the CRM app. Sources, from strongest to weakest:
 *  - verified: heartbeats of the signed-in app / admin panel (every 60 s while it is on screen), CRM records
 *    (call logs, messages sent through the Cloud API, notes, status changes);
 *  - self-reported: the status the salesman picks (break, meeting, leave …) and "dialer opened" (a phone call
 *    cannot be verified without a telephony provider, so it is shown as "dialer opened", never as a confirmed call).
 * No microphone, camera, location, screen or other-app data is ever read.
 */
export async function appHeartbeat(userId: string, b: { active: boolean; path: string; leadId?: string | null }, now = new Date()) {
  await recordHeartbeat(userId, { path: b.path || "/crm/", active: b.active }, now);
  const db = await getDb();
  const P = schema.staffPresence;
  await db.update(P).set({ appSeenAt: now, ...(b.leadId ? { currentLeadId: b.leadId.slice(0, 40), currentLeadAt: now } : {}) })
    .where(and(eq(P.userId, userId), eq(P.day, istDay(now))));
}

/** The salesman picks a status (self-reported). Ends the previous status period in the log. */
export async function setWorkStatus(a: Actor, status: string, note?: string | null, now = new Date()) {
  if (!isWorkStatus(status)) throw new S360Error("Pick a status");
  const db = await getDb();
  await recordHeartbeat(a.userId, { path: "/crm/", active: true }, now);
  await db.update(schema.staffPresence).set({ workStatus: status, workStatusAt: now, workStatusNote: note?.slice(0, 200) || null })
    .where(and(eq(schema.staffPresence.userId, a.userId), eq(schema.staffPresence.day, istDay(now))));
  await db.update(schema.crmStatusLog).set({ endedAt: now }).where(and(eq(schema.crmStatusLog.userId, a.userId), isNull(schema.crmStatusLog.endedAt)));
  await db.insert(schema.crmStatusLog).values({ id: newId("csl"), userId: a.userId, status, source: "self", note: note?.slice(0, 200) || null, startedAt: now });
}

/** Call button: the phone's dialer was opened for this lead (not a verified call). The post-call report follows. */
export async function markDial(a: Actor, leadId: string, now = new Date()) {
  const { leadFor } = await import("@/server/sales360/core");
  const l = await leadFor(a, leadId);
  const db = await getDb();
  await db.insert(schema.crmActivities).values({ id: newId("cra"), leadId: l.id, kind: "call_dial", body: "Dialer opened from the CRM app", meta: { attempt: (l.callAttempts ?? 0) + 1 }, byUserId: a.userId, source: "manual" });
  await recordHeartbeat(a.userId, { path: "/crm/", active: true }, now);
  await db.update(schema.staffPresence).set({ currentLeadId: l.id, currentLeadAt: now }).where(and(eq(schema.staffPresence.userId, a.userId), eq(schema.staffPresence.day, istDay(now))));
}

export async function markLogout(userId: string, now = new Date()) {
  const db = await getDb();
  await db.update(schema.staffPresence).set({ lastLogoutAt: now, workStatus: null }).where(and(eq(schema.staffPresence.userId, userId), eq(schema.staffPresence.day, istDay(now))));
  await db.update(schema.crmStatusLog).set({ endedAt: now }).where(and(eq(schema.crmStatusLog.userId, userId), isNull(schema.crmStatusLog.endedAt)));
}

export type LiveRow = Awaited<ReturnType<typeof liveTeam>>["rows"][number];

/** Live Sales Team: one row per person with CRM access. Managers / owner only. */
export async function liveTeam(a: Actor, now = new Date()) {
  needAdmin(a);
  const st = await crmAppSettings();
  const db = await getDb();
  const people = await salesPeople();
  const ids = people.map((p) => p.id);
  if (!ids.length) return { rows: [], inactivityMinutes: st.inactivityMinutes };
  const day = istDay(now);
  const today = startOfIstDay(now), month = startOfIstMonth(now);
  const A = schema.crmActivities, L = schema.crmLeads;
  const [pres, users, lastByKind, todayCounts, open, convToday, convMonth, comm, curLeads] = await Promise.all([
    db.select().from(schema.staffPresence).where(and(eq(schema.staffPresence.day, day), inArray(schema.staffPresence.userId, ids))),
    db.select({ id: schema.users.id, mobile: schema.users.mobile, createdAt: schema.users.createdAt }).from(schema.users).where(inArray(schema.users.id, ids)),
    db.select({ u: A.byUserId, kind: A.kind, at: sql<Date>`max(${A.createdAt})` }).from(A)
      .where(and(inArray(A.byUserId, ids), gte(A.createdAt, new Date(now.getTime() - 2 * 86400_000)))).groupBy(A.byUserId, A.kind),
    db.select({
      u: A.byUserId,
      calls: sql<number>`count(*) filter (where ${A.kind} = 'call')::int`,
      connected: sql<number>`count(*) filter (where ${A.kind} = 'call' and ${A.meta}->>'outcome' in (${sql.join(CONNECTED_OUTCOMES.map((o) => sql`${o}`), sql`, `)}))::int`,
      wa: sql<number>`count(*) filter (where ${A.kind} in ('whatsapp', 'wa_out'))::int`,
      leads: sql<number>`count(distinct ${A.leadId})::int`,
    }).from(A).where(and(inArray(A.byUserId, ids), gte(A.createdAt, today))).groupBy(A.byUserId),
    db.select({
      u: L.assignedTo,
      total: sql<number>`count(*)::int`,
      untouched: sql<number>`count(*) filter (where ${L.firstContactAt} is null)::int`,
      due: sql<number>`count(*) filter (where ${L.nextFollowUpAt} is not null and ${L.nextFollowUpAt} > ${now})::int`,
      overdue: sql<number>`count(*) filter (where ${L.nextFollowUpAt} <= ${now})::int`,
      unanswered: sql<number>`count(*) filter (where ${L.waUnread} > 0)::int`,
    }).from(L).where(and(SHOWN, inArray(L.assignedTo, ids), inArray(L.stage, OPEN_STAGES))).groupBy(L.assignedTo),
    db.select({ u: L.assignedTo, n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, inArray(L.assignedTo, ids), eq(L.stage, "converted"), gte(L.convertedAt, today))).groupBy(L.assignedTo),
    db.select({ u: L.assignedTo, n: sql<number>`count(*)::int`, paise: sql<number>`coalesce(sum(${L.firstRechargePaise}), 0)::bigint` }).from(L)
      .where(and(SHOWN, inArray(L.assignedTo, ids), eq(L.stage, "converted"), gte(L.convertedAt, month))).groupBy(L.assignedTo),
    db.select({ u: schema.salesCommissions.userId, paise: sql<number>`coalesce(sum(${schema.salesCommissions.amountPaise}), 0)::bigint` }).from(schema.salesCommissions)
      .where(and(inArray(schema.salesCommissions.userId, ids), eq(schema.salesCommissions.status, "earned"), gte(schema.salesCommissions.earnedAt, month))).groupBy(schema.salesCommissions.userId),
    Promise.resolve(null),
  ]);
  void curLeads;
  const leadIds = pres.map((p) => p.currentLeadId).filter(Boolean) as string[];
  const leadNames = leadIds.length ? await db.select({ id: L.id, name: L.name, company: L.company, no: L.leadNo }).from(L).where(inArray(L.id, leadIds)) : [];
  const last = (u: string, kinds: string[]) => lastByKind.filter((r) => r.u === u && kinds.includes(r.kind)).map((r) => new Date(r.at)).sort((x, y) => y.getTime() - x.getTime())[0] ?? null;
  const rows = people.map((p) => {
    const pr = pres.find((x) => x.userId === p.id);
    const lastCrmActionAt = last(p.id, ["call", "whatsapp", "wa_out", "note", "status", "follow_up", "assign"]);
    const ls = liveState({
      lastSeenAt: pr?.lastSeenAt ?? null, lastActiveAt: pr?.lastActiveAt ?? null, lastLogoutAt: pr?.lastLogoutAt ?? null,
      workStatus: pr?.workStatus ?? null, workStatusAt: pr?.workStatusAt ?? null, currentLeadAt: pr?.currentLeadAt ?? null,
      dialAt: last(p.id, ["call_dial"]), callLoggedAt: last(p.id, ["call"]), waOutAt: last(p.id, ["wa_out"]), lastCrmActionAt,
    }, now);
    const t = todayCounts.find((x) => x.u === p.id), o = open.find((x) => x.u === p.id);
    const cur = pr?.currentLeadId ? leadNames.find((x) => x.id === pr.currentLeadId) : null;
    const idle = idleMinutes(lastCrmActionAt, now);
    const online = !["offline", "disconnected", "leave"].includes(ls.state);
    return {
      id: p.id, name: p.name, email: p.email, mobile: users.find((u) => u.id === p.id)?.mobile ?? null, employeeId: `EMP-${p.id.slice(-5).toUpperCase()}`,
      designation: ROLE_TITLE[p.isManager ? (p.role === "owner" ? "owner" : "manager") : "executive"], isManager: p.isManager,
      state: ls.state, stateLabel: LIVE_LABEL[ls.state], verified: ls.verified, online,
      statusNote: pr?.workStatusNote ?? null, statusSince: pr?.workStatusAt ?? null,
      loginAt: pr?.firstSeenAt ?? null, lastSeenAt: pr?.lastSeenAt ?? null, activeMinutes: pr?.activeMinutes ?? 0, inApp: !!pr?.appSeenAt && now.getTime() - pr.appSeenAt.getTime() < 3 * 60_000,
      currentLead: cur && pr?.currentLeadAt && now.getTime() - pr.currentLeadAt.getTime() < 15 * 60_000 ? { id: cur.id, name: cur.company || cur.name, no: cur.no } : null,
      dialAt: last(p.id, ["call_dial"]), lastCrmActionAt, idleMinutes: idle,
      inactive: online && (idle == null || idle >= st.inactivityMinutes),
      assigned: Number(o?.total ?? 0), untouched: Number(o?.untouched ?? 0), pendingFollowups: Number(o?.due ?? 0), overdue: Number(o?.overdue ?? 0), unanswered: Number(o?.unanswered ?? 0),
      callsToday: Number(t?.calls ?? 0), connectedToday: Number(t?.connected ?? 0), waToday: Number(t?.wa ?? 0), leadsTouchedToday: Number(t?.leads ?? 0),
      conversionsToday: Number(convToday.find((x) => x.u === p.id)?.n ?? 0),
      conversionsMonth: Number(convMonth.find((x) => x.u === p.id)?.n ?? 0), rechargeMonthPaise: Number(convMonth.find((x) => x.u === p.id)?.paise ?? 0),
      commissionMonthPaise: Number(comm.find((x) => x.u === p.id)?.paise ?? 0),
    };
  });
  const order: Record<LiveState, number> = { on_call: 0, whatsapp: 1, on_lead: 2, meeting: 3, demo: 3, available: 4, online: 5, break: 6, away: 7, disconnected: 8, leave: 9, offline: 10 };
  rows.sort((x, y) => order[x.state] - order[y.state] || y.callsToday - x.callsToday);
  return { rows, inactivityMinutes: st.inactivityMinutes };
}

/** Today's status periods for one person (break / meeting minutes), clipped to today. */
export async function statusMinutesToday(userId: string, now = new Date()) {
  const db = await getDb();
  const start = startOfIstDay(now);
  const rows = await db.select().from(schema.crmStatusLog).where(and(eq(schema.crmStatusLog.userId, userId), gte(sql`coalesce(${schema.crmStatusLog.endedAt}, now())`, start)))
    .orderBy(desc(schema.crmStatusLog.startedAt)).limit(200);
  const out: Record<string, number> = {};
  for (const r of rows) {
    const s = Math.max(r.startedAt.getTime(), start.getTime()), e = (r.endedAt ?? now).getTime();
    if (e > s) out[r.status] = (out[r.status] ?? 0) + Math.round((e - s) / 60_000);
  }
  return out;
}

void lt; void notInArray;
