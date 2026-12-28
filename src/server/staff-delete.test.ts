import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, sql } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Delete a staff member and register the same person again (owner 2026-12-28), on real Postgres (PGlite + migrations).
delete process.env.RESEND_API_KEY;
process.env.APP_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
const db = drizzle(new PGlite(), { schema });
const deleted: string[] = [];
let broken = "";
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("react", async (o) => ({ ...(await o<typeof import("react")>()), cache: (f: unknown) => f }));
vi.mock("next/headers", () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined, set: () => {}, delete: () => {} }) }));
vi.mock("@/server/storage", async (o) => ({ ...(await o<typeof import("@/server/storage")>()), deleteBlob: async (k: string) => { if (k === broken) throw new Error("storage down"); deleted.push(k); } }));

const J = await import("./staff-joining");
const X = await import("./staff-delete");
const { salesPeople, S360_SETTINGS_KEY } = await import("@/server/sales360/core");
const { encryptJson } = await import("@/server/security/crypto");
const { TERMS_DEFAULT } = await import("@/lib/staff-joining");

const OWNER = { userId: "own", role: "owner" };
const TERMS = { jobTitle: "Sales Executive", employmentType: "permanent", startDay: "2026-12-01", salary: "15,000", commission: "", payDay: "7", weeklyOff: "Sunday", timeFrom: "10:00", timeTo: "19:00", workPlace: "Office, Haridwar", probationMonths: "3", probationNoticeDays: "7", noticeDays: "30", other: "" };
const NOW = new Date("2026-12-28T12:00:00+05:30");
const S = schema;
const one = async (q: ReturnType<typeof sql>) => ((await db.execute(q)) as unknown as { rows: Array<Record<string, unknown>> }).rows[0];
const add = async (name: string, email: string, mobile: string) => (await J.addStaff("own", { name, email, mobile, role: "sales", terms: TERMS })).id;
let ravi = "", code = "", heir = "";

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(S.users).values([{ id: "own", kind: "staff", name: "Asha Rana", email: "asha@x.test", staffRole: "owner" }, { id: "mgr", kind: "staff", name: "Mina", email: "mina@x.test", staffRole: "manager" }]);
  ravi = await add("Ravi Kumar", "ravi@x.test", "9811111111");
  heir = await add("Sita Devi", "sita@x.test", "9822222222");
  code = (await J.staffCard(ravi))!.employee.employeeCode;
  const [emp] = await db.select().from(S.employees).where(eq(S.employees.userId, ravi));
  await db.insert(S.orgs).values({ id: "o1", name: "Client", businessName: "Client", salesUserId: ravi, salesFrom: NOW });
  await db.insert(S.users).values({ id: "cust", kind: "customer", orgId: "o1", name: "Client", email: "ravi@x.test" });
  await db.insert(S.crmLeads).values([{ id: "l1", name: "Lead one", source: "manual", assignedTo: ravi }, { id: "l2", name: "Lead two", source: "manual", assignedTo: heir }]);
  await db.insert(S.crmActivities).values({ id: "old", leadId: "l1", kind: "call", body: "Called", byUserId: ravi });
  await db.insert(S.crmCommitments).values([{ id: "c1", leadId: "l1", userId: ravi, details: "Call back", dueAt: NOW }]);
  await db.insert(S.crmWorkSessions).values({ id: "ws1", userId: ravi, day: "2026-12-27" } as typeof S.crmWorkSessions.$inferInsert);
  await db.insert(S.staffKyc).values({ userId: ravi, files: { photo: "staff-kyc/p.jpg", pan: "staff-kyc/pan.jpg" }, status: "approved" });
  await db.insert(S.attendanceDays).values({ id: "d1", employeeId: emp.id, userId: ravi, day: "2026-12-26", status: "present", source: "self", inPhoto: "attendance/a.jpg" } as typeof S.attendanceDays.$inferInsert);
  await db.insert(S.staffAgreements).values({ id: "ag1", number: "VS-STAFF-1", userId: ravi, employeeCode: code, version: "1", termsEnc: encryptJson({ ...TERMS_DEFAULT, jobTitle: "Sales", startDay: "2026-12-01", salary: 15000 }), textEnc: "x", textSha256: "x", pdfEnc: "x", pdfSha256: "x", signedName: "Ravi", signedAt: NOW });
  await db.update(S.staffJoinings).set({ attendanceFrom: "2026-12-01", mustSign: false }).where(eq(S.staffJoinings.userId, ravi));
  await db.insert(S.sessions).values([{ id: "s1", userId: ravi, expiresAt: new Date("2030-01-01") }, { id: "s2", userId: "cust", impersonatorId: ravi, expiresAt: new Date("2030-01-01") }]);
  await db.insert(S.salesCommissions).values({ id: "sc1", userId: ravi, orgId: "o1", kind: "bonus", amountPaise: 50_000 });
  await db.insert(S.salesPayouts).values([{ id: "p1", userId: ravi, amountPaise: 10_000, status: "paid", utr: "UTR1", upiId: "ravi@upi" }, { id: "p2", userId: ravi, amountPaise: 5_000 }]);
  await db.insert(S.businessExpenses).values({ id: "e1", category: "Staff salary", spentOn: NOW, amountPaise: 1_500_000, title: "Salary", vendor: `Staff ${code}` } as typeof S.businessExpenses.$inferInsert);
  await db.insert(S.pricingSettings).values({ key: S360_SETTINGS_KEY, value: { assignMode: "round_robin", slaMinutes: 45, rules: { people: [{ userId: ravi, share: 1, cap: null }, { userId: heir, share: 1, cap: null }], routes: [] } } });
}, 120_000);

describe("delete a staff member", () => {
  const ok = () => ({ code, heir, settled: true });
  it("is refused without the right person, ID, heir or settled money, and then nothing changes", async () => {
    await expect(X.deleteStaff({ userId: "mgr", role: "manager" }, ravi, ok(), NOW)).rejects.toThrow(/Only the owner/);
    await expect(X.deleteStaff(OWNER, "own", ok(), NOW)).rejects.toThrow(/your own/);
    await expect(X.deleteStaff(OWNER, "cust", ok(), NOW)).rejects.toThrow(/already deleted/);
    await expect(X.deleteStaff(OWNER, ravi, { ...ok(), code: "VS-9999" }, NOW)).rejects.toThrow(/Type the employee ID/);
    await expect(X.deleteStaff(OWNER, ravi, { ...ok(), settled: false }, NOW)).rejects.toThrow(/Money is still open/);
    for (const h of ["", ravi, "cust"]) await expect(X.deleteStaff(OWNER, ravi, { ...ok(), heir: h }, NOW)).rejects.toThrow(/Choose who gets/);
    expect((await J.staffCard(ravi))?.user.name).toBe("Ravi Kumar");
    expect(deleted).toEqual([]);
  });
  it("shows what is open before", async () => {
    const p = (await X.deletePreview(ravi, NOW))!;
    expect(p).toMatchObject({ leads: 1, customers: 1, work: 1, days: 1, hasKyc: true });
    expect(p.dues.map((d) => d.label)).toEqual(["Sales commission not paid", expect.stringMatching(/^Salary December 2026/)]);
    expect(p.dues[0].paise).toBe(40_000);
  });
  it("removes the person's data, hands the work over and keeps the money records", async () => {
    broken = "staff-kyc/pan.jpg";
    const r = await X.deleteStaff(OWNER, ravi, ok(), NOW);
    expect(r).toMatchObject({ code, name: "Ravi Kumar", email: "ravi@x.test", mobile: "9811111111", role: "sales", filesLeft: 1 });
    expect(deleted.sort()).toEqual(["attendance/a.jpg", "staff-kyc/p.jpg"]);
    expect((await db.select().from(S.users).where(eq(S.users.id, ravi)))[0]).toMatchObject({ kind: "deleted", name: `Deleted staff ${code}`, email: null, mobile: null, passwordHash: null, staffRole: null, active: false });
    for (const t of ["sessions", "one_time_tokens", "staff_joinings", "staff_kyc", "staff_agreements", "staff_pay_months", "attendance_days", "sales_reps", "crm_work_sessions"]) expect([t, Number((await one(sql`select count(*) n from ${sql.identifier(t)} where user_id = ${ravi}`)).n)]).toEqual([t, 0]);
    // handed over
    expect((await db.select().from(S.crmLeads).where(eq(S.crmLeads.id, "l1")))[0].assignedTo).toBe(heir);
    expect((await db.select().from(S.orgs).where(eq(S.orgs.id, "o1")))[0].salesUserId).toBe(heir);
    expect((await db.select().from(S.crmCommitments).where(eq(S.crmCommitments.id, "c1")))[0].userId).toBe(heir);
    expect(await db.select().from(S.crmLeadAssignments).where(eq(S.crmLeadAssignments.fromUserId, ravi))).toMatchObject([{ leadId: "l1", toUserId: heir, byUserId: "own" }]);
    // kept
    expect((await db.select().from(S.crmActivities).where(eq(S.crmActivities.id, "old")))[0].byUserId).toBe(ravi);
    expect(await db.select().from(S.salesCommissions)).toHaveLength(1);
    expect(await db.select().from(S.businessExpenses)).toHaveLength(1);
    const pay = await db.select().from(S.salesPayouts).orderBy(S.salesPayouts.id);
    expect(pay).toMatchObject([{ status: "paid", utr: "UTR1", upiId: null }, { status: "rejected" }]);
    // gone from every list, other people and customers untouched
    expect((await J.staffList()).map((x) => x.user.id)).not.toContain(ravi);
    expect((await salesPeople()).map((x) => x.id)).not.toContain(ravi);
    expect((await db.select().from(S.users).where(eq(S.users.id, "cust")))[0].email).toBe("ravi@x.test");
    expect((await db.select().from(S.sessions).where(eq(S.sessions.id, "s2")))[0].revokedAt).not.toBeNull();
    expect((await J.staffCard(heir))?.joining).toBeTruthy();
    const [st] = await db.select().from(S.pricingSettings).where(eq(S.pricingSettings.key, S360_SETTINGS_KEY));
    expect(st.value).toMatchObject({ assignMode: "round_robin", slaMinutes: 45, rules: { people: [{ userId: heir }] } });
    const [log] = await db.select().from(S.auditLog).where(eq(S.auditLog.action, "staff.deleted"));
    expect(JSON.stringify(log.details)).not.toMatch(/Ravi|9811111111|ravi@/);
    expect(log.details).toMatchObject({ code, filesLeft: ["staff-kyc/pan.jpg"] });
    await expect(X.deleteStaff(OWNER, ravi, ok(), NOW)).rejects.toThrow(/already deleted/);
  });
  it("lets the same person register again from zero, with a new employee ID", async () => {
    const id = await add("Ravi Kumar", "ravi@x.test", "9811111111");
    const c = (await J.staffCard(id))!;
    expect(id).not.toBe(ravi);
    expect(c.employee.employeeCode).not.toBe(code);
    expect(c).toMatchObject({ kyc: null, signed: [], joining: { signedAt: null, mustSign: true } });
    expect((await X.deletePreview(id, NOW))!).toMatchObject({ leads: 0, customers: 0, days: 0, dues: [] });
    // nothing to hand over: no heir needed
    await X.deleteStaff(OWNER, id, { code: c.employee.employeeCode.toLowerCase(), heir: "", settled: false }, NOW);
  });
  it("with nobody chosen, leads wait as unassigned and open promises go to the owner", async () => {
    const c = (await J.staffCard(heir))!;
    await X.deleteStaff(OWNER, heir, { code: c.employee.employeeCode, heir: "none", settled: true }, NOW);
    expect((await db.select().from(S.crmLeads)).map((l) => l.assignedTo)).toEqual([null, null]);
    expect((await db.select().from(S.crmCommitments))[0].userId).toBe("own");
  });
});
