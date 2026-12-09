import "server-only";
import { and, desc, eq, gte, inArray, lte, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { onApprovalDecided, requestApproval } from "../approvals";
import { teamAudit } from "../audit";
import { authorize, listScope, type TeamContext } from "../authz";
import { emitEvent, type Tx } from "../events";
import { fmtDate, superAdminIds, tellStaff } from "../hiring/core";
import { isDay, istAt, istDay, memberOf, members, namesOf, need, usersWithRole, workingDaysBetween, WorkError } from "./core";

/**
 * Leave: request → the manager approves (their delegate can, while a delegation is active) → anything outside the
 * manager's limit is an exception that goes to HR → approved leave is written into attendance, which is what Finance
 * reads. Nobody approves their own leave (the approval queue refuses it).
 */
export type LeaveRow = typeof schema.leaveRequests.$inferSelect;
/** A manager may approve up to this many working days in one request; longer goes to HR (ASSUMPTIONS P2-5). */
export const MANAGER_LIMIT_HALF_DAYS = 10;
export const BACKDATE_DAYS = 7;
const daysText = (half: number) => `${half / 2} day${half === 2 ? "" : "s"}`;

/** This year's balances for a person; rows are created on first use from the leave types (no pro-rating yet). */
export async function leaveBalances(userId: string, year: number) {
  const db = await getDb();
  const types = await db.select().from(schema.leaveTypes).where(eq(schema.leaveTypes.active, true));
  for (const t of types) await db.insert(schema.leaveBalances).values({ id: newId("lbl"), userId, leaveType: t.key, year, entitledHalfDays: t.annualDays * 2 }).onConflictDoNothing();
  const rows = await db.select().from(schema.leaveBalances).where(and(eq(schema.leaveBalances.userId, userId), eq(schema.leaveBalances.year, year)));
  return types.map((t) => { const b = rows.find((r) => r.leaveType === t.key); const entitled = b?.entitledHalfDays ?? 0, used = b?.usedHalfDays ?? 0; return { key: t.key, name: t.name, paid: t.paid, entitled: entitled / 2, used: used / 2, left: t.paid ? (entitled - used) / 2 : null }; });
}

export async function requestLeave(ctx: TeamContext, input: { leaveType: string; fromDay: string; toDay?: string; halfDay?: boolean; reason: string }): Promise<{ id: string; exception: string | null; approver: string }> {
  authorize(ctx, "leave", "create", { selfUserId: ctx.userId });
  const reason = need(input.reason, "Write a short reason for the leave.");
  const fromDay = input.fromDay, toDay = input.toDay || input.fromDay;
  if (!isDay(fromDay) || !isDay(toDay)) throw new WorkError("Choose the leave dates.");
  if (toDay < fromDay) throw new WorkError("The last day cannot be before the first day.");
  const halfDay = !!input.halfDay;
  if (halfDay && fromDay !== toDay) throw new WorkError("A half day is for a single date.");
  const days = workingDaysBetween(fromDay, toDay);
  if (!days.length) throw new WorkError("These dates have no working days (Sunday is the weekly off).");
  if (days.length > 60) throw new WorkError("Please ask for at most 60 working days at a time.");
  const today = istDay(new Date());
  const earliest = new Date(+istAt(today) - BACKDATE_DAYS * 86400_000);
  if (istAt(fromDay) < earliest) throw new WorkError(`Leave can be recorded at most ${BACKDATE_DAYS} days back. Ask HR for older dates.`);
  const db = await getDb();
  const [type] = await db.select().from(schema.leaveTypes).where(and(eq(schema.leaveTypes.key, input.leaveType), eq(schema.leaveTypes.active, true)));
  if (!type) throw new WorkError("Choose the kind of leave.");
  const overlap = await db.select({ id: schema.leaveRequests.id }).from(schema.leaveRequests).where(and(eq(schema.leaveRequests.userId, ctx.userId), inArray(schema.leaveRequests.status, ["pending", "approved"]), lte(schema.leaveRequests.fromDay, toDay), gte(schema.leaveRequests.toDay, fromDay)));
  if (overlap.length) throw new WorkError("You already have leave requested for some of these dates.", "duplicate");
  const halfDays = halfDay ? 1 : days.length * 2;
  const me = await memberOf(ctx.userId);
  const year = Number(fromDay.slice(0, 4));
  const bal = (await leaveBalances(ctx.userId, year)).find((b) => b.key === type.key);
  const reasons: string[] = [];
  if (type.paid && bal && bal.left !== null && halfDays / 2 > bal.left) reasons.push(`more than the ${bal.left} day(s) of ${type.name.toLowerCase()} left`);
  if (halfDays > MANAGER_LIMIT_HALF_DAYS) reasons.push(`longer than ${MANAGER_LIMIT_HALF_DAYS / 2} working days`);
  if (fromDay < today) reasons.push("starts in the past");
  if (!me?.managerUserId) reasons.push("no manager is set for this person");
  const exception = reasons.length ? reasons.join("; ") : null;
  const id = newId("lvr");
  const label = `${fmtDate(istAt(fromDay))}${toDay !== fromDay ? ` to ${fmtDate(istAt(toDay))}` : ""}`;
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.insert(schema.leaveRequests).values({ id, employeeId: me?.employeeId ?? null, userId: ctx.userId, leaveType: type.key, fromDay, toDay, halfDay, halfDays, reason, isException: !!exception, exceptionReason: exception });
    await requestApproval(tx, {
      kind: "leave", recordType: "leave_request", recordId: id, recordVersion: 1, departmentId: me?.departmentId ?? null, requestedBy: ctx.userId,
      title: `Leave: ${ctx.name}, ${label} (${halfDay ? "half day" : daysText(halfDays)}, ${type.name.toLowerCase()})`,
      summary: `${reason}${exception ? `\nNeeds HR: ${exception}.` : ""}`, ownerRole: exception ? "hr_manager" : "department_manager", ownerUserId: exception ? null : me!.managerUserId,
    });
    await emitEvent(tx, { type: "leave.requested", recordType: "leave_request", recordId: id, actorUserId: ctx.userId, payload: { exception: !!exception } });
  });
  const hr = exception ? (await usersWithRole("hr_manager")).filter((u) => u !== ctx.userId) : [];
  const approvers = exception ? (hr.length ? hr : await superAdminIds()) : [me!.managerUserId];
  await tellStaff(approvers, `leave.requested:${id}`, { title: `Leave to approve: ${ctx.name}, ${label}`, link: "/team/approvals/", record: { type: "leave_request", id } });
  return { id, exception, approver: exception ? "HR" : (await namesOf([me!.managerUserId])).get(me!.managerUserId!) ?? "your manager" };
}

// The decision happens in the shared approval queue. This applies it to the leave request, the balance and the attendance.
onApprovalDecided("leave_request", async (tx, a, decision, ctx, reason) => {
  const [r] = await tx.select().from(schema.leaveRequests).where(eq(schema.leaveRequests.id, a.recordId));
  if (!r || r.status !== "pending") return;
  if (r.userId === ctx.userId) throw new WorkError("You cannot approve your own leave.");
  const status = decision === "approved" ? "approved" : "rejected";
  await tx.update(schema.leaveRequests).set({ status, decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: reason }).where(and(eq(schema.leaveRequests.id, r.id), eq(schema.leaveRequests.status, "pending")));
  if (status === "approved") {
    const year = Number(r.fromDay.slice(0, 4));
    const [type] = await tx.select().from(schema.leaveTypes).where(eq(schema.leaveTypes.key, r.leaveType));
    await tx.insert(schema.leaveBalances).values({ id: newId("lbl"), userId: r.userId, leaveType: r.leaveType, year, entitledHalfDays: (type?.annualDays ?? 0) * 2 }).onConflictDoNothing();
    await tx.update(schema.leaveBalances).set({ usedHalfDays: sql`${schema.leaveBalances.usedHalfDays} + ${r.halfDays}` }).where(and(eq(schema.leaveBalances.userId, r.userId), eq(schema.leaveBalances.leaveType, r.leaveType), eq(schema.leaveBalances.year, year)));
    for (const day of workingDaysBetween(r.fromDay, r.toDay)) {
      const st = r.halfDay ? "half_day" : "leave";
      await tx.insert(schema.attendanceDays).values({ id: newId("att"), employeeId: r.employeeId, userId: r.userId, day, status: st, source: "leave", note: r.leaveType })
        .onConflictDoUpdate({ target: [schema.attendanceDays.userId, schema.attendanceDays.day], set: { status: st, source: "leave", note: r.leaveType } });
    }
  }
  await emitEvent(tx, { type: "leave.decided", recordType: "leave_request", recordId: r.id, actorUserId: ctx.userId, payload: { status, userId: r.userId } });
});

/** Take back a request that has not been decided yet. */
export async function cancelLeave(ctx: TeamContext, id: string) {
  const db = await getDb();
  const [r] = await db.select().from(schema.leaveRequests).where(eq(schema.leaveRequests.id, id));
  if (!r || r.userId !== ctx.userId) throw new WorkError("Leave request not found.", "not_found");
  if (r.status !== "pending") throw new WorkError("This request was already decided. Ask HR to change approved leave.");
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const won = await tx.update(schema.leaveRequests).set({ status: "cancelled", decidedAt: new Date() }).where(and(eq(schema.leaveRequests.id, id), eq(schema.leaveRequests.status, "pending"))).returning({ id: schema.leaveRequests.id });
    if (!won.length) throw new WorkError("This request was decided a moment ago.");
    await tx.update(schema.approvals).set({ status: "cancelled", reason: "Withdrawn by the person who asked", decidedAt: new Date() }).where(and(eq(schema.approvals.recordType, "leave_request"), eq(schema.approvals.recordId, id), eq(schema.approvals.status, "pending")));
    await teamAudit({ actorUserId: ctx.userId, action: "leave.cancelled", targetType: "leave_request", targetId: id, before: { status: "pending" }, after: { status: "cancelled" } }, tx);
  });
}

export async function myLeave(userId: string) {
  const db = await getDb();
  return db.select().from(schema.leaveRequests).where(eq(schema.leaveRequests.userId, userId)).orderBy(desc(schema.leaveRequests.createdAt)).limit(50);
}

/** Leave of other people, as far as the person's scope allows (manager: their department; HR and Finance: everyone). */
export async function teamLeave(ctx: TeamContext, f: { status?: string } = {}) {
  const scope = listScope(ctx, "leave");
  if (scope.none || (!scope.all && !scope.departmentIds.length)) return [];
  const db = await getDb();
  const rows = await db.select().from(schema.leaveRequests).where(f.status && f.status !== "all" ? eq(schema.leaveRequests.status, f.status) : undefined).orderBy(desc(schema.leaveRequests.fromDay)).limit(300);
  const people = await members(scope.all ? null : scope.departmentIds);
  const types = await db.select().from(schema.leaveTypes);
  return rows.filter((r) => r.userId !== ctx.userId && people.some((p) => p.userId === r.userId)).map((r) => ({ ...r, name: people.find((p) => p.userId === r.userId)!.name, typeName: types.find((t) => t.key === r.leaveType)?.name ?? r.leaveType }));
}

export async function leaveTypes() {
  const db = await getDb();
  return db.select().from(schema.leaveTypes).where(eq(schema.leaveTypes.active, true));
}

/** After-commit notice to the person who asked (run by the "leave decision notice" automation rule). */
export async function tellLeaveDecision(leaveId: string) {
  const db = await getDb();
  const [r] = await db.select().from(schema.leaveRequests).where(eq(schema.leaveRequests.id, leaveId));
  if (!r || !["approved", "rejected"].includes(r.status)) return false;
  await tellStaff([r.userId], `leave.decided:${r.id}`, { title: `Your leave from ${fmtDate(istAt(r.fromDay))} was ${r.status === "approved" ? "approved" : "not approved"}${r.decisionNote ? `: ${r.decisionNote}` : ""}`, link: "/team/leave/", record: { type: "leave_request", id: r.id } });
  return true;
}
