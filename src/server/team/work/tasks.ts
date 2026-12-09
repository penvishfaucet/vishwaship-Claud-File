import "server-only";
import { and, asc, desc, eq, ilike, inArray, isNotNull, lt, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { teamAudit } from "../audit";
import { can, listScope, type RecordFacts, type TeamContext } from "../authz";
import { emitEvent, type Tx } from "../events";
import { FileError, issueFileLink, saveTeamFile } from "../files";
import { nextCounter, tellStaff } from "../hiring/core";
import { authorizeOwn, canOwn, isDay, isoWeek, istAt, istDay, isWorkingDay, memberOf, members, namesOf, need, onLeaveUserIds, weekday, WorkError } from "./core";

export type TaskRow = typeof schema.tasks.$inferSelect;
export type TemplateRow = typeof schema.taskTemplates.$inferSelect;
export const PRIORITIES = ["low", "normal", "high", "urgent"] as const;
export const TASK_STATUSES = ["open", "in_progress", "blocked", "done", "cancelled"] as const;
export const OPEN_STATUSES = ["open", "in_progress", "blocked"];
export const taskFacts = (t: Pick<TaskRow, "departmentId" | "ownerUserId" | "createdBy">): RecordFacts => ({ departmentId: t.departmentId, assignedUserIds: [t.ownerUserId, t.createdBy] });
/** The moment a task counts as late: the earlier of its due time and its SLA time. */
export const lateAt = (t: Pick<TaskRow, "dueAt" | "slaDueAt">): Date | null => (t.dueAt && t.slaDueAt ? (t.dueAt < t.slaDueAt ? t.dueAt : t.slaDueAt) : t.dueAt ?? t.slaDueAt ?? null);
export const isLate = (t: Pick<TaskRow, "dueAt" | "slaDueAt" | "status">, now = new Date()) => OPEN_STATUSES.includes(t.status) && !!lateAt(t) && lateAt(t)! < now;

// ---------- assignment ----------
/**
 * Round-robin by availability and workload: among the department's people (optionally one role), skip anyone on
 * approved leave that day, then pick whoever has the fewest open tasks; a tie goes to the person who was given a task
 * longest ago. Read-only: call it BEFORE opening a transaction.
 */
export async function pickAssignee(a: { departmentId: string | null; roleKey?: string | null; day?: string; exclude?: string[] }): Promise<string | null> {
  const day = a.day ?? istDay(new Date());
  const away = await onLeaveUserIds(day);
  const pool = (await members(a.departmentId ? [a.departmentId] : null)).filter((m) => !away.has(m.userId) && !(a.exclude ?? []).includes(m.userId) && (a.roleKey ? m.roleKeys.includes(a.roleKey) : true));
  // without a named role, the work goes to the team, not to its manager (unless the manager is the only one there)
  const staffOnly = a.roleKey ? pool : pool.filter((m) => !m.roleKeys.includes("department_manager") && !m.roleKeys.includes("super_admin"));
  const people = staffOnly.length ? staffOnly : pool;
  if (!people.length) return null;
  const db = await getDb();
  const ids = people.map((p) => p.userId);
  const load = await db.select({ owner: schema.tasks.ownerUserId, open: sql<number>`count(*) filter (where ${schema.tasks.status} in ('open','in_progress','blocked'))::int`, last: sql<string | null>`max(${schema.tasks.createdAt})::text` })
    .from(schema.tasks).where(inArray(schema.tasks.ownerUserId, ids)).groupBy(schema.tasks.ownerUserId);
  const stat = (id: string) => load.find((l) => l.owner === id) ?? { open: 0, last: null };
  return [...people].sort((x, y) => stat(x.userId).open - stat(y.userId).open || (stat(x.userId).last ?? "").localeCompare(stat(y.userId).last ?? "") || x.name.localeCompare(y.name))[0].userId;
}

// ---------- create ----------
interface NewTask {
  title: string; description?: string; departmentId: string | null; ownerUserId: string | null; createdBy: string | null; priority?: string; dueAt?: Date | null; slaDueAt?: Date | null;
  source?: string; templateId?: string | null; periodKey?: string | null; relatedType?: string | null; relatedId?: string | null; dedupeKey?: string | null; checklist?: string[];
}
/** Insert a task inside the caller's transaction. With a dedupe key, a second attempt creates nothing and returns null. */
export async function insertTask(tx: Tx, t: NewTask): Promise<string | null> {
  if (t.dedupeKey) { const [dup] = await tx.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.dedupeKey, t.dedupeKey)); if (dup) return null; }
  const id = newId("tsk");
  const n = await nextCounter(tx, "task");
  await tx.insert(schema.tasks).values({
    id, number: `T-${String(n).padStart(5, "0")}`, title: t.title.slice(0, 200), description: t.description ?? "", departmentId: t.departmentId, ownerUserId: t.ownerUserId, createdBy: t.createdBy,
    priority: t.priority ?? "normal", dueAt: t.dueAt ?? null, slaDueAt: t.slaDueAt ?? null, source: t.source ?? "manual", templateId: t.templateId ?? null, periodKey: t.periodKey ?? null,
    relatedType: t.relatedType ?? null, relatedId: t.relatedId ?? null, dedupeKey: t.dedupeKey ?? null,
  });
  const items = (t.checklist ?? []).map((l) => l.trim()).filter(Boolean).slice(0, 30);
  if (items.length) await tx.insert(schema.taskChecklistItems).values(items.map((label, i) => ({ id: newId("tci"), taskId: id, label: label.slice(0, 200), position: i })));
  await emitEvent(tx, { type: "task.created", recordType: "task", recordId: id, actorUserId: t.createdBy, payload: { ownerUserId: t.ownerUserId, source: t.source ?? "manual" } });
  return id;
}

const parseDue = (day?: string, time?: string): Date | null => {
  if (!day) return null;
  if (!isDay(day)) throw new WorkError("Choose a valid due date.");
  const [h, m] = (time && /^\d{2}:\d{2}$/.test(time) ? time : "18:00").split(":").map(Number);
  return istAt(day, h, m);
};

export async function createTask(ctx: TeamContext, input: { title: string; description?: string; ownerUserId?: string; autoAssign?: boolean; departmentId?: string; priority?: string; dueDay?: string; dueTime?: string; slaHours?: number; checklist?: string }): Promise<string> {
  const title = need(input.title, "Give the task a title.");
  const priority = (PRIORITIES as readonly string[]).includes(input.priority ?? "") ? input.priority! : "normal";
  const dueAt = parseDue(input.dueDay, input.dueTime);
  const me = await memberOf(ctx.userId);
  let ownerId = input.ownerUserId || "";
  let departmentId: string | null = null;
  if (input.autoAssign) {
    departmentId = input.departmentId || me?.departmentId || ctx.departmentIds[0] || null;
    if (!departmentId) throw new WorkError("Choose the department whose team should get this task.");
    if (!can(ctx, "task", "assign", { departmentId })) throw new WorkError("You can give tasks only to your own team.");
    const picked = await pickAssignee({ departmentId, day: dueAt ? istDay(dueAt) : undefined });
    if (!picked) throw new WorkError("Nobody in this team is available. Choose a person instead.", "prerequisite");
    ownerId = picked;
  } else if (!ownerId || ownerId === ctx.userId) {
    ownerId = ctx.userId;
    departmentId = me?.departmentId ?? ctx.departmentIds[0] ?? null;
    authorizeOwn(ctx, "task", "create", { departmentId, assignedUserIds: [ctx.userId] });
  } else {
    const owner = await memberOf(ownerId);
    if (!owner) throw new WorkError("That person is not an active team member.", "not_found");
    departmentId = owner.departmentId;
    if (!can(ctx, "task", "assign", { departmentId })) throw new WorkError("You can give tasks only to your own team.");
  }
  const sla = Number(input.slaHours);
  const slaDueAt = isFinite(sla) && sla > 0 ? new Date(Date.now() + Math.min(sla, 720) * 3600_000) : null;
  const db = await getDb();
  const id = await db.transaction(async (txx) => insertTask(txx as unknown as Tx, { title, description: input.description?.trim(), departmentId, ownerUserId: ownerId, createdBy: ctx.userId, priority, dueAt, slaDueAt, checklist: (input.checklist ?? "").split(/\r?\n/) }));
  if (ownerId !== ctx.userId) await tellStaff([ownerId], `task.assigned:${id}:${ownerId}`, { title: `New task: ${title}`, due: dueAt ?? slaDueAt, link: `/team/tasks/${id}/`, record: { type: "task", id: id! } });
  return id!;
}

// ---------- read ----------
export async function listTasks(ctx: TeamContext, f: { view?: string; status?: string; q?: string; ownerUserId?: string; limit?: number } = {}) {
  const scope = listScope(ctx, "task");
  if (scope.none) return [];
  const db = await getDb();
  const conds = [];
  const mine = or(eq(schema.tasks.ownerUserId, ctx.userId), eq(schema.tasks.createdBy, ctx.userId))!;
  if (f.view === "mine" || (!scope.all && !scope.departmentIds.length)) conds.push(f.view === "mine" ? eq(schema.tasks.ownerUserId, ctx.userId) : mine);
  else if (!scope.all) conds.push(or(inArray(schema.tasks.departmentId, scope.departmentIds), mine)!);
  if (f.status === "done") conds.push(eq(schema.tasks.status, "done"));
  else if (f.status === "late") conds.push(inArray(schema.tasks.status, OPEN_STATUSES), or(lt(schema.tasks.dueAt, new Date()), lt(schema.tasks.slaDueAt, new Date()))!);
  else if (f.status !== "all") conds.push(inArray(schema.tasks.status, OPEN_STATUSES));
  if (f.ownerUserId) conds.push(eq(schema.tasks.ownerUserId, f.ownerUserId));
  if (f.q?.trim()) conds.push(or(ilike(schema.tasks.title, `%${f.q.trim()}%`), ilike(schema.tasks.number, `%${f.q.trim()}%`))!);
  const rows = await db.select().from(schema.tasks).where(and(...conds)).orderBy(sql`${schema.tasks.dueAt} asc nulls last`, desc(schema.tasks.createdAt)).limit(f.limit ?? 200);
  const names = await namesOf(rows.map((r) => r.ownerUserId));
  return rows.map((r) => ({ ...r, ownerName: r.ownerUserId ? names.get(r.ownerUserId) ?? "—" : "Nobody yet", late: isLate(r) }));
}

async function loadTask(ctx: TeamContext, id: string, action: "view" | "edit" = "view") {
  const db = await getDb();
  const [t] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, id));
  if (!t) throw new WorkError("Task not found.", "not_found");
  authorizeOwn(ctx, "task", action, taskFacts(t));
  return t;
}

export async function getTask(ctx: TeamContext, id: string) {
  const t = await loadTask(ctx, id);
  const db = await getDb();
  const checklist = await db.select().from(schema.taskChecklistItems).where(eq(schema.taskChecklistItems.taskId, id)).orderBy(asc(schema.taskChecklistItems.position));
  const comments = await db.select().from(schema.taskComments).where(eq(schema.taskComments.taskId, id)).orderBy(asc(schema.taskComments.createdAt));
  const attachments = await db.select().from(schema.taskAttachments).where(eq(schema.taskAttachments.taskId, id)).orderBy(asc(schema.taskAttachments.createdAt));
  const names = await namesOf([t.ownerUserId, t.createdBy, t.completedBy, ...comments.map((c) => c.authorUserId), ...attachments.map((a) => a.uploadedBy)]);
  const manage = can(ctx, "task", "assign", { departmentId: t.departmentId });
  return { task: t, checklist, comments, attachments, names, late: isLate(t), canEdit: canOwn(ctx, "task", "edit", taskFacts(t)), canManage: manage, isOwner: t.ownerUserId === ctx.userId };
}

// ---------- change ----------
async function systemNote(tx: Tx, taskId: string, body: string, authorUserId: string | null = null, kind = "system") {
  await tx.insert(schema.taskComments).values({ id: newId("tcm"), taskId, authorUserId, kind, body: body.slice(0, 2000) });
}

export async function setTaskStatus(ctx: TeamContext, id: string, status: string, note?: string) {
  if (!(TASK_STATUSES as readonly string[]).includes(status)) throw new WorkError("Unknown status.");
  const t = await loadTask(ctx, id, "edit");
  if (t.status === status) return;
  const manage = can(ctx, "task", "assign", { departmentId: t.departmentId });
  if (status === "cancelled" && !(manage || t.createdBy === ctx.userId)) throw new WorkError("Only the person who created the task, or a manager, can cancel it.");
  if (status === "cancelled" || status === "blocked") need(note, status === "blocked" ? "Say what is blocking this task." : "Give a reason for cancelling.");
  const db = await getDb();
  if (status === "done") {
    const open = await db.select({ id: schema.taskChecklistItems.id }).from(schema.taskChecklistItems).where(and(eq(schema.taskChecklistItems.taskId, id), eq(schema.taskChecklistItems.done, false)));
    if (open.length) throw new WorkError(`Tick the ${open.length} remaining checklist item${open.length === 1 ? "" : "s"} first.`, "prerequisite");
  }
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const won = await tx.update(schema.tasks).set({ status, updatedAt: new Date(), completedAt: status === "done" ? new Date() : null, completedBy: status === "done" ? ctx.userId : null })
      .where(and(eq(schema.tasks.id, id), eq(schema.tasks.status, t.status))).returning({ id: schema.tasks.id });
    if (!won.length) throw new WorkError("This task was changed by someone else a moment ago. Refresh and try again.");
    await systemNote(tx, id, `Status: ${t.status.replace("_", " ")} → ${status.replace("_", " ")}${note?.trim() ? `. ${note.trim()}` : ""}`, ctx.userId);
    if (status === "cancelled") await teamAudit({ actorUserId: ctx.userId, action: "task.cancelled", targetType: "task", targetId: id, before: { status: t.status }, after: { status }, reason: note ?? null }, tx);
    await emitEvent(tx, { type: `task.${status === "done" ? "completed" : "status_changed"}`, recordType: "task", recordId: id, actorUserId: ctx.userId, payload: { from: t.status, to: status } });
  });
  if ((status === "done" || status === "blocked") && t.createdBy && t.createdBy !== ctx.userId) await tellStaff([t.createdBy], `task.${status}:${id}:${Date.now()}`, { title: `Task ${status === "done" ? "completed" : "blocked"}: ${t.title}`, link: `/team/tasks/${id}/`, record: { type: "task", id } });
}

export async function toggleChecklistItem(ctx: TeamContext, itemId: string, done: boolean) {
  const db = await getDb();
  const [item] = await db.select().from(schema.taskChecklistItems).where(eq(schema.taskChecklistItems.id, itemId));
  if (!item) throw new WorkError("Checklist item not found.", "not_found");
  const t = await loadTask(ctx, item.taskId, "edit");
  if (!OPEN_STATUSES.includes(t.status)) throw new WorkError("This task is closed.");
  await db.update(schema.taskChecklistItems).set({ done, doneBy: done ? ctx.userId : null, doneAt: done ? new Date() : null }).where(eq(schema.taskChecklistItems.id, itemId));
  if (t.status === "open" && done) await db.update(schema.tasks).set({ status: "in_progress", updatedAt: new Date() }).where(and(eq(schema.tasks.id, t.id), eq(schema.tasks.status, "open")));
  return t.id;
}

export async function addTaskComment(ctx: TeamContext, id: string, body: string) {
  const text = need(body, "Write a comment first.");
  const t = await loadTask(ctx, id, "view");
  const db = await getDb();
  await db.insert(schema.taskComments).values({ id: newId("tcm"), taskId: id, authorUserId: ctx.userId, kind: "comment", body: text.slice(0, 2000) });
  await tellStaff([t.ownerUserId, t.createdBy].filter((u) => u !== ctx.userId), `task.comment:${id}:${Date.now()}`, { title: `New comment on: ${t.title}`, link: `/team/tasks/${id}/`, record: { type: "task", id } });
}

export async function addTaskAttachment(ctx: TeamContext, id: string, file: File | null) {
  if (!file || !file.size) throw new WorkError("Choose a file to attach.");
  await loadTask(ctx, id, "edit");
  try {
    const saved = await saveTeamFile({ ownerType: "task", ownerId: id, kind: "task_attachment", file, uploadedBy: ctx.userId });
    const db = await getDb();
    await db.insert(schema.taskAttachments).values({ id: newId("tat"), taskId: id, fileId: saved.id, fileName: file.name.slice(0, 120), uploadedBy: ctx.userId });
  } catch (e) { if (e instanceof FileError) throw new WorkError(e.message); throw e; }
}

export async function taskAttachmentLink(ctx: TeamContext, attachmentId: string): Promise<string> {
  const db = await getDb();
  const [a] = await db.select().from(schema.taskAttachments).where(eq(schema.taskAttachments.id, attachmentId));
  if (!a) throw new WorkError("File not found.", "not_found");
  await loadTask(ctx, a.taskId, "view");
  return issueFileLink({ fileId: a.fileId, viewerId: ctx.userId, viewerKind: "staff", purpose: "task attachment" });
}

/** Hand a task to someone else with a note that stays on the task. The owner can hand over inside their department; a manager can reassign anyone in theirs. */
export async function handoverTask(ctx: TeamContext, id: string, a: { toUserId: string; note: string }) {
  const note = need(a.note, "Write a handover note: what is done, what is left.");
  const t = await loadTask(ctx, id, "edit");
  if (!OPEN_STATUSES.includes(t.status)) throw new WorkError("This task is closed.");
  if (a.toUserId === t.ownerUserId) throw new WorkError("This person already owns the task.");
  const to = await memberOf(a.toUserId);
  if (!to) throw new WorkError("That person is not an active team member.", "not_found");
  const manage = can(ctx, "task", "assign", { departmentId: t.departmentId }) && can(ctx, "task", "assign", { departmentId: to.departmentId });
  if (!manage) {
    if (t.ownerUserId !== ctx.userId) throw new WorkError("Only the task owner or a manager can hand it over.");
    const me = await memberOf(ctx.userId);
    if (!(to.departmentId && to.departmentId === me?.departmentId) && to.userId !== me?.managerUserId) throw new WorkError("You can hand a task to someone in your own team or to your manager.");
  }
  const names = await namesOf([t.ownerUserId, a.toUserId]);
  const db = await getDb();
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const won = await tx.update(schema.tasks).set({ ownerUserId: a.toUserId, departmentId: to.departmentId ?? t.departmentId, updatedAt: new Date() }).where(and(eq(schema.tasks.id, id), t.ownerUserId ? eq(schema.tasks.ownerUserId, t.ownerUserId) : sql`${schema.tasks.ownerUserId} is null`)).returning({ id: schema.tasks.id });
    if (!won.length) throw new WorkError("This task was changed by someone else a moment ago. Refresh and try again.");
    await systemNote(tx, id, `Handed over from ${names.get(t.ownerUserId ?? "") ?? "nobody"} to ${names.get(a.toUserId) ?? "a team member"}. ${note}`, ctx.userId, "handover");
    await teamAudit({ actorUserId: ctx.userId, action: "task.handover", targetType: "task", targetId: id, before: { ownerUserId: t.ownerUserId }, after: { ownerUserId: a.toUserId }, reason: note }, tx);
    await emitEvent(tx, { type: "task.handover", recordType: "task", recordId: id, actorUserId: ctx.userId, payload: { from: t.ownerUserId, to: a.toUserId } });
  });
  await tellStaff([a.toUserId], `task.handover:${id}:${a.toUserId}:${Date.now()}`, { title: `Task handed to you: ${t.title}`, due: lateAt(t), link: `/team/tasks/${id}/`, record: { type: "task", id } });
}

// ---------- recurring templates ----------
export const RECURRENCES = ["daily", "weekly", "monthly"] as const;
export async function listTaskTemplates(ctx: TeamContext) {
  const scope = listScope(ctx, "task", "assign");
  if (scope.none) return [];
  const db = await getDb();
  const rows = await db.select().from(schema.taskTemplates).orderBy(asc(schema.taskTemplates.title));
  return rows.filter((r) => scope.all || (r.departmentId && scope.departmentIds.includes(r.departmentId)));
}

export async function saveTaskTemplate(ctx: TeamContext, input: { id?: string; title: string; description?: string; departmentId?: string; roleKey?: string; recurrence: string; weekday?: number; monthDay?: number; dueHour?: number; priority?: string; checklist?: string; assignMode?: string }) {
  const title = need(input.title, "Give the repeating task a title.");
  if (!(RECURRENCES as readonly string[]).includes(input.recurrence)) throw new WorkError("Choose how often the task repeats.");
  const departmentId = input.departmentId || null;
  if (!can(ctx, "task", "assign", { departmentId })) throw new WorkError(departmentId ? "You can set repeating tasks only for your own team." : "Choose your department.");
  const wd = Number(input.weekday), md = Number(input.monthDay), dh = Number(input.dueHour);
  if (input.recurrence === "weekly" && !(wd >= 1 && wd <= 6)) throw new WorkError("Choose the day of the week (Monday to Saturday).");
  if (input.recurrence === "monthly" && !(md >= 1 && md <= 28)) throw new WorkError("Choose a day of the month from 1 to 28.");
  const values = {
    title: title.slice(0, 200), description: input.description?.trim() ?? "", departmentId, roleKey: input.roleKey || null, recurrence: input.recurrence, weekday: input.recurrence === "weekly" ? wd : null,
    monthDay: input.recurrence === "monthly" ? md : null, dueHour: dh >= 7 && dh <= 22 ? dh : 18, priority: (PRIORITIES as readonly string[]).includes(input.priority ?? "") ? input.priority! : "normal",
    checklist: (input.checklist ?? "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 30), assignMode: input.assignMode === "round_robin" ? "round_robin" : "each", updatedAt: new Date(),
  };
  const db = await getDb();
  if (input.id) {
    const [before] = await db.select().from(schema.taskTemplates).where(eq(schema.taskTemplates.id, input.id));
    if (!before) throw new WorkError("Template not found.", "not_found");
    if (!can(ctx, "task", "assign", { departmentId: before.departmentId })) throw new WorkError("You can change repeating tasks only for your own team.");
    await db.update(schema.taskTemplates).set(values).where(eq(schema.taskTemplates.id, input.id));
    return input.id;
  }
  const id = newId("ttp");
  await db.insert(schema.taskTemplates).values({ id, ...values, createdBy: ctx.userId });
  await teamAudit({ actorUserId: ctx.userId, action: "task_template.created", targetType: "task_template", targetId: id, after: { title, recurrence: input.recurrence, assignMode: values.assignMode } });
  return id;
}

export async function setTemplateActive(ctx: TeamContext, id: string, active: boolean) {
  const db = await getDb();
  const [t] = await db.select().from(schema.taskTemplates).where(eq(schema.taskTemplates.id, id));
  if (!t) throw new WorkError("Template not found.", "not_found");
  if (!can(ctx, "task", "assign", { departmentId: t.departmentId })) throw new WorkError("You can change repeating tasks only for your own team.");
  await db.update(schema.taskTemplates).set({ active, updatedAt: new Date() }).where(eq(schema.taskTemplates.id, id));
  await teamAudit({ actorUserId: ctx.userId, action: active ? "task_template.resumed" : "task_template.paused", targetType: "task_template", targetId: id });
}

/** Is this template due on this (India-time) day, and what is the key of its period? null = not today. */
export function templatePeriod(t: Pick<TemplateRow, "recurrence" | "weekday" | "monthDay">, day: string): string | null {
  if (t.recurrence === "daily") return isWorkingDay(day) ? day : null;
  if (t.recurrence === "weekly") return weekday(day) === (t.weekday ?? 1) ? isoWeek(day) : null;
  if (t.recurrence === "monthly") return Number(day.slice(8, 10)) === (t.monthDay ?? 1) ? day.slice(0, 7) : null;
  return null;
}

/** Create this period's tasks for one template. Safe to repeat: each task has a dedupe key (template + period + person). */
export async function runTemplate(t: TemplateRow, day: string): Promise<{ created: number; skippedOnLeave: number }> {
  const period = templatePeriod(t, day);
  if (!period || !t.active) return { created: 0, skippedOnLeave: 0 };
  const away = await onLeaveUserIds(day);
  const pool = (await members(t.departmentId ? [t.departmentId] : null)).filter((m) => (t.roleKey ? m.roleKeys.includes(t.roleKey) : true));
  let targets: string[];
  if (t.assignMode === "round_robin") {
    const db0 = await getDb();
    const [already] = await db0.select({ id: schema.tasks.id }).from(schema.tasks).where(eq(schema.tasks.dedupeKey, `tpl:${t.id}:${period}`));
    if (already) return { created: 0, skippedOnLeave: 0 };
    const picked = await pickAssignee({ departmentId: t.departmentId, roleKey: t.roleKey, day });
    targets = picked ? [picked] : [];
  } else targets = pool.filter((m) => !away.has(m.userId)).map((m) => m.userId);
  const dueAt = istAt(day, t.dueHour);
  const db = await getDb();
  let created = 0;
  for (const userId of targets) {
    const dep = pool.find((m) => m.userId === userId)?.departmentId ?? t.departmentId;
    const id = await db.transaction(async (txx) => insertTask(txx as unknown as Tx, {
      title: t.title, description: t.description, departmentId: dep, ownerUserId: userId, createdBy: t.createdBy, priority: t.priority, dueAt, source: "template", templateId: t.id, periodKey: period,
      dedupeKey: t.assignMode === "round_robin" ? `tpl:${t.id}:${period}` : `tpl:${t.id}:${period}:${userId}`, checklist: t.checklist as string[],
    }));
    if (id) created++;
  }
  return { created, skippedOnLeave: t.assignMode === "round_robin" ? 0 : pool.length - targets.length };
}

// ---------- overdue escalation ----------
/** Tasks that are late and have not been escalated today. */
export async function overdueTasks(now: Date, repeatDays: number, graceHours: number) {
  const db = await getDb();
  const cut = new Date(+now - graceHours * 3600_000), oldest = new Date(+now - repeatDays * 86400_000);
  const rows = await db.select().from(schema.tasks).where(and(inArray(schema.tasks.status, OPEN_STATUSES), isNotNull(schema.tasks.ownerUserId), or(lt(schema.tasks.dueAt, cut), lt(schema.tasks.slaDueAt, cut))!));
  return rows.filter((t) => { const l = lateAt(t)!; return l < cut && l > oldest; });
}

export async function escalateTask(taskId: string, now: Date): Promise<{ owner: string | null; manager: string | null }> {
  const db = await getDb();
  const [t] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, taskId));
  if (!t || !isLate(t, now)) return { owner: null, manager: null };
  const owner = t.ownerUserId ? await memberOf(t.ownerUserId) : null;
  const manager = owner?.managerUserId && owner.managerUserId !== t.ownerUserId ? owner.managerUserId : null;
  const day = istDay(now);
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.update(schema.tasks).set({ escalatedAt: now, escalationCount: sql`${schema.tasks.escalationCount} + 1` }).where(eq(schema.tasks.id, t.id));
    await systemNote(tx, t.id, manager ? "Overdue: the owner and their manager were told." : "Overdue: the owner was reminded.");
    await emitEvent(tx, { type: "task.escalated", recordType: "task", recordId: t.id, payload: { manager } });
  });
  await tellStaff([t.ownerUserId], `task.overdue:${t.id}:${day}`, { title: `Overdue task: ${t.title}`, due: lateAt(t), link: `/team/tasks/${t.id}/`, record: { type: "task", id: t.id } });
  if (manager) await tellStaff([manager], `task.overdue.manager:${t.id}:${day}`, { title: `Overdue in your team: ${t.title} (${owner?.name ?? "unassigned"})`, due: lateAt(t), link: `/team/tasks/${t.id}/`, record: { type: "task", id: t.id } });
  return { owner: t.ownerUserId, manager };
}

/** Open tasks per person, for the manager view. */
export async function workloadByOwner(userIds: string[], now = new Date()) {
  if (!userIds.length) return new Map<string, { open: number; late: number; doneToday: number }>();
  const db = await getDb();
  const dayStart = istAt(istDay(now));
  const rows = await db.select().from(schema.tasks).where(and(inArray(schema.tasks.ownerUserId, userIds), or(inArray(schema.tasks.status, OPEN_STATUSES), and(eq(schema.tasks.status, "done"), sql`${schema.tasks.completedAt} >= ${dayStart.toISOString()}`))!));
  const out = new Map<string, { open: number; late: number; doneToday: number }>();
  for (const id of userIds) out.set(id, { open: 0, late: 0, doneToday: 0 });
  for (const r of rows) { const s = out.get(r.ownerUserId!)!; if (r.status === "done") s.doneToday++; else { s.open++; if (isLate(r, now)) s.late++; } }
  return out;
}