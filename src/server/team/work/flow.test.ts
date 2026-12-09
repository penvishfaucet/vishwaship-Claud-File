import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";

/**
 * Phase 2 acceptance scenarios (daily work), run through the real services on an in-memory database with every
 * migration applied. All people and data are synthetic. Nothing is sent: delivery mode is the mock.
 */
vi.setConfig({ testTimeout: 30_000 });
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("server-only", () => ({}));

const { loadTeamContext, recordStepUp, Forbidden, StepUpRequired, can } = await import("@/server/team/authz");
const { decideApproval, approvalQueue, ApprovalError } = await import("@/server/team/approvals");
const { automationTick, runDueRules, automationHealth } = await import("@/server/team/automation");
const ORG = await import("@/server/team/org");
const R = await import("@/server/team/hiring/requisitions");
const { renderLetterPdf } = await import("@/server/team/hiring/offer-pdf");
const C = await import("@/server/team/work/core");
const T = await import("@/server/team/work/tasks");
const CALLS = await import("@/server/team/work/calls");
const ATT = await import("@/server/team/work/attendance");
const LV = await import("@/server/team/work/leave");
const SS = await import("@/server/team/work/selfservice");
const ST = await import("@/server/team/work/staffing");
const M = await import("@/server/team/work/manager");
const ONB = await import("@/server/team/work/onboarding");
type Ctx = NonNullable<Awaited<ReturnType<typeof loadTeamContext>>>;

const U = { admin: "u_admin", admin2: "u_admin2", hrm: "u_hrm", hrs: "u_hrs", salesMgr: "u_sales_mgr", mktMgr: "u_mkt_mgr", s1: "u_s1", s2: "u_s2", m1: "u_m1", fin: "u_fin" };
const dep: Record<string, string> = {};
const ctx = async (userId: string): Promise<Ctx> => {
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
  const c = await loadTeamContext({ userId, sessionId: `s-${userId}`, name: u.name, email: u.email, role: u.staffRole });
  if (!c) throw new Error(`no context for ${userId}`);
  return c;
};
const pending = async (recordType: string, recordId: string) => (await db.select().from(schema.approvals).where(and(eq(schema.approvals.recordType, recordType), eq(schema.approvals.recordId, recordId), eq(schema.approvals.status, "pending"))))[0];
const notes = async (prefix: string) => db.select().from(schema.teamNotifications).where(like(schema.teamNotifications.eventKey, `${prefix}%`));
const pdfFile = async (label: string) => new File([new Uint8Array(await renderLetterPdf({ title: label, body: `SYNTHETIC ${label}`, footer: "synthetic" }))], `${label}.pdf`, { type: "application/pdf" });
const today = C.istDay(new Date());
/** A working day well in the future, so tests do not depend on what day they run. */
const nextMonday = (() => { let d = C.addDays(today, 7); while (C.weekday(d) !== 1) d = C.addDays(d, 1); return d; })();

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [k, id] of Object.entries(U)) await db.insert(schema.users).values({ id, kind: "staff", name: `Test ${k}`, email: `${k}@example.test`, staffRole: null });
  for (const d of await db.select().from(schema.departments)) dep[d.key] = d.id;
  const roles = await db.select().from(schema.teamRoles);
  for (const u of [U.admin, U.admin2]) await db.insert(schema.teamUserRoles).values({ id: `tur_${u}`, userId: u, roleId: roles.find((r) => r.key === "super_admin")!.id });
  const admin = await ctx(U.admin);
  await recordStepUp(admin, "totp");
  await ORG.assignRole(admin, { userId: U.hrm, roleKey: "hr_manager", departmentId: dep.hr, reason: "test" });
  await ORG.assignRole(admin, { userId: U.hrs, roleKey: "hr_staff", departmentId: dep.hr, reason: "test" });
  await ORG.assignRole(admin, { userId: U.fin, roleKey: "finance_manager", departmentId: dep.finance, reason: "test" });
  await ORG.appointManager(admin, { departmentId: dep.sales, userId: U.salesMgr, reason: "test" });
  await ORG.appointManager(admin, { departmentId: dep.marketing, userId: U.mktMgr, reason: "test" });
  for (const u of [U.s1, U.s2]) await ORG.assignRole(admin, { userId: u, roleKey: "department_staff", departmentId: dep.sales, reason: "test" });
  await ORG.assignRole(admin, { userId: U.m1, roleKey: "department_staff", departmentId: dep.marketing, reason: "test" });
}, 120_000);

describe("permissions for daily work", () => {
  it("gives every team member their own work only, and managers their department", async () => {
    const s1 = await ctx(U.s1), mgr = await ctx(U.salesMgr);
    expect(can(s1, "task", "view")).toBe(true);
    expect(can(s1, "team", "view")).toBe(false);
    expect(can(s1, "task", "assign")).toBe(false);
    expect(can(s1, "payslip", "create")).toBe(false);
    expect(can(mgr, "task", "assign", { departmentId: dep.sales })).toBe(true);
    expect(can(mgr, "task", "assign", { departmentId: dep.marketing })).toBe(false);
    expect((await C.members([dep.sales])).map((m) => m.userId).sort()).toEqual([U.s1, U.s2, U.salesMgr].sort());
    expect((await C.memberOf(U.s1))!.managerUserId).toBe(U.salesMgr);
    expect((await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, "team_permission_defaults_v2"))).length).toBe(1);
  });
});

describe("tasks", () => {
  let taskId = "";
  it("a manager assigns inside the team only; other departments cannot see the task", async () => {
    const mgr = await ctx(U.salesMgr), s1 = await ctx(U.s1);
    await expect(T.createTask(s1, { title: "For someone else", ownerUserId: U.s2 })).rejects.toThrow(/own team/);
    await expect(T.createTask(mgr, { title: "Other department", ownerUserId: U.m1 })).rejects.toThrow(/own team/);
    taskId = await T.createTask(mgr, { title: "Call back five leads", ownerUserId: U.s1, priority: "high", dueDay: nextMonday, checklist: "Call lead A\nCall lead B" });
    expect((await notes(`task.assigned:${taskId}`)).length).toBeGreaterThan(0);
    await expect(T.getTask(await ctx(U.mktMgr), taskId)).rejects.toBeInstanceOf(Forbidden);
    await expect(T.getTask(await ctx(U.s2), taskId)).rejects.toBeInstanceOf(Forbidden); // a colleague, not the owner
    expect((await T.getTask(s1, taskId)).checklist.length).toBe(2);
    expect((await T.listTasks(await ctx(U.mktMgr), {})).some((t) => t.id === taskId)).toBe(false);
    expect((await T.listTasks(mgr, { view: "team" })).some((t) => t.id === taskId)).toBe(true);
    const own = await T.createTask(s1, { title: "My own note" });
    expect((await T.getTask(s1, own)).task.ownerUserId).toBe(U.s1);
  });

  it("cannot be marked done until the checklist is finished; comments and files stay on the task", async () => {
    const s1 = await ctx(U.s1);
    await expect(T.setTaskStatus(s1, taskId, "done")).rejects.toThrow(/checklist/);
    const d = await T.getTask(s1, taskId);
    for (const c of d.checklist) await T.toggleChecklistItem(s1, c.id, true);
    await T.addTaskComment(s1, taskId, "Both leads called.");
    await T.addTaskAttachment(s1, taskId, await pdfFile("call-notes"));
    await expect(T.taskAttachmentLink(await ctx(U.m1), (await T.getTask(s1, taskId)).attachments[0].id)).rejects.toBeInstanceOf(Forbidden);
    await expect(T.setTaskStatus(await ctx(U.s2), taskId, "done")).rejects.toBeInstanceOf(Forbidden);
    await T.setTaskStatus(s1, taskId, "done");
    const after = await T.getTask(s1, taskId);
    expect(after.task.status).toBe("done"); expect(after.task.completedBy).toBe(U.s1);
    expect(after.comments.some((c) => c.kind === "comment")).toBe(true);
  });

  it("handover needs a note, stays inside the team, and is recorded", async () => {
    const mgr = await ctx(U.salesMgr), s1 = await ctx(U.s1);
    const id = await T.createTask(mgr, { title: "Weekly pipeline sheet", ownerUserId: U.s1 });
    await expect(T.handoverTask(s1, id, { toUserId: U.s2, note: "" })).rejects.toThrow(/handover note/);
    await expect(T.handoverTask(s1, id, { toUserId: U.m1, note: "please take over" })).rejects.toThrow(/own team/);
    await T.handoverTask(s1, id, { toUserId: U.s2, note: "Rows 1-20 are done. Rows 21-40 are left." });
    const d = await T.getTask(await ctx(U.s2), id);
    expect(d.task.ownerUserId).toBe(U.s2);
    expect(d.comments.some((c) => c.kind === "handover" && /Rows 21-40/.test(c.body))).toBe(true);
    expect((await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "task.handover"), eq(schema.auditLog.targetId, id)))).length).toBe(1);
    await expect(T.getTask(s1, id)).rejects.toBeInstanceOf(Forbidden); // no longer theirs
  });

  it("round-robin gives work to whoever is free and has the least open work", async () => {
    const mgr = await ctx(U.salesMgr);
    await db.delete(schema.tasks);
    const owners: string[] = [];
    for (let i = 0; i < 4; i++) { const id = await T.createTask(mgr, { title: `Auto ${i}`, autoAssign: true, departmentId: dep.sales }); owners.push((await db.select().from(schema.tasks).where(eq(schema.tasks.id, id)))[0].ownerUserId!); }
    expect(owners.filter((o) => o === U.s1).length).toBe(2); expect(owners.filter((o) => o === U.s2).length).toBe(2); // the manager is not in the pool
    await expect(T.createTask(await ctx(U.mktMgr), { title: "Not my team", autoAssign: true, departmentId: dep.sales })).rejects.toThrow(/own team/);
  });
});

describe("leave and attendance", () => {
  const d1 = nextMonday, d2 = C.addDays(nextMonday, 1);
  it("check-in and check-out are once a day", async () => {
    const s1 = await ctx(U.s1);
    const start = new Date(), late = +C.istAt(today, 23, 59) - +start < 9 * 3600_000; // after 3 PM, nine hours later is tomorrow
    await ATT.checkIn(s1, late ? C.istAt(today, 9, 30) : start);
    await expect(ATT.checkIn(s1)).rejects.toThrow(/already checked in/);
    const out = await ATT.checkOut(s1, late ? C.istAt(today, 18, 30) : new Date(+start + 9 * 3600_000));
    expect(out.halfDay).toBe(false);
    await expect(ATT.checkOut(s1)).rejects.toThrow(/already checked out/);
    await expect(ATT.correctAttendance(await ctx(U.salesMgr), { userId: U.s1, day: today, status: "absent", note: "x" })).rejects.toBeInstanceOf(Forbidden); // managers see, HR corrects
    await ATT.correctAttendance(await ctx(U.hrm), { userId: U.s2, day: today, status: "present", note: "Forgot to check in; confirmed by manager" });
    await expect(ATT.correctAttendance(await ctx(U.hrm), { userId: U.hrm, day: today, status: "present", note: "mine" })).rejects.toThrow(/own attendance/);
  });

  it("leave goes to the manager, nobody approves their own, and approval updates balance and attendance", async () => {
    const s1 = await ctx(U.s1);
    const r = await LV.requestLeave(s1, { leaveType: "casual", fromDay: d1, toDay: d2, reason: "Family function" });
    expect(r.exception).toBeNull();
    const a = await pending("leave_request", r.id);
    expect(a.ownerUserId).toBe(U.salesMgr);
    await expect(LV.requestLeave(s1, { leaveType: "casual", fromDay: d2, reason: "again" })).rejects.toThrow(/already have leave/);
    await expect(decideApproval(s1, a.id, "approved", null)).rejects.toBeInstanceOf(ApprovalError);
    await expect(decideApproval(await ctx(U.mktMgr), a.id, "approved", null)).rejects.toBeInstanceOf(ApprovalError);
    await decideApproval(await ctx(U.salesMgr), a.id, "approved", null);
    expect((await LV.myLeave(U.s1))[0].status).toBe("approved");
    expect((await LV.leaveBalances(U.s1, Number(d1.slice(0, 4)))).find((b) => b.key === "casual")!.left).toBe(10);
    const att = await db.select().from(schema.attendanceDays).where(and(eq(schema.attendanceDays.userId, U.s1), eq(schema.attendanceDays.status, "leave")));
    expect(att.map((x) => x.day).sort()).toEqual([d1, d2]);
    await automationTick();
    expect((await notes(`leave.decided:${r.id}`)).length).toBeGreaterThan(0);
    await expect(ATT.checkIn(s1, C.istAt(d1, 10))).rejects.toThrow(/approved leave/);
  });

  it("a person on approved leave is skipped by round-robin", async () => {
    const mgr = await ctx(U.salesMgr);
    for (let i = 0; i < 3; i++) {
      const id = await T.createTask(mgr, { title: `While s1 is away ${i}`, autoAssign: true, departmentId: dep.sales, dueDay: d1 });
      expect((await db.select().from(schema.tasks).where(eq(schema.tasks.id, id)))[0].ownerUserId).toBe(U.s2);
    }
  });

  it("leave outside the manager's limit is an exception that only HR decides", async () => {
    const s2 = await ctx(U.s2);
    const from = C.addDays(nextMonday, 14), to = C.addDays(nextMonday, 22); // 8 working days
    const r = await LV.requestLeave(s2, { leaveType: "casual", fromDay: from, toDay: to, reason: "Travel" });
    expect(r.exception).toMatch(/longer than 5 working days/);
    const a = await pending("leave_request", r.id);
    expect(a.ownerUserId).toBeNull(); expect(a.ownerRole).toBe("hr_manager");
    await expect(decideApproval(await ctx(U.salesMgr), a.id, "approved", null)).rejects.toBeInstanceOf(ApprovalError);
    await decideApproval(await ctx(U.hrm), a.id, "rejected", "Month-end closing. Please pick other dates.");
    expect((await LV.myLeave(U.s2))[0].status).toBe("rejected");
    expect((await db.select().from(schema.attendanceDays).where(and(eq(schema.attendanceDays.userId, U.s2), eq(schema.attendanceDays.status, "leave")))).length).toBe(0);
    // a manager has no manager above them here, so their own leave also goes to HR
    const m = await LV.requestLeave(await ctx(U.salesMgr), { leaveType: "sick", fromDay: nextMonday, reason: "Fever" });
    expect(m.exception).toMatch(/no manager/);
    const own = await LV.requestLeave(await ctx(U.s2), { leaveType: "casual", fromDay: C.addDays(nextMonday, 3), halfDay: true, reason: "Bank work" });
    await LV.cancelLeave(await ctx(U.s2), own.id);
    expect(await pending("leave_request", own.id)).toBeUndefined();
  });

  it("flags a missed day only for people who were already using attendance, never for a new joiner", async () => {
    const people = await C.members([dep.sales]);
    const wed = C.addDays(nextMonday, 2), thu = C.addDays(nextMonday, 3);
    // on Thursday noon: s1 checked in today (first test) but has nothing for Wednesday -> flagged; nobody else has ever used attendance before Wednesday except s2 (HR correction today)
    const ex = await ATT.attendanceExceptions(people, C.istAt(thu, 12));
    expect(ex.filter((e) => e.issue === "absent").map((e) => e.userId).sort()).toEqual([U.s1, U.s2].sort());
    expect(ex.filter((e) => e.issue === "absent").every((e) => e.day === wed)).toBe(true);
    expect(ex.some((e) => e.userId === U.salesMgr && e.issue === "absent")).toBe(false); // has never checked in: no false alarm
    expect(ex.filter((e) => e.issue === "not_checked_in").length).toBe(3); // after 11 AM, nobody has checked in that Thursday
    expect((await ATT.attendanceExceptions(people, C.istAt(thu, 9))).some((e) => e.issue === "not_checked_in")).toBe(false); // too early to say
  });

  it("approved attendance and leave reach Finance, and only Finance or HR", async () => {
    const month = d1.slice(0, 7);
    const rows = await ATT.payrollInputs(await ctx(U.fin), month, C.istAt(C.addDays(d2, 1), 20));
    expect(rows.find((r) => r.userId === U.s1)!.paidLeave).toBeGreaterThanOrEqual(1);
    expect(rows.find((r) => r.userId === U.s1)!.employeeCode).toMatch(/^VS-/);
    await expect(ATT.payrollInputs(await ctx(U.s1), month)).rejects.toBeInstanceOf(Forbidden);
    await expect(ATT.payrollInputs(await ctx(U.salesMgr), month)).rejects.toBeInstanceOf(Forbidden);
  });
});

describe("calls and follow-ups", () => {
  let callId = "";
  it("prospect calls go to Sales, candidate calls to HR, and each person sees only their own", async () => {
    const mgr = await ctx(U.salesMgr);
    callId = await CALLS.scheduleCall(mgr, { kind: "prospect", subject: "Rates for 500 parcels a month", contactName: "Synthetic Traders", assigneeUserId: U.s1, day: nextMonday, time: "11:30" });
    await expect(CALLS.scheduleCall(await ctx(U.mktMgr), { kind: "prospect", subject: "x", assigneeUserId: U.m1, day: nextMonday })).rejects.toThrow(/Sales team/);
    await expect(CALLS.scheduleCall(mgr, { kind: "candidate", subject: "x", assigneeUserId: U.s1, day: nextMonday })).rejects.toThrow(/HR team/);
    await expect(CALLS.scheduleCall(await ctx(U.s1), { kind: "general", subject: "x", assigneeUserId: U.s2, day: nextMonday })).rejects.toThrow(/own team/);
    const hrCall = await CALLS.scheduleCall(await ctx(U.hrm), { kind: "candidate", subject: "Interview slot", contactName: "Synthetic Candidate", assigneeUserId: U.hrs, day: nextMonday });
    expect((await CALLS.listCalls(await ctx(U.s1), {})).map((c) => c.id)).toEqual([callId]);
    expect((await CALLS.listCalls(await ctx(U.s2), {})).length).toBe(0);
    expect((await CALLS.listCalls(await ctx(U.hrs), {})).map((c) => c.id)).toEqual([hrCall]);
    expect((await CALLS.listCalls(mgr, { view: "team" })).some((c) => c.id === hrCall)).toBe(false);
  });

  it("an outcome of 'no answer' creates the next follow-up by itself, exactly once", async () => {
    await expect(CALLS.completeCall(await ctx(U.s2), callId, { outcome: "connected" })).rejects.toBeInstanceOf(Forbidden);
    const s1 = await ctx(U.s1);
    const r = await CALLS.completeCall(s1, callId, { outcome: "no_answer", notes: "Rang out" });
    expect(r.followUpId).toBeTruthy();
    const [f] = await db.select().from(schema.calls).where(eq(schema.calls.id, r.followUpId!));
    expect(f.parentCallId).toBe(callId); expect(f.assigneeUserId).toBe(U.s1); expect(f.status).toBe("scheduled");
    expect(+f.scheduledAt).toBeGreaterThan(Date.now()); expect(C.isWorkingDay(C.istDay(f.scheduledAt))).toBe(true);
    await expect(CALLS.completeCall(s1, callId, { outcome: "connected" })).rejects.toThrow(/already closed/);
    expect((await db.select().from(schema.calls).where(eq(schema.calls.parentCallId, callId))).length).toBe(1);
    const done = await CALLS.completeCall(s1, f.id, { outcome: "converted" });
    expect(done.followUpId).toBeNull(); // a final outcome creates no follow-up unless a date is given
  });
});

describe("recurring tasks, escalation and digests (automation)", () => {
  it("creates each person's repeating task once per period and never twice", async () => {
    const mgr = await ctx(U.salesMgr);
    await expect(T.saveTaskTemplate(mgr, { title: "x", departmentId: dep.marketing, recurrence: "daily" })).rejects.toThrow(/own team/);
    const each = await T.saveTaskTemplate(mgr, { title: "Update the lead sheet", departmentId: dep.sales, roleKey: "department_staff", recurrence: "daily", dueHour: 18, checklist: "Open sheet\nUpdate status" });
    const rr = await T.saveTaskTemplate(mgr, { title: "Weekly courier rate check", departmentId: dep.sales, roleKey: "department_staff", recurrence: "weekly", weekday: 2, assignMode: "round_robin" });
    const tue = C.addDays(nextMonday, 1), wed = C.addDays(nextMonday, 2);
    expect((await runDueRules(C.istAt(tue, 5))).runs).toBeGreaterThanOrEqual(0); // before 6 AM: nothing yet
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.templateId, each))).length).toBe(0);
    await runDueRules(C.istAt(tue, 7));
    await runDueRules(C.istAt(tue, 8)); // a second round the same day changes nothing
    const made = await db.select().from(schema.tasks).where(eq(schema.tasks.templateId, each));
    expect(made.map((t) => t.ownerUserId)).toEqual([U.s2]); // s1 is on approved leave that Tuesday
    expect((await db.select().from(schema.taskChecklistItems).where(eq(schema.taskChecklistItems.taskId, made[0].id))).length).toBe(2);
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.templateId, rr))).length).toBe(1);
    await runDueRules(C.istAt(wed, 7));
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.templateId, each))).length).toBe(3); // Wednesday: both people
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.templateId, rr))).length).toBe(1); // weekly: still one
    expect((await T.runTemplate((await db.select().from(schema.taskTemplates).where(eq(schema.taskTemplates.id, each)))[0], wed)).created).toBe(0);
    await T.setTemplateActive(mgr, each, false);
    await runDueRules(C.istAt(C.addDays(wed, 1), 7));
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.templateId, each))).length).toBe(3); // paused
  });

  it("escalates an overdue task to the owner and the manager once a day", async () => {
    const mgr = await ctx(U.salesMgr);
    await db.delete(schema.tasks);
    const id = await T.createTask(mgr, { title: "Send the signed rate card", ownerUserId: U.s2, dueDay: C.addDays(today, -1) });
    const now = new Date();
    await runDueRules(now); await runDueRules(new Date(+now + 60_000));
    const [t] = await db.select().from(schema.tasks).where(eq(schema.tasks.id, id));
    expect(t.escalationCount).toBe(1);
    expect((await notes(`task.overdue:${id}`)).some((n) => n.recipientUserId === U.s2)).toBe(true);
    expect((await notes(`task.overdue.manager:${id}`)).some((n) => n.recipientUserId === U.salesMgr)).toBe(true);
    expect((await T.listTasks(mgr, { view: "team", status: "late" })).map((x) => x.id)).toEqual([id]);
    expect((await M.managerOverview(mgr)).slaBreaches.map((x) => x.id)).toEqual([id]);
  });

  it("sends each manager one morning digest and one end-of-day summary", async () => {
    const day = C.addDays(nextMonday, 3);
    await runDueRules(C.istAt(day, 9, 30)); await runDueRules(C.istAt(day, 10));
    let rows = await db.select().from(schema.teamDigests).where(and(eq(schema.teamDigests.userId, U.salesMgr), eq(schema.teamDigests.day, day)));
    expect(rows.map((r) => r.kind)).toEqual(["morning"]);
    await runDueRules(C.istAt(day, 19, 30)); await runDueRules(C.istAt(day, 20));
    rows = await db.select().from(schema.teamDigests).where(and(eq(schema.teamDigests.userId, U.salesMgr), eq(schema.teamDigests.day, day)));
    expect(rows.map((r) => r.kind).sort()).toEqual(["evening", "morning"]);
    expect((rows[0].summary as { teamSize: number }).teamSize).toBe(2);
    expect((await db.select().from(schema.teamDigests).where(eq(schema.teamDigests.userId, U.s1))).length).toBe(0); // not a manager
    expect((await notes(`digest:${U.salesMgr}:morning:${day}`)).length).toBeGreaterThan(0);
  });
});

describe("self-service", () => {
  it("requests go to HR; payslips are visible only to the person and authorised Finance", async () => {
    const s1 = await ctx(U.s1);
    const req = await SS.createRequest(s1, { kind: "letter", subject: "Address proof letter" });
    expect((await SS.allRequests(await ctx(U.s2))).length).toBe(0);
    expect((await SS.allRequests(await ctx(U.hrs))).some((r) => r.id === req)).toBe(true);
    await expect(SS.handleRequest(await ctx(U.salesMgr), req, { status: "done", response: "ok" })).rejects.toThrow(/Only HR/);
    await SS.handleRequest(await ctx(U.hrs), req, { status: "done", response: "Letter is on your desk." });
    expect((await SS.myRequests(U.s1))[0].response).toMatch(/desk/);

    const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.userId, U.s1));
    const fin = await ctx(U.fin);
    await expect(SS.uploadPayslip(fin, { employeeId: emp.id, period: "2026-11", file: await pdfFile("payslip") })).rejects.toThrow(/salary access/);
    await ORG.grantField(await ctx(U.admin), { userId: U.fin, field: "salary", reason: "runs payroll" });
    const fin2 = await ctx(U.fin);
    await expect(SS.uploadPayslip(fin2, { employeeId: emp.id, period: "2026-11", file: await pdfFile("payslip") })).rejects.toBeInstanceOf(StepUpRequired);
    await recordStepUp(fin2, "totp");
    await SS.uploadPayslip(fin2, { employeeId: emp.id, period: "2026-11", file: await pdfFile("payslip") });
    await SS.uploadPayslip(fin2, { employeeId: emp.id, period: "2026-11", file: await pdfFile("payslip-fixed") }); // replaces, does not duplicate
    const mine = await SS.myPayslips(U.s1);
    expect(mine.length).toBe(1);
    expect(await SS.payslipLink(s1, mine[0].id)).toMatch(/^\/api\/team\/files\//);
    await expect(SS.payslipLink(await ctx(U.s2), mine[0].id)).rejects.toBeInstanceOf(Forbidden);
    await expect(SS.payslipLink(await ctx(U.salesMgr), mine[0].id)).rejects.toBeInstanceOf(Forbidden);
    await expect(SS.payslipLink(await ctx(U.hrm), mine[0].id)).rejects.toBeInstanceOf(Forbidden);
    await SS.payslipLink(fin2, mine[0].id);
    expect((await db.select().from(schema.teamSensitiveViews).where(eq(schema.teamSensitiveViews.recordId, mine[0].id))).length).toBe(1);
    expect((await SS.myPayslips(U.s2)).length).toBe(0);
  });

  it("announcements reach the right people", async () => {
    await expect(SS.publishAnnouncement(await ctx(U.salesMgr), { title: "All hands", body: "x" })).rejects.toThrow(/your team/);
    await SS.publishAnnouncement(await ctx(U.salesMgr), { title: "Sales target", body: "500 parcels this week", departmentId: dep.sales });
    await SS.publishAnnouncement(await ctx(U.hrm), { title: "Office closed on Sunday", body: "As usual." });
    expect((await SS.visibleAnnouncements(await ctx(U.s1))).map((a) => a.title).sort()).toEqual(["Office closed on Sunday", "Sales target"]);
    expect((await SS.visibleAnnouncements(await ctx(U.m1))).map((a) => a.title)).toEqual(["Office closed on Sunday"]);
    await expect(SS.publishAnnouncement(await ctx(U.s1), { title: "x", body: "y", departmentId: dep.sales })).rejects.toThrow();
  });
});

describe("Add Staff", () => {
  it("a transfer changes nothing until HR accepts and the Super Admin approves", async () => {
    const mgr = await ctx(U.salesMgr);
    const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.userId, U.m1));
    await expect(ST.createStaffingRequest(mgr, { kind: "transfer", departmentId: dep.marketing, employeeId: emp.id, roleTitle: "x", reason: "x" })).rejects.toBeInstanceOf(Forbidden);
    const id = await ST.createStaffingRequest(mgr, { kind: "transfer", departmentId: dep.sales, employeeId: emp.id, roleTitle: "Sales Executive", requestedRoleKey: "super_admin", reason: "Sales is two people short" });
    expect((await db.select().from(schema.staffingRequests).where(eq(schema.staffingRequests.id, id)))[0].requestedRoleKey).toBe("department_staff"); // a manager cannot ask for a powerful role
    await expect(ST.createStaffingRequest(mgr, { kind: "transfer", departmentId: dep.sales, employeeId: emp.id, roleTitle: "x", reason: "x" })).rejects.toThrow(/already an open transfer/);
    await expect(ST.hrAcceptStaffing(mgr, id)).rejects.toThrow(/Only HR/);
    await expect(ST.getStaffingRequest(await ctx(U.s1), id)).rejects.toBeInstanceOf(Forbidden);
    expect((await db.select().from(schema.employees).where(eq(schema.employees.id, emp.id)))[0].departmentId).toBe(dep.marketing);
    await ST.hrAcceptStaffing(await ctx(U.hrm), id, "Marketing manager agrees");
    const a = await pending("staffing_request", id);
    expect(a.ownerRole).toBe("super_admin");
    await expect(decideApproval(mgr, a.id, "approved", null)).rejects.toBeInstanceOf(ApprovalError);
    await expect(decideApproval(await ctx(U.hrm), a.id, "approved", null)).rejects.toBeInstanceOf(ApprovalError); // HR asked for the approval
    expect((await db.select().from(schema.employees).where(eq(schema.employees.id, emp.id)))[0].departmentId).toBe(dep.marketing); // still unchanged
    await decideApproval(await ctx(U.admin), a.id, "approved", null);
    const [after] = await db.select().from(schema.employees).where(eq(schema.employees.id, emp.id));
    expect(after.departmentId).toBe(dep.sales); expect(after.managerUserId).toBe(U.salesMgr); expect(after.jobTitle).toBe("Sales Executive");
    const m1 = await ctx(U.m1);
    expect(m1.departmentIds).toEqual([dep.sales]);
    expect((await db.select().from(schema.auditLog).where(and(eq(schema.auditLog.action, "employee.transferred"), eq(schema.auditLog.targetId, emp.id)))).length).toBe(1);
    await automationTick();
    expect((await notes(`staffing.decided:${id}`)).length).toBeGreaterThan(0);
    expect((await M.managerOverview(mgr)).people.map((p) => p.userId).sort()).toEqual([U.m1, U.s1, U.s2].sort());
    expect((await M.managerOverview(await ctx(U.mktMgr))).people.length).toBe(0);
  });

  it("a new hire is sent into recruitment as a candidate, with every hiring gate still ahead", async () => {
    const mgr = await ctx(U.salesMgr);
    await expect(ST.createStaffingRequest(mgr, { kind: "new_hire", departmentId: dep.sales, personName: "Synthetic Person", personEmail: "synthetic.person@example.test", reason: "Growth" })).rejects.toThrow(/open vacancy/);
    const reqId = await R.saveRequisition(mgr, { departmentId: dep.sales, title: "Sales Executive", headcount: 1, employmentType: "permanent", location: "Ahmedabad", reportingManagerId: U.salesMgr, jobDescription: "synthetic", bandMin: "300000", bandMax: "600000", urgency: "normal", targetDate: "" });
    await R.submitRequisition(mgr, reqId);
    await decideApproval(await ctx(U.admin), (await pending("requisition", reqId)).id, "approved", null);
    const vacancyId = await R.publishVacancy(await ctx(U.hrm), reqId);
    const id = await ST.createStaffingRequest(mgr, { kind: "new_hire", departmentId: dep.sales, vacancyId, personName: "Synthetic Person", personEmail: "synthetic.person@example.test", reason: "Growth" });
    expect((await ST.getStaffingRequest(await ctx(U.mktMgr), id).catch(() => null))).toBeNull(); // another department cannot open it
    const r = await ST.hrAcceptStaffing(await ctx(U.hrm), id);
    const [app] = await db.select().from(schema.applications).where(eq(schema.applications.id, r.applicationId!));
    expect(app.vacancyId).toBe(vacancyId); expect(app.status).toBe("received"); // a candidate, not an employee
    expect((await db.select().from(schema.staffingRequests).where(eq(schema.staffingRequests.id, id)))[0].status).toBe("completed");
    expect((await db.select().from(schema.employees).where(eq(schema.employees.applicationId, app.id))).length).toBe(0);
  });
});

describe("onboarding and My Day", () => {
  it("activation sets up the first-week task, the manager's orientation task and a welcome call, once", async () => {
    await db.insert(schema.users).values({ id: "u_new", kind: "staff", name: "Test Newjoiner", email: "newjoiner@example.test", staffRole: null });
    const roles = await db.select().from(schema.teamRoles);
    await db.insert(schema.teamUserRoles).values({ id: "tur_new", userId: "u_new", roleId: roles.find((r) => r.key === "department_staff")!.id, departmentId: dep.sales });
    await db.insert(schema.employees).values({ id: "emp_new", employeeCode: "VS-9001", userId: "u_new", departmentId: dep.sales, managerUserId: U.salesMgr, jobTitle: "Sales Executive", status: "active", startDate: C.istAt(nextMonday), joinedAt: new Date() });
    const first = await ONB.startOnboarding("emp_new");
    expect(first.tasks).toBe(3); expect(first.calls).toBe(1); // first week + policies for the new person, orientation for the manager
    expect(await ONB.startOnboarding("emp_new")).toEqual({ tasks: 0, calls: 0, policiesCarried: 0 });
    const mine = await db.select().from(schema.tasks).where(eq(schema.tasks.ownerUserId, "u_new"));
    expect(mine.map((t) => t.title).sort()).toEqual(["Read and acknowledge the company policies", "Your first week at Vishwaship"]);
    expect((await db.select().from(schema.tasks).where(and(eq(schema.tasks.ownerUserId, U.salesMgr), eq(schema.tasks.dedupeKey, "onb:emp_new:orientation")))).length).toBe(1);
    const [call] = await db.select().from(schema.calls).where(eq(schema.calls.assigneeUserId, "u_new"));
    expect(call.subject).toMatch(/Welcome call/); expect(C.istDay(call.scheduledAt)).toBe(nextMonday);
    for (const p of await ONB.policyStatus("emp_new")) await ONB.acknowledgePolicy("u_new", p.key);
    expect((await ONB.policyStatus("emp_new")).every((p) => p.acceptedAt)).toBe(true);
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.dedupeKey, "onb:emp_new:policies")))[0].status).toBe("done"); // closes itself
  });

  it("My Day shows a person their own tasks, calls and approvals, and nothing of anyone else", async () => {
    const d = await M.myDay(await ctx("u_new"), C.istAt(nextMonday, 12));
    expect(d.callsToday.length + d.callsOverdue.length).toBe(1);
    expect([...d.overdue, ...d.todayTasks, ...d.later].map((t) => t.title)).toEqual(["Your first week at Vishwaship"]);
    expect(d.approvals.length).toBe(0); expect(d.isManager).toBe(false);
    const m = await M.myDay(await ctx(U.salesMgr));
    expect(m.isManager).toBe(true);
    expect([...m.overdue, ...m.todayTasks, ...m.later].every((t) => t.ownerUserId === U.salesMgr)).toBe(true);
    expect((await approvalQueue(await ctx(U.s1))).filter((a) => a.canDecide).length).toBe(0);
  });

  it("every Phase 2 rule is registered and nothing is left failing", async () => {
    await automationTick(); await automationTick();
    const h = await automationHealth();
    for (const k of ["recurring_daily_tasks", "overdue_task_escalation", "manager_daily_digest", "onboarding_first_week", "leave_decision_notice", "staffing_decision_notice"]) expect(h.rules.find((r) => r.key === k)?.enabled).toBe(true);
    expect(h.failed.length).toBe(0);
  });
});
