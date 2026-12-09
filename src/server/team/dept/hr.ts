import "server-only";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { onApprovalDecided, reassignApprovals, requestApproval } from "../approvals";
import { teamAudit } from "../audit";
import { authorize, can, canSeeField, listScope, logSensitiveView, requireStepUp, type TeamContext } from "../authz";
import { decryptJson, encryptJson } from "@/server/security/crypto";
import { emitEvent, type Tx } from "../events";
import { fmtDate, superAdminIds, tellStaff } from "../hiring/core";
import { addDays, isDay, istAt, istDay, need, usersWithRole, WorkError } from "../work/core";
import { POLICY_NAMES } from "../work/onboarding";
import { insertTask } from "../work/tasks";
import { DEP, deptSettings } from "./core";

/**
 * HR workspace: employee directory, probation reviews, training tasks, exits with handover, and the hiring KPIs.
 * Salary, KYC and bank details are never read here.
 */
export type EmployeeRow = typeof schema.employees.$inferSelect;
/** No list on a screen returns more rows than this; search narrows it. */
export const LIST_MAX = 500;
const empFacts = (e: Pick<EmployeeRow, "departmentId" | "userId" | "managerUserId">) => ({ departmentId: e.departmentId, selfUserId: e.userId, managerUserId: e.managerUserId });

/** Everyone the person may see: the whole company for HR, their department for a manager, only themselves otherwise. */
export async function directory(ctx: TeamContext, f: { q?: string; status?: string } = {}) {
  authorize(ctx, "employee", "view");
  const sc = listScope(ctx, "employee");
  const db = await getDb();
  const rows = await db.select({ e: schema.employees, name: schema.users.name, email: schema.users.email }).from(schema.employees).leftJoin(schema.users, eq(schema.users.id, schema.employees.userId)).orderBy(schema.employees.employeeCode).limit(LIST_MAX);
  const deps = await db.select().from(schema.departments);
  const names = new Map((await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.kind, "staff"))).map((u) => [u.id, u.name]));
  const q = (f.q ?? "").trim().toLowerCase();
  return rows.filter(({ e }) => sc.all || (e.departmentId && sc.departmentIds.includes(e.departmentId)) || (sc.self && e.userId === ctx.userId))
    .filter(({ e }) => (f.status && f.status !== "all" ? e.status === f.status : e.status !== "exited" || f.status === "all"))
    .map(({ e, name, email }) => ({ id: e.id, code: e.employeeCode, name: name ?? "—", email: email ?? "", department: deps.find((d) => d.id === e.departmentId)?.name ?? "—", departmentId: e.departmentId, jobTitle: e.jobTitle, status: e.status, startDate: e.joinedAt ?? e.startDate, manager: e.managerUserId ? names.get(e.managerUserId) ?? "—" : "—", userId: e.userId }))
    .filter((r) => !q || `${r.name} ${r.code} ${r.jobTitle} ${r.department}`.toLowerCase().includes(q));
}

// ------------------------------------------------------------------ probation

export const PROBATION_OUTCOMES = [{ key: "confirmed", label: "Confirm the person" }, { key: "extended", label: "Extend probation" }, { key: "ended", label: "Do not confirm (starts an exit)" }] as const;
const addMonths = (d: Date, m: number) => { const x = new Date(d); x.setUTCMonth(x.getUTCMonth() + m); return x; };

/**
 * One review per active person who joined through hiring: due at the end of their probation (from the signed offer,
 * else the setting). Three weeks before it is due, their manager gets a task. Safe to run again: nothing is created twice.
 */
export async function ensureProbationReviews(now = new Date()): Promise<{ created: number; tasks: number }> {
  const db = await getDb();
  const s = await deptSettings();
  const emps = await db.select().from(schema.employees).where(eq(schema.employees.status, "active"));
  const have = new Set((await db.select({ e: schema.probationReviews.employeeId }).from(schema.probationReviews)).map((r) => r.e));
  let created = 0, tasks = 0;
  for (const e of emps) {
    if (!e.joinedAt || e.source !== "hiring") continue;
    if (!have.has(e.id)) {
      const [offer] = e.applicationId ? await db.select({ m: schema.offers.probationMonths }).from(schema.offers).where(and(eq(schema.offers.applicationId, e.applicationId), eq(schema.offers.status, "accepted"))) : [];
      const months = offer?.m ?? s.probationMonths;
      if (months <= 0) continue;
      const dueDay = istDay(addMonths(e.joinedAt, months));
      const r = await db.insert(schema.probationReviews).values({ id: newId("prb"), employeeId: e.id, dueDay, reviewerUserId: e.managerUserId }).onConflictDoNothing().returning({ id: schema.probationReviews.id });
      created += r.length;
    }
  }
  const today = istDay(now);
  const due = await db.select().from(schema.probationReviews).where(eq(schema.probationReviews.status, "due"));
  for (const r of due) {
    if (r.dueDay > addDays(today, 21)) continue;
    const e = emps.find((x) => x.id === r.employeeId);
    if (!e) continue;
    const [u] = e.userId ? await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, e.userId)) : [];
    const owner = r.reviewerUserId ?? e.managerUserId ?? (await usersWithRole("hr_manager"))[0] ?? null;
    const id = await db.transaction(async (tx) => insertTask(tx as unknown as Tx, { title: `Probation review: ${u?.name ?? e.employeeCode} (due ${fmtDate(istAt(r.dueDay))})`, description: "Open HR → Probation and record your review: confirm, extend, or do not confirm.", departmentId: e.departmentId, ownerUserId: owner, createdBy: null, priority: "high", dueAt: istAt(r.dueDay, 18), source: "rule", relatedType: "probation_review", relatedId: r.id, dedupeKey: `probation:${r.id}` }));
    if (id) tasks++;
  }
  return { created, tasks };
}

export async function listProbation(ctx: TeamContext, f: { status?: string } = {}) {
  authorize(ctx, "probation", "view");
  const sc = listScope(ctx, "probation");
  const db = await getDb();
  const rows = await db.select({ r: schema.probationReviews, e: schema.employees, name: schema.users.name }).from(schema.probationReviews).innerJoin(schema.employees, eq(schema.employees.id, schema.probationReviews.employeeId)).leftJoin(schema.users, eq(schema.users.id, schema.employees.userId)).orderBy(schema.probationReviews.dueDay).limit(LIST_MAX);
  return rows.filter(({ e }) => sc.all || (e.departmentId && sc.departmentIds.includes(e.departmentId)))
    .filter(({ r }) => !f.status || f.status === "all" || r.status === f.status)
    .map(({ r, e, name }) => ({ ...r, name: name ?? e.employeeCode, code: e.employeeCode, departmentId: e.departmentId, employeeUserId: e.userId, canDecide: r.status === "due" && e.userId !== ctx.userId && can(ctx, "probation", "edit", empFacts(e)) }));
}

/** A named person records the outcome. Confirm and extend take effect at once; "do not confirm" only STARTS an exit, which HR must approve. */
export async function decideProbation(ctx: TeamContext, id: string, a: { outcome: string; rating?: number; notes: string; extendedTo?: string }): Promise<{ exitId: string | null }> {
  const db = await getDb();
  const [r] = await db.select().from(schema.probationReviews).where(eq(schema.probationReviews.id, id));
  const [e] = r ? await db.select().from(schema.employees).where(eq(schema.employees.id, r.employeeId)) : [];
  if (!r || !e) throw new WorkError("Review not found.", "not_found");
  authorize(ctx, "probation", "edit", empFacts(e));
  if (e.userId === ctx.userId) throw new WorkError("You cannot review your own probation.");
  if (r.status !== "due") throw new WorkError("This review was already recorded.");
  if (!PROBATION_OUTCOMES.some((o) => o.key === a.outcome)) throw new WorkError("Choose the outcome of the review.");
  const notes = need(a.notes, "Write a short note on how the person is doing.");
  const rating = a.rating && a.rating >= 1 && a.rating <= 5 ? Math.round(a.rating) : null;
  if (a.outcome === "extended" && (!a.extendedTo || !isDay(a.extendedTo) || a.extendedTo <= r.dueDay)) throw new WorkError("Choose the new end date of the probation (after the current one).");
  let exitId: string | null = null;
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const won = await tx.update(schema.probationReviews).set({ status: a.outcome, rating, notes, extendedTo: a.outcome === "extended" ? a.extendedTo! : null, decidedBy: ctx.userId, decidedAt: new Date() }).where(and(eq(schema.probationReviews.id, id), eq(schema.probationReviews.status, "due"))).returning({ id: schema.probationReviews.id });
    if (!won.length) throw new WorkError("Someone else recorded this review a moment ago.");
    if (a.outcome === "extended") await tx.insert(schema.probationReviews).values({ id: newId("prb"), employeeId: e.id, dueDay: a.extendedTo!, reviewerUserId: r.reviewerUserId }).onConflictDoNothing();
    await teamAudit({ actorUserId: ctx.userId, action: `probation.${a.outcome}`, targetType: "employee", targetId: e.id, before: { status: "due" }, after: { status: a.outcome }, reason: notes }, tx);
    await emitEvent(tx, { type: "probation.decided", recordType: "probation_review", recordId: id, actorUserId: ctx.userId, payload: { outcome: a.outcome } });
    if (a.outcome === "ended") exitId = await insertExit(tx, ctx, e, { kind: "probation_not_confirmed", reason: notes, lastWorkingDay: addDays(istDay(new Date()), 7), handoverToUserId: e.managerUserId });
  });
  await tellStaff([e.userId], `probation.decided:${id}`, { title: a.outcome === "confirmed" ? "Your probation is complete. You are confirmed." : a.outcome === "extended" ? `Your probation is extended to ${fmtDate(istAt(a.extendedTo!))}` : "HR will speak to you about your probation review", link: "/team/me/", record: { type: "employee", id: e.id } });
  return { exitId };
}

// ------------------------------------------------------------------ training

/** A training task for one or more people. It is an ordinary task (so it shows on My Day), marked as training. */
export async function assignTraining(ctx: TeamContext, a: { userIds: string[]; title: string; description?: string; dueDay: string; checklist?: string }): Promise<{ created: number }> {
  if (!can(ctx, "probation", "edit") && !can(ctx, "task", "assign")) authorize(ctx, "task", "assign");
  const title = need(a.title, "Give the training a name.");
  if (!isDay(a.dueDay)) throw new WorkError("Choose the date the training must be finished by.");
  const ids = [...new Set(a.userIds.filter(Boolean))];
  if (!ids.length) throw new WorkError("Choose at least one person.");
  const db = await getDb();
  const emps = await db.select().from(schema.employees).where(inArray(schema.employees.userId, ids));
  let created = 0;
  for (const uid of ids) {
    const e = emps.find((x) => x.userId === uid);
    if (!can(ctx, "task", "assign", { departmentId: e?.departmentId ?? null }) && !can(ctx, "probation", "edit", { departmentId: e?.departmentId ?? null })) continue;
    const id = await db.transaction(async (tx) => insertTask(tx as unknown as Tx, { title: `Training: ${title}`, description: a.description ?? "", departmentId: e?.departmentId ?? null, ownerUserId: uid, createdBy: ctx.userId, dueAt: istAt(a.dueDay, 18), source: "training", relatedType: "employee", relatedId: e?.id ?? uid, dedupeKey: `training:${uid}:${title.toLowerCase()}:${a.dueDay}`, checklist: (a.checklist ?? "").split("\n") }));
    if (id) { created++; await tellStaff([uid], `training:${id}`, { title: `New training: ${title}`, due: istAt(a.dueDay, 18), link: `/team/tasks/${id}/`, record: { type: "task", id } }); }
  }
  if (!created) throw new WorkError("Nothing was created: these people already have this training, or they are outside your department.");
  return { created };
}
export async function trainingStatus(ctx: TeamContext) {
  authorize(ctx, "probation", "view");
  const sc = listScope(ctx, "probation");
  const db = await getDb();
  const rows = await db.select({ t: schema.tasks, name: schema.users.name }).from(schema.tasks).leftJoin(schema.users, eq(schema.users.id, schema.tasks.ownerUserId)).where(eq(schema.tasks.source, "training")).orderBy(desc(schema.tasks.createdAt)).limit(200);
  return rows.filter(({ t }) => sc.all || (t.departmentId && sc.departmentIds.includes(t.departmentId))).map(({ t, name }) => ({ id: t.id, title: t.title, owner: name ?? "—", status: t.status, dueAt: t.dueAt, late: !!t.dueAt && t.dueAt < new Date() && !["done", "cancelled"].includes(t.status) }));
}

// ------------------------------------------------------------------ exits and handover

export const EXIT_KINDS = [{ key: "resignation", label: "Resignation" }, { key: "end_of_contract", label: "End of contract" }, { key: "termination", label: "Termination" }, { key: "probation_not_confirmed", label: "Not confirmed after probation" }] as const;
export const EXIT_STATUS: Record<string, { label: string; next: string; owner: string }> = {
  requested: { label: "Waiting for HR approval", next: "HR Manager decides", owner: "HR Manager" },
  approved: { label: "Approved, on notice", next: "Finish the handover tasks, then HR completes the exit on or after the last working day", owner: "Manager and HR" },
  completed: { label: "Exit completed", next: "Nothing more to do", owner: "—" },
  rejected: { label: "Not approved", next: "Nothing more to do", owner: "—" },
  cancelled: { label: "Withdrawn", next: "Nothing more to do", owner: "—" },
};

async function insertExit(tx: Tx, ctx: TeamContext, e: EmployeeRow, a: { kind: string; reason: string; noticeDay?: string | null; lastWorkingDay: string; handoverToUserId?: string | null }): Promise<string> {
  const [open] = await tx.select({ id: schema.employeeExits.id }).from(schema.employeeExits).where(and(eq(schema.employeeExits.employeeId, e.id), inArray(schema.employeeExits.status, ["requested", "approved"])));
  if (open) throw new WorkError("This person already has an exit in progress.", "duplicate");
  const id = newId("ext");
  await tx.insert(schema.employeeExits).values({ id, employeeId: e.id, kind: a.kind, reason: a.reason, noticeDay: a.noticeDay ?? istDay(new Date()), lastWorkingDay: a.lastWorkingDay, handoverToUserId: a.handoverToUserId ?? e.managerUserId, requestedBy: ctx.userId });
  const [u] = e.userId ? await tx.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, e.userId)) : [];
  // HR decides; if the person asking IS the HR Manager, the Super Admin decides (nobody approves their own request)
  const byHrManager = ctx.roles.some((r) => r.key === "hr_manager");
  await requestApproval(tx, { kind: "exit", recordType: "employee_exit", recordId: id, recordVersion: 1, departmentId: e.departmentId, requestedBy: ctx.userId, ownerRole: byHrManager ? "super_admin" : "hr_manager",
    title: `Exit: ${u?.name ?? e.employeeCode} (${EXIT_KINDS.find((k) => k.key === a.kind)?.label ?? a.kind}), last day ${fmtDate(istAt(a.lastWorkingDay))}`, summary: a.reason });
  await emitEvent(tx, { type: "exit.requested", recordType: "employee_exit", recordId: id, actorUserId: ctx.userId, payload: { kind: a.kind } });
  return id;
}

/** HR or the person's manager starts an exit; a person may also record their own resignation. HR approves either way. */
export async function requestExit(ctx: TeamContext, a: { employeeId: string; kind: string; reason: string; noticeDay?: string; lastWorkingDay: string; handoverToUserId?: string }): Promise<string> {
  const db = await getDb();
  const [e] = await db.select().from(schema.employees).where(eq(schema.employees.id, a.employeeId));
  if (!e) throw new WorkError("Employee not found.", "not_found");
  const own = e.userId === ctx.userId;
  if (own) { if (a.kind !== "resignation") throw new WorkError("You can only record your own resignation."); if (ctx.preview) throw new WorkError("Preview mode is read-only."); }
  else authorize(ctx, "exit", "create", empFacts(e));
  if (!["active", "on_notice"].includes(e.status)) throw new WorkError("Only an active employee can exit.");
  if (!EXIT_KINDS.some((k) => k.key === a.kind)) throw new WorkError("Choose the kind of exit.");
  const reason = need(a.reason, "Write the reason.");
  if (!isDay(a.lastWorkingDay)) throw new WorkError("Choose the last working day.");
  if (a.lastWorkingDay < istDay(new Date())) throw new WorkError("The last working day cannot be in the past.");
  if (a.handoverToUserId && a.handoverToUserId === e.userId) throw new WorkError("Work cannot be handed over to the person who is leaving.");
  const id = await db.transaction(async (tx) => insertExit(tx as unknown as Tx, ctx, e, { kind: a.kind, reason, noticeDay: a.noticeDay && isDay(a.noticeDay) ? a.noticeDay : null, lastWorkingDay: a.lastWorkingDay, handoverToUserId: a.handoverToUserId || null }));
  const hr = (await usersWithRole("hr_manager")).filter((u) => u !== ctx.userId);
  await tellStaff(hr.length ? hr : await superAdminIds(), `exit.requested:${id}`, { title: "An exit needs your approval", link: "/team/approvals/", record: { type: "employee_exit", id } });
  return id;
}

onApprovalDecided("employee_exit", async (tx, a, decision, ctx, reason) => {
  const [x] = await tx.select().from(schema.employeeExits).where(eq(schema.employeeExits.id, a.recordId));
  if (!x || x.status !== "requested") return;
  const [e] = await tx.select().from(schema.employees).where(eq(schema.employees.id, x.employeeId));
  if (e?.userId === ctx.userId) throw new WorkError("You cannot decide your own exit.");
  const status = decision === "approved" ? "approved" : "rejected";
  await tx.update(schema.employeeExits).set({ status, decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: reason }).where(and(eq(schema.employeeExits.id, x.id), eq(schema.employeeExits.status, "requested")));
  if (status === "approved" && e?.status === "active") await tx.update(schema.employees).set({ status: "on_notice", statusReason: `Exit approved, last day ${x.lastWorkingDay}`, updatedAt: new Date() }).where(eq(schema.employees.id, x.employeeId));
  await emitEvent(tx, { type: status === "approved" ? "exit.approved" : "exit.rejected", recordType: "employee_exit", recordId: x.id, actorUserId: ctx.userId, payload: { employeeId: x.employeeId } });
});

/** After approval: one handover task for the person's manager and one formalities task for HR. Created once. */
export async function createExitTasks(exitId: string): Promise<{ tasks: number }> {
  const db = await getDb();
  const [x] = await db.select().from(schema.employeeExits).where(eq(schema.employeeExits.id, exitId));
  const [e] = x ? await db.select().from(schema.employees).where(eq(schema.employees.id, x.employeeId)) : [];
  if (!x || !e || x.status !== "approved") return { tasks: 0 };
  const [u] = e.userId ? await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, e.userId)) : [];
  const who = u?.name ?? e.employeeCode;
  const due = istAt(x.lastWorkingDay, 18);
  const hr = (await usersWithRole("hr_manager"))[0] ?? (await usersWithRole("hr_staff"))[0] ?? (await superAdminIds())[0] ?? null;
  let tasks = 0;
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    if (await insertTask(tx, { title: `Handover: ${who} leaves on ${fmtDate(due)}`, description: "Make sure open work, client and candidate contacts, files and passwords are handed over before the last day.", departmentId: e.departmentId, ownerUserId: x.handoverToUserId ?? e.managerUserId ?? hr, createdBy: null, priority: "high", dueAt: due, source: "rule", relatedType: "employee_exit", relatedId: x.id, dedupeKey: `exit:${x.id}:handover`, checklist: ["Open tasks reviewed with the person", "Client and candidate contacts introduced to the new owner", "Files and documents handed over", "Company equipment returned"] })) tasks++;
    if (await insertTask(tx, { title: `Exit formalities: ${who}`, description: "Complete the exit in HR → Exits on or after the last working day. That moves any remaining work and closes portal access.", departmentId: DEP.hr, ownerUserId: hr, createdBy: null, priority: "high", dueAt: due, source: "rule", relatedType: "employee_exit", relatedId: x.id, dedupeKey: `exit:${x.id}:hr`, checklist: ["Final attendance and leave confirmed for payroll", "Experience / relieving letter prepared", "Access to tools removed", "Exit interview done"] })) tasks++;
  });
  await tellStaff([e.userId], `exit.approved:${x.id}`, { title: `Your exit is approved. Last working day: ${fmtDate(due)}`, link: "/team/me/", record: { type: "employee_exit", id: x.id } });
  return { tasks };
}

/**
 * HR completes the exit on or after the last working day: remaining open tasks, scheduled calls and pending approvals
 * move to the handover person, the person's portal roles are closed, and the employee record is marked exited.
 */
export async function completeExit(ctx: TeamContext, id: string, a: { handoverNote: string; handoverToUserId?: string }): Promise<{ tasks: number; calls: number; approvals: number }> {
  const db = await getDb();
  const [x] = await db.select().from(schema.employeeExits).where(eq(schema.employeeExits.id, id));
  const [e] = x ? await db.select().from(schema.employees).where(eq(schema.employees.id, x.employeeId)) : [];
  if (!x || !e) throw new WorkError("Exit not found.", "not_found");
  authorize(ctx, "exit", "edit", empFacts(e));
  if (e.userId === ctx.userId) throw new WorkError("You cannot complete your own exit.");
  if (x.status !== "approved") throw new WorkError("Only an approved exit can be completed.");
  if (x.lastWorkingDay > istDay(new Date())) throw new WorkError(`This can be completed on or after the last working day (${fmtDate(istAt(x.lastWorkingDay))}).`);
  const note = need(a.handoverNote, "Write a short handover note: what was handed over, and to whom.");
  const to = a.handoverToUserId || x.handoverToUserId || e.managerUserId;
  if (!to || to === e.userId) throw new WorkError("Choose the person who takes over the remaining work.");
  const out = { tasks: 0, calls: 0, approvals: 0 };
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const won = await tx.update(schema.employeeExits).set({ status: "completed", completedBy: ctx.userId, completedAt: new Date(), handoverNote: note, handoverToUserId: to }).where(and(eq(schema.employeeExits.id, id), eq(schema.employeeExits.status, "approved"))).returning({ id: schema.employeeExits.id });
    if (!won.length) throw new WorkError("This exit was completed a moment ago.");
    if (e.userId) {
      out.tasks = (await tx.update(schema.tasks).set({ ownerUserId: to, updatedAt: new Date() }).where(and(eq(schema.tasks.ownerUserId, e.userId), inArray(schema.tasks.status, ["open", "in_progress", "blocked"]))).returning({ id: schema.tasks.id })).length;
      out.calls = (await tx.update(schema.calls).set({ assigneeUserId: to, updatedAt: new Date() }).where(and(eq(schema.calls.assigneeUserId, e.userId), eq(schema.calls.status, "scheduled"))).returning({ id: schema.calls.id })).length;
      out.approvals = await reassignApprovals(tx, e.userId, to, ctx.userId);
      await tx.update(schema.teamUserRoles).set({ revokedAt: new Date() }).where(and(eq(schema.teamUserRoles.userId, e.userId), isNull(schema.teamUserRoles.revokedAt)));
      await tx.update(schema.crmLeads).set({ assignedTo: to, updatedAt: new Date() }).where(and(eq(schema.crmLeads.assignedTo, e.userId), sql`${schema.crmLeads.status} not in ('signed_up','not_interested','lost')`));
    }
    await tx.update(schema.employeeExits).set({ tasksMoved: out.tasks, callsMoved: out.calls, approvalsMoved: out.approvals }).where(eq(schema.employeeExits.id, id));
    await tx.update(schema.employees).set({ status: "exited", statusReason: `Exit completed: ${x.kind}`, updatedAt: new Date() }).where(eq(schema.employees.id, e.id));
    await teamAudit({ actorUserId: ctx.userId, action: "exit.completed", targetType: "employee", targetId: e.id, before: { status: e.status }, after: { status: "exited" }, reason: note, details: { ...out, handoverTo: to, portalRolesClosed: !!e.userId } }, tx);
    await emitEvent(tx, { type: "exit.completed", recordType: "employee_exit", recordId: id, actorUserId: ctx.userId, payload: { employeeId: e.id } });
  });
  await tellStaff([to], `exit.completed:${id}`, { title: `Work handed over to you: ${out.tasks} task(s), ${out.calls} call(s), ${out.approvals} approval(s)`, link: "/team/", record: { type: "employee_exit", id } });
  return out;
}

export async function listExits(ctx: TeamContext) {
  const db = await getDb();
  const rows = await db.select({ x: schema.employeeExits, e: schema.employees, name: schema.users.name }).from(schema.employeeExits).innerJoin(schema.employees, eq(schema.employees.id, schema.employeeExits.employeeId)).leftJoin(schema.users, eq(schema.users.id, schema.employees.userId)).orderBy(desc(schema.employeeExits.createdAt)).limit(200);
  const sc = listScope(ctx, "exit");
  return rows.filter(({ e }) => sc.all || (e.departmentId && sc.departmentIds.includes(e.departmentId)) || e.userId === ctx.userId)
    .map(({ x, e, name }) => ({ ...x, name: name ?? e.employeeCode, code: e.employeeCode, own: e.userId === ctx.userId, canComplete: x.status === "approved" && e.userId !== ctx.userId && can(ctx, "exit", "edit", empFacts(e)) }));
}

// ------------------------------------------------------------------ KPIs

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null);
/** Open roles, time to fill, offer acceptance and joining rates, from the hiring records (last 180 days for the rates). */
export async function hrKpis(ctx: TeamContext, now = new Date()) {
  authorize(ctx, "employee", "view");
  const db = await getDb();
  const since = new Date(+now - 180 * 86400_000);
  const vac = await db.select().from(schema.vacancies);
  const openRoles = vac.filter((v) => !["filled", "closed"].includes(v.status)).length;
  const offers = (await db.select({ status: schema.offers.status, createdAt: schema.offers.createdAt, applicationId: schema.offers.applicationId }).from(schema.offers)).filter((o) => o.createdAt >= since);
  const answered = offers.filter((o) => ["accepted", "declined", "expired"].includes(o.status));
  const accepted = offers.filter((o) => o.status === "accepted");
  const emps = await db.select().from(schema.employees).where(eq(schema.employees.source, "hiring"));
  const fromAccepted = emps.filter((e) => e.applicationId && accepted.some((o) => o.applicationId === e.applicationId));
  const joined = fromAccepted.filter((e) => ["active", "on_notice", "exited"].includes(e.status));
  const settled = fromAccepted.filter((e) => e.status !== "pending_joining" && e.status !== "deferred");
  // time to fill: from the application being created to the person joining (the closest dates the records hold)
  const apps = joined.length ? await db.select({ id: schema.applications.id, createdAt: schema.applications.createdAt }).from(schema.applications).where(inArray(schema.applications.id, joined.map((e) => e.applicationId!))) : [];
  const days = joined.flatMap((e) => { const a = apps.find((x) => x.id === e.applicationId); return a && e.joinedAt ? [Math.max(0, Math.round((+e.joinedAt - +a.createdAt) / 86400_000))] : []; });
  return { openRoles, timeToFillDays: days.length ? Math.round(days.reduce((t, d) => t + d, 0) / days.length) : null, acceptanceRate: pct(accepted.length, answered.length), joiningRate: pct(joined.length, settled.length), headcount: (await db.select({ n: sql<number>`count(*)::int` }).from(schema.employees).where(inArray(schema.employees.status, ["active", "on_notice"])))[0].n,
    basis: { offersAnswered: answered.length, offersAccepted: accepted.length, joined: joined.length, settled: settled.length } };
}

/** How many active people have not yet acknowledged each policy (the notices themselves are announcements). */
export async function policyGaps(ctx: TeamContext) {
  authorize(ctx, "employee", "view");
  const db = await getDb();
  const active = await db.select({ id: schema.employees.id }).from(schema.employees).where(eq(schema.employees.status, "active"));
  const acks = await db.select().from(schema.employeePolicyAcks);
  const keys = [...new Set([...Object.keys(POLICY_NAMES), ...acks.map((a) => a.templateKey)])];
  return { people: active.length, policies: keys.map((k) => ({ key: k, name: POLICY_NAMES[k] ?? k, missing: active.filter((e) => !acks.some((a) => a.templateKey === k && a.employeeId === e.id)).length })) };
}

// ------------------------------------------------------------------ salary on record (needed before payroll)

/**
 * HR proposes a person's yearly salary: the first one on record for existing staff, or a change. Nothing takes effect
 * until the owner approves it with a second confirmation. Only people with the salary grant can propose or see it.
 */
export async function proposeSalary(ctx: TeamContext, a: { employeeId: string; annualRupees: string; effectiveDay: string; reason: string }): Promise<string> {
  const db = await getDb();
  const [e] = await db.select().from(schema.employees).where(eq(schema.employees.id, a.employeeId));
  if (!e) throw new WorkError("Employee not found.", "not_found");
  authorize(ctx, "employee", "edit", empFacts(e));
  if (!canSeeField(ctx, "salary")) throw new WorkError("Setting a salary needs the salary access grant. Ask the Super Admin.");
  if (e.userId === ctx.userId) throw new WorkError("You cannot propose your own salary.");
  if (!["active", "on_notice", "pending_joining"].includes(e.status)) throw new WorkError("This person no longer works here.");
  const yearly = Number(String(a.annualRupees).replace(/[,\s₹]/g, ""));
  if (!isFinite(yearly) || yearly < 12_000 || yearly > 100_000_000) throw new WorkError("Enter the yearly salary in rupees, for example 300000.");
  if (!isDay(a.effectiveDay)) throw new WorkError("Choose the date the salary applies from.");
  if (a.effectiveDay < addDays(istDay(new Date()), -400)) throw new WorkError("The date cannot be more than a year back.");
  const reason = need(a.reason, "Write the reason (for example: salary as per appointment letter).");
  const id = newId("sal");
  const [u] = e.userId ? await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, e.userId)) : [];
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const [open] = await tx.select({ id: schema.salaryChanges.id }).from(schema.salaryChanges).where(and(eq(schema.salaryChanges.employeeId, e.id), eq(schema.salaryChanges.status, "pending")));
    if (open) throw new WorkError("A salary for this person is already waiting for the owner's approval.", "duplicate");
    await tx.insert(schema.salaryChanges).values({ id, employeeId: e.id, effectiveDay: a.effectiveDay, annualCtcPaiseEnc: encryptJson(Math.round(yearly * 100)), reason: reason.slice(0, 500), requestedBy: ctx.userId });
    // the amount is NOT put in the approval row; the owner sees it on the approval through salaryProposalFor
    await requestApproval(tx, { kind: "salary", recordType: "salary_change", recordId: id, recordVersion: 1, departmentId: e.departmentId, requestedBy: ctx.userId, ownerRole: "super_admin", title: `Salary on record: ${u?.name ?? e.employeeCode}, from ${fmtDate(istAt(a.effectiveDay))}`, summary: reason });
    await teamAudit({ actorUserId: ctx.userId, action: "salary.proposed", targetType: "employee", targetId: e.id, reason, details: { effectiveDay: a.effectiveDay } }, tx);
  });
  await tellStaff(await superAdminIds(), `salary.proposed:${id}`, { title: `Salary to approve: ${u?.name ?? e.employeeCode}`, link: "/team/approvals/", record: { type: "salary_change", id } });
  return id;
}
onApprovalDecided("salary_change", async (tx, a, decision, ctx, reason) => {
  const [c] = await tx.select().from(schema.salaryChanges).where(eq(schema.salaryChanges.id, a.recordId));
  if (!c || c.status !== "pending") return;
  if (decision === "approved") {
    if (!ctx.isSuperAdmin) throw new WorkError("Only the owner can approve a salary.");
    const [e] = await tx.select().from(schema.employees).where(eq(schema.employees.id, c.employeeId));
    if (e?.userId === ctx.userId) throw new WorkError("You cannot approve your own salary.");
    await requireStepUp(ctx, tx);
    await tx.insert(schema.employeeCompensation).values({ id: newId("cmp"), employeeId: c.employeeId, effectiveFrom: istAt(c.effectiveDay), payEnc: encryptJson([]), annualCtcPaiseEnc: c.annualCtcPaiseEnc, createdBy: ctx.userId });
  }
  await tx.update(schema.salaryChanges).set({ status: decision, decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: reason }).where(and(eq(schema.salaryChanges.id, c.id), eq(schema.salaryChanges.status, "pending")));
  await teamAudit({ actorUserId: ctx.userId, action: `salary.${decision}`, targetType: "employee", targetId: c.employeeId, reason, details: { effectiveDay: c.effectiveDay } }, tx);
});
/** For the Approvals screen: the proposed yearly amount, only for people who may see salary. */
export async function salaryProposalFor(ctx: TeamContext, id: string): Promise<number | null> {
  if (!canSeeField(ctx, "salary")) return null;
  const db = await getDb();
  const [c] = await db.select().from(schema.salaryChanges).where(eq(schema.salaryChanges.id, id));
  if (!c) return null;
  await logSensitiveView(ctx, "salary", "salary_change", id);
  return Number(decryptJson<number>(c.annualCtcPaiseEnc));
}
/** Who has a salary on record and who does not (no amounts), so HR knows whose payroll cannot be prepared yet. */
export async function salaryStatus(ctx: TeamContext) {
  authorize(ctx, "employee", "edit");
  if (!canSeeField(ctx, "salary")) throw new WorkError("This needs the salary access grant.");
  const db = await getDb();
  const emps = await db.select({ e: schema.employees, name: schema.users.name }).from(schema.employees).leftJoin(schema.users, eq(schema.users.id, schema.employees.userId)).where(inArray(schema.employees.status, ["active", "on_notice"])).orderBy(schema.employees.employeeCode);
  const have = new Set((await db.select({ e: schema.employeeCompensation.employeeId }).from(schema.employeeCompensation)).map((r) => r.e));
  const waiting = new Set((await db.select({ e: schema.salaryChanges.employeeId }).from(schema.salaryChanges).where(eq(schema.salaryChanges.status, "pending"))).map((r) => r.e));
  return emps.map(({ e, name }) => ({ id: e.id, code: e.employeeCode, name: name ?? "—", own: e.userId === ctx.userId, state: waiting.has(e.id) ? "waiting" as const : have.has(e.id) ? "on_record" as const : "missing" as const }));
}
