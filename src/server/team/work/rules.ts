import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { defineRules, registerDueSource, registerEventAction, type DueItem } from "../automation";
import { istDay, istHour, isWorkingDay } from "./core";
import { tellLeaveDecision } from "./leave";
import { managersWithTeams, sendDigest } from "./manager";
import { startOnboarding } from "./onboarding";
import { tellStaffingDecision } from "./staffing";
import { escalateTask, overdueTasks, runTemplate, templatePeriod } from "./tasks";

/**
 * Daily-work automation (Phase 2). Importing this file registers the rules; rows are created on first use and can be
 * switched off or re-timed on Team → Admin → Automation. Automation creates, reminds and summarises. It never approves.
 */
const num = (v: unknown, d: number) => (typeof v === "number" && isFinite(v) && v >= 0 ? v : d);

defineRules([
  { key: "recurring_daily_tasks", name: "Recurring tasks", description: "Create each person's repeating tasks (daily, weekly, monthly) from the task templates.", triggerType: "schedule", triggerConfig: { source: "recurring_tasks", hourIst: 6 }, actionType: "create_tasks", enabled: true },
  { key: "overdue_task_escalation", name: "Overdue task escalation", description: "Tell the owner and their manager when a task passes its due time.", triggerType: "deadline", triggerConfig: { source: "task_overdue", graceHours: 0, repeatDays: 3 }, actionType: "escalate", enabled: true },
  { key: "manager_daily_digest", name: "Manager daily digest", description: "A morning digest and an end-of-day summary for each manager.", triggerType: "schedule", triggerConfig: { source: "manager_digest", morningHourIst: 9, eveningHourIst: 19 }, actionType: "digest", enabled: true },
  { key: "onboarding_first_week", name: "Onboarding tasks and welcome call", description: "When a person is activated, create their first-week task, their manager's orientation task and a welcome call.", triggerType: "event", triggerConfig: { event: "employee.activated" }, actionType: "onboarding_tasks", enabled: true },
  { key: "leave_decision_notice", name: "Leave decision notice", description: "Tell the person when their leave is approved or not approved.", triggerType: "event", triggerConfig: { event: "leave.decided" }, actionType: "leave_decision_notice", enabled: true },
  { key: "staffing_decision_notice", name: "Transfer decision notice", description: "Tell the manager, HR and the person when a transfer is approved or not approved.", triggerType: "event", triggerConfig: { event: "staffing.decided" }, actionType: "staffing_decision_notice", enabled: true },
]);

registerEventAction("onboarding_tasks", async (_rule, ev) => startOnboarding(ev.recordId));
registerEventAction("leave_decision_notice", async (_rule, ev) => ({ told: await tellLeaveDecision(ev.recordId) }));
registerEventAction("staffing_decision_notice", async (_rule, ev) => ({ told: await tellStaffingDecision(ev.recordId) }));

registerDueSource("recurring_tasks", async (rule, now) => {
  if (istHour(now) < num((rule.triggerConfig as { hourIst?: unknown }).hourIst, 6)) return [];
  const day = istDay(now);
  const db = await getDb();
  const templates = await db.select().from(schema.taskTemplates).where(eq(schema.taskTemplates.active, true));
  return templates.flatMap((t): DueItem[] => {
    const period = templatePeriod(t, day);
    return period ? [{ recordType: "task_template", recordId: t.id, slot: period, run: async () => runTemplate(t, day) }] : [];
  });
});

registerDueSource("task_overdue", async (rule, now) => {
  const c = rule.triggerConfig as { graceHours?: unknown; repeatDays?: unknown };
  const rows = await overdueTasks(now, num(c.repeatDays, 3) || 3, num(c.graceHours, 0));
  const day = istDay(now);
  return rows.map((t): DueItem => ({ recordType: "task", recordId: t.id, slot: day, run: async () => escalateTask(t.id, now) }));
});

registerDueSource("manager_digest", async (rule, now) => {
  const c = rule.triggerConfig as { morningHourIst?: unknown; eveningHourIst?: unknown };
  const day = istDay(now), hour = istHour(now);
  if (!isWorkingDay(day)) return [];
  const kinds: Array<"morning" | "evening"> = [];
  if (hour >= num(c.morningHourIst, 9) && hour < num(c.eveningHourIst, 19)) kinds.push("morning");
  if (hour >= num(c.eveningHourIst, 19)) kinds.push("evening");
  if (!kinds.length) return [];
  const managers = await managersWithTeams();
  return managers.flatMap(({ managerId, team }) => kinds.map((kind): DueItem => ({ recordType: "manager", recordId: managerId, slot: `${day}:${kind}`, run: async () => sendDigest(managerId, team, kind, now) })));
});
