import "server-only";
import { and, asc, desc, eq, gte, inArray, lt, or } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { can, listScope, type RecordFacts, type TeamContext } from "../authz";
import { emitEvent, type Tx } from "../events";
import { tellStaff } from "../hiring/core";
import { authorizeOwn, canOwn, isDay, istAt, istDay, memberOf, namesOf, need, nextWorkingDay, WorkError } from "./core";

/**
 * Calls and follow-ups. A call belongs to ONE person (the assignee). Default permissions give everyone their own
 * calls only: a salesperson sees the prospect calls assigned to them, an HR person the candidate calls assigned to
 * them. Managers see their department's calls. Phone numbers are not copied here: they stay on the lead / candidate.
 */
export type CallRow = typeof schema.calls.$inferSelect;
export const CALL_KINDS = ["prospect", "candidate", "general"] as const;
export const CALL_OUTCOMES = [
  { key: "connected", label: "Spoke: done", followUp: false },
  { key: "callback", label: "Asked to call back", followUp: true },
  { key: "no_answer", label: "No answer", followUp: true },
  { key: "converted", label: "Agreed / moved forward", followUp: false },
  { key: "not_interested", label: "Not interested", followUp: false },
  { key: "wrong_number", label: "Wrong number", followUp: false },
] as const;
export const outcomeLabel = (k: string | null) => CALL_OUTCOMES.find((o) => o.key === k)?.label ?? "—";
export const callFacts = (c: Pick<CallRow, "departmentId" | "assigneeUserId">): RecordFacts => ({ departmentId: c.departmentId, assignedUserIds: [c.assigneeUserId] });

const when = (day: string, time?: string) => {
  if (!isDay(day)) throw new WorkError("Choose a valid date for the call.");
  const [h, m] = (time && /^\d{2}:\d{2}$/.test(time) ? time : "11:00").split(":").map(Number);
  return istAt(day, h, m);
};

interface NewCall { kind: string; subject: string; contactName?: string; assigneeUserId: string; departmentId: string | null; scheduledAt: Date; relatedType?: string | null; relatedId?: string | null; parentCallId?: string | null; dedupeKey?: string | null; createdBy: string | null; notes?: string | null }
export async function insertCall(tx: Tx, c: NewCall): Promise<string | null> {
  if (c.dedupeKey) { const [dup] = await tx.select({ id: schema.calls.id }).from(schema.calls).where(eq(schema.calls.dedupeKey, c.dedupeKey)); if (dup) return null; }
  if (c.parentCallId) { const [dup] = await tx.select({ id: schema.calls.id }).from(schema.calls).where(eq(schema.calls.parentCallId, c.parentCallId)); if (dup) return null; }
  const id = newId("call");
  await tx.insert(schema.calls).values({ id, kind: c.kind, subject: c.subject.slice(0, 200), contactName: (c.contactName ?? "").slice(0, 120), assigneeUserId: c.assigneeUserId, departmentId: c.departmentId, scheduledAt: c.scheduledAt,
    relatedType: c.relatedType ?? null, relatedId: c.relatedId ?? null, parentCallId: c.parentCallId ?? null, dedupeKey: c.dedupeKey ?? null, createdBy: c.createdBy, notes: c.notes ?? null });
  await emitEvent(tx, { type: "call.scheduled", recordType: "call", recordId: id, actorUserId: c.createdBy, payload: { assigneeUserId: c.assigneeUserId, kind: c.kind } });
  return id;
}

export async function scheduleCall(ctx: TeamContext, input: { kind: string; subject: string; contactName?: string; assigneeUserId?: string; day: string; time?: string; relatedId?: string; notes?: string }): Promise<string> {
  const kind = (CALL_KINDS as readonly string[]).includes(input.kind) ? input.kind : "general";
  const subject = need(input.subject, "Say what the call is about.");
  const scheduledAt = when(input.day, input.time);
  const assigneeId = input.assigneeUserId || ctx.userId;
  const assignee = await memberOf(assigneeId);
  if (!assignee) throw new WorkError("That person is not an active team member.", "not_found");
  if (assigneeId === ctx.userId) authorizeOwn(ctx, "call", "create", { departmentId: assignee.departmentId, assignedUserIds: [ctx.userId] });
  else if (!can(ctx, "call", "assign", { departmentId: assignee.departmentId })) throw new WorkError("You can give calls only to your own team.");
  const db = await getDb();
  let relatedType: string | null = null, contactName = input.contactName?.trim() ?? "";
  const relatedId = input.relatedId?.trim() || null;
  if (kind === "candidate") {
    // candidate calls are HR work: the assignee must hold an HR role, and the caller must be allowed to see the application
    if (!assignee.roleKeys.some((k) => k === "hr_manager" || k === "hr_staff" || k === "super_admin")) throw new WorkError("Candidate calls can be given only to HR team members.");
    if (relatedId) {
      const [row] = await db.select({ app: schema.applications, cand: schema.candidates }).from(schema.applications).innerJoin(schema.candidates, eq(schema.candidates.id, schema.applications.candidateId)).where(eq(schema.applications.id, relatedId));
      if (!row) throw new WorkError("Candidate not found.", "not_found");
      if (!can(ctx, "application", "view", { departmentId: row.app.departmentId, assignedUserIds: [row.app.assignedTo] })) throw new WorkError("You cannot see this candidate.");
      relatedType = "application"; contactName = row.cand.name;
    }
  } else if (kind === "prospect") {
    const [sales] = await db.select().from(schema.departments).where(eq(schema.departments.key, "sales"));
    if (sales && assignee.departmentId !== sales.id && !assignee.roleKeys.includes("super_admin")) throw new WorkError("Prospect calls can be given only to the Sales team.");
    if (relatedId) {
      const [lead] = await db.select({ id: schema.crmLeads.id, name: schema.crmLeads.name }).from(schema.crmLeads).where(eq(schema.crmLeads.id, relatedId));
      if (!lead) throw new WorkError("Lead not found.", "not_found");
      relatedType = "crm_lead"; contactName = contactName || lead.name;
    }
  }
  const id = await db.transaction(async (txx) => insertCall(txx as unknown as Tx, { kind, subject, contactName, assigneeUserId: assigneeId, departmentId: assignee.departmentId, scheduledAt, relatedType, relatedId: relatedType ? relatedId : null, createdBy: ctx.userId, notes: input.notes?.trim() || null }));
  if (assigneeId !== ctx.userId) await tellStaff([assigneeId], `call.assigned:${id}`, { title: `Call scheduled for you: ${subject}`, due: scheduledAt, link: "/team/calls/", record: { type: "call", id: id! } });
  return id!;
}

async function loadCall(ctx: TeamContext, id: string, action: "view" | "edit") {
  const db = await getDb();
  const [c] = await db.select().from(schema.calls).where(eq(schema.calls.id, id));
  if (!c) throw new WorkError("Call not found.", "not_found");
  authorizeOwn(ctx, "call", action, callFacts(c));
  return c;
}

/**
 * Record what happened on a call. "No answer" and "asked to call back" ALWAYS create the next follow-up (the next
 * working day at the same time unless a time is given); any other outcome creates one only when a date is given.
 * The follow-up is created in the same transaction and at most once per call.
 */
export async function completeCall(ctx: TeamContext, id: string, input: { outcome: string; notes?: string; nextDay?: string; nextTime?: string }): Promise<{ followUpId: string | null }> {
  const outcome = CALL_OUTCOMES.find((o) => o.key === input.outcome);
  if (!outcome) throw new WorkError("Choose what happened on the call.");
  const c = await loadCall(ctx, id, "edit");
  if (c.status !== "scheduled") throw new WorkError("This call is already closed.");
  const now = new Date();
  let nextAt: Date | null = null;
  if (input.nextDay) nextAt = when(input.nextDay, input.nextTime);
  else if (outcome.followUp) {
    const base = c.scheduledAt > now ? c.scheduledAt : now;
    const ist = new Date(+base + 5.5 * 3600_000);
    nextAt = istAt(nextWorkingDay(istDay(now)), ist.getUTCHours(), ist.getUTCMinutes());
  }
  if (nextAt && nextAt <= now) throw new WorkError("The next follow-up must be in the future.");
  const db = await getDb();
  const followUpId = await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const won = await tx.update(schema.calls).set({ status: "done", outcome: outcome.key, notes: input.notes?.trim() || c.notes, completedAt: now, updatedAt: now }).where(and(eq(schema.calls.id, id), eq(schema.calls.status, "scheduled"))).returning({ id: schema.calls.id });
    if (!won.length) throw new WorkError("This call was closed by someone else a moment ago.");
    await emitEvent(tx, { type: "call.completed", recordType: "call", recordId: id, actorUserId: ctx.userId, payload: { outcome: outcome.key } });
    if (!nextAt) return null;
    return insertCall(tx, { kind: c.kind, subject: c.subject.startsWith("Follow-up: ") ? c.subject : `Follow-up: ${c.subject}`, contactName: c.contactName, assigneeUserId: c.assigneeUserId, departmentId: c.departmentId, scheduledAt: nextAt, relatedType: c.relatedType, relatedId: c.relatedId, parentCallId: id, createdBy: ctx.userId });
  });
  return { followUpId };
}

export async function rescheduleCall(ctx: TeamContext, id: string, day: string, time?: string) {
  const c = await loadCall(ctx, id, "edit");
  if (c.status !== "scheduled") throw new WorkError("This call is already closed.");
  const at = when(day, time);
  const db = await getDb();
  await db.update(schema.calls).set({ scheduledAt: at, updatedAt: new Date() }).where(and(eq(schema.calls.id, id), eq(schema.calls.status, "scheduled")));
}

export async function cancelCall(ctx: TeamContext, id: string, reason: string) {
  const why = need(reason, "Give a reason for cancelling the call.");
  const c = await loadCall(ctx, id, "edit");
  if (c.status !== "scheduled") throw new WorkError("This call is already closed.");
  const db = await getDb();
  await db.update(schema.calls).set({ status: "cancelled", notes: [c.notes, `Cancelled: ${why}`].filter(Boolean).join("\n"), updatedAt: new Date() }).where(and(eq(schema.calls.id, id), eq(schema.calls.status, "scheduled")));
}

export async function listCalls(ctx: TeamContext, f: { view?: string; when?: string; limit?: number } = {}, now = new Date()) {
  const scope = listScope(ctx, "call");
  if (scope.none) return [];
  const db = await getDb();
  const conds = [];
  const mine = eq(schema.calls.assigneeUserId, ctx.userId);
  if (f.view === "mine" || (!scope.all && !scope.departmentIds.length)) conds.push(mine);
  else if (!scope.all) conds.push(or(inArray(schema.calls.departmentId, scope.departmentIds), mine)!);
  const today = istDay(now), start = istAt(today), end = new Date(+start + 86400_000);
  if (f.when === "today") conds.push(eq(schema.calls.status, "scheduled"), gte(schema.calls.scheduledAt, start), lt(schema.calls.scheduledAt, end));
  else if (f.when === "overdue") conds.push(eq(schema.calls.status, "scheduled"), lt(schema.calls.scheduledAt, now));
  else if (f.when === "done") conds.push(inArray(schema.calls.status, ["done", "cancelled", "missed"]));
  else if (f.when !== "all") conds.push(eq(schema.calls.status, "scheduled"));
  const rows = await db.select().from(schema.calls).where(and(...conds)).orderBy(f.when === "done" ? desc(schema.calls.completedAt) : asc(schema.calls.scheduledAt)).limit(f.limit ?? 200);
  const names = await namesOf(rows.map((r) => r.assigneeUserId));
  return rows.map((r) => ({ ...r, assigneeName: names.get(r.assigneeUserId) ?? "—", overdue: r.status === "scheduled" && r.scheduledAt < now, canEdit: canOwn(ctx, "call", "edit", callFacts(r)) }));
}
