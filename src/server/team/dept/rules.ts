import "server-only";
import { defineRules, registerDueSource, registerEventAction, type DueItem } from "../automation";
import { istDay, istHour } from "../work/core";
import { escalateFlow, overdueFlows } from "./core";
import { generatePayslips } from "./finance";
import { createExitTasks, ensureProbationReviews } from "./hr";
import { attributeLeads } from "./marketing";
import { dueFollowUps, linkHandoffs, remindFollowUp, tellRateDecision } from "./sales";

/**
 * Department automation (Phase 4). Importing this file registers the rules; rows are created on first use and can be
 * switched off on Team → Admin → Automation. These rules create tasks, remind, link and produce documents.
 * They never approve anything, never release payroll and never mark anything as paid.
 */
const num = (v: unknown, d: number) => (typeof v === "number" && isFinite(v) && v >= 0 ? v : d);

defineRules([
  { key: "probation_review_due", name: "Probation review reminder", description: "Three weeks before a person's probation ends, give their manager a review task.", triggerType: "schedule", triggerConfig: { source: "probation_reviews", hourIst: 7 }, actionType: "create_tasks", enabled: true },
  { key: "flow_overdue_escalation", name: "Late handoff between departments", description: "When a handoff (lead, rate exception, payroll inputs) passes its time limit, tell its owner and the receiving manager. Once per handoff.", triggerType: "deadline", triggerConfig: { source: "flow_overdue" }, actionType: "escalate", enabled: true },
  { key: "lead_follow_up_reminder", name: "Lead follow-up reminder", description: "Remind the salesperson on the day a lead's follow-up is due.", triggerType: "deadline", triggerConfig: { source: "lead_follow_up" }, actionType: "remind", enabled: true },
  { key: "payroll_payslips", name: "Payslips after payroll release", description: "After the owner releases a payroll, create each person's payslip. It does not pay anyone.", triggerType: "event", triggerConfig: { event: "payroll.released" }, actionType: "payroll_payslips", enabled: true },
  { key: "exit_handover_tasks", name: "Exit handover tasks", description: "When an exit is approved, create the handover task for the manager and the formalities task for HR.", triggerType: "event", triggerConfig: { event: "exit.approved" }, actionType: "exit_handover_tasks", enabled: true },
  { key: "rate_exception_notice", name: "Rate exception decision notice", description: "Tell the salesperson the decision on their rate exception. No price is changed.", triggerType: "event", triggerConfig: { event: "rate_exception.decided" }, actionType: "rate_exception_notice", enabled: true },
  { key: "lead_housekeeping", name: "Lead source and onboarding link", description: "Every hour: label new leads with their source (or “unknown”), and attach Sales's handoff note to a client's account once they sign up.", triggerType: "schedule", triggerConfig: { source: "lead_housekeeping" }, actionType: "link", enabled: true },
]);

registerEventAction("payroll_payslips", async (_rule, ev) => generatePayslips(ev.recordId));
registerEventAction("exit_handover_tasks", async (_rule, ev) => createExitTasks(ev.recordId));
registerEventAction("rate_exception_notice", async (_rule, ev) => tellRateDecision(ev.recordId));

registerDueSource("probation_reviews", async (rule, now) => {
  if (istHour(now) < num((rule.triggerConfig as { hourIst?: unknown }).hourIst, 7)) return [];
  return [{ recordType: "probation", recordId: "all", slot: istDay(now), run: async () => ensureProbationReviews(now) }];
});

registerDueSource("flow_overdue", async (_rule, now) => {
  // "accepted" means the receiving side has already picked it up, so only handoffs nobody has touched are late
  const rows = (await overdueFlows(now)).filter((f) => f.status === "open");
  return rows.map((f): DueItem => ({ recordType: "dept_flow", recordId: f.id, slot: `late:${f.attempts}`, run: async () => escalateFlow(f.id, now) }));
});

registerDueSource("lead_follow_up", async (_rule, now) => {
  const day = istDay(now);
  return (await dueFollowUps(now)).map((l): DueItem => ({ recordType: "crm_lead", recordId: l.id, slot: day, run: async () => remindFollowUp(l.id, day) }));
});

registerDueSource("lead_housekeeping", async (_rule, now) => [
  { recordType: "lead_housekeeping", recordId: "all", slot: `${istDay(now)}:${istHour(now)}`, run: async () => ({ ...(await attributeLeads()), ...(await linkHandoffs()) }) },
]);
