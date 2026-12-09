import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";

/**
 * Phase 4 acceptance scenarios (department workspaces), run through the real services on an in-memory database with
 * every migration applied. All people, leads, salaries and bills are synthetic. Nothing is sent and nothing is paid.
 */
vi.setConfig({ testTimeout: 60_000 });
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("server-only", () => ({}));

const { loadTeamContext, recordStepUp, StepUpRequired, can } = await import("@/server/team/authz");
const { decideApproval } = await import("@/server/team/approvals");
const { automationTick, runDueRules, automationHealth } = await import("@/server/team/automation");
const { encryptJson } = await import("@/server/security/crypto");
const ORG = await import("@/server/team/org");
const C = await import("@/server/team/work/core");
const T = await import("@/server/team/work/tasks");
const CORE = await import("@/server/team/dept/core");
const HR = await import("@/server/team/dept/hr");
const MKT = await import("@/server/team/dept/marketing");
const SALES = await import("@/server/team/dept/sales");
const FIN = await import("@/server/team/dept/finance");
type Ctx = NonNullable<Awaited<ReturnType<typeof loadTeamContext>>>;

const U = { admin: "u_admin", admin2: "u_admin2", hrm: "u_hrm", salesMgr: "u_sales_mgr", mktMgr: "u_mkt_mgr", s1: "u_s1", s2: "u_s2", m1: "u_m1", fin: "u_fin", fs: "u_fs" };
const dep: Record<string, string> = {};
const ctx = async (userId: string): Promise<Ctx> => {
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
  const c = await loadTeamContext({ userId, sessionId: `s-${userId}`, name: u.name, email: u.email, role: u.staffRole });
  if (!c) throw new Error(`no context for ${userId}`);
  return c;
};
const pending = async (recordType: string, recordId: string) => (await db.select().from(schema.approvals).where(and(eq(schema.approvals.recordType, recordType), eq(schema.approvals.recordId, recordId), eq(schema.approvals.status, "pending"))))[0];
const notes = async (prefix: string) => db.select().from(schema.teamNotifications).where(like(schema.teamNotifications.eventKey, `${prefix}%`));
const flowOf = (flow: "lead_handoff" | "rate_exception" | "payroll_inputs", recordType: string, recordId: string) => CORE.getFlow({ flow, recordType, recordId });
const today = C.istDay(new Date());
const lastMonth = C.addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
const YEARLY = 48_000_000; // ₹4,80,000 a year = ₹40,000 a month (synthetic)

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [k, id] of Object.entries(U)) await db.insert(schema.users).values({ id, kind: "staff", name: `Test ${k}`, email: `${k}@example.test`, staffRole: null });
  for (const d of await db.select().from(schema.departments)) dep[d.key] = d.id;
  const roles = await db.select().from(schema.teamRoles);
  for (const u of [U.admin, U.admin2]) await db.insert(schema.teamUserRoles).values({ id: `tur_${u}`, userId: u, roleId: roles.find((r) => r.key === "super_admin")!.id });
  const admin = await ctx(U.admin);
  await recordStepUp(admin, "totp");
  await ORG.assignRole(admin, { userId: U.hrm, roleKey: "hr_manager", departmentId: dep.hr, reason: "test" });
  await ORG.assignRole(admin, { userId: U.fin, roleKey: "finance_manager", departmentId: dep.finance, reason: "test" });
  await ORG.assignRole(admin, { userId: U.fs, roleKey: "finance_staff", departmentId: dep.finance, reason: "test" });
  await ORG.appointManager(admin, { departmentId: dep.sales, userId: U.salesMgr, reason: "test" });
  await ORG.appointManager(admin, { departmentId: dep.marketing, userId: U.mktMgr, reason: "test" });
  for (const u of [U.s1, U.s2]) await ORG.assignRole(admin, { userId: u, roleKey: "department_staff", departmentId: dep.sales, reason: "test" });
  await ORG.assignRole(admin, { userId: U.m1, roleKey: "department_staff", departmentId: dep.marketing, reason: "test" });
  const joined = new Date(Date.now() - 80 * 86400_000);
  // giving a role already made each person an employee record; turn four of them into people who joined through hiring
  const emp = (u: string, code: string, d: string, mgr: string | null) => db.update(schema.employees).set({ id: `emp_${u}`, employeeCode: code, departmentId: d, managerUserId: mgr, jobTitle: "Synthetic role", status: "active", source: "hiring", joinedAt: joined, startDate: joined }).where(eq(schema.employees.userId, u));
  await emp(U.s1, "T-001", dep.sales, U.salesMgr); await emp(U.s2, "T-002", dep.sales, U.salesMgr); await emp(U.m1, "T-003", dep.marketing, U.mktMgr); await emp(U.fs, "T-004", dep.finance, U.fin);
  for (const u of [U.s1, U.s2, U.m1]) await db.insert(schema.employeeCompensation).values({ id: `cmp_${u}`, employeeId: `emp_${u}`, effectiveFrom: joined, payEnc: encryptJson([]), annualCtcPaiseEnc: encryptJson(YEARLY) });
  // s1 was present on every working day of last month; the others have nothing recorded
  for (const day of C.workingDaysBetween(`${lastMonth}-01`, C.addDays(`${today.slice(0, 7)}-01`, -1))) await db.insert(schema.attendanceDays).values({ id: `att_${day}`, userId: U.s1, employeeId: `emp_${U.s1}`, day, status: "present" });
}, 180_000);

describe("department workspaces are kept apart", () => {
  it("lets each department open only its own workspace, also when the service is called directly", async () => {
    const m1 = await ctx(U.m1), s1 = await ctx(U.s1), mgr = await ctx(U.salesMgr), hrm = await ctx(U.hrm);
    expect(can(m1, "campaign", "view", { departmentId: dep.marketing })).toBe(true);
    expect(can(s1, "campaign", "view", { departmentId: dep.marketing })).toBe(false);
    expect(CORE.inDepartment(m1, "sales")).toBe(false);
    await expect(MKT.listCampaigns(s1)).rejects.toThrow();
    await expect(MKT.createCampaign(mgr, { name: "x", channel: "meta", startDay: today })).rejects.toThrow();
    await expect(FIN.listPayroll(m1)).rejects.toThrow();
    await expect(FIN.listPayroll(hrm)).rejects.toThrow();
    await expect(FIN.financeOverview(mgr)).rejects.toThrow();
    await expect(FIN.listPayables(s1)).rejects.toThrow();
    await expect(HR.listProbation(s1)).rejects.toThrow();
  });
  it("shows the directory by scope and never carries salary", async () => {
    const all = await HR.directory(await ctx(U.hrm));
    expect(all.length).toBe(8); // everyone who holds a role, except the two owners
    const team = await HR.directory(await ctx(U.salesMgr));
    expect(team.map((p) => p.code).filter((c) => c.startsWith("T-")).sort()).toEqual(["T-001", "T-002"]);
    expect(team.length).toBe(3); // the two salespeople and the manager
    expect((await HR.directory(await ctx(U.s1))).map((p) => p.code)).toEqual(["T-001"]);
    expect(JSON.stringify(all)).not.toMatch(/ctc|payEnc|48000000/i);
  });
});

describe("marketing: creatives, budget, spend, leads", () => {
  let camp = "";
  it("needs an approved creative and budget before a paid campaign goes live; the right person approves each", async () => {
    const m1 = await ctx(U.m1);
    camp = await MKT.createCampaign(m1, { name: "Surat sellers", channel: "meta", startDay: today });
    await expect(MKT.setCampaignStatus(m1, camp, "live")).rejects.toThrow(/creative/);
    const cr = await MKT.submitCreative(m1, { campaignId: camp, title: "Reel 1", link: "https://example.test/reel-1" });
    const ap = await pending("campaign_creative", cr);
    expect(ap.ownerUserId).toBe(U.mktMgr);
    await expect(decideApproval(await ctx(U.salesMgr), ap.id, "approved", null)).rejects.toThrow(); // another department's manager
    await expect(decideApproval(m1, ap.id, "approved", null)).rejects.toThrow(); // own request
    await decideApproval(await ctx(U.mktMgr), ap.id, "approved", null);
    await expect(MKT.setCampaignStatus(m1, camp, "live")).rejects.toThrow(/budget/);

    const b = await MKT.requestBudget(m1, { campaignId: camp, amountRupees: "3000", reason: "One week of ads" });
    expect(b.approver).toBe("Finance");
    await expect(MKT.recordSpend(m1, { campaignId: camp, day: today, amountRupees: "100" })).rejects.toThrow(/approved budget/); // nothing approved yet
    await decideApproval(await ctx(U.fin), (await pending("campaign_budget", b.id)).id, "approved", null);
    await MKT.setCampaignStatus(m1, camp, "live");
    await MKT.recordSpend(m1, { campaignId: camp, day: today, amountRupees: "2000" });
    await expect(MKT.recordSpend(m1, { campaignId: camp, day: today, amountRupees: "1500" })).rejects.toThrow(/approved budget/);
    expect(await MKT.campaignSpend(camp)).toBe(200_000);

    const big = await MKT.requestBudget(m1, { campaignId: camp, amountRupees: "6000", reason: "Scale up" });
    expect(big.approver).toBe("the owner");
    const bigAp = await pending("campaign_budget", big.id);
    expect(bigAp.ownerRole).toBe("super_admin");
    await expect(decideApproval(await ctx(U.fin), bigAp.id, "approved", null)).rejects.toThrow();
  });
  it("never makes the same person two leads, attributes by tracking link, and keeps an unrecognised source as unknown", async () => {
    const [c] = await db.select().from(schema.campaigns).where(eq(schema.campaigns.id, camp));
    const a = await MKT.intakeLead({ name: "Synthetic Buyer", mobile: "9000011111", utmCampaign: c.utmCampaign, utmSource: c.utmSource }, null);
    const again = await MKT.intakeLead({ name: "Synthetic Buyer", mobile: "+91 90000 11111", source: "website" }, null);
    expect(a.duplicate).toBe(false);
    expect(again).toMatchObject({ id: a.id, duplicate: true });
    const [row] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, a.id));
    expect(row).toMatchObject({ campaignId: camp, sourceKey: "meta_form" }); // first touch kept
    const u = await MKT.intakeLead({ name: "Synthetic Walk-in", mobile: "9000022222", source: "tiktok" }, null);
    expect(u.sourceKey).toBe("unknown");
    const k = await MKT.marketingKpis(await ctx(U.mktMgr));
    expect(k.leads).toBe(2);
    expect(k.unknown).toBe(1);
    expect(k.cplPaise).toBe(100_000);
    expect(k.sources.find((s) => s.key === "unknown")?.leads).toBe(1);
  });
});

describe("Marketing → Sales lead handoff", () => {
  let lead = "";
  it("hands a lead to one salesperson with a time limit, once", async () => {
    const m1 = await ctx(U.m1);
    lead = (await MKT.intakeLead({ name: "Synthetic Textiles", mobile: "9000033333", company: "Synthetic Textiles", source: "referral" }, U.m1)).id;
    await expect(MKT.handoffLead(await ctx(U.s1), lead, { note: "x" })).rejects.toThrow(); // Sales cannot hand over for Marketing
    const h = await MKT.handoffLead(m1, lead, { note: "Ships 300 parcels a month", toUserId: U.s1 });
    const again = await MKT.handoffLead(m1, lead, { note: "Ships 300 parcels a month", toUserId: U.s1 });
    expect(again).toMatchObject({ flowId: h.flowId, restarted: false });
    expect((await db.select().from(schema.deptFlows).where(eq(schema.deptFlows.recordId, lead))).length).toBe(1);
    expect((await db.select().from(schema.calls).where(and(eq(schema.calls.relatedId, lead), eq(schema.calls.status, "scheduled")))).length).toBe(1);
    expect((await SALES.listLeads(await ctx(U.s1))).map((l) => l.id)).toEqual([lead]);
    expect(await SALES.listLeads(await ctx(U.s2))).toEqual([]); // another salesperson does not see it
    expect(await SALES.listLeads(m1)).toEqual([]);
    await expect(SALES.getLead(await ctx(U.s2), lead)).rejects.toThrow();
    expect((await SALES.listLeads(await ctx(U.salesMgr))).length).toBe(1);
  });
  it("tells the manager once when the first call is late", async () => {
    const late = new Date(Date.now() + 3 * 3600_000);
    await runDueRules(late); await runDueRules(new Date(+late + 60_000));
    const f = await flowOf("lead_handoff", "crm_lead", lead);
    expect(f?.escalatedAt).toBeTruthy();
    expect((await notes(`flow.late:${f!.id}`)).filter((n) => n.recipientUserId === U.salesMgr && n.channel === "in_app").length).toBe(1);
  });
  it("lets Sales send it back with a reason, and Marketing hand it over again", async () => {
    const s1 = await ctx(U.s1);
    await expect(MKT.sendLeadBack(await ctx(U.s2), lead, "not mine")).rejects.toThrow();
    await MKT.sendLeadBack(s1, lead, "Number does not connect");
    expect((await flowOf("lead_handoff", "crm_lead", lead))?.status).toBe("failed");
    expect((await MKT.intakeQueue(await ctx(U.m1))).find((l) => l.id === lead)?.sentBack).toBe("Number does not connect");
    expect(await SALES.listLeads(s1)).toEqual([]);
    const r = await MKT.handoffLead(await ctx(U.m1), lead, { note: "Number corrected", toUserId: U.s1 });
    expect(r.restarted).toBe(true);
    const f = await flowOf("lead_handoff", "crm_lead", lead);
    expect(f).toMatchObject({ status: "open", attempts: 2, escalatedAt: null });
    await SALES.acceptLead(s1, lead);
    expect((await flowOf("lead_handoff", "crm_lead", lead))?.status).toBe("accepted");
    expect((await SALES.salesKpis(s1)).contacted).toBe(1);
  });

  describe("Sales → Finance rate exception", () => {
    it("blocks a below-standard quote until its exception is approved by someone else", async () => {
      const s1 = await ctx(U.s1);
      await expect(SALES.handoffWon(s1, lead, { summary: "Agreed" })).rejects.toThrow(/discovery/);
      await SALES.saveDiscovery(s1, lead, { segment: "b2c", lanes: "Surat to Delhi", monthlyShipments: "300", avgWeightKg: "0.5", codNeed: "some" });
      const q = await SALES.createQuote(s1, { leadId: lead, title: "Standard B2C", offerText: "Synthetic offer", markupPercent: "20" });
      expect(q.needsException).toBe(true);
      await expect(SALES.sendQuote(s1, q.id)).rejects.toThrow(/rate exception/);
      const ex = await SALES.requestRateException(s1, { leadId: lead, quoteId: q.id, requestedPercent: "20", expectedMonthlyShipments: "300", reason: "High volume" });
      expect(ex.approver).toBe("Finance");
      const ap = await pending("rate_exception", ex.id);
      expect(ap.ownerRole).toBe("finance_manager");
      await expect(decideApproval(s1, ap.id, "approved", null)).rejects.toThrow();
      await expect(decideApproval(await ctx(U.salesMgr), ap.id, "approved", null)).rejects.toThrow();
      await expect(SALES.sendQuote(s1, q.id)).rejects.toThrow(/rate exception/); // still pending
      // retry path: Finance asks for changes, Sales sends a new version
      await decideApproval(await ctx(U.fin), ap.id, "changes_requested", "Show the expected volume by month");
      expect((await flowOf("rate_exception", "rate_exception", ex.id))?.status).toBe("failed");
      const ex2 = await SALES.requestRateException(s1, { leadId: lead, quoteId: q.id, requestedPercent: "20", expectedMonthlyShipments: "350", reason: "High volume, 350 a month from month two" });
      await decideApproval(await ctx(U.fin), (await pending("rate_exception", ex2.id)).id, "approved", null);
      expect((await flowOf("rate_exception", "rate_exception", ex2.id))?.status).toBe("done");
      await SALES.sendQuote(s1, q.id);
      await automationTick();
      expect([...new Set((await notes(`rate_exception.decided:${ex2.id}`)).map((n) => n.recipientUserId))]).toEqual([U.s1]);
      // an approval changes no price by itself: the owner is only told to set it in Pricing
      expect([...new Set((await notes(`rate_exception.apply:${ex2.id}`)).map((n) => n.recipientUserId))].sort()).toEqual([U.admin, U.admin2]);
      expect((await db.select().from(schema.rateExceptions).where(eq(schema.rateExceptions.id, ex2.id)))[0]).toMatchObject({ status: "approved", orgId: null, decidedBy: U.fin });
    });
    it("sends a request below the floor to the owner", async () => {
      const s1 = await ctx(U.s1);
      const low = await SALES.requestRateException(s1, { leadId: lead, requestedPercent: "10", expectedMonthlyShipments: "2000", reason: "Strategic account" });
      expect(low.approver).toBe("the owner");
      const ap = await pending("rate_exception", low.id);
      expect(ap.ownerRole).toBe("super_admin");
      await expect(decideApproval(await ctx(U.fin), ap.id, "approved", null)).rejects.toThrow();
      await expect(SALES.requestRateException(s1, { leadId: lead, requestedPercent: "30", expectedMonthlyShipments: "10", reason: "x" })).rejects.toThrow(/no approval is needed/);
    });
    it("keeps a won account's note until the client signs up, and records lost reasons", async () => {
      const s1 = await ctx(U.s1);
      const h = await SALES.handoffWon(s1, lead, { summary: "Agreed standard B2C rates, starts next week" });
      expect(h.linked).toBe(false);
      expect((await db.select().from(schema.accountHandoffs))[0]).toMatchObject({ status: "open", leadId: lead });
      const other = (await MKT.intakeLead({ name: "Synthetic Lost", mobile: "9000044444", source: "call" }, U.m1)).id;
      await MKT.handoffLead(await ctx(U.m1), other, { note: "Asked for a call", toUserId: U.s1 });
      await expect(SALES.markLost(s1, other, { reason: "" })).rejects.toThrow();
      await SALES.markLost(s1, other, { reason: "price" });
      const k = await SALES.salesKpis(await ctx(U.salesMgr));
      expect(k.lostReasons).toEqual([expect.objectContaining({ key: "price", n: 1 })]);
      expect((await flowOf("lead_handoff", "crm_lead", other))?.status).toBe("done");
    });
  });
});

describe("HR → Finance payroll: maker, checker, owner", () => {
  let run = "";
  it("prepares only from a month HR has confirmed, and only with the salary grant", async () => {
    const hrm = await ctx(U.hrm), admin = await ctx(U.admin);
    await expect(FIN.preparePayroll(admin, lastMonth)).rejects.toThrow(/not confirmed/);
    await expect(FIN.confirmPayrollInputs(hrm, today.slice(0, 7))).rejects.toThrow(/after it has ended/);
    await expect(FIN.confirmPayrollInputs(await ctx(U.fs), lastMonth)).rejects.toThrow();
    const c = await FIN.confirmPayrollInputs(hrm, lastMonth);
    expect(c.people).toBeGreaterThanOrEqual(4);
    const f = await flowOf("payroll_inputs", "payroll_period", lastMonth);
    expect(JSON.stringify(f?.payload)).not.toMatch(/48000000|4000000|ctc/i); // the inputs carry no salary
    await expect(FIN.preparePayroll(await ctx(U.fs), lastMonth)).rejects.toThrow(/salary access/);
    await ORG.grantField(admin, { userId: U.fs, field: "salary", reason: "Prepares payroll" });
    const p = await FIN.preparePayroll(await ctx(U.fs), lastMonth);
    run = p.id;
    expect(p.lines).toBe(3);
    expect(p.missing).toContain("Test fs"); // no approved salary on record
    expect((await flowOf("payroll_inputs", "payroll_period", lastMonth))?.status).toBe("accepted");
  });
  it("hides every amount from people without the salary grant, also through the service", async () => {
    const fin = await ctx(U.fin); // Finance Manager, but no salary grant yet
    const seen = await FIN.getPayroll(fin, run);
    expect(seen.sees).toBe(false);
    expect(seen.totalPaise).toBeNull();
    expect(seen.lines.every((l) => l.amounts === null)).toBe(true);
    expect(JSON.stringify(seen)).not.toMatch(/4000000|monthlyPaise":\d/);
    expect(JSON.stringify(await FIN.listPayroll(fin))).not.toMatch(/4000000/);
    await expect(FIN.getPayroll(await ctx(U.hrm), run)).rejects.toThrow();
    await expect(FIN.getPayroll(await ctx(U.s1), run)).rejects.toThrow();
    const [raw] = await db.select().from(schema.payrollLines).where(eq(schema.payrollLines.runId, run));
    expect(raw.amountsEnc).not.toMatch(/4000000/); // encrypted at rest
    const full = await FIN.getPayroll(await ctx(U.fs), run);
    const line = (code: string) => full.lines.find((l) => l.code === code)!.amounts!;
    expect(line("T-001")).toMatchObject({ monthlyPaise: 4_000_000, grossPaise: 4_000_000, netPaise: 4_000_000 }); // present all month
    expect(line("T-003").netPaise).toBe(0); // nothing recorded
    const views = await db.select().from(schema.teamSensitiveViews).where(and(eq(schema.teamSensitiveViews.recordType, "payroll_run"), eq(schema.teamSensitiveViews.recordId, run)));
    expect(views.map((v) => v.userId)).toEqual([U.fs]); // each look at salary amounts is logged; the masked view is not a look
  });
  it("needs three different people, the owner's second confirmation, and records payment only after release", async () => {
    const fs = await ctx(U.fs), admin = await ctx(U.admin);
    await ORG.grantField(admin, { userId: U.fin, field: "salary", reason: "Checks payroll" });
    const fin = await ctx(U.fin);
    const full = await FIN.getPayroll(fs, run);
    await FIN.adjustPayrollLine(fs, full.lines.find((l) => l.code === "T-001")!.id, { amountRupees: "-500", note: "Advance recovered" });
    await expect(FIN.adjustPayrollLine(fs, full.lines.find((l) => l.code === "T-002")!.id, { amountRupees: "100", note: "" })).rejects.toThrow(/what this adjustment/);
    await expect(FIN.submitPayroll(fin, run)).rejects.toThrow(/prepared/);
    await expect(FIN.markPayrollPaid(fs, run, "UTR1")).rejects.toThrow(/after the owner/);
    await FIN.submitPayroll(fs, run);
    await expect(FIN.checkPayroll(fs, run, { decision: "ok" })).rejects.toThrow(); // the maker cannot check
    await expect(FIN.adjustPayrollLine(fs, full.lines[0].id, { amountRupees: "1", note: "late" })).rejects.toThrow(/cannot be changed/);
    await FIN.checkPayroll(fin, run, { decision: "ok" });
    const ap = await pending("payroll_run", run);
    expect(ap).toMatchObject({ ownerRole: "super_admin", amountPaise: null }); // the total is not copied where others could read it
    expect(await FIN.payrollTotalFor(await ctx(U.admin2), run)).toBe(3_950_000);
    expect(await FIN.payrollTotalFor(await ctx(U.hrm), run)).toBeNull();
    await expect(decideApproval(fin, ap.id, "approved", null)).rejects.toThrow(); // Finance cannot release
    await expect(decideApproval(fs, ap.id, "approved", null)).rejects.toThrow();
    await expect(FIN.markPayrollPaid(fs, run, "UTR1")).rejects.toThrow(/after the owner/);
    const owner = await ctx(U.admin2); // no second confirmation yet
    await expect(decideApproval(owner, ap.id, "approved", null)).rejects.toBeInstanceOf(StepUpRequired);
    expect((await db.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, run)))[0].status).toBe("checked");
    await recordStepUp(owner, "totp");
    await decideApproval(owner, ap.id, "approved", null);
    expect((await db.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, run)))[0]).toMatchObject({ status: "released", releasedBy: U.admin2 });
    expect((await flowOf("payroll_inputs", "payroll_period", lastMonth))?.status).toBe("done");

    await automationTick();
    expect((await db.select().from(schema.payslips).where(eq(schema.payslips.period, lastMonth))).length).toBe(3);
    expect(await FIN.generatePayslips(run)).toMatchObject({ made: 0, already: 3 }); // a retry makes nothing twice
    expect((await notes(`payslip:emp_${U.s1}`)).filter((n) => n.channel === "in_app").length).toBe(1);
    await expect(FIN.markPayrollPaid(fs, run, "")).rejects.toThrow(/reference/);
    await FIN.markPayrollPaid(fs, run, "SYNTHETIC-UTR-1");
    await expect(FIN.markPayrollPaid(fs, run, "SYNTHETIC-UTR-2")).rejects.toThrow();
    await expect(FIN.preparePayroll(fs, lastMonth)).rejects.toThrow(); // a paid month cannot be rebuilt
    // payroll amounts never reach the audit log
    const logs = await db.select().from(schema.auditLog).where(like(schema.auditLog.action, "payroll.%"));
    expect(logs.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(logs)).not.toMatch(/4000000|3950000/);
  });
});

describe("salary on record", () => {
  it("is proposed by HR with the salary grant and takes effect only after the owner approves with a second confirmation", async () => {
    const admin = await ctx(U.admin);
    await expect(HR.proposeSalary(await ctx(U.hrm), { employeeId: `emp_${U.fs}`, annualRupees: "360000", effectiveDay: `${lastMonth}-01`, reason: "As per appointment letter" })).rejects.toThrow(/salary access/);
    await expect(HR.proposeSalary(await ctx(U.fin), { employeeId: `emp_${U.s1}`, annualRupees: "360000", effectiveDay: today, reason: "x" })).rejects.toThrow(); // Finance does not set salaries
    await ORG.grantField(admin, { userId: U.hrm, field: "salary", reason: "Records salaries" });
    const hrm = await ctx(U.hrm);
    const [mine] = await db.select().from(schema.employees).where(eq(schema.employees.userId, U.hrm));
    await expect(HR.proposeSalary(hrm, { employeeId: mine.id, annualRupees: "900000", effectiveDay: today, reason: "x" })).rejects.toThrow(/own salary/);
    expect((await HR.salaryStatus(hrm)).find((r) => r.code === "T-004")?.state).toBe("missing");
    const id = await HR.proposeSalary(hrm, { employeeId: `emp_${U.fs}`, annualRupees: "360000", effectiveDay: `${lastMonth}-01`, reason: "As per appointment letter" });
    await expect(HR.proposeSalary(hrm, { employeeId: `emp_${U.fs}`, annualRupees: "400000", effectiveDay: today, reason: "again" })).rejects.toThrow(/already waiting/);
    const ap = await pending("salary_change", id);
    expect(ap).toMatchObject({ ownerRole: "super_admin", amountPaise: null });
    expect(JSON.stringify(ap)).not.toMatch(/360000|36000000/);
    expect(await HR.salaryProposalFor(await ctx(U.salesMgr), id)).toBeNull();
    expect(await HR.salaryProposalFor(admin, id)).toBe(36_000_000);
    await expect(decideApproval(hrm, ap.id, "approved", null)).rejects.toThrow();
    expect((await db.select().from(schema.employeeCompensation).where(eq(schema.employeeCompensation.employeeId, `emp_${U.fs}`))).length).toBe(0); // nothing yet
    await recordStepUp(admin, "totp");
    await decideApproval(admin, ap.id, "approved", null);
    const comp = await db.select().from(schema.employeeCompensation).where(eq(schema.employeeCompensation.employeeId, `emp_${U.fs}`));
    expect(comp.length).toBe(1);
    expect(comp[0].annualCtcPaiseEnc).not.toMatch(/36000000/); // encrypted at rest
    expect((await HR.salaryStatus(hrm)).find((r) => r.code === "T-004")?.state).toBe("on_record");
    expect(JSON.stringify(await db.select().from(schema.auditLog).where(like(schema.auditLog.action, "salary.%")))).not.toMatch(/360000|36000000/);
  });
});

describe("nothing is paid without a recorded approval", () => {
  it("expense: the person's own manager approves, then Finance records the payment", async () => {
    const s1 = await ctx(U.s1), fin = await ctx(U.fin);
    await expect(FIN.submitExpense(s1, { day: today, category: "travel", amountRupees: "900", note: "Client visit" })).rejects.toThrow(/Attach the bill/);
    const e = await FIN.submitExpense(s1, { day: today, category: "travel", amountRupees: "300", note: "Client visit" });
    expect(e.approver).toBe("your manager");
    const ap = await pending("expense_claim", e.id);
    expect(ap.ownerUserId).toBe(U.salesMgr);
    await expect(FIN.markExpensePaid(fin, e.id, "UTR")).rejects.toThrow(/approved/);
    await expect(decideApproval(s1, ap.id, "approved", null)).rejects.toThrow();
    await expect(decideApproval(await ctx(U.mktMgr), ap.id, "approved", null)).rejects.toThrow();
    await decideApproval(await ctx(U.salesMgr), ap.id, "approved", null);
    await expect(FIN.markExpensePaid(await ctx(U.salesMgr), e.id, "UTR")).rejects.toThrow(); // not Finance
    await FIN.markExpensePaid(fin, e.id, "SYNTHETIC-UTR-3");
    expect((await FIN.myExpenses(U.s1))[0]).toMatchObject({ status: "paid", paymentRef: "SYNTHETIC-UTR-3" });
    expect((await FIN.allExpenses(await ctx(U.mktMgr))).length).toBe(0); // another department's claims are not visible
  });
  it("bill: recorded by one person, approved by another, only then marked paid", async () => {
    const fs = await ctx(U.fs), fin = await ctx(U.fin);
    const b = await FIN.addPayable(fs, { vendor: "Synthetic Software Co", category: "software", amountRupees: "1000" });
    expect(b.approver).toBe("the Finance Manager");
    await expect(FIN.markPayablePaid(fs, b.id, "UTR")).rejects.toThrow(/approved/);
    const ap = await pending("payable", b.id);
    await expect(decideApproval(fs, ap.id, "approved", null)).rejects.toThrow();
    await decideApproval(fin, ap.id, "approved", null);
    await FIN.markPayablePaid(fs, b.id, "SYNTHETIC-UTR-4");
    const own = await FIN.addPayable(fin, { vendor: "Synthetic Rent", category: "rent", amountRupees: "500" });
    expect(own.approver).toBe("the owner"); // the Finance Manager's own bill goes up
    const o = await FIN.financeOverview(fin);
    expect(o.payables.pending).toMatchObject({ n: 1 });
  });
});

describe("HR: probation and exits", () => {
  it("creates one review per new joiner with a manager task, and records the manager's decision", async () => {
    await HR.ensureProbationReviews(); // the daily rule may already have done this in an earlier test
    expect(await HR.ensureProbationReviews()).toMatchObject({ created: 0, tasks: 0 }); // a second round makes nothing twice
    expect((await db.select().from(schema.probationReviews)).length).toBe(4); // only the four who joined through hiring
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.relatedType, "probation_review"))).length).toBe(4);
    const mgr = await ctx(U.salesMgr);
    const rows = await HR.listProbation(mgr);
    expect(rows.map((r) => r.code).sort()).toEqual(["T-001", "T-002"]);
    const mine = rows.find((r) => r.code === "T-001")!;
    await expect(HR.decideProbation(await ctx(U.mktMgr), mine.id, { outcome: "confirmed", notes: "x" })).rejects.toThrow();
    await HR.decideProbation(mgr, mine.id, { outcome: "confirmed", rating: 4, notes: "Doing well" });
    await expect(HR.decideProbation(mgr, mine.id, { outcome: "confirmed", notes: "again" })).rejects.toThrow(/already/);
    expect((await HR.hrKpis(await ctx(U.hrm))).headcount).toBe(8);
  });
  it("approves an exit by someone else, then moves the person's work and closes their access", async () => {
    const hrm = await ctx(U.hrm), mgr = await ctx(U.salesMgr);
    await expect(HR.requestExit(await ctx(U.m1), { employeeId: `emp_${U.m1}`, kind: "termination", reason: "x", lastWorkingDay: today })).rejects.toThrow(/own resignation/);
    const lead = (await MKT.intakeLead({ name: "Synthetic Exit Lead", mobile: "9000055555", source: "call" }, U.m1)).id;
    await MKT.handoffLead(await ctx(U.m1), lead, { note: "For s2", toUserId: U.s2 });
    const task = await T.createTask(mgr, { title: "Synthetic open task", ownerUserId: U.s2 });
    const x = await HR.requestExit(mgr, { employeeId: `emp_${U.s2}`, kind: "resignation", reason: "Moving city", lastWorkingDay: today });
    await expect(HR.requestExit(mgr, { employeeId: `emp_${U.s2}`, kind: "resignation", reason: "again", lastWorkingDay: today })).rejects.toThrow(/in progress/);
    await expect(HR.completeExit(hrm, x, { handoverNote: "early" })).rejects.toThrow(/approved/);
    const ap = await pending("employee_exit", x);
    expect(ap.ownerRole).toBe("hr_manager");
    await expect(decideApproval(mgr, ap.id, "approved", null)).rejects.toThrow();
    await decideApproval(hrm, ap.id, "approved", null);
    expect((await db.select().from(schema.employees).where(eq(schema.employees.id, `emp_${U.s2}`)))[0].status).toBe("on_notice");
    await automationTick();
    expect((await db.select().from(schema.tasks).where(and(eq(schema.tasks.relatedType, "employee_exit"), eq(schema.tasks.relatedId, x)))).length).toBe(2);
    const out = await HR.completeExit(hrm, x, { handoverNote: "All handed to the manager" });
    expect(out.tasks).toBeGreaterThanOrEqual(1);
    expect(out.calls).toBeGreaterThanOrEqual(1);
    expect((await db.select().from(schema.tasks).where(eq(schema.tasks.id, task)))[0].ownerUserId).toBe(U.salesMgr);
    expect((await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, lead)))[0].assignedTo).toBe(U.salesMgr);
    expect((await db.select().from(schema.employees).where(eq(schema.employees.id, `emp_${U.s2}`)))[0].status).toBe("exited");
    const [u] = await db.select().from(schema.users).where(eq(schema.users.id, U.s2));
    expect(await loadTeamContext({ userId: U.s2, sessionId: "s-after", name: u.name, email: u.email, role: null })).toBeNull(); // no portal access left
  });
});

describe("automation and migration", () => {
  it("registers the Phase 4 rules, all of which only remind, link or create documents", async () => {
    const h = await automationHealth();
    const keys = h.rules.map((r) => r.key);
    for (const k of ["probation_review_due", "flow_overdue_escalation", "lead_follow_up_reminder", "payroll_payslips", "exit_handover_tasks", "rate_exception_notice", "lead_housekeeping"]) expect(keys).toContain(k);
    const down = readFileSync("./migrations/rollback/0087_team_departments.down.sql", "utf8");
    for (const k of ["probation_review_due", "flow_overdue_escalation", "lead_follow_up_reminder", "payroll_payslips", "exit_handover_tasks", "rate_exception_notice", "lead_housekeeping"]) expect(down).toContain(`'${k}'`);
  });
  it("0087 rollback removes exactly what the migration added and leaves the CRM leads intact", async () => {
    const c2 = new PGlite();
    await migrate(drizzle(c2), { migrationsFolder: "./migrations" });
    const cols = async (t: string) => (await c2.query<{ column_name: string }>(`select column_name from information_schema.columns where table_name = '${t}'`)).rows.map((r) => r.column_name).sort();
    const tables = async () => (await c2.query<{ table_name: string }>(`select table_name from information_schema.tables where table_schema = 'public'`)).rows.map((r) => r.table_name).sort();
    const added = ["probation_reviews", "employee_exits", "campaigns", "campaign_creatives", "campaign_budget_requests", "campaign_spend", "lead_sources", "payroll_runs", "payroll_lines", "expense_claims", "payables", "sales_quotes", "rate_exceptions", "account_handoffs", "dept_flows", "salary_changes"];
    const newCols = ["campaign_id", "utm_source", "utm_medium", "utm_campaign", "source_key", "segment", "lanes", "monthly_shipments", "avg_weight_grams", "cod_need", "lost_reason", "qualified_at", "qualified_by", "handed_off_at"];
    expect(await tables()).toEqual(expect.arrayContaining(added));
    expect(await cols("crm_leads")).toEqual(expect.arrayContaining(newCols));
    await c2.exec(`insert into crm_leads (id, name, mobile, source, status) values ('lead_keep', 'Synthetic Keep', '9000099999', 'manual', 'new')`);
    const tablesBefore = (await tables()).filter((t) => !added.includes(t));
    const colsBefore = (await cols("crm_leads")).filter((c) => !newCols.includes(c));
    await c2.exec(readFileSync("./migrations/rollback/0087_team_departments.down.sql", "utf8"));
    expect(await tables()).toEqual(tablesBefore);
    expect(await cols("crm_leads")).toEqual(colsBefore);
    expect((await c2.query(`select id from crm_leads where id = 'lead_keep'`)).rows.length).toBe(1);
  });
});
