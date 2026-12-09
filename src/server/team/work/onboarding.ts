import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import type { Tx } from "../events";
import { fmtDate } from "../hiring/core";
import { REQUIRED_POLICIES } from "../hiring/joining";
import { resolveTemplate } from "../notifications";
import { insertCall } from "./calls";
import { addDays, istAt, istDay, isWorkingDay, namesOf, nextWorkingDay } from "./core";
import { insertTask } from "./tasks";

export const POLICY_NAMES: Record<string, string> = { policy_code_of_conduct: "Code of conduct", policy_confidentiality: "Confidentiality" };
const FIRST_WEEK = ["Attend orientation with your manager", "Sign in and set your password", "Check in on your first day", "Read the company policies", "Get access to the tools for your role", "Complete your first assigned task"];
const ORIENTATION = ["Introduce the team", "Walk through the role and the first-week goals", "Confirm tools and access are working", "Agree the first task and its due date"];

/** Policies and whether this employee has acknowledged the CURRENT version of each. */
export async function policyStatus(employeeId: string | null) {
  const db = await getDb();
  const acks = employeeId ? await db.select().from(schema.employeePolicyAcks).where(eq(schema.employeePolicyAcks.employeeId, employeeId)) : [];
  const out = [];
  for (const key of REQUIRED_POLICIES) {
    const t = await resolveTemplate(key, "document");
    const version = t?.version ?? 0;
    const ack = acks.find((a) => a.templateKey === key && a.templateVersion === version);
    out.push({ key, name: POLICY_NAMES[key] ?? key, body: t?.body ?? "", version, acceptedAt: ack?.acceptedAt ?? null });
  }
  return out;
}

/**
 * What activation sets up for a new person (run by the "onboarding" automation rule, after the activation commits).
 * Safe to repeat: every task and call has its own dedupe key, so a retry creates nothing twice.
 *  - policy acknowledgements accepted before joining are carried onto the employee record;
 *  - the new person gets a first-week checklist task and a welcome call with their manager;
 *  - the manager gets an orientation task.
 */
export async function startOnboarding(employeeId: string, now = new Date()): Promise<{ tasks: number; calls: number; policiesCarried: number }> {
  const db = await getDb();
  const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.id, employeeId));
  if (!emp || emp.status !== "active" || !emp.userId) return { tasks: 0, calls: 0, policiesCarried: 0 };
  const names = await namesOf([emp.userId, emp.managerUserId]);
  const name = names.get(emp.userId) ?? "New team member";
  const today = istDay(now);
  let startDay = emp.startDate ? istDay(emp.startDate) : today;
  if (startDay < today) startDay = today;
  if (!isWorkingDay(startDay)) startDay = nextWorkingDay(startDay);

  let policiesCarried = 0;
  if (emp.applicationId) {
    const accepted = await db.select().from(schema.policyAcceptances).where(eq(schema.policyAcceptances.applicationId, emp.applicationId));
    for (const a of accepted) {
      const ins = await db.insert(schema.employeePolicyAcks).values({ id: newId("epa"), employeeId: emp.id, templateKey: a.templateKey, templateVersion: a.templateVersion, acceptedAt: a.acceptedAt }).onConflictDoNothing().returning({ id: schema.employeePolicyAcks.id });
      policiesCarried += ins.length;
    }
  }
  const pending = (await policyStatus(emp.id)).filter((p) => !p.acceptedAt);

  let tasks = 0, calls = 0;
  const one = async <T>(fn: (tx: Tx) => Promise<T | null>) => (await db.transaction(async (txx) => fn(txx as unknown as Tx))) !== null;
  if (await one((tx) => insertTask(tx, { title: "Your first week at Vishwaship", description: "Tick each step as you finish it. Ask your manager if anything is unclear.", departmentId: emp.departmentId, ownerUserId: emp.userId, createdBy: null, priority: "high",
    dueAt: istAt(addDays(startDay, 7), 18), source: "onboarding", relatedType: "employee", relatedId: emp.id, dedupeKey: `onb:${emp.id}:first_week`, checklist: FIRST_WEEK }))) tasks++;
  if (pending.length && await one((tx) => insertTask(tx, { title: "Read and acknowledge the company policies", description: `Open My profile → Policies and acknowledge: ${pending.map((p) => p.name).join(", ")}.`, departmentId: emp.departmentId, ownerUserId: emp.userId, createdBy: null,
    dueAt: istAt(addDays(startDay, 2), 18), source: "onboarding", relatedType: "employee", relatedId: emp.id, dedupeKey: `onb:${emp.id}:policies` }))) tasks++;
  if (emp.managerUserId) {
    if (await one((tx) => insertTask(tx, { title: `Orientation for ${name} (${emp.employeeCode})`, description: `${name} joins on ${fmtDate(istAt(startDay))} as ${emp.jobTitle || "a new team member"}.`, departmentId: emp.departmentId, ownerUserId: emp.managerUserId, createdBy: null, priority: "high",
      dueAt: istAt(startDay, 18), source: "onboarding", relatedType: "employee", relatedId: emp.id, dedupeKey: `onb:${emp.id}:orientation`, checklist: ORIENTATION }))) tasks++;
  }
  let callAt = istAt(startDay, 11);
  if (callAt <= now) callAt = istAt(nextWorkingDay(today), 11);
  if (await one((tx) => insertCall(tx, { kind: "general", subject: "Welcome call with your manager", contactName: names.get(emp.managerUserId ?? "") ?? "Your manager", assigneeUserId: emp.userId!, departmentId: emp.departmentId, scheduledAt: callAt,
    relatedType: "employee", relatedId: emp.id, dedupeKey: `onb:${emp.id}:welcome_call`, createdBy: null }))) calls++;
  return { tasks, calls, policiesCarried };
}

/** The employee acknowledges the current version of a policy. When nothing is left, the onboarding policy task closes itself. */
export async function acknowledgePolicy(userId: string, key: string): Promise<void> {
  const db = await getDb();
  const [emp] = await db.select().from(schema.employees).where(and(eq(schema.employees.userId, userId), eq(schema.employees.status, "active")));
  if (!emp) return;
  const p = (await policyStatus(emp.id)).find((x) => x.key === key);
  if (!p) return;
  await db.insert(schema.employeePolicyAcks).values({ id: newId("epa"), employeeId: emp.id, templateKey: key, templateVersion: p.version }).onConflictDoNothing();
  if ((await policyStatus(emp.id)).every((x) => x.acceptedAt)) {
    await db.update(schema.tasks).set({ status: "done", completedAt: new Date(), completedBy: userId, updatedAt: new Date() }).where(and(eq(schema.tasks.dedupeKey, `onb:${emp.id}:policies`), eq(schema.tasks.ownerUserId, userId)));
  }
}
