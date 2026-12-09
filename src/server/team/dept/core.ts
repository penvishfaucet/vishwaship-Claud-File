import "server-only";
import { and, desc, eq, inArray, isNull, lt, or } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { teamAudit } from "../audit";
import type { TeamContext } from "../authz";
import { emitEvent, type Tx } from "../events";
import { superAdminIds, tellStaff } from "../hiring/core";
import { teamSetting } from "../settings";
import { members, usersWithRole, WorkError } from "../work/core";

/**
 * Phase 4 shared pieces: the four departments, their settings, and ONE engine for cross-department handoffs.
 * A handoff ("flow") always has a trigger, an owner on the receiving side, a time limit, the shared data, a retry path
 * (send back → fix → send again) and audit events. It never decides anything: decisions stay in the approval queue.
 */
export const DEP = { hr: "dep_hr", marketing: "dep_marketing", finance: "dep_finance", sales: "dep_sales" } as const;
export type DeptKey = keyof typeof DEP;
export { WorkError as DeptError };

/** Belongs to that department through any role (or is the Super Admin). Opens the workspace; each action is checked again. */
export const inDepartment = (ctx: TeamContext, key: DeptKey) => ctx.isSuperAdmin || ctx.departmentIds.includes(DEP[key]);

export interface DeptSettings {
  /** Marketing → Sales: hours for Sales to make first contact. */ leadSlaHours: number;
  /** Sales → Finance: hours to decide a rate exception. */ rateExceptionSlaHours: number;
  /** HR → Finance: hours for Finance to prepare payroll after HR confirms attendance. */ payrollInputsSlaHours: number;
  /** The usual margin on courier cost, in basis points (2500 = 25%). */ standardMarkupBps: number;
  /** A requested margin below this goes to the owner instead of the Finance Manager. */ ownerRateFloorBps: number;
  /** Budget, expense and bill amounts above these go to the owner. */ budgetOwnerAbovePaise: number; expenseOwnerAbovePaise: number; payableOwnerAbovePaise: number;
  /** Used when a person's offer does not say. */ probationMonths: number;
}
export const DEPT_DEFAULTS: DeptSettings = { leadSlaHours: 2, rateExceptionSlaHours: 24, payrollInputsSlaHours: 48, standardMarkupBps: 2500, ownerRateFloorBps: 1500, budgetOwnerAbovePaise: 500_000, expenseOwnerAbovePaise: 1_000_000, payableOwnerAbovePaise: 2_500_000, probationMonths: 3 };
export const deptSettings = async (): Promise<DeptSettings> => ({ ...DEPT_DEFAULTS, ...(await teamSetting<Partial<DeptSettings>>("team_departments", {})) });

/** The manager of a department, or null. */
export async function managerOf(dept: DeptKey): Promise<string | null> {
  const db = await getDb();
  const [d] = await db.select({ m: schema.departments.managerUserId }).from(schema.departments).where(eq(schema.departments.id, DEP[dept]));
  return d?.m ?? null;
}
/** Who decides for Finance: the Finance Manager(s), else the Super Admin. Never the person asking. */
export async function financeApprovers(exclude: string): Promise<string[]> {
  const fm = (await usersWithRole("finance_manager")).filter((u) => u !== exclude);
  return fm.length ? fm : (await superAdminIds()).filter((u) => u !== exclude);
}
export const rupeesToPaise = (v: string | number, what = "amount"): number => {
  const n = typeof v === "number" ? v : Number(String(v).replace(/[,\s₹]/g, ""));
  if (!isFinite(n) || n <= 0) throw new WorkError(`Enter the ${what} in rupees.`);
  if (n > 50_000_000) throw new WorkError(`That ${what} is too large. Please check it.`);
  return Math.round(n * 100);
};

// ------------------------------------------------------------------ cross-department flows

export const FLOWS = {
  lead_handoff: { name: "Marketing → Sales: lead handoff", from: "marketing", to: "sales", trigger: "Marketing marks a lead as qualified", owner: "The salesperson the lead is given to (their manager if late)", sla: "First contact within the lead time limit (default 2 hours)", shared: "Lead details, source and campaign, Marketing's note", retry: "Sales sends it back with a reason; Marketing fixes it and hands over again" },
  rate_exception: { name: "Sales → Finance: rate exception", from: "sales", to: "finance", trigger: "Sales asks for a lower margin than the standard", owner: "Finance Manager (the owner, below the floor)", sla: "Decision within 24 hours", shared: "Client or lead, standard and requested margin, expected volume, reason", retry: "Changes requested → Sales edits and sends again; each version needs a fresh approval" },
  payroll_inputs: { name: "HR → Finance: payroll inputs", from: "hr", to: "finance", trigger: "HR confirms the month's attendance and leave", owner: "Finance (prepares payroll)", sla: "Payroll prepared within 48 hours", shared: "Per person: working days, present, half days, paid and unpaid leave, payable days (no salary figures)", retry: "Finance sends it back with what is wrong; HR corrects attendance and confirms again" },
  approval_delegation: { name: "Admin → manager: approvals and delegation", from: null, to: null, trigger: "Any request that needs a manager's decision, or a manager going on leave", owner: "The named approver, or their delegate while a delegation is active", sla: "Approval time limit (default 48 hours), then escalation", shared: "The request, its version and its history", retry: "Reassign to another approver, or delegate; an edited record needs a fresh approval" },
} as const;
export type FlowKey = keyof typeof FLOWS;
export type FlowRow = typeof schema.deptFlows.$inferSelect;

/**
 * Start a handoff, or start it again after it was sent back (the retry path). One row per record: a second start
 * while it is still open only refreshes the shared data, so a double click never creates two handoffs.
 */
export async function startFlow(tx: Tx, a: { flow: FlowKey; recordType: string; recordId: string; title: string; ownerUserId?: string | null; ownerRole?: string | null; slaHours: number; payload?: Record<string, unknown>; startedBy: string | null }, now = new Date()): Promise<{ id: string; restarted: boolean }> {
  const def = FLOWS[a.flow];
  const [ex] = await tx.select().from(schema.deptFlows).where(and(eq(schema.deptFlows.flow, a.flow), eq(schema.deptFlows.recordType, a.recordType), eq(schema.deptFlows.recordId, a.recordId)));
  const slaDueAt = new Date(+now + a.slaHours * 3600_000);
  if (ex) {
    const reopen = ex.status !== "open" && ex.status !== "accepted";
    await tx.update(schema.deptFlows).set({ title: a.title.slice(0, 200), ownerUserId: a.ownerUserId ?? null, ownerRole: a.ownerRole ?? null, payload: a.payload ?? {}, updatedAt: now,
      ...(reopen ? { status: "open", attempts: ex.attempts + 1, slaDueAt, acceptedAt: null, doneAt: null, lastError: null, escalatedAt: null, startedBy: a.startedBy } : {}) }).where(eq(schema.deptFlows.id, ex.id));
    if (reopen) { await teamAudit({ actorUserId: a.startedBy, action: "flow.restarted", targetType: a.recordType, targetId: a.recordId, before: { status: ex.status }, after: { status: "open" }, details: { flow: a.flow, attempt: ex.attempts + 1 } }, tx); await emitEvent(tx, { type: "flow.started", recordType: "dept_flow", recordId: ex.id, actorUserId: a.startedBy, payload: { flow: a.flow } }); }
    return { id: ex.id, restarted: reopen };
  }
  const id = newId("flw");
  await tx.insert(schema.deptFlows).values({ id, flow: a.flow, recordType: a.recordType, recordId: a.recordId, title: a.title.slice(0, 200), fromDepartment: def.from ? DEP[def.from] : null, toDepartment: def.to ? DEP[def.to] : null,
    ownerUserId: a.ownerUserId ?? null, ownerRole: a.ownerRole ?? null, slaDueAt, payload: a.payload ?? {}, startedBy: a.startedBy });
  await teamAudit({ actorUserId: a.startedBy, action: "flow.started", targetType: a.recordType, targetId: a.recordId, after: { status: "open" }, details: { flow: a.flow } }, tx);
  await emitEvent(tx, { type: "flow.started", recordType: "dept_flow", recordId: id, actorUserId: a.startedBy, payload: { flow: a.flow } });
  return { id, restarted: false };
}

async function moveFlow(tx: Tx, a: { flow: FlowKey; recordType: string; recordId: string }, from: string[], patch: Partial<FlowRow>, action: string, by: string | null, reason?: string | null): Promise<FlowRow | null> {
  const [f] = await tx.select().from(schema.deptFlows).where(and(eq(schema.deptFlows.flow, a.flow), eq(schema.deptFlows.recordType, a.recordType), eq(schema.deptFlows.recordId, a.recordId)));
  if (!f || !from.includes(f.status)) return null;
  await tx.update(schema.deptFlows).set({ ...patch, updatedAt: new Date() }).where(and(eq(schema.deptFlows.id, f.id), eq(schema.deptFlows.status, f.status)));
  await teamAudit({ actorUserId: by, action: `flow.${action}`, targetType: a.recordType, targetId: a.recordId, before: { status: f.status }, after: { status: patch.status ?? f.status }, reason: reason ?? null, details: { flow: a.flow } }, tx);
  await emitEvent(tx, { type: `flow.${action}`, recordType: "dept_flow", recordId: f.id, actorUserId: by, payload: { flow: a.flow } });
  return f;
}
export const acceptFlow = (tx: Tx, a: { flow: FlowKey; recordType: string; recordId: string }, by: string | null) => moveFlow(tx, a, ["open"], { status: "accepted", acceptedAt: new Date() }, "accepted", by);
export const completeFlow = (tx: Tx, a: { flow: FlowKey; recordType: string; recordId: string }, by: string | null) => moveFlow(tx, a, ["open", "accepted"], { status: "done", doneAt: new Date() }, "done", by);
/** Send it back to the department that started it, with what is wrong. They fix it and start it again. */
export const failFlow = (tx: Tx, a: { flow: FlowKey; recordType: string; recordId: string }, by: string | null, reason: string) => moveFlow(tx, a, ["open", "accepted"], { status: "failed", lastError: reason.slice(0, 500) }, "sent_back", by, reason);
export const cancelFlow = (tx: Tx, a: { flow: FlowKey; recordType: string; recordId: string }, by: string | null, reason: string) => moveFlow(tx, a, ["open", "accepted", "failed"], { status: "cancelled", lastError: reason.slice(0, 500) }, "cancelled", by, reason);

export async function getFlow(a: { flow: FlowKey; recordType: string; recordId: string }): Promise<FlowRow | null> {
  const db = await getDb();
  const [f] = await db.select().from(schema.deptFlows).where(and(eq(schema.deptFlows.flow, a.flow), eq(schema.deptFlows.recordType, a.recordType), eq(schema.deptFlows.recordId, a.recordId)));
  return f ?? null;
}

/** Handoffs a person may see: everything for company scope, else those of their departments or the ones they own / started. */
export async function listFlows(ctx: TeamContext, f: { status?: string } = {}): Promise<Array<FlowRow & { late: boolean }>> {
  const db = await getDb();
  const company = ctx.isSuperAdmin || ctx.grants.some((g) => g.resource === "flow" && g.action === "view" && g.scope === "company");
  const mine = or(eq(schema.deptFlows.ownerUserId, ctx.userId), eq(schema.deptFlows.startedBy, ctx.userId), ...(ctx.departmentIds.length ? [inArray(schema.deptFlows.fromDepartment, ctx.departmentIds), inArray(schema.deptFlows.toDepartment, ctx.departmentIds)] : []));
  const status = f.status === "open" ? inArray(schema.deptFlows.status, ["open", "accepted", "failed"]) : undefined;
  const rows = await db.select().from(schema.deptFlows).where(and(company ? undefined : mine, status)).orderBy(desc(schema.deptFlows.updatedAt)).limit(200);
  const now = new Date();
  return rows.map((r) => ({ ...r, late: (r.status === "open" || r.status === "accepted") && !!r.slaDueAt && r.slaDueAt < now }));
}

/** Open handoffs past their time limit that nobody has been told about yet. */
export async function overdueFlows(now: Date) {
  const db = await getDb();
  return db.select().from(schema.deptFlows).where(and(inArray(schema.deptFlows.status, ["open", "accepted"]), lt(schema.deptFlows.slaDueAt, now), isNull(schema.deptFlows.escalatedAt))).limit(100);
}
/** Tell the owner and the receiving department's manager (the Super Admin if there is none) that a handoff is late. Once. */
export async function escalateFlow(id: string, now = new Date()): Promise<{ told: number }> {
  const db = await getDb();
  const [f] = await db.select().from(schema.deptFlows).where(eq(schema.deptFlows.id, id));
  if (!f || !["open", "accepted"].includes(f.status) || f.escalatedAt) return { told: 0 };
  const dept = (Object.keys(DEP) as DeptKey[]).find((k) => DEP[k] === f.toDepartment);
  const mgr = dept ? (dept === "finance" ? await usersWithRole("finance_manager") : [await managerOf(dept)]) : [];
  const roleOwners = f.ownerRole ? await usersWithRole(f.ownerRole) : [];
  let to = [...new Set([f.ownerUserId, ...mgr, ...roleOwners].filter((u): u is string => !!u))];
  if (!to.length || to.every((u) => u === f.ownerUserId)) to = [...new Set([...to, ...(await superAdminIds())])];
  await db.update(schema.deptFlows).set({ escalatedAt: now }).where(eq(schema.deptFlows.id, id));
  await tellStaff(to, `flow.late:${id}:${f.attempts}`, { title: `Late handoff: ${f.title}`, due: f.slaDueAt, link: "/team/flows/", record: { type: "dept_flow", id } });
  await teamAudit({ actorUserId: null, actorKind: "system", action: "flow.escalated", targetType: f.recordType, targetId: f.recordId, details: { flow: f.flow, told: to.length } });
  return { told: to.length };
}

/** People of a department, for pickers. */
export const deptPeople = async (dept: DeptKey) => (await members([DEP[dept]])).map((m) => ({ id: m.userId, name: m.name, manager: m.roleKeys.includes("department_manager") }));
