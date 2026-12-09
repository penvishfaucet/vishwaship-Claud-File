import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

/**
 * Phase 1 acceptance scenarios, run through the real services on an in-memory database with every migration applied.
 * One story, in order: organisation → opening → applications → interview → offer → signature → documents → joining.
 * All data is synthetic. Nothing is sent: delivery mode is the mock.
 */
vi.setConfig({ testTimeout: 30_000 }); // several steps do real PDF and database work; 5 s is too tight on a busy machine
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("server-only", () => ({}));

const { loadTeamContext, recordStepUp, Forbidden, StepUpRequired, can } = await import("@/server/team/authz");
const { decideApproval, approvalQueue } = await import("@/server/team/approvals");
const { automationTick, runDueRules, automationHealth } = await import("@/server/team/automation");
const { notify, retryNotification } = await import("@/server/team/notifications");
const A = await import("@/server/team/hiring/applications");
const I = await import("@/server/team/hiring/interviews");
const O = await import("@/server/team/hiring/offers");
const K = await import("@/server/team/hiring/kyc");
const J = await import("@/server/team/hiring/joining");
const R = await import("@/server/team/hiring/requisitions");
const E = await import("@/server/team/hiring/esign");
const ORG = await import("@/server/team/org");
const { renderLetterPdf } = await import("@/server/team/hiring/offer-pdf");
const { readFileByLink } = await import("@/server/team/files");
const { nextStatus, TransitionError } = await import("@/lib/team/transitions");
type Ctx = NonNullable<Awaited<ReturnType<typeof loadTeamContext>>>;

const U = { admin: "u_admin", admin2: "u_admin2", hrm: "u_hrm", hrs: "u_hrs", salesMgr: "u_sales_mgr", salesMgr2: "u_sales_mgr2", mktMgr: "u_mkt_mgr", interviewer: "u_interviewer", staff: "u_staff" };
const dep: Record<string, string> = {};
const ctx = async (userId: string): Promise<Ctx> => {
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
  const c = await loadTeamContext({ userId, sessionId: `s-${userId}`, name: u.name, email: u.email, role: u.staffRole });
  if (!c) throw new Error(`no context for ${userId}`);
  return c;
};
const days = (n: number) => new Date(Date.now() + n * 86_400_000);
const ist = (d: Date) => new Date(+d + 5.5 * 3600_000).toISOString().slice(0, 16);
const pdfFile = async (label: string) => new File([new Uint8Array(await renderLetterPdf({ title: label, body: `SYNTHETIC ${label}`, footer: "synthetic" }))], `${label}.pdf`, { type: "application/pdf" });
let seq = 0;
async function apply(token: string, name: string, email = `cand${++seq}@example.test`) {
  const code = await A.requestCandidateCode(email, `ip-${Math.random()}`);
  if (!code.ok || !code.simulatedCode) throw new Error("no simulated code");
  return { email, ...(await A.applyToVacancy(token, { name, email, mobile: "", city: "", noticePeriodDays: "", expectedPay: "", currentJob: "", coverNote: "", privacyAck: true, verifyTarget: email, code: code.simulatedCode }, await pdfFile("cv"), `ip-${Math.random()}`)) };
}
async function approve(recordType: string, recordId: string, by: Ctx) {
  const [a] = await db.select().from(schema.approvals).where(and(eq(schema.approvals.recordType, recordType), eq(schema.approvals.recordId, recordId), eq(schema.approvals.status, "pending")));
  await decideApproval(by, a.id, "approved", null);
  return a;
}
async function opening(by: Ctx, departmentId: string, title: string) {
  const id = await R.saveRequisition(by, { departmentId, title, headcount: 1, employmentType: "permanent", location: "Ahmedabad", reportingManagerId: by.userId, jobDescription: "synthetic", bandMin: "300000", bandMax: "600000", urgency: "normal", targetDate: "" });
  await R.submitRequisition(by, id);
  await approve("requisition", id, await ctx(U.admin));
  const vacancyId = await R.publishVacancy(await ctx(U.hrm), id);
  const [v] = await db.select().from(schema.vacancies).where(eq(schema.vacancies.id, vacancyId));
  return { id, vacancyId, token: v.publicToken };
}
const offerInput = (monthly: string, reason = "") => ({ templateType: "permanent", jobTitle: "Sales Executive", pay: [{ label: "Basic", monthly }], startDate: days(20).toISOString().slice(0, 10), probationMonths: "3", noticePeriodDays: "30", perks: [], outOfBandReason: reason });

const S: { sales?: Awaited<ReturnType<typeof opening>>; mkt?: Awaited<ReturnType<typeof opening>>; a1?: string; a2?: string; aM?: string; int?: string; offer?: string; token?: string; cand1?: string } = {};

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [k, id] of Object.entries(U)) await db.insert(schema.users).values({ id, kind: "staff", name: `Test ${k}`, email: `${k}@example.test`, staffRole: null });
  for (const d of await db.select().from(schema.departments)) dep[d.key] = d.id;
  const roles = await db.select().from(schema.teamRoles);
  for (const u of [U.admin, U.admin2]) await db.insert(schema.teamUserRoles).values({ id: `tur_${u}`, userId: u, roleId: roles.find((r) => r.key === "super_admin")!.id });
  const admin = await ctx(U.admin);
  await recordStepUp(admin, "otp");
  await ORG.assignRole(admin, { userId: U.hrm, roleKey: "hr_manager", departmentId: dep.hr, reason: "test" });
  await ORG.assignRole(admin, { userId: U.hrs, roleKey: "hr_staff", departmentId: dep.hr, reason: "test" });
  await ORG.assignRole(admin, { userId: U.interviewer, roleKey: "interviewer", departmentId: dep.sales, reason: "test" });
  await ORG.assignRole(admin, { userId: U.staff, roleKey: "department_staff", departmentId: dep.sales, reason: "test" });
  await ORG.appointManager(admin, { departmentId: dep.sales, userId: U.salesMgr, reason: "test" });
  await ORG.appointManager(admin, { departmentId: dep.marketing, userId: U.mktMgr, reason: "test" });
  S.sales = await opening(await ctx(U.salesMgr), dep.sales, "Sales Executive");
  S.mkt = await opening(await ctx(U.mktMgr), dep.marketing, "Content Marketer");
}, 300_000);

describe("organisation and permissions", () => {
  it("nobody approves their own request, even a Super Admin", async () => {
    const admin = await ctx(U.admin);
    const id = await R.saveRequisition(admin, { departmentId: dep.hr, title: "HR Coordinator", headcount: 1, employmentType: "permanent", reportingManagerId: U.hrm, bandMin: "", bandMax: "", targetDate: "" });
    await R.submitRequisition(admin, id);
    const [a] = await db.select().from(schema.approvals).where(and(eq(schema.approvals.recordId, id), eq(schema.approvals.status, "pending")));
    await expect(decideApproval(admin, a.id, "approved", null)).rejects.toThrow(/own request/);
    await decideApproval(await ctx(U.admin2), a.id, "approved", null); // a second Super Admin can
    expect((await db.select().from(schema.requisitions).where(eq(schema.requisitions.id, id)))[0].status).toBe("approved");
  });

  it("a person cannot give a role or permission they do not hold; a role without rights is refused on the server", async () => {
    const hrm = await ctx(U.hrm);
    await expect(ORG.assignRole(hrm, { userId: U.staff, roleKey: "super_admin", reason: "x" })).rejects.toBeInstanceOf(Forbidden);
    await expect(ORG.setRolePermission(hrm, { roleKey: "hr_staff", resource: "offer", action: "approve", scope: "company", reason: "x" })).rejects.toBeInstanceOf(Forbidden);
    const staff = await ctx(U.staff);
    expect(can(staff, "application", "view")).toBe(false);
    expect(await A.listApplications(staff)).toEqual([]);
  });

  it("permission changes need the second sign-in step and are audited with before and after", async () => {
    const admin2 = await ctx(U.admin2);
    await expect(ORG.setRolePermission(admin2, { roleKey: "hr_staff", resource: "report", action: "view", scope: "company", reason: "needs reports" })).rejects.toBeInstanceOf(StepUpRequired);
    await recordStepUp(admin2, "otp");
    await ORG.setRolePermission(admin2, { roleKey: "hr_staff", resource: "report", action: "view", scope: "company", reason: "needs reports" });
    const [row] = (await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "permission.matrix_changed"))).slice(-1);
    expect(row.before).toMatchObject({ scope: "none" }); expect(row.after).toMatchObject({ scope: "company" }); expect(row.reason).toBe("needs reports");
    expect(can(await ctx(U.hrs), "report", "view")).toBe(true); // data-driven: effective at once, no code change
  });

  it("the transition table refuses a move that is not allowed", () => {
    expect(() => nextStatus("application", "shortlist", "rejected")).toThrow(TransitionError);
    expect(nextStatus("application", "shortlist", "received").to).toBe("shortlisted");
  });
});

describe("applications", () => {
  it("applying twice to the same opening keeps one application; the same contact on another opening is flagged", async () => {
    const first = await apply(S.sales!.token, "Kiran Synthetic");
    const again = await apply(S.sales!.token, "Kiran Synthetic", first.email);
    expect(again.duplicate).toBe(true); expect(again.applicationId).toBe(first.applicationId);
    expect((await db.select().from(schema.applications).where(eq(schema.applications.vacancyId, S.sales!.vacancyId))).length).toBe(1);
    const other = await apply(S.mkt!.token, "Kiran Synthetic", first.email);
    const [row] = await db.select().from(schema.applications).where(eq(schema.applications.id, other.applicationId));
    expect(row.duplicateOf).toBe(first.applicationId);
    S.a1 = first.applicationId; S.aM = other.applicationId; S.cand1 = first.userId;
    S.a2 = (await apply(S.sales!.token, "Lata Synthetic")).applicationId;
  });

  it("the acknowledgement is sent once per application, however often automation runs", async () => {
    await automationTick(); await automationTick();
    const acks = (await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.templateKey, "application_received"))).filter((n) => n.recordId === S.a1 && n.channel === "email");
    expect(acks.length).toBe(1); expect(acks[0].status).toBe("simulated"); expect(acks[0].mode).toBe("mock");
  });

  it("department isolation: a Sales manager cannot open a Marketing candidate, in lists or directly", async () => {
    const salesMgr = await ctx(U.salesMgr);
    expect((await A.listApplications(salesMgr)).every((r) => r.app.departmentId === dep.sales)).toBe(true);
    await expect(A.getApplication(salesMgr, S.aM!)).rejects.toBeInstanceOf(Forbidden);
    expect(await A.getApplication(await ctx(U.mktMgr), S.aM!)).toBeTruthy();
  });

  it("HR staff work only on applications assigned to them; rejection keeps the internal reason away from the candidate", async () => {
    const hrs = await ctx(U.hrs), hrm = await ctx(U.hrm);
    await expect(A.applicationAction(hrs, S.a2!, "start_screening")).rejects.toBeInstanceOf(Forbidden);
    await A.assignApplication(hrm, S.a2!, U.hrs);
    await A.applicationAction(hrs, S.a2!, "start_screening");
    await expect(A.applicationAction(hrs, S.a2!, "reject", { reason: "x" })).rejects.toBeInstanceOf(Forbidden); // rejection is a named, authorised decision
    await A.applicationAction(hrm, S.a2!, "reject", { reason: "INTERNAL-ONLY-REASON" });
    const [app] = await db.select().from(schema.applications).where(eq(schema.applications.id, S.a2!));
    const mine = await A.candidateApplications((await db.select().from(schema.candidates).where(eq(schema.candidates.id, app.candidateId)))[0].userId!);
    const visible = JSON.stringify(mine) + JSON.stringify(await A.applicationTimeline(S.a2!, true));
    expect(visible).not.toContain("INTERNAL-ONLY-REASON"); expect(mine[0].messageFromHr).toMatch(/not be moving forward/);
    await expect(A.applicationAction(hrm, S.a2!, "shortlist")).rejects.toThrow(); // terminal
  });

  it("a candidate can only act on their own application", async () => {
    const other = await apply(S.mkt!.token, "Neha Synthetic");
    expect(await A.candidateOwnsApplication(other.userId, S.a1!)).toBeNull();
    await expect(A.withdrawApplication(other.userId, S.a1!)).rejects.toThrow(/not found/i);
  });
});

describe("notifications", () => {
  it("a failed message is recorded, retried, and never sent twice for the same event", async () => {
    const input = { eventKey: "test.event:1", templateKey: "application_received", channels: ["email" as const], to: { name: "Fail", email: "someone+fail@example.test" }, vars: { reference_id: "X" } };
    const [id] = await notify(input);
    let [n] = await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.id, id));
    expect(n.status).toBe("queued"); expect(n.attempts).toBe(1); expect(n.lastError).toMatch(/Simulated provider failure/);
    expect(await notify(input)).toEqual([]); // same event + template + recipient + channel: no second row
    await db.update(schema.teamNotifications).set({ status: "failed" }).where(eq(schema.teamNotifications.id, id));
    await retryNotification(id);
    [n] = await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.id, id));
    expect(n.status).toBe("simulated"); expect(n.attempts).toBe(2);
  });
});

describe("interviews", () => {
  it("rescheduling moves the reminders to the new time and scorecards stay private to each interviewer", async () => {
    const hrm = await ctx(U.hrm);
    await A.applicationAction(hrm, S.a1!, "shortlist");
    const start = days(3);
    S.int = await I.scheduleInterview(hrm, S.a1!, { title: "Round 1", mode: "video", startsAt: ist(start), durationMinutes: 45, meetingLink: "https://meet.example.test/x", location: "", panel: [U.interviewer, U.salesMgr], reason: "" });
    // count only the interview-reminder rule: other rules (for example the Phase 2 manager digest) may also run at these times
    const reminders = async (at: Date) => { const n = async () => (await db.select().from(schema.automationRuns).where(eq(schema.automationRuns.ruleId, "rule_interview_reminder"))).length; const before = await n(); await runDueRules(at); return (await n()) - before; };
    expect(await reminders(new Date(+start - 30 * 3600_000))).toBe(0); // more than 24 hours before: nothing yet
    const newStart = days(5);
    await I.rescheduleInterview(hrm, S.int, { startsAt: ist(newStart), reason: "Panel member unavailable" });
    const [i] = await db.select().from(schema.interviews).where(eq(schema.interviews.id, S.int));
    expect(i.status).toBe("rescheduled"); expect(i.rescheduleCount).toBe(1);
    expect(await reminders(new Date(+start - 3600_000))).toBe(0); // the old time no longer triggers a reminder
    const at = new Date(+i.startsAt - 3600_000);
    expect(await reminders(at)).toBe(1); // the new time does
    expect(await reminders(at)).toBe(0); // and only once
    const rem = (await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.templateKey, "interview_reminder")));
    expect(rem.some((r) => r.channel === "email" && r.recipientAddress === "cand1@example.test")).toBe(true);

    const interviewer = await ctx(U.interviewer);
    await I.interviewOutcome(hrm, S.int, "complete");
    await expect(I.recordDecision(interviewer, S.a1!, "recommend", "I would like to decide this")).rejects.toBeInstanceOf(Forbidden);
    await I.submitScorecard(interviewer, S.int, { ratings: I.DEFAULT_CRITERIA.map((c) => ({ key: c.key, score: 4 })), recommendation: "yes", comments: "PRIVATE-SCORECARD-COMMENT" });
    await expect(I.submitScorecard(await ctx(U.hrs), S.int, { ratings: [], recommendation: "yes", comments: "" })).rejects.toThrow(/panel member/);
    const row = await A.getApplication(interviewer, S.a1!);
    const seen = await I.interviewsForApplication(interviewer, row!.app);
    expect(seen![0].scorecards.find((c) => c.interviewerUserId === U.salesMgr)!.hidden).toBe(true);
    expect(JSON.stringify(await I.candidateInterviews(S.a1!))).not.toContain("PRIVATE-SCORECARD-COMMENT");
    await I.recordDecision(hrm, S.a1!, "recommend", "Recommended by the panel. Selected.");
    expect((await db.select().from(schema.applications).where(eq(schema.applications.id, S.a1!)))[0].status).toBe("selected");
  });
});

describe("offers and signature", () => {
  it("salary is hidden without the explicit grant, needs the second step, and every view is logged", async () => {
    const hrm = await ctx(U.hrm), admin = await ctx(U.admin);
    await expect(O.saveOffer(hrm, S.a1!, offerInput("40000"))).rejects.toBeInstanceOf(Forbidden);
    await ORG.grantField(admin, { userId: U.hrm, field: "salary", reason: "drafts offers" });
    const withGrant = await ctx(U.hrm);
    S.offer = await O.saveOffer(withGrant, S.a1!, offerInput("40000"));
    const row = await A.getApplication(withGrant, S.a1!);
    expect(JSON.stringify(await O.offersForApplication(withGrant, row!.app))).not.toMatch(/payEnc|annualCtc|40000|4000000/);
    await expect(O.revealPay(withGrant, S.offer)).rejects.toBeInstanceOf(StepUpRequired);
    await expect(O.revealPay(await ctx(U.salesMgr), S.offer)).rejects.toBeInstanceOf(Forbidden);
    await recordStepUp(withGrant, "otp");
    expect((await O.revealPay(withGrant, S.offer)).annualCtcPaise).toBe(40000 * 12 * 100);
    const views = await db.select().from(schema.teamSensitiveViews).where(eq(schema.teamSensitiveViews.recordId, S.offer));
    expect(views.length).toBe(1); expect(views[0].userId).toBe(U.hrm);
    const [o] = await db.select().from(schema.offers).where(eq(schema.offers.id, S.offer));
    expect(o.payEnc).not.toContain("40000"); // encrypted at rest
  });

  it("an offer outside the pay band needs a written reason", async () => {
    const hrm = await ctx(U.hrm);
    await O.saveOffer(hrm, S.a1!, offerInput("90000"));
    await expect(O.submitOffer(hrm, S.offer!)).rejects.toThrow(/written reason/);
    await O.saveOffer(hrm, S.a1!, offerInput("90000", "Rare skill set"));
    await O.submitOffer(hrm, S.offer!);
    const [a] = await db.select().from(schema.approvals).where(and(eq(schema.approvals.recordId, S.offer!), eq(schema.approvals.status, "pending")));
    expect(a.kind).toBe("exception"); expect(a.summary).toMatch(/Rare skill set/);
  });

  it("only the Super Admin approves an offer, after the second step; editing an approved offer cancels it and its link", async () => {
    const hrm = await ctx(U.hrm), admin2 = await ctx(U.admin2);
    const [a] = await db.select().from(schema.approvals).where(and(eq(schema.approvals.recordId, S.offer!), eq(schema.approvals.status, "pending")));
    await expect(decideApproval(hrm, a.id, "approved", null)).rejects.toThrow(); // requester, and not the approver
    await db.delete(schema.teamStepUps).where(eq(schema.teamStepUps.sessionId, admin2.sessionId));
    await expect(decideApproval(admin2, a.id, "approved", null)).rejects.toBeInstanceOf(StepUpRequired);
    expect((await db.select().from(schema.approvals).where(eq(schema.approvals.id, a.id)))[0].status).toBe("pending"); // rolled back
    await recordStepUp(admin2, "otp");
    await decideApproval(admin2, a.id, "approved", null);
    const first = await O.sendOffer(hrm, S.offer!);
    const oldToken = first.link.replace(/\/$/, "").split("/").pop()!;
    expect((await O.offerByToken(oldToken)).state).toBe("ok");

    const v2 = await O.saveOffer(hrm, S.a1!, offerInput("42000")); // material edit after approval and sending
    expect(v2).not.toBe(S.offer);
    const [old] = await db.select().from(schema.offers).where(eq(schema.offers.id, S.offer!));
    const [neu] = await db.select().from(schema.offers).where(eq(schema.offers.id, v2));
    expect(old.status).toBe("revoked"); expect(neu.status).toBe("draft"); expect(neu.version).toBe(2);
    expect((await O.offerByToken(oldToken)).state).toBe("replaced");
    await expect(O.respondToOffer(oldToken, "accept")).rejects.toThrow(/no longer valid/);
    await expect(O.sendOffer(hrm, v2)).rejects.toThrow(/approved offer/); // the new version needs approval again
    await O.submitOffer(hrm, v2);
    await approve("offer", v2, admin2);
    S.offer = v2;
    S.token = (await O.sendOffer(hrm, v2)).link.replace(/\/$/, "").split("/").pop()!;
  });

  it("a forged callback is refused, a repeated one changes nothing, and the document hash must match", async () => {
    await O.respondToOffer(S.token!, "accept");
    const [sig] = await db.select().from(schema.signatures).where(eq(schema.signatures.offerId, S.offer!));
    expect(sig.simulated).toBe(true);
    const good = E.buildMockCallback({ providerRef: sig.providerRef!, event: "signed", documentSha256: sig.documentSha256, providerEventId: "evt-1" });
    expect(E.esignProvider().verifyCallback(good.rawBody, "0".repeat(64))).toBeNull(); // wrong signature
    expect(E.esignProvider().verifyCallback(good.rawBody.replace("signed", "declined"), good.signature)).toBeNull(); // body changed after signing
    expect(E.esignProvider().verifyCallback(good.rawBody, null)).toBeNull();
    const wrongDoc = E.buildMockCallback({ providerRef: sig.providerRef!, event: "signed", documentSha256: "f".repeat(64) });
    expect(await O.processSignatureEvent(E.esignProvider().verifyCallback(wrongDoc.rawBody, wrongDoc.signature)!)).toBe("mismatch");
    expect((await db.select().from(schema.signatures).where(eq(schema.signatures.id, sig.id)))[0].status).toBe("requested");
    expect(await K.kycState(S.a1!).then((k) => k.started)).toBe(false); // no identity documents before a signed offer
    const cb = E.esignProvider().verifyCallback(good.rawBody, good.signature)!;
    expect(await O.processSignatureEvent(cb)).toBe("processed");
    expect(await O.processSignatureEvent(cb)).toBe("duplicate");
    expect((await db.select().from(schema.signatureEvents).where(eq(schema.signatureEvents.signatureId, sig.id))).length).toBe(1);
    expect((await K.kycState(S.a1!)).items.length).toBe(7);
  });
});

describe("documents and joining", () => {
  it("KYC files need the grant and the second step; a correction keeps the earlier attempt; links are bound to the viewer", async () => {
    const admin = await ctx(U.admin);
    const items = (await K.kycState(S.a1!)).items;
    await expect(K.submitKycDocument("someone-else", S.a1!, items[0].r.id, await pdfFile("doc"))).rejects.toThrow(/not found/i);
    for (const it of items) await K.submitKycDocument(S.cand1!, S.a1!, it.r.id, await pdfFile(it.r.key), { last4: "1234" });
    const first = (await K.kycState(S.a1!)).items[0];
    expect(first.s.status).toBe("submitted");
    await expect(K.reviewKycDocument(await ctx(U.hrm), first.s.id, "verify")).rejects.toBeInstanceOf(Forbidden); // no KYC grant yet
    await expect(K.kycFileLink(await ctx(U.hrs), first.s.id)).rejects.toBeInstanceOf(Forbidden);
    await ORG.grantField(admin, { userId: U.hrm, field: "kyc_documents", reason: "checks joining documents" });
    const hrm = await ctx(U.hrm);
    const link = await K.kycFileLink(hrm, first.s.id);
    const u = new URL(link, "http://x"), fileId = u.pathname.split("/").filter(Boolean).pop()!;
    expect(await readFileByLink({ fileId, viewerId: U.hrm, exp: u.searchParams.get("exp")!, sig: u.searchParams.get("sig")! })).toBeTruthy();
    expect(await readFileByLink({ fileId, viewerId: U.hrs, exp: u.searchParams.get("exp")!, sig: u.searchParams.get("sig")! })).toBeNull(); // someone else's link
    expect(await readFileByLink({ fileId, viewerId: U.hrm, exp: "1", sig: u.searchParams.get("sig")! })).toBeNull(); // expired
    expect((await db.select().from(schema.teamFileAccess).where(eq(schema.teamFileAccess.fileId, fileId))).length).toBe(1);

    await K.reviewKycDocument(hrm, first.s.id, "needs_correction", "The photo is blurred. Please upload a clear copy.");
    await expect(J.activateEmployee(hrm, S.a1!, { confirm: true })).rejects.toThrow(/Not ready/);
    await K.submitKycDocument(S.cand1!, S.a1!, first.r.id, await pdfFile("clear"), { reuploadReason: "clearer scan" });
    const after = (await K.kycState(S.a1!)).items.find((x) => x.r.id === first.r.id)!;
    expect(after.s.attempt).toBe(2); expect(after.history.length).toBe(1); expect(after.history[0].reviewReason).toMatch(/blurred/);
    for (const it of (await K.kycState(S.a1!)).items) await K.reviewKycDocument(hrm, it.s.id, "verify");
    expect((await K.kycState(S.a1!)).allRequiredVerified).toBe(true);
  });

  it("joining creates exactly one employee, even when the button is pressed twice at the same moment", async () => {
    const hrm = await ctx(U.hrm);
    await expect(J.activateEmployee(hrm, S.a1!, { confirm: true })).rejects.toThrow(/policies/);
    for (const p of J.REQUIRED_POLICIES) await J.acceptPolicy(S.a1!, p, 0, null);
    await expect(J.activateEmployee(await ctx(U.salesMgr), S.a1!, { confirm: true })).rejects.toBeInstanceOf(Forbidden);
    const [x, y] = await Promise.all([J.activateEmployee(hrm, S.a1!, { confirm: true }), J.activateEmployee(hrm, S.a1!, { confirm: true })]);
    expect(x.employeeId).toBe(y.employeeId); expect([x.already, y.already].filter((b) => !b).length).toBe(1);
    const z = await J.activateEmployee(hrm, S.a1!, { confirm: true });
    expect(z.already).toBe(true);
    const emps = await db.select().from(schema.employees).where(eq(schema.employees.applicationId, S.a1!));
    expect(emps.length).toBe(1); expect(emps[0].status).toBe("active");
    expect((await db.select().from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.email, "cand1@example.test")))).length).toBe(1);
    expect((await db.select().from(schema.employeeCompensation).where(eq(schema.employeeCompensation.employeeId, emps[0].id))).length).toBe(1);
    expect((await db.select().from(schema.teamUserRoles).where(eq(schema.teamUserRoles.userId, emps[0].userId!))).length).toBe(1);
    await automationTick();
    expect((await db.select().from(schema.onboardingChecklists).where(eq(schema.onboardingChecklists.employeeId, emps[0].id))).length).toBe(1);
    // Phase 2, end of the full chain: the new person's first assigned task and first call exist, and the manager has the orientation task
    const firstTasks = await db.select().from(schema.tasks).where(eq(schema.tasks.ownerUserId, emps[0].userId!));
    expect(firstTasks.map((t) => t.title)).toContain("Your first week at Vishwaship");
    expect(firstTasks.some((t) => /policies/.test(t.title))).toBe(false); // policies accepted before joining are carried over
    expect((await db.select().from(schema.employeePolicyAcks).where(eq(schema.employeePolicyAcks.employeeId, emps[0].id))).length).toBe(J.REQUIRED_POLICIES.length);
    const firstCalls = await db.select().from(schema.calls).where(eq(schema.calls.assigneeUserId, emps[0].userId!));
    expect(firstCalls.length).toBe(1); expect(firstCalls[0].subject).toMatch(/Welcome call/);
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.dedupeKey, `onb:${emps[0].id}:orientation`))).length).toBe(1);
    await automationTick(); // a second round creates nothing twice
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.ownerUserId, emps[0].userId!))).length).toBe(firstTasks.length);
    const [v] = await db.select().from(schema.vacancies).where(eq(schema.vacancies.id, S.sales!.vacancyId));
    expect(v.filled).toBe(1); expect(v.status).toBe("filled");
    const newHire = await loadTeamContext({ userId: emps[0].userId!, sessionId: "s-new", name: "x", email: null, role: null });
    expect(newHire && can(newHire, "application", "view")).toBe(false); // a new employee sees nothing of hiring
  });
});

describe("manager replacement", () => {
  it("moves open approvals and the team to the new manager and ends the old manager's rights in one step", async () => {
    const admin = await ctx(U.admin), old = await ctx(U.salesMgr);
    const id = await R.saveRequisition(old, { departmentId: dep.sales, title: "Sales Lead", headcount: 1, employmentType: "permanent", reportingManagerId: U.salesMgr, bandMin: "", bandMax: "", targetDate: "" });
    await db.insert(schema.approvals).values({ id: "apr_owned_by_old", kind: "exception", recordType: "test", recordId: "t1", title: "Owned by the old manager", requestedBy: U.hrm, ownerRole: "department_manager", ownerUserId: U.salesMgr });
    const r = await ORG.appointManager(admin, { departmentId: dep.sales, userId: U.salesMgr2, reason: "Esha moved to another city" });
    expect(r.replaced).toBe(U.salesMgr); expect(r.approvalsMoved).toBe(1); expect(r.reportsMoved).toBeGreaterThanOrEqual(1);
    expect((await db.select().from(schema.approvals).where(eq(schema.approvals.id, "apr_owned_by_old")))[0].ownerUserId).toBe(U.salesMgr2);
    expect((await db.select().from(schema.requisitions).where(eq(schema.requisitions.id, id)))[0].reportingManagerId).toBe(U.salesMgr2);
    expect(await loadTeamContext({ userId: U.salesMgr, sessionId: "s-old", name: "x", email: null, role: null })).toBeNull(); // no rights left
    await expect(A.getApplication(old, S.a1!)).resolves.toBeTruthy(); // a context built before the change is stale…
    expect((await approvalQueue(await ctx(U.salesMgr2))).some((a) => a.id === "apr_owned_by_old" && a.canDecide)).toBe(true); // …every request builds a fresh one
    expect(can(await ctx(U.salesMgr2), "application", "view", { departmentId: dep.sales })).toBe(true);
  });

  it("suspending a person blocks them and is recorded", async () => {
    const admin = await ctx(U.admin);
    await ORG.setSuspended(admin, U.interviewer, true, "Left the company");
    expect((await db.select().from(schema.users).where(eq(schema.users.id, U.interviewer)))[0].active).toBe(false);
    expect((await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "permission.suspended"))).length).toBe(1);
    await expect(ORG.setSuspended(admin, U.admin, true, "x")).rejects.toThrow(/yourself/);
  });
});

describe("automation engine", () => {
  it("has all 25 default rules, later-phase ones off, and shows failures for retry", async () => {
    await automationTick(); // onboarding (Phase 2) creates tasks, which are events of their own
    const h = await automationHealth();
    expect(h.rules.length).toBe(25); // 16 from Phase 1 + 3 from Phase 2 + 6 new department rules (the 7th was a Phase 1 placeholder)
    expect(h.rules.filter((r) => r.enabled).length).toBe(20); // 7 hiring + 6 daily-work + 7 department rules
    expect(h.rules.filter((r) => r.actionType === "later_phase").every((r) => !r.enabled)).toBe(true);
    expect(h.pendingEvents).toBe(0);
  });
});
