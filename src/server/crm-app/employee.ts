import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { type Actor, S360Error, isMgr, namesOf, salesPeople } from "@/server/sales360/core";
import { OPEN_STAGES } from "@/lib/sales360";
import { istDate, istDayRange, periodRange } from "@/lib/crm-app";
import { ROLE_TITLE, crmAppSettings, startOfIstMonth } from "./base";
import { personStats, scorecard } from "./stats";
import { liveTeam, statusMinutesToday } from "./presence";
import { followups, remarks, commitments } from "./accountability";
import { SHOWN } from "@/server/crm/shown";

/**
 * Employee 360° profile (admin: anyone; a salesman: only himself — "My performance").
 * Every tab reads records; nothing is typed in for the report.
 */
export const PROFILE_TABS = [
  "overview", "live", "leads", "calls", "whatsapp", "followups", "meetings", "onboarding", "recharges", "commissions", "performance", "remarks", "audit",
] as const;

async function canSee(a: Actor, userId: string) {
  if (userId === a.userId) return;
  if (!isMgr(a)) throw new S360Error("You can see only your own profile", "forbidden");
}

export async function profile(a: Actor, userId: string, tab: string, periodKey = "month", now = new Date(), from?: string, to?: string) {
  await canSee(a, userId);
  const people = await salesPeople();
  const p = people.find((x) => x.id === userId);
  if (!p) throw new S360Error("Employee not found", "not_found");
  const db = await getDb();
  const [u] = await db.select({ mobile: schema.users.mobile, createdAt: schema.users.createdAt, active: schema.users.active }).from(schema.users).where(eq(schema.users.id, userId));
  const head = {
    id: p.id, name: p.name, email: p.email, mobile: u?.mobile ?? null, employeeId: `EMP-${p.id.slice(-5).toUpperCase()}`, joined: u?.createdAt ?? null, active: !!u?.active,
    designation: ROLE_TITLE[p.role === "owner" ? "owner" : p.isManager ? "manager" : "executive"], isManager: p.isManager, autoAssign: p.autoAssign,
  };
  const per = periodRange(periodKey, now, from, to);
  const L = schema.crmLeads, A = schema.crmActivities;
  const s = await crmAppSettings();
  switch (tab) {
    case "live": {
      const live = isMgr(a) ? (await liveTeam(a, now)).rows.find((r) => r.id === userId) ?? null : null;
      const minutes = await statusMinutesToday(userId, now);
      const today = istDayRange(istDate(now));
      const acts = await activityRows({ userId, from: today.start, to: today.end, limit: 200 });
      return { head, tab, live, minutes, acts };
    }
    case "leads": {
      const rows = await db.select().from(L).where(and(SHOWN, eq(L.assignedTo, userId))).orderBy(sql`case when ${L.stage} in ('new','potential','follow_up','interested','recharge_pending') then 0 else 1 end`, desc(L.score)).limit(500);
      return { head, tab, rows: rows.map((l) => ({ id: l.id, no: l.leadNo, name: l.company || l.name, mobile: l.mobile, stage: l.stage, quality: l.quality, calls: l.callAttempts, msgs: l.waSteps, next: l.nextFollowUpAt, untouched: !l.firstContactAt })) };
    }
    case "calls": return { head, tab, acts: await activityRows({ userId, kinds: ["call", "call_dial"], from: per.start, to: per.end, limit: 400 }), period: per.label };
    case "whatsapp": {
      const sent = await activityRows({ userId, kinds: ["whatsapp", "wa_out"], from: per.start, to: per.end, limit: 300 });
      const incoming = await db.select({ id: A.id, at: A.createdAt, body: A.body, leadId: L.id, lead: L.name, company: L.company, no: L.leadNo, outAt: L.lastWaOutAt, unread: L.waUnread })
        .from(A).innerJoin(L, eq(L.id, A.leadId)).where(and(eq(A.kind, "wa_in"), eq(L.assignedTo, userId), gte(A.createdAt, per.start), lt(A.createdAt, per.end))).orderBy(desc(A.createdAt)).limit(300);
      return { head, tab, sent, incoming: incoming.map((m) => ({ ...m, lead: m.company || m.lead, answered: !!m.outAt && m.outAt >= m.at })), period: per.label };
    }
    case "followups": {
      const [today, overdue, done] = await Promise.all([followups(a, "today", { userId }, now), followups(a, "overdue", { userId }, now), followups(a, "completed", { userId }, now)]);
      return { head, tab, today: today.rows, overdue: overdue.rows, done: done.rows.slice(0, 100) };
    }
    case "meetings": {
      const E = schema.crmEvents;
      const rows = await db.select({ e: E, lead: L.name, company: L.company }).from(E).leftJoin(L, eq(L.id, E.leadId)).where(and(eq(E.userId, userId), gte(E.startsAt, new Date(per.start.getTime() - 30 * 86400_000)))).orderBy(desc(E.startsAt)).limit(200);
      const demo = await db.select({ status: L.demoStatus, n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, eq(L.assignedTo, userId))).groupBy(L.demoStatus);
      return { head, tab, rows: rows.map((r) => ({ ...r.e, lead: r.company || r.lead })), demo: Object.fromEntries(demo.map((d) => [d.status, Number(d.n)])) };
    }
    case "onboarding": {
      const rows = await db.execute(sql`select l.id, l.lead_no as no, coalesce(l.company, l.name) as lead, l.stage, o.id as org_id, o.business_name, o.created_at as registered, o.kyc_status,
          (select min(coalesce(r.paid_at, r.created_at)) from recharges r where r.org_id = o.id and r.status = 'credited' and r.method <> 'demo') as first_recharge,
          (select min(s.created_at) from shipments s where s.org_id = o.id and s.status not in ('cancelled','booking_failed')) as first_shipment,
          (select count(*)::int from shipments s where s.org_id = o.id and s.status not in ('cancelled','booking_failed')) as shipments,
          (select max(s.created_at) from shipments s where s.org_id = o.id) as last_shipment
        from crm_leads l join orgs o on o.id = l.org_id where l.assigned_to = ${userId} order by o.created_at desc limit 300`);
      return { head, tab, rows: rows.rows };
    }
    case "recharges": {
      const rows = await db.execute(sql`select r.id, r.request_number, r.amount_paise, r.method, coalesce(r.paid_at, r.created_at) as at, r.utr, o.business_name, l.id as lead_id, l.lead_no,
          (r.id = (select r2.id from recharges r2 where r2.org_id = r.org_id and r2.status = 'credited' and r2.method <> 'demo' order by coalesce(r2.paid_at, r2.created_at) limit 1)) as first
        from recharges r join orgs o on o.id = r.org_id join crm_leads l on l.org_id = r.org_id
        where l.assigned_to = ${userId} and r.status = 'credited' and r.method <> 'demo' and coalesce(r.paid_at, r.created_at) >= ${per.start} and coalesce(r.paid_at, r.created_at) < ${per.end}
        order by at desc limit 500`);
      return { head, tab, rows: rows.rows, period: per.label };
    }
    case "commissions": {
      const { repMoney, repLines, repPayouts } = await import("@/server/crm/sales");
      const [money, lines, payouts] = await Promise.all([repMoney([userId], now), repLines(userId, 200), repPayouts(userId, 50)]);
      return { head, tab, money: money.get(userId) ?? null, lines, payouts };
    }
    case "performance": {
      const days: Array<{ day: string; calls: number; connected: number; wa: number; conversions: number }> = [];
      const since = new Date(now.getTime() - 14 * 86400_000);
      const series = await db.select({ day: sql<string>`to_char(${A.createdAt} + interval '5 hours 30 minutes', 'YYYY-MM-DD')`, calls: sql<number>`count(*) filter (where ${A.kind} = 'call')::int`,
        connected: sql<number>`count(*) filter (where ${A.kind} = 'call' and ${A.meta}->>'outcome' in ('info_sent','callback','interested','not_interested'))::int`, wa: sql<number>`count(*) filter (where ${A.kind} in ('whatsapp','wa_out'))::int` })
        .from(A).where(and(eq(A.byUserId, userId), gte(A.createdAt, since))).groupBy(sql`1`);
      const conv = await db.select({ day: sql<string>`to_char(${L.convertedAt} + interval '5 hours 30 minutes', 'YYYY-MM-DD')`, n: sql<number>`count(*)::int` }).from(L)
        .where(and(SHOWN, eq(L.assignedTo, userId), gte(L.convertedAt, since))).groupBy(sql`1`);
      for (let i = 13; i >= 0; i--) {
        const d = istDate(new Date(now.getTime() - i * 86400_000));
        const r = series.find((x) => x.day === d);
        days.push({ day: d, calls: Number(r?.calls ?? 0), connected: Number(r?.connected ?? 0), wa: Number(r?.wa ?? 0), conversions: Number(conv.find((x) => x.day === d)?.n ?? 0) });
      }
      return { head, tab, days };
    }
    case "remarks": return { head, tab, rows: await remarks(a, { userId }), promises: await commitments(a, { userId }) };
    case "audit": {
      const rows = await db.select({ at: schema.auditLog.createdAt, action: schema.auditLog.action, targetType: schema.auditLog.targetType, targetId: schema.auditLog.targetId })
        .from(schema.auditLog).where(eq(schema.auditLog.actorUserId, userId)).orderBy(desc(schema.auditLog.createdAt)).limit(200);
      const moves = await db.select().from(schema.crmLeadAssignments).where(or(eq(schema.crmLeadAssignments.toUserId, userId), eq(schema.crmLeadAssignments.fromUserId, userId))).orderBy(desc(schema.crmLeadAssignments.createdAt)).limit(200);
      const names = await namesOf(moves.flatMap((m) => [m.toUserId, m.fromUserId, m.byUserId]));
      return { head, tab, rows, moves: moves.map((m) => ({ ...m, to: names.get(m.toUserId ?? "") ?? "Unassigned", from: names.get(m.fromUserId ?? "") ?? "—", by: names.get(m.byUserId ?? "") ?? "System" })) };
    }
    default: {
      // overview: this period vs the one before
      const len = per.end.getTime() - per.start.getTime();
      const prevStart = new Date(per.start.getTime() - len);
      const [cur, prev] = await Promise.all([personStats([userId], per.start, per.end, s), personStats([userId], prevStart, per.start, s)]);
      const x = cur.get(userId)!, y = prev.get(userId)!;
      const { targetsFor, progress } = await import("@/server/sales360/targets");
      const month = istDate(now).slice(0, 7);
      const [t, pr] = await Promise.all([targetsFor(month, [userId]), progress(month, [userId], now)]);
      return { head, tab, period: per.label, stats: x, prev: y, score: scorecard(x, s), target: t.get(userId) ?? null, progress: pr.get(userId) ?? null, weights: s.weights, monthStart: startOfIstMonth(now) };
    }
  }
}

/** Activity timeline (§8) with filters; every row says whether it was verified, staff-reported, system or AI. */
export async function activityRows(f: { userId?: string; leadId?: string; kinds?: string[]; from?: Date; to?: Date; source?: string; limit?: number }) {
  const db = await getDb();
  const A = schema.crmActivities, L = schema.crmLeads;
  const src = sql`coalesce(${A.source}, case when ${A.kind} in ('wa_in','wa_out') then 'verified' when ${A.kind} in ('status','assign','created','form') then 'system' when ${A.kind} = 'ai_draft' then 'ai' else 'manual' end)`;
  const rows = await db.select({ id: A.id, at: A.createdAt, kind: A.kind, body: A.body, meta: A.meta, by: A.byUserId, source: sql<string>`${src}`, leadId: L.id, lead: L.name, company: L.company, no: L.leadNo })
    .from(A).innerJoin(L, eq(L.id, A.leadId))
    .where(and(f.userId ? eq(A.byUserId, f.userId) : undefined, f.leadId ? eq(A.leadId, f.leadId) : undefined, f.kinds?.length ? inArray(A.kind, f.kinds) : undefined,
      f.from ? gte(A.createdAt, f.from) : undefined, f.to ? lt(A.createdAt, f.to) : undefined, f.source ? sql`${src} = ${f.source}` : undefined, sql`${A.kind} <> 'ai_draft'`))
    .orderBy(desc(A.createdAt)).limit(Math.min(1000, f.limit ?? 200));
  const names = await namesOf(rows.map((r) => r.by));
  return rows.map((r) => ({ ...r, lead: r.company || r.lead, user: r.by ? names.get(r.by) ?? "—" : "System" }));
}

/** Global timeline for the admin (or own records for a salesman). */
export async function timelineFor(a: Actor, f: { userId?: string; leadId?: string; kind?: string; source?: string; day?: string }) {
  const userId = isMgr(a) ? f.userId || undefined : a.userId;
  const range = f.day && /^\d{4}-\d{2}-\d{2}$/.test(f.day) ? istDayRange(f.day) : null;
  const KINDS: Record<string, string[]> = { calls: ["call", "call_dial"], whatsapp: ["whatsapp", "wa_out", "wa_in"], notes: ["note"], status: ["status"], followups: ["follow_up"], assign: ["assign"], demo: ["demo_status"] };
  return activityRows({ userId, leadId: f.leadId || undefined, kinds: f.kind ? KINDS[f.kind] : undefined, from: range?.start, to: range?.end, source: f.source || undefined, limit: 500 });
}

/** Attendance & CRM engagement per person per day (heartbeats, status log, calls). Never invents presence. */
export async function attendance(a: Actor, fromDay: string, toDay: string, userId?: string) {
  const s = await crmAppSettings();
  const people = (await salesPeople()).filter((p) => (isMgr(a) ? !userId || p.id === userId : p.id === a.userId));
  const ids = people.map((p) => p.id);
  if (!ids.length) return { days: [], rows: [] };
  const db = await getDb();
  const P = schema.staffPresence;
  const pres = await db.select().from(P).where(and(inArray(P.userId, ids), gte(P.day, fromDay), sql`${P.day} <= ${toDay}`));
  const start = istDayRange(fromDay).start, end = istDayRange(toDay).end;
  const log = await db.select().from(schema.crmStatusLog).where(and(inArray(schema.crmStatusLog.userId, ids), gte(sql`coalesce(${schema.crmStatusLog.endedAt}, now())`, start), lt(schema.crmStatusLog.startedAt, end)));
  const calls = await db.select({ u: schema.crmActivities.byUserId, day: sql<string>`to_char(${schema.crmActivities.createdAt} + interval '5 hours 30 minutes', 'YYYY-MM-DD')`, n: sql<number>`count(*)::int` })
    .from(schema.crmActivities).where(and(inArray(schema.crmActivities.byUserId, ids), eq(schema.crmActivities.kind, "call"), gte(schema.crmActivities.createdAt, start), lt(schema.crmActivities.createdAt, end))).groupBy(sql`1`, sql`2`);
  const days: string[] = [];
  for (let d = new Date(`${fromDay}T00:00:00Z`); d <= new Date(`${toDay}T00:00:00Z`) && days.length < 62; d = new Date(d.getTime() + 86400_000)) days.push(d.toISOString().slice(0, 10));
  const rows = [];
  for (const p of people) for (const day of days) {
    const r = pres.find((x) => x.userId === p.id && x.day === day);
    const { start: ds, end: de } = istDayRange(day);
    const mins: Record<string, number> = {};
    for (const l of log.filter((x) => x.userId === p.id)) {
      const lo = Math.max(l.startedAt.getTime(), ds.getTime()), hi = Math.min((l.endedAt ?? new Date()).getTime(), de.getTime());
      if (hi > lo) mins[l.status] = (mins[l.status] ?? 0) + Math.round((hi - lo) / 60_000);
    }
    const dow = new Date(`${day}T00:00:00Z`).getUTCDay();
    const workDay = s.workDays.includes(dow) && !s.holidays.includes(day);
    const session = r ? Math.round((r.lastSeenAt.getTime() - r.firstSeenAt.getTime()) / 60_000) : 0;
    const status = mins.leave ? "On leave" : r ? "Present (CRM)" : workDay ? (day > istDate() ? "" : "No CRM sign-in") : "Off day";
    rows.push({
      userId: p.id, name: p.name, day, status, firstLogin: r?.firstSeenAt ?? null, lastSeen: r?.lastSeenAt ?? null, lastLogout: r?.lastLogoutAt ?? null,
      sessionMinutes: session, activeMinutes: r?.activeMinutes ?? 0, breakMinutes: (mins.break ?? 0) + (mins.away ?? 0), meetingMinutes: (mins.meeting ?? 0) + (mins.demo ?? 0),
      unaccounted: Math.max(0, session - (r?.activeMinutes ?? 0) - (mins.break ?? 0) - (mins.away ?? 0) - (mins.meeting ?? 0) - (mins.demo ?? 0)),
      calls: Number(calls.find((c) => c.u === p.id && c.day === day)?.n ?? 0),
      scheduled: workDay ? `${s.workStart}–${s.workEnd}` : "Off",
    });
  }
  return { days, rows };
}
void isNotNull; void OPEN_STAGES;
