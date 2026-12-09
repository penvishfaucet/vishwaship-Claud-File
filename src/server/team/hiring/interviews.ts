import "server-only";
import { and, asc, desc, eq, gte, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { authorize, can, listScope, type TeamContext } from "../authz";
import { teamAudit } from "../audit";
import { kickAutomation } from "../automation";
import type { Tx } from "../events";
import { applicationFacts } from "./applications";
import { fmtDate, fmtTime, HiringError, move, tellCandidate, tellStaff, timeline } from "./core";

export const INTERVIEW_MODES = ["video", "phone", "in_person"] as const;
export const MODE_LABEL: Record<string, string> = { video: "Video call", phone: "Phone call", in_person: "In person" };
const ist = (v: string) => { const d = new Date(`${v}:00+05:30`); return isNaN(+d) ? null : d; };

export const InterviewInput = z.object({
  title: z.string().trim().max(80).default("Interview"),
  mode: z.enum(INTERVIEW_MODES).default("video"),
  startsAt: z.string().min(10, "Choose the date and time"),
  durationMinutes: z.coerce.number().int().min(10).max(480).default(45),
  meetingLink: z.string().trim().max(300).default(""),
  location: z.string().trim().max(200).default(""),
  panel: z.array(z.string()).min(1, "Choose at least one interviewer").max(8),
  reason: z.string().trim().max(300).default(""),
});

async function interviewVars(i: { startsAt: Date; mode: string; meetingLink: string | null; location: string | null }, panel: string[]) {
  const db = await getDb();
  const names = panel.length ? (await db.select({ name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, panel))).map((u) => u.name) : [];
  return { interview_date: fmtDate(i.startsAt), interview_time: fmtTime(i.startsAt), interview_mode: MODE_LABEL[i.mode] ?? i.mode, meeting_link: i.meetingLink || i.location || "We will share this shortly", panel_names: names.join(", ") || "our team" };
}

/** Default scorecard for the department: structured criteria, 1–5 each. */
export async function scorecardTemplateFor(departmentId: string) {
  const db = await getDb();
  const [t] = await db.select().from(schema.scorecardTemplates).where(and(eq(schema.scorecardTemplates.departmentId, departmentId), eq(schema.scorecardTemplates.active, true))).orderBy(desc(schema.scorecardTemplates.createdAt)).limit(1);
  if (t) return t;
  // first use in a department: create the standard scorecard (editable later as data)
  const id = `sct_default_${departmentId}`;
  await db.insert(schema.scorecardTemplates).values({ id, departmentId, name: "Standard interview scorecard", criteria: DEFAULT_CRITERIA }).onConflictDoNothing();
  const [made] = await db.select().from(schema.scorecardTemplates).where(eq(schema.scorecardTemplates.id, id));
  return made ?? null;
}
export const DEFAULT_CRITERIA = [
  { key: "role_skills", label: "Skills for the role", help: "Can they do the work described in the job description?" },
  { key: "communication", label: "Communication", help: "Clear, honest and easy to understand." },
  { key: "ownership", label: "Ownership", help: "Takes responsibility and follows through." },
  { key: "team_fit", label: "Working with others", help: "Respectful, collaborative, open to feedback." },
];

export async function scheduleInterview(ctx: TeamContext, applicationId: string, raw: unknown): Promise<string> {
  const d = InterviewInput.parse(raw);
  const startsAt = ist(d.startsAt);
  if (!startsAt) throw new HiringError("Choose a valid date and time.");
  const db = await getDb();
  const [app] = await db.select().from(schema.applications).where(eq(schema.applications.id, applicationId));
  if (!app) throw new HiringError("Application not found.", "not_found");
  authorize(ctx, "interview", "create", await applicationFacts(app));
  if (!["shortlisted", "screening", "interviewing"].includes(app.status)) throw new HiringError("Shortlist the candidate before scheduling an interview.", "prerequisite");
  const endsAt = new Date(startsAt.getTime() + d.durationMinutes * 60_000);
  const id = newId("int");
  const tpl = await scorecardTemplateFor(app.departmentId);
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const prior = await tx.select({ round: schema.interviews.round }).from(schema.interviews).where(and(eq(schema.interviews.applicationId, applicationId), ne(schema.interviews.status, "cancelled")));
    const round = Math.max(0, ...prior.map((p) => p.round)) + 1;
    await tx.insert(schema.interviews).values({ id, applicationId, departmentId: app.departmentId, round, title: d.title || `Round ${round}`, mode: d.mode, startsAt, endsAt, meetingLink: d.meetingLink || null, location: d.location || null, createdBy: ctx.userId });
    for (const u of [...new Set(d.panel)]) {
      await tx.insert(schema.interviewPanel).values({ interviewId: id, userId: u }).onConflictDoNothing();
      await tx.insert(schema.scorecards).values({ id: newId("sc"), interviewId: id, applicationId, interviewerUserId: u, templateId: tpl?.id ?? null }).onConflictDoNothing();
    }
    await timeline(tx, { applicationId, recordType: "interview", recordId: id, event: "scheduled", actor: { id: ctx.userId, kind: "staff" }, candidateVisible: true, note: `Round ${round}` });
    await teamAudit({ actorUserId: ctx.userId, action: "interview.schedule", targetType: "interview", targetId: id, after: { round, startsAt: startsAt.toISOString(), panel: d.panel } }, tx);
    if (app.status !== "interviewing") await move(tx, { record: "application", id: applicationId, event: "interview_scheduled", actor: { id: null, kind: "system" }, applicationId, patch: { version: app.version + 1 } });
  });
  const vars = await interviewVars({ startsAt, mode: d.mode, meetingLink: d.meetingLink, location: d.location }, d.panel);
  await tellCandidate(applicationId, `interview.scheduled:${id}:${startsAt.toISOString()}`, "interview_scheduled", vars);
  await tellStaff(d.panel, `interview.panel:${id}:${startsAt.toISOString()}`, { title: `Interview on ${vars.interview_date} at ${vars.interview_time}`, due: startsAt, link: `/team/candidates/${applicationId}/?tab=interviews`, record: { type: "interview", id } });
  await kickAutomation();
  return id;
}

async function loadInterview(id: string) {
  const db = await getDb();
  const [row] = await db.select({ i: schema.interviews, app: schema.applications }).from(schema.interviews).innerJoin(schema.applications, eq(schema.applications.id, schema.interviews.applicationId)).where(eq(schema.interviews.id, id));
  if (!row) throw new HiringError("Interview not found.", "not_found");
  const panel = (await db.select().from(schema.interviewPanel).where(eq(schema.interviewPanel.interviewId, id))).map((p) => p.userId);
  return { ...row, panel };
}

export async function rescheduleInterview(ctx: TeamContext, id: string, input: { startsAt: string; durationMinutes?: number; reason: string; meetingLink?: string }) {
  const { i, app, panel } = await loadInterview(id);
  authorize(ctx, "interview", "edit", { departmentId: app.departmentId, assignedUserIds: [app.assignedTo, ...panel] });
  const startsAt = ist(input.startsAt);
  if (!startsAt) throw new HiringError("Choose a valid date and time.");
  if (!input.reason.trim()) throw new HiringError("Please give a reason for the change.", "prerequisite");
  const endsAt = new Date(startsAt.getTime() + (input.durationMinutes ?? Math.round((+i.endsAt - +i.startsAt) / 60_000)) * 60_000);
  const db = await getDb();
  await db.transaction(async (tx) => {
    await move(tx as unknown as Tx, { record: "interview", id, event: "reschedule", actor: { id: ctx.userId, kind: "staff" }, applicationId: i.applicationId, reason: input.reason, candidateVisible: true,
      patch: { startsAt, endsAt, rescheduleCount: i.rescheduleCount + 1, rescheduleReason: input.reason.trim(), ...(input.meetingLink ? { meetingLink: input.meetingLink } : {}) } });
  });
  const vars = await interviewVars({ startsAt, mode: i.mode, meetingLink: input.meetingLink || i.meetingLink, location: i.location }, panel);
  // the new start time is part of the event key, so the candidate and panel are told about each change exactly once
  await tellCandidate(i.applicationId, `interview.rescheduled:${id}:${startsAt.toISOString()}`, "interview_rescheduled", vars);
  await tellStaff(panel, `interview.panel:${id}:${startsAt.toISOString()}`, { title: `Interview moved to ${vars.interview_date} at ${vars.interview_time}`, due: startsAt, link: `/team/candidates/${i.applicationId}/?tab=interviews`, record: { type: "interview", id } });
  await kickAutomation();
}

export async function interviewOutcome(ctx: TeamContext, id: string, event: "complete" | "no_show" | "cancel", reason = "") {
  const { i, app, panel } = await loadInterview(id);
  authorize(ctx, "interview", "edit", { departmentId: app.departmentId, assignedUserIds: [app.assignedTo, ...panel] });
  if (event === "cancel" && !reason.trim()) throw new HiringError("Please give a reason.", "prerequisite");
  const db = await getDb();
  await db.transaction(async (tx) => {
    await move(tx as unknown as Tx, { record: "interview", id, event, actor: { id: ctx.userId, kind: "staff" }, applicationId: i.applicationId, reason: reason || null, candidateVisible: event === "cancel" });
  });
  await kickAutomation();
}

export const RECOMMENDATIONS = ["strong_yes", "yes", "no", "strong_no"] as const;
export const RECOMMENDATION_LABEL: Record<string, string> = { strong_yes: "Strong yes", yes: "Yes", no: "No", strong_no: "Strong no" };

/** A panel member submits their own scorecard. Only the assigned interviewer can fill it; nobody fills another's. */
export async function submitScorecard(ctx: TeamContext, interviewId: string, input: { ratings: Array<{ key: string; score: number; note?: string }>; recommendation: string; comments: string }) {
  const { i, app, panel } = await loadInterview(interviewId);
  if (!panel.includes(ctx.userId)) throw new HiringError("Only a panel member can fill this scorecard.", "prerequisite");
  authorize(ctx, "scorecard", "create", { departmentId: app.departmentId, assignedUserIds: panel });
  if (!(RECOMMENDATIONS as readonly string[]).includes(input.recommendation)) throw new HiringError("Choose your recommendation.");
  if (input.ratings.some((r) => !Number.isInteger(r.score) || r.score < 1 || r.score > 5)) throw new HiringError("Each rating must be from 1 to 5.");
  const db = await getDb();
  await db.transaction(async (tx) => {
    const done = await tx.update(schema.scorecards).set({ status: "submitted", ratings: input.ratings, recommendation: input.recommendation, comments: input.comments.trim().slice(0, 4000), submittedAt: new Date() })
      .where(and(eq(schema.scorecards.interviewId, interviewId), eq(schema.scorecards.interviewerUserId, ctx.userId))).returning({ id: schema.scorecards.id });
    if (!done.length) throw new HiringError("Scorecard not found.", "not_found");
    await timeline(tx as unknown as Tx, { applicationId: i.applicationId, recordType: "scorecard", recordId: done[0].id, event: "scorecard_submitted", actor: { id: ctx.userId, kind: "staff" } });
    await teamAudit({ actorUserId: ctx.userId, action: "scorecard.submit", targetType: "scorecard", targetId: done[0].id, after: { recommendation: input.recommendation } }, tx);
  });
}

/** The final HR decision. "recommend" selects the candidate; "reject" must go through the reject action (separate messages). */
export async function recordDecision(ctx: TeamContext, applicationId: string, decision: "recommend" | "hold", summary: string) {
  if (summary.trim().length < 10) throw new HiringError("Write a short summary of the decision (at least 10 characters).", "prerequisite");
  const db = await getDb();
  const [app] = await db.select().from(schema.applications).where(eq(schema.applications.id, applicationId));
  if (!app) throw new HiringError("Application not found.", "not_found");
  authorize(ctx, "decision", "create", await applicationFacts(app));
  const done = await db.select({ id: schema.interviews.id }).from(schema.interviews).where(and(eq(schema.interviews.applicationId, applicationId), eq(schema.interviews.status, "completed")));
  if (!done.length) throw new HiringError("At least one interview must be completed before the final decision.", "prerequisite");
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.insert(schema.hiringDecisions).values({ id: newId("dec"), applicationId, decision, summary: summary.trim(), decidedBy: ctx.userId })
      .onConflictDoUpdate({ target: schema.hiringDecisions.applicationId, set: { decision, summary: summary.trim(), decidedBy: ctx.userId, decidedAt: new Date() } });
    await teamAudit({ actorUserId: ctx.userId, action: "decision.record", targetType: "application", targetId: applicationId, after: { decision } }, tx);
    if (decision === "recommend") await move(tx, { record: "application", id: applicationId, event: "select", actor: { id: ctx.userId, kind: "staff" }, applicationId, candidateVisible: true, patch: { version: app.version + 1 } });
    else await move(tx, { record: "application", id: applicationId, event: "hold", actor: { id: ctx.userId, kind: "staff" }, applicationId, reason: summary.trim(), patch: { version: app.version + 1 } });
  });
  await kickAutomation();
}

export async function interviewsForApplication(ctx: TeamContext, app: { id: string; departmentId: string; assignedTo: string | null }) {
  const facts = await applicationFacts(app);
  if (!can(ctx, "interview", "view", facts)) return null;
  const db = await getDb();
  const list = await db.select().from(schema.interviews).where(eq(schema.interviews.applicationId, app.id)).orderBy(asc(schema.interviews.round), asc(schema.interviews.startsAt));
  if (!list.length) return [];
  const panel = await db.select({ p: schema.interviewPanel, name: schema.users.name }).from(schema.interviewPanel).innerJoin(schema.users, eq(schema.users.id, schema.interviewPanel.userId)).where(inArray(schema.interviewPanel.interviewId, list.map((l) => l.id)));
  const cards = await db.select().from(schema.scorecards).where(inArray(schema.scorecards.interviewId, list.map((l) => l.id)));
  // an interviewer sees only their own scorecard unless they may view scorecards more widely
  const wide = can(ctx, "scorecard", "view", { departmentId: app.departmentId }) && listScope(ctx, "scorecard").all || listScope(ctx, "scorecard").departmentIds.includes(app.departmentId);
  return list.map((i) => ({
    ...i, panel: panel.filter((p) => p.p.interviewId === i.id).map((p) => ({ userId: p.p.userId, name: p.name })),
    scorecards: cards.filter((c) => c.interviewId === i.id).map((c) => (wide || c.interviewerUserId === ctx.userId ? { ...c, hidden: false } : { id: c.id, interviewerUserId: c.interviewerUserId, status: c.status, hidden: true as const })),
  }));
}

/** Upcoming interviews the person may see (dashboard and Interviews page). */
export async function upcomingInterviews(ctx: TeamContext, f: { departmentId?: string; days?: number } = {}) {
  const sc = listScope(ctx, "interview");
  if (sc.none) return [];
  const db = await getDb();
  const from = new Date(Date.now() - 3 * 3600_000);
  const rows = await db.select({ i: schema.interviews, app: schema.applications, cand: schema.candidates, vac: schema.vacancies }).from(schema.interviews)
    .innerJoin(schema.applications, eq(schema.applications.id, schema.interviews.applicationId))
    .innerJoin(schema.candidates, eq(schema.candidates.id, schema.applications.candidateId))
    .innerJoin(schema.vacancies, eq(schema.vacancies.id, schema.applications.vacancyId))
    .where(and(gte(schema.interviews.startsAt, from), inArray(schema.interviews.status, ["scheduled", "rescheduled"]), f.departmentId ? eq(schema.interviews.departmentId, f.departmentId) : undefined))
    .orderBy(asc(schema.interviews.startsAt)).limit(200);
  if (!rows.length) return [];
  const panel = await db.select({ p: schema.interviewPanel, name: schema.users.name }).from(schema.interviewPanel).innerJoin(schema.users, eq(schema.users.id, schema.interviewPanel.userId)).where(inArray(schema.interviewPanel.interviewId, rows.map((r) => r.i.id)));
  const cards = await db.select().from(schema.scorecards).where(inArray(schema.scorecards.interviewId, rows.map((r) => r.i.id)));
  return rows.map((r) => ({ ...r, panel: panel.filter((p) => p.p.interviewId === r.i.id).map((p) => ({ userId: p.p.userId, name: p.name })), scorecardsDone: cards.filter((c) => c.interviewId === r.i.id && c.status === "submitted").length, scorecardsTotal: cards.filter((c) => c.interviewId === r.i.id).length }))
    .filter((r) => sc.all || sc.departmentIds.includes(r.i.departmentId) || (sc.assigned && (r.app.assignedTo === ctx.userId || r.panel.some((p) => p.userId === ctx.userId))));
}

/** What the candidate may know about their interviews: time, mode, link. No scorecards, no panel comments. */
export async function candidateInterviews(applicationId: string) {
  const db = await getDb();
  const list = await db.select().from(schema.interviews).where(and(eq(schema.interviews.applicationId, applicationId), ne(schema.interviews.status, "cancelled"))).orderBy(asc(schema.interviews.startsAt));
  return list.map((i) => ({ id: i.id, round: i.round, title: i.title, mode: i.mode, startsAt: i.startsAt, endsAt: i.endsAt, meetingLink: i.meetingLink, location: i.location, status: i.status }));
}
