import "server-only";
import { and, eq, gt, inArray, lt, lte } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { defineRules, registerDueSource, registerEventAction, type DueItem } from "../automation";
import { notify } from "../notifications";
import { appUrl, applicationBundle, fmtDate, fmtTime, superAdminIds, tellCandidate, tellStaff } from "./core";
import { panelUserIds } from "./applications";
import { MODE_LABEL } from "./interviews";
import { createOnboardingChecklist } from "./joining";
import { expireOffers } from "./offers";

/**
 * The default automation rules. Importing this file registers them; the rows are created on first use and can then be
 * switched off or re-timed on Team → Admin → Automation without a code change.
 * Automation prepares and reminds. It never approves, rejects, verifies, activates or pays.
 */
const HOUR = 3600_000, DAY = 24 * HOUR;
const num = (v: unknown, d: number) => (typeof v === "number" && isFinite(v) && v > 0 ? v : d);
const day = (d: Date) => d.toISOString().slice(0, 10);

defineRules([
  { key: "application_ack", name: "Application acknowledgement", description: "When someone applies, send them their reference ID and what happens next.", triggerType: "event", triggerConfig: { event: "application.received" }, actionType: "application_ack", enabled: true },
  { key: "interview_reminder", name: "Interview reminders", description: "Remind the candidate and the interview panel before the interview starts.", triggerType: "deadline", triggerConfig: { source: "interview_start", hoursBefore: [24, 2] }, actionType: "remind", enabled: true },
  { key: "scorecard_overdue", name: "Scorecard overdue nudge", description: "Nudge an interviewer whose scorecard is still pending after the interview.", triggerType: "deadline", triggerConfig: { source: "scorecard_due", hoursAfter: 24, repeatDays: 3 }, actionType: "remind", enabled: true },
  { key: "approval_escalation", name: "Approval pending escalation", description: "When an approval passes its due time, remind the approver and tell the person who asked.", triggerType: "deadline", triggerConfig: { source: "approval_due", repeatDays: 5 }, actionType: "escalate", enabled: true },
  { key: "offer_expiry_warning", name: "Offer expiry warning", description: "Remind the candidate and HR before an offer expires; mark offers expired after the date.", triggerType: "deadline", triggerConfig: { source: "offer_expiry", hoursBefore: 48 }, actionType: "remind", enabled: true },
  { key: "kyc_reminder", name: "Joining documents reminder", description: "Remind the candidate when joining documents are still pending.", triggerType: "deadline", triggerConfig: { source: "kyc_pending", afterDays: 2, everyDays: 2, maxReminders: 4 }, actionType: "remind", enabled: true },
  { key: "joining_checklist", name: "Joining-day checklist", description: "When a person is activated, create their first-week checklist.", triggerType: "event", triggerConfig: { event: "employee.activated" }, actionType: "joining_checklist", enabled: true },
  // Delivered in later phases: the rows exist so the owner sees the full list, but they are off and do nothing yet.
  { key: "recurring_daily_tasks", name: "Recurring daily tasks", description: "Create each person's repeating tasks every morning. (Phase 2)", triggerType: "schedule", triggerConfig: { source: "later_phase", phase: 2 }, actionType: "later_phase", enabled: false },
  { key: "overdue_task_escalation", name: "Overdue task escalation", description: "Tell the manager when a task passes its due time. (Phase 2)", triggerType: "deadline", triggerConfig: { source: "later_phase", phase: 2 }, actionType: "later_phase", enabled: false },
  { key: "manager_daily_digest", name: "Manager daily digest", description: "A morning summary for each manager. (Phase 2)", triggerType: "schedule", triggerConfig: { source: "later_phase", phase: 2 }, actionType: "later_phase", enabled: false },
  { key: "client_shipment_milestones", name: "Client shipment milestone notifications", description: "Wraps the existing tracking messages; starts in observe mode. (Phase 3)", triggerType: "event", triggerConfig: { event: "later_phase", phase: 3 }, actionType: "later_phase", enabled: false },
  { key: "ndr_action_deadline", name: "NDR action deadline", description: "Remind the client before an undelivered-shipment action window closes. (Phase 3)", triggerType: "deadline", triggerConfig: { source: "later_phase", phase: 3 }, actionType: "later_phase", enabled: false },
  { key: "low_wallet_alert", name: "Low wallet alert", description: "Tell the client when the wallet falls below their threshold. Never charges automatically. (Phase 3)", triggerType: "event", triggerConfig: { event: "later_phase", phase: 3 }, actionType: "later_phase", enabled: false },
  { key: "cod_remittance_statement", name: "COD remittance statement", description: "Wraps the existing remittance statement; starts in observe mode. (Phase 3)", triggerType: "event", triggerConfig: { event: "later_phase", phase: 3 }, actionType: "later_phase", enabled: false },
  { key: "ticket_sla_escalation", name: "Ticket SLA escalation", description: "Escalate a support ticket that passes its response time. (Phase 3)", triggerType: "deadline", triggerConfig: { source: "later_phase", phase: 3 }, actionType: "later_phase", enabled: false },
  { key: "lead_follow_up_reminder", name: "Lead follow-up reminder", description: "Remind the salesperson when a lead's follow-up is due. (Phase 4)", triggerType: "deadline", triggerConfig: { source: "later_phase", phase: 4 }, actionType: "later_phase", enabled: false },
]);

// ---------- event actions ----------
registerEventAction("application_ack", async (_rule, ev) => {
  const sent = await tellCandidate(ev.recordId, `application.received:${ev.recordId}`, "application_received");
  return { notifications: Array.isArray(sent) ? sent.length : 0 };
});
registerEventAction("joining_checklist", async (_rule, ev) => ({ created: await createOnboardingChecklist(ev.recordId) }));
registerEventAction("later_phase", async () => ({ skipped: "delivered in a later phase" }));

// ---------- deadline sources ----------
registerDueSource("later_phase", async () => []);

registerDueSource("interview_start", async (rule, now) => {
  const hours = ((rule.triggerConfig as { hoursBefore?: unknown }).hoursBefore as number[] | undefined)?.filter((h) => typeof h === "number" && h > 0).sort((a, b) => a - b) ?? [24, 2];
  if (!hours.length) return [];
  const db = await getDb();
  const rows = await db.select().from(schema.interviews).where(and(inArray(schema.interviews.status, ["scheduled", "rescheduled"]), gt(schema.interviews.startsAt, now), lte(schema.interviews.startsAt, new Date(+now + hours[hours.length - 1] * HOUR))));
  return rows.map((i): DueItem => {
    const h = hours.find((x) => +i.startsAt - +now <= x * HOUR)!;
    return { recordType: "interview", recordId: i.id, slot: `${i.startsAt.toISOString()}:${h}h`, run: async () => {
      const b = await applicationBundle(i.applicationId);
      const vars = { interview_date: fmtDate(i.startsAt), interview_time: fmtTime(i.startsAt), interview_mode: MODE_LABEL[i.mode as keyof typeof MODE_LABEL] ?? i.mode, meeting_link: i.meetingLink || i.location || "Details are in your portal" };
      const key = `interview.reminder:${i.id}:${i.startsAt.toISOString()}:${h}h`;
      await notify({ eventKey: key, templateKey: "interview_reminder", channels: ["email", "whatsapp"], to: { ...b.to, userId: null }, vars: { ...b.vars, ...vars, recipient_name: b.to.name }, record: { type: "application", id: i.applicationId } });
      const panel = await db.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email }).from(schema.interviewPanel).innerJoin(schema.users, eq(schema.users.id, schema.interviewPanel.userId)).where(eq(schema.interviewPanel.interviewId, i.id));
      for (const p of panel) await notify({ eventKey: key, templateKey: "interview_reminder", channels: ["in_app", "email"], to: { userId: p.id, name: p.name.split(/\s+/)[0], email: p.email }, vars: { ...b.vars, ...vars, recipient_name: p.name.split(/\s+/)[0], meeting_link: i.meetingLink || `${appUrl()}/team/candidates/${i.applicationId}/?tab=interviews` }, record: { type: "interview", id: i.id } });
      return { hoursBefore: h, panel: panel.length };
    } };
  });
});

registerDueSource("scorecard_due", async (rule, now) => {
  const c = rule.triggerConfig as { hoursAfter?: unknown; repeatDays?: unknown };
  const after = num(c.hoursAfter, 24) * HOUR, repeat = num(c.repeatDays, 3);
  const db = await getDb();
  const rows = await db.select({ s: schema.scorecards, i: schema.interviews }).from(schema.scorecards).innerJoin(schema.interviews, eq(schema.interviews.id, schema.scorecards.interviewId))
    .where(and(eq(schema.scorecards.status, "pending"), inArray(schema.interviews.status, ["scheduled", "rescheduled", "completed"]), lt(schema.interviews.endsAt, new Date(+now - after)), gt(schema.interviews.endsAt, new Date(+now - after - repeat * DAY))));
  return rows.map(({ s, i }): DueItem => ({ recordType: "scorecard", recordId: s.id, slot: day(now), run: async () => {
    const b = await applicationBundle(s.applicationId);
    await tellStaff([s.interviewerUserId], `scorecard.overdue:${s.id}:${day(now)}`, { title: `Scorecard pending: ${b.cand.name} — ${b.vac.title}`, due: new Date(+i.endsAt + after), link: `/team/candidates/${s.applicationId}/?tab=interviews`, record: { type: "scorecard", id: s.id } });
    return { interviewer: s.interviewerUserId };
  } }));
});

registerDueSource("approval_due", async (rule, now) => {
  const repeat = num((rule.triggerConfig as { repeatDays?: unknown }).repeatDays, 5);
  const db = await getDb();
  const rows = await db.select().from(schema.approvals).where(and(eq(schema.approvals.status, "pending"), lt(schema.approvals.dueAt, now), gt(schema.approvals.dueAt, new Date(+now - repeat * DAY))));
  if (!rows.length) return [];
  const admins = await superAdminIds();
  return rows.map((a): DueItem => ({ recordType: "approval", recordId: a.id, slot: day(now), run: async () => {
    const approvers = (a.ownerUserId ? [a.ownerUserId, ...admins] : admins).filter((u) => u !== a.requestedBy);
    await tellStaff(approvers, `approval.overdue:${a.id}:${day(now)}`, { title: `Overdue approval: ${a.title}`, due: a.dueAt, link: "/team/approvals/", record: { type: "approval", id: a.id } });
    await tellStaff([a.requestedBy], `approval.overdue.requester:${a.id}:${day(now)}`, { title: `Still waiting for approval: ${a.title}. The approver has been reminded.`, due: a.dueAt, link: "/team/approvals/?view=mine", record: { type: "approval", id: a.id } });
    return { reminded: approvers.length };
  } }));
});

registerDueSource("offer_expiry", async (rule, now) => {
  await expireOffers(now); // offers past their date become "expired" (a status change the system is allowed to make)
  const before = num((rule.triggerConfig as { hoursBefore?: unknown }).hoursBefore, 48) * HOUR;
  const db = await getDb();
  const rows = await db.select().from(schema.offers).where(and(eq(schema.offers.status, "sent"), gt(schema.offers.expiresAt, now), lte(schema.offers.expiresAt, new Date(+now + before))));
  return rows.map((o): DueItem => ({ recordType: "offer", recordId: o.id, slot: `v${o.version}:${o.expiresAt?.toISOString() ?? ""}`, run: async () => {
    const b = await applicationBundle(o.applicationId);
    await tellCandidate(o.applicationId, `offer.expiring:${o.id}:v${o.version}`, "signature_reminder", { offer_expiry: fmtDate(o.expiresAt), offer_link: `${appUrl()}/candidate/` });
    await tellStaff([o.createdBy, b.app.assignedTo], `offer.expiring.staff:${o.id}:v${o.version}`, { title: `Offer expires soon: ${b.cand.name} — ${o.jobTitle}`, due: o.expiresAt, link: `/team/candidates/${o.applicationId}/?tab=offer`, record: { type: "offer", id: o.id } });
    return { expiresAt: o.expiresAt };
  } }));
});

registerDueSource("kyc_pending", async (rule, now) => {
  const c = rule.triggerConfig as { afterDays?: unknown; everyDays?: unknown; maxReminders?: unknown };
  const after = num(c.afterDays, 2), every = num(c.everyDays, 2), max = num(c.maxReminders, 4);
  const db = await getDb();
  const rows = await db.select().from(schema.kycSubmissions).where(inArray(schema.kycSubmissions.status, ["requested", "needs_correction"]));
  const oldest = new Map<string, Date>();
  for (const r of rows) { const t = r.reviewedAt ?? r.createdAt; const cur = oldest.get(r.applicationId); if (!cur || t < cur) oldest.set(r.applicationId, t); }
  const items: DueItem[] = [];
  for (const [applicationId, since] of oldest) {
    const days = Math.floor((+now - +since) / DAY);
    if (days < after) continue;
    const n = Math.floor((days - after) / every) + 1;
    if (n > max) continue;
    items.push({ recordType: "application", recordId: applicationId, slot: `kyc:${since.toISOString().slice(0, 10)}:${n}`, run: async () => {
      await tellCandidate(applicationId, `kyc.reminder:${applicationId}:${since.toISOString().slice(0, 10)}:${n}`, "kyc_requested");
      if (n === max) { const b = await applicationBundle(applicationId); await tellStaff([b.app.assignedTo, ...(await panelUserIds(applicationId)).slice(0, 0)], `kyc.stalled:${applicationId}`, { title: `Joining documents still pending: ${b.cand.name}`, link: `/team/candidates/${applicationId}/?tab=documents`, record: { type: "application", id: applicationId } }); }
      return { reminder: n };
    } });
  }
  return items;
});
