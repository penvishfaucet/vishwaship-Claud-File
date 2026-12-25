import "server-only";
import { and, asc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { teamAudit } from "../audit";
import { authorize, can, type TeamContext } from "../authz";
import { addDays, isDay, istDay, istHour, isWorkingDay, memberOf, type Member, need, teamFor, workingDaysBetween, WorkError } from "./core";

/** Attendance: one row per person per India-time day. Check-in and check-out are the person's own; corrections are HR's, with a note, and audited. */
export type AttendanceRow = typeof schema.attendanceDays.$inferSelect;
export const ATTENDANCE_STATUSES = ["present", "half_day", "absent", "leave"] as const;
export const HALF_DAY_BELOW_HOURS = 4;

export async function todayAttendance(userId: string, now = new Date()): Promise<AttendanceRow | null> {
  const db = await getDb();
  const [row] = await db.select().from(schema.attendanceDays).where(and(eq(schema.attendanceDays.userId, userId), eq(schema.attendanceDays.day, istDay(now))));
  return row ?? null;
}

/** Staff with a signed agreement record attendance with a selfie at /admin/my-day/ (owner 2026-12-26), never without one here. */
async function selfieOnly(userId: string) {
  const db = await getDb();
  const [j] = await db.select({ f: schema.staffJoinings.attendanceFrom }).from(schema.staffJoinings).where(eq(schema.staffJoinings.userId, userId));
  if (j?.f) throw new WorkError("Your attendance is recorded with a selfie. Open My Day: vishwaship.in/admin/my-day/", "prerequisite");
}

export async function checkIn(ctx: TeamContext, now = new Date()): Promise<void> {
  authorize(ctx, "attendance", "create", { selfUserId: ctx.userId });
  await selfieOnly(ctx.userId);
  const day = istDay(now);
  const existing = await todayAttendance(ctx.userId, now);
  if (existing?.status === "leave") throw new WorkError("You are on approved leave today. Ask HR if that is wrong.", "prerequisite");
  if (existing?.checkInAt) throw new WorkError("You have already checked in today.", "duplicate");
  const me = await memberOf(ctx.userId);
  const db = await getDb();
  await db.insert(schema.attendanceDays).values({ id: newId("att"), employeeId: me?.employeeId ?? null, userId: ctx.userId, day, checkInAt: now, status: "present", source: "self" })
    .onConflictDoUpdate({ target: [schema.attendanceDays.userId, schema.attendanceDays.day], set: { checkInAt: now, status: "present" } });
}

export async function checkOut(ctx: TeamContext, now = new Date()): Promise<{ hours: number; halfDay: boolean }> {
  authorize(ctx, "attendance", "create", { selfUserId: ctx.userId });
  await selfieOnly(ctx.userId);
  const row = await todayAttendance(ctx.userId, now);
  if (!row?.checkInAt) throw new WorkError("Check in first.", "prerequisite");
  if (row.checkOutAt) throw new WorkError("You have already checked out today.", "duplicate");
  const hours = (+now - +row.checkInAt) / 3600_000;
  const halfDay = hours < HALF_DAY_BELOW_HOURS;
  const db = await getDb();
  await db.update(schema.attendanceDays).set({ checkOutAt: now, status: halfDay ? "half_day" : "present" }).where(eq(schema.attendanceDays.id, row.id));
  return { hours: Math.round(hours * 10) / 10, halfDay };
}

/** HR correction of one person's day. Nobody corrects their own attendance. */
export async function correctAttendance(ctx: TeamContext, a: { userId: string; day: string; status: string; note: string }) {
  const note = need(a.note, "Write why this day is being corrected.");
  if (!isDay(a.day)) throw new WorkError("Choose a valid day.");
  if (a.day > istDay(new Date())) throw new WorkError("A future day cannot be corrected.");
  if (!(ATTENDANCE_STATUSES as readonly string[]).includes(a.status)) throw new WorkError("Choose a status.");
  const person = await memberOf(a.userId);
  if (!person) throw new WorkError("Person not found.", "not_found");
  authorize(ctx, "attendance", "edit", { departmentId: person.departmentId });
  if (a.userId === ctx.userId) throw new WorkError("You cannot correct your own attendance. Ask another HR team member.");
  const db = await getDb();
  const [before] = await db.select().from(schema.attendanceDays).where(and(eq(schema.attendanceDays.userId, a.userId), eq(schema.attendanceDays.day, a.day)));
  await db.insert(schema.attendanceDays).values({ id: newId("att"), employeeId: person.employeeId, userId: a.userId, day: a.day, status: a.status, source: "hr", note, correctedBy: ctx.userId, correctedAt: new Date() })
    .onConflictDoUpdate({ target: [schema.attendanceDays.userId, schema.attendanceDays.day], set: { status: a.status, source: "hr", note, correctedBy: ctx.userId, correctedAt: new Date() } });
  await teamAudit({ actorUserId: ctx.userId, action: "attendance.corrected", targetType: "attendance", targetId: `${a.userId}:${a.day}`, before: before ? { status: before.status } : null, after: { status: a.status }, reason: note });
}

export async function monthAttendance(ctx: TeamContext, userId: string, month: string): Promise<AttendanceRow[]> {
  if (!/^\d{4}-\d{2}$/.test(month)) throw new WorkError("Choose a month.");
  if (userId !== ctx.userId) { const p = await memberOf(userId); authorize(ctx, "attendance", "view", { departmentId: p?.departmentId ?? null, selfUserId: userId }); }
  const db = await getDb();
  return db.select().from(schema.attendanceDays).where(and(eq(schema.attendanceDays.userId, userId), gte(schema.attendanceDays.day, `${month}-01`), lte(schema.attendanceDays.day, `${month}-31`))).orderBy(asc(schema.attendanceDays.day));
}

export interface AttendanceException { userId: string; name: string; day: string; issue: "not_checked_in" | "no_check_out" | "absent"; label: string }
/** Things a manager or HR should look at: nobody checked in by late morning, a missing check-out, an unexplained absence yesterday. */
export async function attendanceExceptions(people: Member[], now = new Date(), lateHour = 11): Promise<AttendanceException[]> {
  if (!people.length) return [];
  const today = istDay(now);
  let prev = addDays(today, -1); while (!isWorkingDay(prev)) prev = addDays(prev, -1);
  const db = await getDb();
  const rows = await db.select().from(schema.attendanceDays).where(and(inArray(schema.attendanceDays.userId, people.map((p) => p.userId)), inArray(schema.attendanceDays.day, [today, prev])));
  // "absent yesterday" only makes sense for someone who was already using attendance before yesterday (not a new joiner, not day one of the portal)
  const firstDays = await db.select({ userId: schema.attendanceDays.userId, first: sql<string>`min(${schema.attendanceDays.day})` }).from(schema.attendanceDays).where(inArray(schema.attendanceDays.userId, people.map((p) => p.userId))).groupBy(schema.attendanceDays.userId);
  const startedBefore = new Set(firstDays.filter((r) => r.first < prev).map((r) => r.userId));
  const out: AttendanceException[] = [];
  for (const p of people) {
    const t = rows.find((r) => r.userId === p.userId && r.day === today), y = rows.find((r) => r.userId === p.userId && r.day === prev);
    if (isWorkingDay(today) && istHour(now) >= lateHour && !t) out.push({ userId: p.userId, name: p.name, day: today, issue: "not_checked_in", label: "Has not checked in today" });
    if (y && y.checkInAt && !y.checkOutAt && y.status !== "leave") out.push({ userId: p.userId, name: p.name, day: prev, issue: "no_check_out", label: "Did not check out" });
    if (!y && startedBefore.has(p.userId)) out.push({ userId: p.userId, name: p.name, day: prev, issue: "absent", label: "No attendance and no leave" });
  }
  return out;
}

export async function teamAttendanceToday(ctx: TeamContext, now = new Date()) {
  const people = await teamFor(ctx, "attendance");
  const db = await getDb();
  const rows = people.length ? await db.select().from(schema.attendanceDays).where(and(inArray(schema.attendanceDays.userId, people.map((p) => p.userId)), eq(schema.attendanceDays.day, istDay(now)))) : [];
  return people.map((p) => ({ ...p, today: rows.find((r) => r.userId === p.userId) ?? null }));
}

export interface PayrollInput { userId: string; employeeCode: string; name: string; department: string; workingDays: number; present: number; halfDays: number; paidLeave: number; unpaidLeave: number; notRecorded: number; payableDays: number }
/**
 * The month's approved attendance and leave, per person, for Finance (Phase 5 payroll reads the same numbers).
 * Only recorded facts: check-ins, HR corrections and APPROVED leave. Pending leave is not counted.
 */
export async function payrollInputs(ctx: TeamContext, month: string, now = new Date()): Promise<PayrollInput[]> {
  authorize(ctx, "attendance", "export");
  if (!/^\d{4}-\d{2}$/.test(month)) throw new WorkError("Choose a month.");
  const first = `${month}-01`, today = istDay(now);
  // Date.UTC takes a 0-based month, so passing the 1-based month number gives the first day of the NEXT month
  const lastOfMonth = addDays(new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 10), -1);
  const last = lastOfMonth > today ? today : lastOfMonth;
  if (first > today) return [];
  const days = workingDaysBetween(first, last);
  const people = await teamFor(ctx, "attendance");
  const db = await getDb();
  const rows = people.length ? await db.select().from(schema.attendanceDays).where(and(inArray(schema.attendanceDays.userId, people.map((p) => p.userId)), gte(schema.attendanceDays.day, first), lte(schema.attendanceDays.day, last))) : [];
  const types = await db.select().from(schema.leaveTypes);
  const deps = await db.select().from(schema.departments);
  const emps = await db.select({ id: schema.employees.id, code: schema.employees.employeeCode }).from(schema.employees);
  const unpaid = new Set(types.filter((t) => !t.paid).map((t) => t.key));
  return people.map((p) => {
    const mine = rows.filter((r) => r.userId === p.userId && days.includes(r.day));
    const present = mine.filter((r) => r.status === "present").length, halfDays = mine.filter((r) => r.status === "half_day").length;
    const leave = mine.filter((r) => r.status === "leave");
    const unpaidLeave = leave.filter((r) => unpaid.has(r.note ?? "")).length, paidLeave = leave.length - unpaidLeave;
    const absent = mine.filter((r) => r.status === "absent").length;
    return { userId: p.userId, employeeCode: emps.find((e) => e.id === p.employeeId)?.code ?? "—", name: p.name, department: deps.find((d) => d.id === p.departmentId)?.name ?? "—", workingDays: days.length, present, halfDays, paidLeave, unpaidLeave,
      notRecorded: days.length - present - halfDays - leave.length, payableDays: present + halfDays * 0.5 + paidLeave };
  });
}

export const canSeeTeamAttendance = (ctx: TeamContext) => ctx.grants.some((g) => g.resource === "attendance" && g.action === "view" && g.scope !== "self");
export const canCorrectAttendance = (ctx: TeamContext) => can(ctx, "attendance", "edit");
