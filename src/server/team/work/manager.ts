import "server-only";
import { and, desc, eq, gte, inArray, lt, or } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { approvalQueue } from "../approvals";
import { can, type TeamContext } from "../authz";
import { tellStaff } from "../hiring/core";
import { attendanceExceptions, todayAttendance } from "./attendance";
import { type Member, istAt, istDay, memberOf, members, onLeaveUserIds, teamFor } from "./core";
import { policyStatus } from "./onboarding";
import { visibleAnnouncements } from "./selfservice";
import { isLate, OPEN_STATUSES, workloadByOwner } from "./tasks";

// ---------- My Day ----------
/** Everything one person needs today, on one screen. Only their own work: nothing here needs a wider permission. */
export async function myDay(ctx: TeamContext, now = new Date()) {
  const db = await getDb();
  const today = istDay(now), start = istAt(today), end = new Date(+start + 86400_000);
  const open = await db.select().from(schema.tasks).where(and(eq(schema.tasks.ownerUserId, ctx.userId), inArray(schema.tasks.status, OPEN_STATUSES)));
  const due = (t: (typeof open)[number]) => (t.dueAt && t.slaDueAt ? (t.dueAt < t.slaDueAt ? t.dueAt : t.slaDueAt) : t.dueAt ?? t.slaDueAt);
  const byDue = (a: (typeof open)[number], b: (typeof open)[number]) => +(due(a) ?? end) - +(due(b) ?? end);
  const overdue = open.filter((t) => isLate(t, now)).sort(byDue);
  const todayTasks = open.filter((t) => !isLate(t, now) && due(t) && due(t)! < end).sort(byDue);
  const later = open.filter((t) => !isLate(t, now) && !(due(t) && due(t)! < end)).sort(byDue);
  const calls = await db.select().from(schema.calls).where(and(eq(schema.calls.assigneeUserId, ctx.userId), eq(schema.calls.status, "scheduled"), lt(schema.calls.scheduledAt, end))).orderBy(schema.calls.scheduledAt);
  const approvals = (await approvalQueue(ctx)).filter((a) => a.canDecide);
  const me = await memberOf(ctx.userId);
  const policies = me?.employeeId ? (await policyStatus(me.employeeId)).filter((p) => !p.acceptedAt) : [];
  const [leave] = await db.select().from(schema.leaveRequests).where(and(eq(schema.leaveRequests.userId, ctx.userId), eq(schema.leaveRequests.status, "pending"))).limit(1);
  return {
    today, attendance: await todayAttendance(ctx.userId, now), overdue, todayTasks, later: later.slice(0, 8), laterCount: later.length,
    callsOverdue: calls.filter((c) => c.scheduledAt < now && c.scheduledAt < start), callsToday: calls.filter((c) => c.scheduledAt >= start),
    approvals, announcements: (await visibleAnnouncements(ctx, now)).slice(0, 5), policiesPending: policies, leavePending: leave ?? null,
    isManager: can(ctx, "team", "view"),
  };
}

// ---------- manager view ----------
export async function managerOverview(ctx: TeamContext, now = new Date()) {
  const people = (await teamFor(ctx, "team")).filter((p) => p.userId !== ctx.userId);
  const ids = people.map((p) => p.userId);
  const db = await getDb();
  const today = istDay(now), start = istAt(today), end = new Date(+start + 86400_000);
  const load = await workloadByOwner(ids, now);
  const away = await onLeaveUserIds(today);
  const att = ids.length ? await db.select().from(schema.attendanceDays).where(and(inArray(schema.attendanceDays.userId, ids), eq(schema.attendanceDays.day, today))) : [];
  const calls = ids.length ? await db.select().from(schema.calls).where(and(inArray(schema.calls.assigneeUserId, ids), or(and(eq(schema.calls.status, "scheduled"), lt(schema.calls.scheduledAt, end)), and(eq(schema.calls.status, "done"), gte(schema.calls.completedAt, start))))) : [];
  const lateTasks = ids.length ? (await db.select().from(schema.tasks).where(and(inArray(schema.tasks.ownerUserId, ids), inArray(schema.tasks.status, OPEN_STATUSES)))).filter((t) => isLate(t, now)) : [];
  const names = new Map(people.map((p) => [p.userId, p.name]));
  const pendingLeave = ids.length ? await db.select().from(schema.leaveRequests).where(and(inArray(schema.leaveRequests.userId, ids), eq(schema.leaveRequests.status, "pending"))) : [];
  const digests = await db.select().from(schema.teamDigests).where(eq(schema.teamDigests.userId, ctx.userId)).orderBy(desc(schema.teamDigests.createdAt)).limit(4);
  return {
    people: people.map((p) => {
      const a = att.find((x) => x.userId === p.userId);
      const mine = calls.filter((c) => c.assigneeUserId === p.userId);
      return { ...p, ...(load.get(p.userId) ?? { open: 0, late: 0, doneToday: 0 }), onLeave: away.has(p.userId), checkedIn: !!a?.checkInAt, checkedOut: !!a?.checkOutAt,
        callsToDo: mine.filter((c) => c.status === "scheduled").length, callsDone: mine.filter((c) => c.status === "done").length };
    }),
    slaBreaches: lateTasks.sort((a, b) => +(a.dueAt ?? a.slaDueAt!) - +(b.dueAt ?? b.slaDueAt!)).map((t) => ({ id: t.id, number: t.number, title: t.title, owner: names.get(t.ownerUserId!) ?? "—", dueAt: t.dueAt, slaDueAt: t.slaDueAt, escalations: t.escalationCount })),
    attendanceExceptions: await attendanceExceptions(people.filter((p) => !away.has(p.userId)), now),
    pendingLeave: pendingLeave.map((l) => ({ ...l, name: names.get(l.userId) ?? "—" })), digests,
  };
}

// ---------- digests ----------
/** Everyone who has a team: department managers and anyone with direct reports. */
export async function managersWithTeams(): Promise<Array<{ managerId: string; team: Member[] }>> {
  const all = await members();
  const map = new Map<string, Member[]>();
  for (const m of all) if (m.managerUserId && all.some((x) => x.userId === m.managerUserId)) map.set(m.managerUserId, [...(map.get(m.managerUserId) ?? []), m]);
  return [...map.entries()].map(([managerId, team]) => ({ managerId, team }));
}

export interface DigestSummary { kind: "morning" | "evening"; day: string; teamSize: number; onLeave: string[]; openTasks: number; dueToday: number; late: Array<{ title: string; owner: string }>; doneToday: number; callsToDo: number; callsDone: number; attendance: string[]; approvalsWaiting: number; headline: string }

export async function buildDigest(managerId: string, team: Member[], kind: "morning" | "evening", now = new Date()): Promise<DigestSummary> {
  const db = await getDb();
  const ids = team.map((t) => t.userId);
  const day = istDay(now), start = istAt(day), end = new Date(+start + 86400_000);
  const away = await onLeaveUserIds(day);
  const tasks = ids.length ? await db.select().from(schema.tasks).where(and(inArray(schema.tasks.ownerUserId, ids), or(inArray(schema.tasks.status, OPEN_STATUSES), and(eq(schema.tasks.status, "done"), gte(schema.tasks.completedAt, start))))) : [];
  const open = tasks.filter((t) => t.status !== "done");
  const calls = ids.length ? await db.select().from(schema.calls).where(and(inArray(schema.calls.assigneeUserId, ids), or(and(eq(schema.calls.status, "scheduled"), lt(schema.calls.scheduledAt, end)), and(eq(schema.calls.status, "done"), gte(schema.calls.completedAt, start))))) : [];
  const [waiting] = [await db.select({ id: schema.approvals.id }).from(schema.approvals).where(and(eq(schema.approvals.status, "pending"), eq(schema.approvals.ownerUserId, managerId)))];
  const exc = await attendanceExceptions(team.filter((t) => !away.has(t.userId)), now);
  const name = (id: string | null) => team.find((t) => t.userId === id)?.name ?? "—";
  const late = open.filter((t) => isLate(t, now)).map((t) => ({ title: t.title, owner: name(t.ownerUserId) }));
  const dueToday = open.filter((t) => !isLate(t, now) && ((t.dueAt && t.dueAt < end) || (t.slaDueAt && t.slaDueAt < end))).length;
  const doneToday = tasks.filter((t) => t.status === "done").length;
  const s: DigestSummary = {
    kind, day, teamSize: team.length, onLeave: team.filter((t) => away.has(t.userId)).map((t) => t.name), openTasks: open.length, dueToday, late: late.slice(0, 20), doneToday,
    callsToDo: calls.filter((c) => c.status === "scheduled").length, callsDone: calls.filter((c) => c.status === "done").length,
    attendance: exc.map((e) => `${e.name}: ${e.label.toLowerCase()}`).slice(0, 20), approvalsWaiting: waiting.length, headline: "",
  };
  s.headline = kind === "morning"
    ? `Today: ${s.dueToday} task${s.dueToday === 1 ? "" : "s"} due, ${late.length} overdue, ${s.callsToDo} call${s.callsToDo === 1 ? "" : "s"}, ${s.onLeave.length} on leave`
    : `End of day: ${doneToday} task${doneToday === 1 ? "" : "s"} done, ${late.length} overdue, ${s.callsDone} call${s.callsDone === 1 ? "" : "s"} made, ${s.callsToDo} not made`;
  return s;
}

/** Create and send one digest. Stored once per manager, kind and day (unique), so a retry sends nothing twice. */
export async function sendDigest(managerId: string, team: Member[], kind: "morning" | "evening", now = new Date()): Promise<{ created: boolean; headline: string }> {
  const s = await buildDigest(managerId, team, kind, now);
  const db = await getDb();
  const ins = await db.insert(schema.teamDigests).values({ id: newId("dig"), userId: managerId, kind, day: s.day, summary: s }).onConflictDoNothing().returning({ id: schema.teamDigests.id });
  if (!ins.length) return { created: false, headline: s.headline };
  await tellStaff([managerId], `digest:${managerId}:${kind}:${s.day}`, { title: `${kind === "morning" ? "Team digest" : "End-of-day summary"} — ${s.headline}`, link: "/team/manager/", record: { type: "team_digest", id: ins[0].id } });
  return { created: true, headline: s.headline };
}
