/**
 * Internal portal demo: synthetic people and a scripted walkthrough of the whole hiring flow, run through the REAL
 * services (same permission checks, transitions, approvals and automation as the screens).
 *
 *   Stop `npm run dev` first (the local database is single-process), then:
 *   npm run team:demo
 *
 * Local demo database only: refuses to run with DATABASE_URL or in production. Everything is synthetic (names,
 * @example.test emails, 90000xxxxx mobiles, generated documents). Nothing is sent to anyone: delivery mode is "mock",
 * and every simulated step is printed with a [SIMULATED] label. Demo passwords are written to
 * .data/team-demo-credentials.txt (git-ignored), never printed. Safe to run again: it skips when the demo exists.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { hashPassword } from "@/server/security/crypto";
import { decideApproval } from "@/server/team/approvals";
import { automationTick } from "@/server/team/automation";
import { loadTeamContext, recordStepUp, type TeamContext } from "@/server/team/authz";
import { applicationAction, applyToVacancy, assignApplication, requestCandidateCode } from "@/server/team/hiring/applications";
import { renderLetterPdf } from "@/server/team/hiring/offer-pdf";
import { DEFAULT_CRITERIA, interviewOutcome, recordDecision, scheduleInterview, submitScorecard } from "@/server/team/hiring/interviews";
import { acceptPolicy, activateEmployee, REQUIRED_POLICIES } from "@/server/team/hiring/joining";
import { kycState, reviewKycDocument, submitKycDocument } from "@/server/team/hiring/kyc";
import { respondToOffer, saveOffer, sendOffer, simulateSignature, submitOffer } from "@/server/team/hiring/offers";
import { publishVacancy, saveRequisition, submitRequisition } from "@/server/team/hiring/requisitions";
import { appointManager, assignRole, grantField } from "@/server/team/org";
import { deliveryMode } from "@/server/team/settings";
import { checkIn, correctAttendance } from "@/server/team/work/attendance";
import { completeCall, scheduleCall } from "@/server/team/work/calls";
import { addDays, istDay, nextWorkingDay, workingDaysBetween } from "@/server/team/work/core";
import { proposeSalary } from "@/server/team/dept/hr";
import { runExport } from "@/server/team/owner/exports";
import { requestLeave } from "@/server/team/work/leave";
import { createRequest, publishAnnouncement, uploadPayslip } from "@/server/team/work/selfservice";
import { createStaffingRequest } from "@/server/team/work/staffing";
import { createTask, saveTaskTemplate, toggleChecklistItem } from "@/server/team/work/tasks";
import { addPayable, confirmPayrollInputs, submitExpense } from "@/server/team/dept/finance";
import { createCampaign, handoffLead, intakeLead, requestBudget, submitCreative } from "@/server/team/dept/marketing";
import { createQuote, requestRateException, saveDiscovery } from "@/server/team/dept/sales";

const log: string[] = [];
const say = (s: string) => { console.log(s); log.push(s); };
const step = (who: string, what: string, sim = false) => say(`- ${sim ? "**[SIMULATED]** " : ""}**${who}** ${what}`);
const istInput = (d: Date) => new Date(+d + 5.5 * 3600_000).toISOString().slice(0, 16);
const days = (n: number) => new Date(Date.now() + n * 86_400_000);

async function main() {
  if (process.env.NODE_ENV === "production" || process.env.DATABASE_URL) throw new Error("Local demo database only. Unset DATABASE_URL.");
  const db = await getDb();
  if ((await deliveryMode()) !== "mock") throw new Error("Delivery mode is not mock. The demo never runs with live delivery.");
  const [exists] = await db.select().from(schema.users).where(eq(schema.users.id, "usr_demo_team_admin"));
  if (exists) { console.log("Team demo data already exists. Delete .data to start again."); return; }

  // ---------- people (synthetic) ----------
  const creds: string[] = ["Vishwaship TEAM PORTAL demo logins (local only, synthetic people). Sign in at /admin/login/", ""];
  const mk = async (id: string, name: string, role: string) => {
    const email = `${id.replace("usr_demo_team_", "").replace(/_/g, ".")}@example.test`, pw = randomBytes(9).toString("base64url");
    await db.insert(schema.users).values({ id, kind: "staff", name, email, passwordHash: await hashPassword(pw), staffRole: null, mustResetPassword: false, emailVerifiedAt: new Date() });
    creds.push(`${role.padEnd(28)} ${email.padEnd(36)} ${pw}`);
    return id;
  };
  const U = {
    admin: await mk("usr_demo_team_admin", "Asha Demo (Super Admin)", "Super Admin"),
    admin2: await mk("usr_demo_team_admin_two", "Bharat Demo (Super Admin 2)", "Super Admin (second)"),
    hrm: await mk("usr_demo_team_hr_manager", "Charu Demo (HR Manager)", "HR Manager"),
    hrs: await mk("usr_demo_team_hr_staff", "Dev Demo (HR Staff)", "HR Staff"),
    salesMgr: await mk("usr_demo_team_sales_manager", "Esha Demo (Sales Manager)", "Department Manager, Sales"),
    mktMgr: await mk("usr_demo_team_marketing_manager", "Farhan Demo (Marketing Manager)", "Department Manager, Marketing"),
    finMgr: await mk("usr_demo_team_finance_manager", "Gita Demo (Finance Manager)", "Finance Manager"),
    finStaff: await mk("usr_demo_team_finance_staff", "Hari Demo (Finance Staff)", "Finance Staff"),
    interviewer: await mk("usr_demo_team_interviewer", "Indu Demo (Interviewer)", "Interviewer, Sales"),
    salesStaff: await mk("usr_demo_team_sales_staff", "Jai Demo (Sales Staff)", "Department Staff, Sales"),
  };
  const roles = await db.select().from(schema.teamRoles);
  // the very first Super Admin is created directly (there is nobody yet who could grant it); everything after goes through the real service
  for (const u of [U.admin, U.admin2]) await db.insert(schema.teamUserRoles).values({ id: `tur_demo_${u}`, userId: u, roleId: roles.find((r) => r.key === "super_admin")!.id, grantedBy: u, reason: "Demo bootstrap" });
  const ctxOf = async (userId: string): Promise<TeamContext> => {
    const [u] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
    const c = await loadTeamContext({ userId, sessionId: `demo-session-${userId}`, name: u.name, email: u.email, role: u.staffRole });
    if (!c) throw new Error(`no portal access for ${userId}`);
    return c;
  };
  const confirm = async (c: TeamContext) => { await recordStepUp(c, "otp"); };
  const dep = Object.fromEntries((await db.select().from(schema.departments)).map((d) => [d.key, d.id])) as Record<string, string>;

  say("# Team portal demo walkthrough\n");
  say(`Run on ${new Date().toISOString().slice(0, 10)}. All people, contacts and documents are synthetic. Delivery mode: practice (mock).\n`);
  say("## 1. Setting up the organisation\n");
  const admin = await ctxOf(U.admin);
  await confirm(admin); step("Asha (Super Admin)", "passed the second sign-in step with a practice code (no email was sent).", true);
  const give = async (userId: string, roleKey: string, d: string | null, label: string) => { await assignRole(admin, { userId, roleKey, departmentId: d, reason: "Demo setup" }); step("Asha (Super Admin)", `gave ${label}.`); };
  await give(U.hrm, "hr_manager", dep.hr, "Charu the HR Manager role");
  await give(U.hrs, "hr_staff", dep.hr, "Dev the HR Staff role");
  await give(U.finMgr, "finance_manager", dep.finance, "Gita the Finance Manager role");
  await give(U.finStaff, "finance_staff", dep.finance, "Hari the Finance Staff role");
  await give(U.interviewer, "interviewer", dep.sales, "Indu the Interviewer role (Sales)");
  await give(U.salesStaff, "department_staff", dep.sales, "Jai the Department Staff role (Sales)");
  await appointManager(admin, { departmentId: dep.sales, userId: U.salesMgr, reason: "Demo setup" }); step("Asha (Super Admin)", "appointed Esha as Sales manager.");
  await appointManager(admin, { departmentId: dep.marketing, userId: U.mktMgr, reason: "Demo setup" }); step("Asha (Super Admin)", "appointed Farhan as Marketing manager.");
  await appointManager(admin, { departmentId: dep.finance, userId: U.finMgr, reason: "Demo setup" }); step("Asha (Super Admin)", "appointed Gita as Finance department manager as well (one person can hold two roles).");
  for (const f of ["salary", "kyc_documents"]) await grantField(admin, { userId: U.hrm, field: f, reason: "HR Manager drafts offers and checks joining documents" });
  step("Asha (Super Admin)", "allowed Charu (HR Manager) to see salary and KYC documents. Nobody else can.");

  // ---------- helpers that run the real flow ----------
  const hrm = await ctxOf(U.hrm), hrs = await ctxOf(U.hrs), salesMgr = await ctxOf(U.salesMgr), mktMgr = await ctxOf(U.mktMgr), finMgr = await ctxOf(U.finMgr), interviewer = await ctxOf(U.interviewer), admin2 = await ctxOf(U.admin2);
  const approve = async (recordType: string, recordId: string, by: TeamContext) => {
    const [a] = await db.select().from(schema.approvals).where(and(eq(schema.approvals.recordType, recordType), eq(schema.approvals.recordId, recordId), eq(schema.approvals.status, "pending")));
    await decideApproval(by, a.id, "approved", null);
  };
  const opening = async (by: TeamContext, who: string, d: string, title: string, headcount: number, band: [number, number]) => {
    const id = await saveRequisition(by, { departmentId: d, title, headcount, employmentType: "permanent", location: "Ahmedabad", reportingManagerId: by.userId, jobDescription: `Synthetic demo role: ${title}.`, bandMin: String(band[0]), bandMax: String(band[1]), urgency: "normal", targetDate: days(45).toISOString().slice(0, 10) });
    await submitRequisition(by, id); step(who, `raised a hiring request for ${headcount} × ${title} and sent it for headcount approval.`);
    await approve("requisition", id, admin); step("Asha (Super Admin)", `approved the headcount for ${title}.`);
    const vacancyId = await publishVacancy(hrm, id); step("Charu (HR Manager)", `published the vacancy for ${title} and got its application link.`);
    const [v] = await db.select().from(schema.vacancies).where(eq(schema.vacancies.id, vacancyId));
    return { id, vacancyId, token: v.publicToken };
  };
  let n = 0;
  const apply = async (token: string, name: string) => {
    n++;
    const email = `candidate${n}@example.test`;
    const code = await requestCandidateCode(email, `demo-${n}`);
    if (!code.ok || !code.simulatedCode) throw new Error("expected a simulated code");
    const cv = await renderLetterPdf({ title: "Synthetic CV", body: `SYNTHETIC DEMO CV\n\n${name}\nThis document is generated test data.`, footer: "Synthetic" });
    const r = await applyToVacancy(token, { name, email, mobile: `90000${String(10000 + n)}`, city: "Ahmedabad", noticePeriodDays: "30", expectedPay: "480000", currentJob: "Demo Co", coverNote: "", privacyAck: true, verifyTarget: email, code: code.simulatedCode }, new File([new Uint8Array(cv)], "cv.pdf", { type: "application/pdf" }), `demo-${n}`);
    step(name, `confirmed their email with a practice code and applied. Reference ${r.referenceId}. The acknowledgement message was simulated.`, true);
    return r;
  };

  say("\n## 2. Openings in all four departments\n");
  const sales = await opening(salesMgr, "Esha (Sales Manager)", dep.sales, "Sales Executive", 2, [360000, 600000]);
  const mkt = await opening(mktMgr, "Farhan (Marketing Manager)", dep.marketing, "Content Marketer", 1, [300000, 540000]);
  const fin = await opening(finMgr, "Gita (Finance Manager)", dep.finance, "Accounts Assistant", 1, [240000, 420000]);
  const hr = await opening(hrm, "Charu (HR Manager)", dep.hr, "HR Coordinator", 1, [300000, 480000]);

  say("\n## 3. Candidates apply\n");
  const c1 = await apply(sales.token, "Kiran Synthetic"), c2 = await apply(sales.token, "Lata Synthetic"), c3 = await apply(sales.token, "Manoj Synthetic");
  const c4 = await apply(mkt.token, "Neha Synthetic"), c5 = await apply(fin.token, "Omkar Synthetic"), c6 = await apply(hr.token, "Pooja Synthetic");

  say("\n## 4. Screening\n");
  for (const c of [c1, c2, c3, c4, c5, c6]) await assignApplication(hrm, c.applicationId, U.hrs);
  step("Charu (HR Manager)", "gave the six new applications to Dev (HR Staff) to screen. HR Staff can only work on applications assigned to them.");
  for (const c of [c1, c2, c4, c5]) { await applicationAction(hrs, c.applicationId, "start_screening"); await applicationAction(hrs, c.applicationId, "shortlist"); }
  step("Dev (HR Staff)", "screened and shortlisted Kiran, Lata, Neha and Omkar. Each got a (simulated) shortlisted message.", true);
  await applicationAction(hrm, c3.applicationId, "reject", { reason: "Demo: experience does not match", message: "" }); step("Charu (HR Manager)", "declined Manoj with an internal reason. Manoj only sees the polite standard message.", true);
  await applicationAction(hrs, c6.applicationId, "request_info", { message: "Please share your earliest joining date." }); step("Dev (HR Staff)", "asked Pooja for information. She replies from her portal.", true);

  say("\n## 5. Interview, scorecards and the final decision (Kiran)\n");
  const intId = await scheduleInterview(hrs, c1.applicationId, { title: "Round 1", mode: "video", startsAt: istInput(days(1)), durationMinutes: 45, meetingLink: "https://meet.example.test/demo", location: "", panel: [U.interviewer, U.salesMgr], reason: "" });
  step("Dev (HR Staff)", "scheduled Kiran's interview with Indu and Esha. Candidate and panel were told (simulated). Reminders are queued for 24 hours and 2 hours before.", true);
  await scheduleInterview(hrs, c2.applicationId, { title: "Round 1", mode: "phone", startsAt: istInput(days(2)), durationMinutes: 30, meetingLink: "", location: "", panel: [U.interviewer], reason: "" });
  step("Dev (HR Staff)", "scheduled Lata's phone interview with Indu.", true);
  await interviewOutcome(hrs, intId, "complete"); step("Dev (HR Staff)", "marked Kiran's interview completed.");
  const ratings = DEFAULT_CRITERIA.map((c) => ({ key: c.key, score: 4, note: "" }));
  await submitScorecard(interviewer, intId, { ratings, recommendation: "yes", comments: "Synthetic demo feedback." }); step("Indu (Interviewer)", "submitted her scorecard. She can only see her own.");
  await submitScorecard(salesMgr, intId, { ratings, recommendation: "strong_yes", comments: "Synthetic demo feedback." }); step("Esha (Sales Manager)", "submitted her scorecard.");
  await recordDecision(hrm, c1.applicationId, "recommend", "Both interviewers recommend. Selected for Sales Executive."); step("Charu (HR Manager)", "recorded the final decision: Kiran is selected.");

  say("\n## 6. Offer, approval and signature (Kiran)\n");
  await confirm(hrm); step("Charu (HR Manager)", "passed the second sign-in step with a practice code.", true);
  const offerId = await saveOffer(hrm, c1.applicationId, { templateType: "permanent", jobTitle: "Sales Executive", pay: [{ label: "Basic", monthly: "22000" }, { label: "House rent allowance", monthly: "9000" }, { label: "Special allowance", monthly: "9000" }], startDate: days(20).toISOString().slice(0, 10), probationMonths: "3", noticePeriodDays: "30", perks: [], outOfBandReason: "" });
  await submitOffer(hrm, offerId); step("Charu (HR Manager)", "drafted the offer (inside the pay band) and sent it for approval. Pay is stored encrypted.");
  await approve("offer", offerId, admin); step("Asha (Super Admin)", "approved the offer after the second sign-in step.");
  const sent = await sendOffer(hrm, offerId); step("Charu (HR Manager)", "sent the offer. The PDF was generated from the approved version; the candidate got a secure link (message simulated).", true);
  const token = sent.link.replace(/\/$/, "").split("/").pop()!;
  await respondToOffer(token, "accept"); step("Kiran (candidate)", "opened the secure link and accepted the offer.");
  await simulateSignature(token); step("Kiran (candidate)", "pressed “Simulate signature”. A mock provider callback was verified and processed; no real e-signature exists.", true);

  say("\n## 7. Joining documents and activation (Kiran)\n");
  const [cand] = await db.select().from(schema.candidates).where(eq(schema.candidates.email, "candidate1@example.test"));
  const doc = await renderLetterPdf({ title: "Synthetic document", body: "SYNTHETIC DEMO DOCUMENT\n\nThis is generated test data, not a real identity document.", footer: "Synthetic" });
  for (const item of (await kycState(c1.applicationId)).items) await submitKycDocument(cand.userId!, c1.applicationId, item.r.id, new File([new Uint8Array(doc)], `${item.r.key}.pdf`, { type: "application/pdf" }), { last4: "0000" });
  step("Kiran (candidate)", "uploaded each joining document (generated placeholder files, not real documents).", true);
  for (const item of (await kycState(c1.applicationId)).items) await reviewKycDocument(hrm, item.s.id, "verify");
  step("Charu (HR Manager)", "verified every document (needs the KYC permission and the second sign-in step; each file opening is recorded).");
  for (const p of REQUIRED_POLICIES) await acceptPolicy(c1.applicationId, p, 0, null);
  step("Kiran (candidate)", "accepted the code of conduct and confidentiality policy (draft wording, pending legal review).");
  const act = await activateEmployee(hrm, c1.applicationId, { startDate: days(20).toISOString().slice(0, 10), managerUserId: U.salesMgr, confirm: true });
  step("Charu (HR Manager)", `confirmed joining. Employee ${act.employeeCode} was created once, with Sales department access and Esha as manager.`);
  const again = await activateEmployee(hrm, c1.applicationId, { confirm: true });
  step("Charu (HR Manager)", `pressed the button a second time by mistake: ${again.already ? "nothing was created twice" : "UNEXPECTED second record"} (still ${again.employeeCode}).`);
  const tick = await automationTick(); step("System", `ran the automation round: ${tick.runs} rule run(s), ${tick.failed} failed. The first-week checklist is created by the joining rule as soon as the employee is activated.`);

  say("\n## 8. A second offer left waiting for approval (Neha, Marketing)\n");
  const int4 = await scheduleInterview(hrs, c4.applicationId, { title: "Round 1", mode: "video", startsAt: istInput(days(1)), durationMinutes: 45, meetingLink: "https://meet.example.test/demo2", location: "", panel: [U.mktMgr], reason: "" });
  await interviewOutcome(hrs, int4, "complete"); await submitScorecard(mktMgr, int4, { ratings, recommendation: "yes", comments: "Synthetic demo feedback." });
  await recordDecision(hrm, c4.applicationId, "recommend", "Recommended by the Marketing manager. Selected.");
  const offer2 = await saveOffer(hrm, c4.applicationId, { templateType: "permanent", jobTitle: "Content Marketer", pay: [{ label: "Basic", monthly: "50000" }], startDate: days(30).toISOString().slice(0, 10), probationMonths: "3", noticePeriodDays: "30", perks: [], outOfBandReason: "Demo: rare skill set, above the band" });
  await submitOffer(hrm, offer2); step("Charu (HR Manager)", "sent Neha's offer for approval. It is above the pay band, so a written reason was required. It is waiting in Approvals.");
  void admin2;

  say("\n## 9. Daily work (Phase 2)\n");
  const jai = await ctxOf(U.salesStaff), indu = await ctxOf(U.interviewer);
  const today = istDay(new Date()), nextDay = nextWorkingDay(today);
  const t1 = await createTask(salesMgr, { title: "Call back yesterday's five missed leads", ownerUserId: U.salesStaff, priority: "high", dueDay: today, dueTime: "18:00", checklist: "Open the lead list\nCall each lead\nUpdate the status of each lead" });
  step("Esha (Sales Manager)", "gave Jai a task with a three-step checklist, due today. Jai was told (message simulated).", true);
  const [firstItem] = await db.select().from(schema.taskChecklistItems).where(eq(schema.taskChecklistItems.taskId, t1));
  await toggleChecklistItem(jai, firstItem.id, true); step("Jai (Sales Staff)", "ticked the first step. The task moved to “in progress” by itself.");
  await createTask(salesMgr, { title: "Send the signed rate card to Synthetic Traders", ownerUserId: U.salesStaff, dueDay: addDays(today, -1) });
  step("Esha (Sales Manager)", "has one task for Jai that was due yesterday, so the overdue escalation has something to show.");
  await createTask(salesMgr, { title: "Prepare the weekly pickup report", autoAssign: true, departmentId: dep.sales, dueDay: nextDay });
  step("Esha (Sales Manager)", "created a task for “the next free person”. The portal gave it to whoever in Sales is available with the least open work.");
  await saveTaskTemplate(salesMgr, { title: "Update the lead sheet before leaving", departmentId: dep.sales, roleKey: "department_staff", recurrence: "daily", dueHour: 18, checklist: "Open the sheet\nUpdate today's calls" });
  step("Esha (Sales Manager)", "set a repeating task for every working day. The portal creates it each morning for each Sales staff member; people on approved leave are skipped.");
  await checkIn(jai); step("Jai (Sales Staff)", "checked in for the day.");
  const lv = await requestLeave(jai, { leaveType: "casual", fromDay: addDays(nextDay, 7), reason: "Family function" });
  await approve("leave_request", lv.id, salesMgr); step("Esha (Sales Manager)", "approved Jai's one-day leave. It went into attendance and reduced the balance by itself.");
  await requestLeave(indu, { leaveType: "casual", fromDay: addDays(nextDay, 14), toDay: addDays(nextDay, 23), reason: "Travel" });
  step("Indu (Interviewer, Sales)", "asked for a long leave. It is longer than a manager may approve, so it is waiting for HR in Approvals.");
  const call = await scheduleCall(salesMgr, { kind: "prospect", subject: "Rates for 500 parcels a month", contactName: "Synthetic Traders", assigneeUserId: U.salesStaff, day: nextDay, time: "11:30" });
  const done = await completeCall(jai, call, { outcome: "no_answer", notes: "Rang out twice." });
  step("Jai (Sales Staff)", `logged “no answer” on a prospect call. ${done.followUpId ? "The next follow-up call was created by itself for the next working day." : "UNEXPECTED: no follow-up."}`);
  await scheduleCall(salesMgr, { kind: "prospect", subject: "Pickup timing for the new warehouse", contactName: "Synthetic Fashion House", assigneeUserId: U.salesStaff, day: nextDay, time: "15:00" });
  await publishAnnouncement(hrm, { title: "Welcome to the team portal", body: "Check in each morning, keep your tasks up to date, and ask for leave here." });
  await publishAnnouncement(salesMgr, { title: "Sales target this week", body: "500 parcels from new clients.", departmentId: dep.sales, days: 7 });
  step("Charu (HR Manager) and Esha (Sales Manager)", "posted announcements: one for everyone, one for the Sales team only.");
  await createRequest(jai, { kind: "letter", subject: "Address proof letter for my bank" }); step("Jai (Sales Staff)", "asked HR for a letter from My profile. It is waiting under Employee requests.");
  const [hari] = await db.select().from(schema.employees).where(eq(schema.employees.userId, U.finStaff));
  await createStaffingRequest(salesMgr, { kind: "transfer", departmentId: dep.sales, employeeId: hari.id, roleTitle: "Sales Coordinator", reason: "Sales needs someone who knows billing." });
  step("Esha (Sales Manager)", "raised an Add Staff request to transfer Hari to Sales. Nothing changes yet: it is with HR, and then needs Super Admin approval.");
  await grantField(admin, { userId: U.finMgr, field: "salary", reason: "Finance Manager adds payslips" });
  const finMgr2 = await ctxOf(U.finMgr); await confirm(finMgr2);
  const [jaiEmp] = await db.select().from(schema.employees).where(eq(schema.employees.userId, U.salesStaff));
  const slip = await renderLetterPdf({ title: "Synthetic payslip", body: "SYNTHETIC DEMO PAYSLIP\n\nThis is generated test data, not a real payslip.", footer: "Synthetic" });
  await uploadPayslip(finMgr2, { employeeId: jaiEmp.id, period: addDays(today, -30).slice(0, 7), file: new File([new Uint8Array(slip)], "payslip.pdf", { type: "application/pdf" }) });
  step("Gita (Finance Manager)", "added a placeholder payslip for Jai after the second sign-in step. Only Jai and authorised Finance staff can open it.", true);
  const tick2 = await automationTick(); const tick3 = await automationTick();
  step("System", `ran the automation rounds: ${tick2.runs + tick3.runs} rule run(s), ${tick2.failed + tick3.failed} failed. Kiran's onboarding (first-week task, welcome call, the manager's orientation task) was created at activation; overdue tasks were escalated; managers get a digest on working mornings and evenings.`);
  void finMgr;

  // ---------- Phase 4: department workspaces (synthetic) ----------
  say("\n## 10. Department workspaces (Phase 4)\n");
  const hrm4 = await ctxOf(U.hrm), hari4 = await ctxOf(U.finStaff);
  const camp = await createCampaign(mktMgr, { name: "Surat sellers, January", channel: "meta", startDay: today, objective: "40 leads from Surat textile sellers" });
  await submitCreative(mktMgr, { campaignId: camp, title: "Reel: ship in two taps", link: "https://example.test/creative/reel-1" });
  await requestBudget(mktMgr, { campaignId: camp, amountRupees: "2100", reason: "Seven days at Rs 300 a day" });
  step("Farhan (Marketing Manager)", "planned a campaign, sent a creative for approval (his own creative goes to the Super Admin) and asked Finance for a budget. Nothing is spent and no ad platform is called.");
  const [camp4] = await db.select().from(schema.campaigns).where(eq(schema.campaigns.id, camp));
  const l1 = await intakeLead({ name: "Synthetic Textiles", mobile: "9000012301", company: "Synthetic Textiles", city: "Surat", volume: "200-500 orders a month", utmCampaign: camp4.utmCampaign, utmSource: camp4.utmSource, utmMedium: camp4.utmMedium }, null);
  await intakeLead({ name: "Synthetic Walk-in", mobile: "9000012302", city: "Ahmedabad", source: "not-known" }, null);
  step("System", "took in two synthetic leads: one through the campaign tracking link, one with a source it does not recognise (kept as unknown, never guessed).", true);
  await handoffLead(mktMgr, l1.id, { note: "Ships about 300 parcels a month, wants COD", toUserId: U.salesStaff });
  step("Farhan (Marketing Manager)", "handed the first lead to Jai in Sales. Jai has a call to make within 2 hours.");
  await saveDiscovery(jai, l1.id, { segment: "b2c", lanes: "Surat to Delhi, Mumbai, Bengaluru", monthlyShipments: "300", avgWeightKg: "0.5", codNeed: "mostly" });
  const q4 = await createQuote(jai, { leadId: l1.id, title: "B2C parcels, COD", offerText: "Synthetic offer text for the demo.", markupPercent: "20" });
  await requestRateException(jai, { leadId: l1.id, quoteId: q4.id, requestedPercent: "20", expectedMonthlyShipments: "300", reason: "Steady volume, competitor quote is lower" });
  step("Jai (Sales Staff)", "filled in discovery, drafted a quote below the standard margin and asked for a rate exception. The quote cannot be sent until Finance decides. No price was changed.");
  await submitExpense(jai, { day: today, category: "travel", amountRupees: "320", note: "Auto fare to a client meeting" });
  step("Jai (Sales Staff)", "claimed a small expense. It is waiting for his manager.");
  await addPayable(hari4, { vendor: "Synthetic Software Co", reference: "INV-DEMO-1", category: "software", amountRupees: "1800", dueDay: addDays(today, 10), note: "Monthly tool" });
  step("Hari (Finance Staff)", "recorded a bill. It cannot be marked paid until the Finance Manager approves it.");
  await grantField(admin, { userId: U.finStaff, field: "salary", reason: "Prepares payroll" });
  const lastMonth4 = addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
  // existing staff have no salary on record until HR enters it and the owner approves it (synthetic amounts)
  for (const [uid, yearly] of [[U.salesStaff, "300000"], [U.salesMgr, "600000"], [U.finStaff, "360000"]] as const) {
    const [emp4] = await db.select().from(schema.employees).where(eq(schema.employees.userId, uid));
    const sid = await proposeSalary(hrm4, { employeeId: emp4.id, annualRupees: yearly, effectiveDay: `${lastMonth4}-01`, reason: "Synthetic demo salary, as per appointment letter" });
    const [sap] = await db.select().from(schema.approvals).where(and(eq(schema.approvals.recordType, "salary_change"), eq(schema.approvals.recordId, sid)));
    await confirm(admin); await decideApproval(admin, sap.id, "approved", null);
  }
  step("Charu (HR Manager)", "entered a salary for three existing staff; Asha (Super Admin) approved each with the second sign-in step. Until then they could not be included in payroll.", true);
  const monthDays4 = workingDaysBetween(`${lastMonth4}-01`, addDays(`${today.slice(0, 7)}-01`, -1));
  for (const day of monthDays4) await correctAttendance(hrm4, { userId: U.salesStaff, day, status: "present", note: "Synthetic demo attendance" });
  for (const day of monthDays4.slice(0, 20)) await correctAttendance(hrm4, { userId: U.salesMgr, day, status: "present", note: "Synthetic demo attendance" });
  step("Charu (HR Manager)", `recorded synthetic attendance for ${lastMonth4}: Jai for the whole month, Esha for 20 days. Hari has none, so his pay for the month works out to zero until HR corrects it.`, true);
  await confirmPayrollInputs(hrm4, lastMonth4);
  step("Charu (HR Manager)", `confirmed attendance for ${lastMonth4} and sent it to Finance. Hari can now prepare payroll; Gita checks it; a Super Admin releases it. Nothing is paid by the portal.`);
  await automationTick();

  say("\n## 11. Owner dashboard, downloads and keeping periods (Phase 5)\n");
  // make the declined candidate look 200 days old, so the Data page shows one person due for removal
  const old5 = new Date(Date.now() - 200 * 86400_000);
  const aged5 = await db.update(schema.applications).set({ updatedAt: old5 }).where(eq(schema.applications.status, "rejected")).returning({ id: schema.applications.id });
  step("System", `aged ${aged5.length} declined application to 200 days, so it shows as due for removal under Admin → Data and downloads. Nothing is removed until the Super Admin presses the button.`, true);
  const dl5 = await runExport(await ctxOf(U.salesMgr), "leads", { view: "open" });
  step("Esha (Sales Manager)", `downloaded her open leads (${dl5.ok ? dl5.rows : 0} rows). The download is in the download log and the audit log.`);
  step("Asha (Super Admin)", "can open the Owner dashboard: approvals waiting, pipeline, payments and COD, campaign spend, hiring, attendance, and whether backups and automation are running.");

  say("\n## Where things stand\n");
  say("| Person | Department | Stage |\n| --- | --- | --- |\n| Kiran Synthetic | Sales | Joined (employee active) |\n| Lata Synthetic | Sales | Interview scheduled |\n| Manoj Synthetic | Sales | Declined |\n| Neha Synthetic | Marketing | Offer waiting for founder approval (outside pay band) |\n| Omkar Synthetic | Finance | Shortlisted |\n| Pooja Synthetic | HR | Information requested |");
  say("\nSign in as any demo person at `/admin/login/` (logins are in `.data/team-demo-credentials.txt`). Candidates sign in at `/candidate/login/` with `candidate1@example.test` … `candidate6@example.test`; the practice code is shown on screen.");

  mkdirSync(".data", { recursive: true });
  writeFileSync(".data/team-demo-credentials.txt", creds.join("\n") + "\n");
  mkdirSync("docs/portal", { recursive: true });
  writeFileSync("docs/portal/demo-walkthrough.md", log.join("\n") + "\n");
  console.log("\nDemo logins written to .data/team-demo-credentials.txt; walkthrough written to docs/portal/demo-walkthrough.md");
}
main().then(() => process.exit(0)).catch((e) => { console.error("DEMO FAILED:", e); process.exit(1); });
