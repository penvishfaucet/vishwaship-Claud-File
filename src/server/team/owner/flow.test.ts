import { readFileSync } from "node:fs";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";

/**
 * Phase 5 acceptance scenarios (owner dashboard, logged downloads, keeping periods, backups, large lists), run through
 * the real services on an in-memory database with every migration applied. Everyone and everything here is synthetic.
 */
vi.setConfig({ testTimeout: 90_000 });
const client = new PGlite();
const db = drizzle(client, { schema });
const store = new Map<string, Buffer>();
const deleted: string[] = [];
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("server-only", () => ({}));
vi.mock("@/server/storage", async (orig) => ({
  ...(await orig<typeof import("@/server/storage")>()),
  storageDriver: () => "disk",
  putBlob: async (k: string, d: Buffer) => { store.set(k, d); },
  getBlob: async (k: string) => { const d = store.get(k); if (!d) throw new Error("No such file in storage"); return d; },
  blobSize: async (k: string) => store.get(k)?.length ?? null,
  deleteBlob: async (k: string) => { deleted.push(k); store.delete(k); },
}));

const { loadTeamContext, recordStepUp, StepUpRequired, Forbidden } = await import("@/server/team/authz");
const ORG = await import("@/server/team/org");
const C = await import("@/server/team/work/core");
const DASH = await import("@/server/team/owner/dashboard");
const EXP = await import("@/server/team/owner/exports");
const RET = await import("@/server/team/owner/retention");
const HR = await import("@/server/team/dept/hr");
const SALES = await import("@/server/team/dept/sales");
const T = await import("@/server/team/work/tasks");
type Ctx = NonNullable<Awaited<ReturnType<typeof loadTeamContext>>>;

const U = { admin: "u_admin", hrm: "u_hrm", salesMgr: "u_sales_mgr", s1: "u_s1", fin: "u_fin" };
const dep: Record<string, string> = {};
const ctx = async (userId: string): Promise<Ctx> => {
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
  const c = await loadTeamContext({ userId, sessionId: `s-${userId}`, name: u.name, email: u.email, role: u.staffRole });
  if (!c) throw new Error(`no context for ${userId}`);
  return c;
};
const daysAgo = (n: number) => new Date(Date.now() - n * 86400_000);
const lead = (i: number, over: Partial<typeof schema.crmLeads.$inferInsert> = {}) => ({ id: `lead_${i}`, name: `Synthetic Lead ${i}`, mobile: `90000${String(10000 + i)}`, source: "manual", status: "new", assignedTo: U.s1, handedOffAt: daysAgo(1), monthlyShipments: 10, ...over });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const [k, id] of Object.entries(U)) await db.insert(schema.users).values({ id, kind: "staff", name: `Test ${k}`, email: `${k}@example.test`, staffRole: null });
  for (const d of await db.select().from(schema.departments)) dep[d.key] = d.id;
  const roles = await db.select().from(schema.teamRoles);
  await db.insert(schema.teamUserRoles).values({ id: "tur_admin", userId: U.admin, roleId: roles.find((r) => r.key === "super_admin")!.id });
  const admin = await ctx(U.admin);
  await recordStepUp(admin, "totp");
  await ORG.assignRole(admin, { userId: U.hrm, roleKey: "hr_manager", departmentId: dep.hr, reason: "test" });
  await ORG.assignRole(admin, { userId: U.fin, roleKey: "finance_manager", departmentId: dep.finance, reason: "test" });
  await ORG.appointManager(admin, { departmentId: dep.sales, userId: U.salesMgr, reason: "test" });
  await ORG.assignRole(admin, { userId: U.s1, roleKey: "department_staff", departmentId: dep.sales, reason: "test" });
  await db.insert(schema.crmLeads).values([lead(1), lead(2, { name: "=HYPERLINK(\"http://example.test\")" }), lead(3, { handedOffAt: null, assignedTo: null })]);
  await db.insert(schema.requisitions).values({ id: "req_x", number: "REQ-X", departmentId: dep.sales, title: "Synthetic role", employmentType: "permanent", requestedBy: U.salesMgr });
  await db.insert(schema.vacancies).values({ id: "vac_x", requisitionId: "req_x", departmentId: dep.sales, title: "Synthetic role", publicToken: "synthetic-token-x" });
  await db.delete(schema.teamStepUps); // each test asks for the second step itself
}, 180_000);

describe("owner dashboard", () => {
  it("is for the Super Admin by default, and shows every part", async () => {
    const perms = await db.select({ role: schema.teamRoles.key }).from(schema.teamRolePermissions).innerJoin(schema.teamRoles, eq(schema.teamRoles.id, schema.teamRolePermissions.roleId)).where(eq(schema.teamRolePermissions.resource, "owner_dashboard"));
    expect([...new Set(perms.map((p) => p.role))]).toEqual(["super_admin"]);
    for (const u of [U.hrm, U.fin, U.salesMgr, U.s1]) await expect(DASH.ownerDashboard(await ctx(u))).rejects.toBeInstanceOf(Forbidden);
    const d = await DASH.ownerDashboard(await ctx(U.admin));
    for (const k of ["pipeline", "hiring", "attendance", "marketing", "money", "approvals", "handoffs", "automation", "backup"] as const) expect(d[k], k).not.toBeNull();
    expect(d.pipeline!.pipeline.reduce((t, p) => t + p.n, 0)).toBe(3);
    expect(d.money!.cod.due).toEqual({ n: 0, paise: 0, late: 0 });
    expect(d.hiring!.headcount).toBeGreaterThanOrEqual(4);
  });

  it("given to a manager, shows only the parts and rows that manager may already see", async () => {
    const admin = await ctx(U.admin);
    await recordStepUp(admin, "totp");
    await ORG.setRolePermission(admin, { roleKey: "department_manager", resource: "owner_dashboard", action: "view", scope: "company", reason: "Sales head wants the summary" });
    await ORG.setRolePermission(admin, { roleKey: "department_manager", resource: "owner_dashboard", action: "export", scope: "company", reason: "Sales head wants the summary" });
    await db.delete(schema.teamStepUps);
    const mgr = await ctx(U.salesMgr);
    const d = await DASH.ownerDashboard(mgr);
    expect(d.pipeline).not.toBeNull();
    expect(d.money).toBeNull(); expect(d.marketing).toBeNull(); expect(d.hiring).toBeNull(); expect(d.automation).toBeNull(); expect(d.backup).toBeNull();
    expect(d.pipeline!.pipeline.reduce((t, p) => t + p.n, 0)).toBe(3);
    const out = await EXP.runExport(mgr, "owner-summary", {});
    expect(out.ok).toBe(true);
    if (out.ok) { expect(out.csv).toContain("Sales,Open leads,3"); expect(out.csv).not.toMatch(/Money|COD|Margin|Marketing|Hiring/); }
  });
});

describe("downloads are limited and logged", () => {
  it("refuses a person without the export permission, and never gives more rows than their screen", async () => {
    const s1 = await ctx(U.s1), mgr = await ctx(U.salesMgr), fin = await ctx(U.fin);
    expect(await EXP.runExport(s1, "leads", {})).toMatchObject({ ok: false, status: 403 });
    expect(await EXP.runExport(mgr, "payables", {})).toMatchObject({ ok: false, status: 403 });
    expect(await EXP.runExport(fin, "leads", {})).toMatchObject({ ok: false, status: 403 });
    expect(await EXP.runExport(mgr, "nonsense", {})).toMatchObject({ ok: false, status: 400 });
    const out = await EXP.runExport(mgr, "leads", { view: "open", junk: "ignored" });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const screen = await SALES.listLeads(mgr, { view: "open" });
    expect(out.rows).toBe(screen.length);
    expect(out.rows).toBe(2); // the lead Marketing has not handed over is not on the Sales screen, so not in the file
    expect(out.csv).toContain("Synthetic Lead 1");
    expect(out.csv).toContain("'=HYPERLINK"); // a cell can never start a formula
    expect(out.csv).not.toMatch(/\r\n=HYPERLINK|,=HYPERLINK/);
    const [row] = await db.select().from(schema.exportLog).where(eq(schema.exportLog.kind, "leads"));
    expect(row).toMatchObject({ userId: U.salesMgr, rowCount: 2, truncated: false, outcome: "downloaded", filters: { view: "open" } });
    expect((await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "report.export"))).some((a) => a.actorUserId === U.salesMgr && a.targetId === "leads")).toBe(true);
  });

  it("cuts a file at the row limit and stops at the daily limit; only the Super Admin can change either", async () => {
    const admin = await ctx(U.admin), mgr = await ctx(U.salesMgr);
    await expect(EXP.saveDataSettings(mgr, { exportsPerDay: 500, exportMaxRows: 50_000 })).rejects.toBeInstanceOf(Forbidden);
    await expect(EXP.saveDataSettings(admin, { exportsPerDay: 0, exportMaxRows: 100 })).rejects.toThrow(/whole number/);
    await db.insert(schema.pricingSettings).values({ key: "team_data", value: { exportsPerDay: 4, exportMaxRows: 1 } }); // below the screen minimum, to test the cut
    const cut = await EXP.runExport(mgr, "leads", {});
    expect(cut).toMatchObject({ ok: true, rows: 1, truncated: true });
    await EXP.saveDataSettings(admin, { exportsPerDay: 4, exportMaxRows: 100 });
    const left = await EXP.exportsLeft(mgr);
    expect(left.perDay).toBe(4);
    for (let i = 0; i < left.left; i++) expect((await EXP.runExport(mgr, "leads", {})).ok).toBe(true);
    const refused = await EXP.runExport(mgr, "leads", {});
    expect(refused).toMatchObject({ ok: false, status: 429 });
    expect((await EXP.exportsLeft(mgr)).left).toBe(0);
    const log = await EXP.exportLogList(admin);
    expect(log.filter((l) => l.outcome === "refused_limit").length).toBe(1);
    expect((await EXP.exportLogList(await ctx(U.s1))).length).toBe(0); // other people see only their own downloads
    expect((await EXP.exportLogList(mgr)).every((l) => l.userId === U.salesMgr)).toBe(true);
    expect((await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "security.download_limits_changed"))).length).toBe(1);
    // tomorrow the count starts again
    expect((await EXP.runExport(mgr, "leads", {}, new Date(Date.now() + 25 * 3600_000))).ok).toBe(true);
  });

  it("never puts salary, KYC or bank columns in any file", () => {
    const src = readFileSync("./src/server/team/owner/exports.ts", "utf8");
    const heads = [...src.matchAll(/head: \[([^\]]+)\]/g)].map((m) => m[1]).join(",");
    expect(heads).not.toMatch(/salary|ctc|pan\b|aadhaar|bank|account number|ifsc/i);
    expect(src).not.toMatch(/decryptJson|annualCtc|payEnc|maskedNumber/);
  });
});

describe("keeping period for declined and withdrawn candidates", () => {
  const cand = async (id: string, status: string, ageDays: number, withFile = true) => {
    await db.insert(schema.users).values({ id: `u_${id}`, kind: "candidate", name: `Synthetic ${id}`, email: `${id}@example.test` });
    await db.insert(schema.candidates).values({ id, userId: `u_${id}`, name: `Synthetic ${id}`, email: `${id}@example.test`, mobile: `9${id.replace(/\D/g, "").padStart(9, "1")}`, city: "Surat" });
    if (withFile) await db.insert(schema.teamFiles).values({ id: `file_${id}`, storageKey: `team/cv/${id}.pdf`, ownerType: "application", ownerId: `app_${id}`, kind: "cv", fileName: `${id}.pdf`, mime: "application/pdf", sizeBytes: 10, sha256: "x" });
    await db.insert(schema.applications).values({ id: `app_${id}`, referenceId: `REF-${id}`, vacancyId: "vac_x", departmentId: dep.sales, candidateId: id, status, cvFileId: withFile ? `file_${id}` : null, coverNote: "Synthetic cover note", currentJob: "Synthetic job", updatedAt: daysAgo(ageDays), createdAt: daysAgo(ageDays + 5) });
    await db.insert(schema.applicationNotes).values({ id: `note_${id}`, applicationId: `app_${id}`, authorUserId: U.hrm, body: "Synthetic opinion about the candidate" });
  };

  it("lists who is due, removes nothing by itself, and removal needs the Super Admin, a reason and the second step", async () => {
    await cand("c101", "rejected", 200); // due
    await cand("c102", "withdrawn", 30); // inside the keeping period
    await cand("c103", "interview", 400, false); // still in progress, however old
    const admin = await ctx(U.admin), hrm = await ctx(U.hrm);
    await expect(RET.retentionOverview(hrm)).rejects.toBeInstanceOf(Forbidden);
    const o = await RET.retentionOverview(admin);
    expect(o).toMatchObject({ keepDays: 180, dueTotal: 1 });
    expect(o.sample[0]).toMatchObject({ candidateId: "c101", name: "Synthetic c101" });
    await expect(RET.removeExpiredCandidates(hrm, "past the keeping period")).rejects.toBeInstanceOf(Forbidden);
    await expect(RET.removeExpiredCandidates(admin, "short")).rejects.toThrow(/fuller reason/);
    await expect(RET.removeExpiredCandidates(admin, "Past the 180-day keeping period")).rejects.toBeInstanceOf(StepUpRequired);
    expect((await db.select().from(schema.candidates).where(eq(schema.candidates.id, "c101")))[0].name).toBe("Synthetic c101"); // nothing yet

    await recordStepUp(admin, "totp");
    const r = await RET.removeExpiredCandidates(admin, "Past the 180-day keeping period");
    expect(r).toMatchObject({ candidates: 1, files: 1, notes: 1, left: 0 });
    const [c] = await db.select().from(schema.candidates).where(eq(schema.candidates.id, "c101"));
    expect(c).toMatchObject({ name: RET.REMOVED_NAME, email: null, mobile: null, city: null });
    expect(c.removedAt).toBeInstanceOf(Date);
    expect((await db.select().from(schema.users).where(eq(schema.users.id, "u_c101")))[0]).toMatchObject({ name: RET.REMOVED_NAME, email: null, active: false });
    const [app] = await db.select().from(schema.applications).where(eq(schema.applications.id, "app_c101"));
    expect(app).toMatchObject({ status: "rejected", cvFileId: null, coverNote: null, currentJob: null, referenceId: "REF-c101" }); // the fact of the application stays
    expect((await db.select().from(schema.teamFiles).where(eq(schema.teamFiles.id, "file_c101")))[0].deletedAt).toBeInstanceOf(Date);
    expect(deleted).toEqual(["team/cv/c101.pdf"]);
    expect((await db.select().from(schema.applicationNotes).where(eq(schema.applicationNotes.applicationId, "app_c101"))).length).toBe(0);
    // the other two are untouched
    for (const id of ["c102", "c103"]) expect((await db.select().from(schema.candidates).where(eq(schema.candidates.id, id)))[0]).toMatchObject({ name: `Synthetic ${id}`, removedAt: null });
    expect((await db.select().from(schema.applicationNotes).where(eq(schema.applicationNotes.applicationId, "app_c102"))).length).toBe(1);
    // recorded, without the person's name
    const [run] = await db.select().from(schema.retentionRuns);
    expect(run).toMatchObject({ kind: "candidates", runBy: U.admin, counts: { candidates: 1, applications: 1, files: 1, notes: 1 } });
    const audit = await db.select().from(schema.auditLog).where(like(schema.auditLog.action, "security.candidate_data_removed"));
    expect(audit.length).toBe(1);
    expect(JSON.stringify(audit)).not.toMatch(/Synthetic c101|c101@example/);
    await expect(RET.removeExpiredCandidates(admin, "Past the 180-day keeping period")).rejects.toThrow(/Nobody is due/);
    expect((await RET.retentionOverview(admin)).runs.length).toBe(1);
  });

  it("a staff member is never touched by candidate removal", async () => {
    expect((await db.select().from(schema.users).where(eq(schema.users.kind, "staff"))).every((u) => u.active && u.name.startsWith("Test "))).toBe(true);
  });
});

describe("backups", () => {
  it("shows the last days, lets the Super Admin make today's backup, and the copy can be read back", async () => {
    const admin = await ctx(U.admin);
    await expect(RET.backupOverview(await ctx(U.fin))).rejects.toBeInstanceOf(Forbidden);
    expect((await RET.backupOverview(admin)).missingToday).toBe(true);
    await expect(RET.backupNow(await ctx(U.hrm))).rejects.toBeInstanceOf(Forbidden);
    const made = await RET.backupNow(admin);
    expect(made.status).toBe("made");
    const b = await RET.backupOverview(admin);
    expect(b.missingToday).toBe(false);
    expect(b.last?.bytes).toBeGreaterThan(1000);
    expect((await RET.backupNow(admin)).status).toBe("exists");
    // the copy holds the portal's own tables, encrypted (the names are not readable in the stored bytes)
    const { loadBackup, readDump } = await import("@/server/backup/db-backup");
    const raw = await loadBackup(made.day);
    expect(raw.toString("latin1")).not.toContain("export_log");
    const dump = readDump(raw);
    for (const t of ["export_log", "retention_runs", "audit_log", "payroll_runs", "employees"]) expect([...dump.tables.keys()], t).toContain(t);
    expect((await DASH.ownerDashboard(admin)).backup).toMatchObject({ missingToday: false, error: null });
  });
});

describe("practice mode or live messages", () => {
  it("only the Super Admin can switch, with a reason and the second step, and never to live outside the live site", async () => {
    const admin = await ctx(U.admin), hrm = await ctx(U.hrm);
    const { deliveryMode, codeOnScreen } = await import("@/server/team/settings");
    await db.delete(schema.teamStepUps);
    expect(await deliveryMode()).toBe("mock");
    await expect(RET.setDeliveryMode(hrm, "live", "launch", "production")).rejects.toBeInstanceOf(Forbidden);
    await expect(RET.setDeliveryMode(admin, "live", "launch")).rejects.toThrow(/only be switched on on the live site/);
    await expect(RET.setDeliveryMode(admin, "live", "", "production")).rejects.toThrow(/why/);
    await expect(RET.setDeliveryMode(admin, "live", "Launch checklist completed", "production")).rejects.toBeInstanceOf(StepUpRequired);
    expect(await deliveryMode()).toBe("mock");
    await recordStepUp(admin, "totp");
    expect(await RET.setDeliveryMode(admin, "live", "Launch checklist completed", "production")).toBe("live");
    expect(await codeOnScreen()).toBe(false);
    expect(await RET.setDeliveryMode(admin, "mock", "Back to practice for the tests")).toBe("mock");
    expect(await codeOnScreen()).toBe(true); // only because this is not the live site
    const env = process.env as Record<string, string | undefined>, was = env.NODE_ENV;
    env.NODE_ENV = "production";
    try { expect(await codeOnScreen()).toBe(false); } finally { env.NODE_ENV = was; } // on the live site a code is never shown, even in practice mode
    expect((await db.select().from(schema.auditLog).where(eq(schema.auditLog.action, "security.delivery_mode_changed"))).length).toBe(2);
  });
});

describe("profit on the dashboard", () => {
  it("is the Admin P&L figure for each month, never a separate sum", async () => {
    const admin = await ctx(U.admin);
    const { financeOverview } = await import("@/server/team/dept/finance");
    const { pnlByOrg } = await import("@/server/finance/pnl");
    const now = new Date(), o = await financeOverview(admin, now);
    const ist = new Date(now.getTime() + 330 * 60_000), y = ist.getUTCFullYear(), mo = ist.getUTCMonth();
    for (let i = 0; i < 3; i++) {
      const from = new Date(Date.UTC(y, mo - i, 1) - 330 * 60_000), to = new Date(Date.UTC(y, mo - i + 1, 1) - 330 * 60_000 - 1);
      const { total } = await pnlByOrg({ from, to });
      const m = o.months.find((x) => x.month === new Date(Date.UTC(y, mo - i, 1)).toISOString().slice(0, 7));
      if (!total.shipments && !total.netProfit) { expect(m).toBeUndefined(); continue; }
      expect(m).toMatchObject({ shipments: total.shipments, sellPaise: total.charged, costPaise: total.cost, gstPaise: total.gstNet, marginPaise: total.profit, netProfitPaise: total.netProfit, marginPct: total.marginPct });
    }
    expect(readFileSync("src/server/team/dept/finance.ts", "utf8")).not.toMatch(/sum(${S.sellPaise})/);
  });
});

describe("large lists stay fast and bounded", () => {
  it("returns a bounded page from thousands of rows in well under a second each", async () => {
    const admin = await ctx(U.admin), mgr = await ctx(U.salesMgr);
    const N = 4000;
    for (let i = 0; i < N; i += 500) await db.insert(schema.crmLeads).values(Array.from({ length: 500 }, (_, k) => lead(1000 + i + k, { updatedAt: daysAgo((i + k) % 90) })));
    for (let i = 0; i < 3000; i += 500) await db.insert(schema.tasks).values(Array.from({ length: 500 }, (_, k) => ({ id: `task_${i + k}`, number: `T-${100000 + i + k}`, title: `Synthetic task ${i + k}`, status: "open", ownerUserId: U.s1, departmentId: dep.sales, createdBy: U.salesMgr, dueAt: daysAgo(-((i + k) % 30)) })));
    for (let i = 0; i < 3000; i += 500) await db.insert(schema.auditLog).values(Array.from({ length: 500 }, (_, k) => ({ id: `aud_big_${i + k}`, actorUserId: U.s1, actorKind: "staff", action: "task.updated", targetType: "task", targetId: `task_${i + k}` })));
    const timed = async <R>(fn: () => Promise<R>) => { const t = Date.now(); const r = await fn(); return { r, ms: Date.now() - t }; };
    const leads = await timed(() => SALES.listLeads(mgr, { view: "open" }));
    const tasks = await timed(() => T.listTasks(mgr, { view: "team" }));
    const audit = await timed(() => ORG.auditList(admin, {}));
    const people = await timed(() => HR.directory(admin));
    const dash = await timed(() => DASH.ownerDashboard(admin));
    expect(leads.r.length).toBe(300); expect(tasks.r.length).toBeLessThanOrEqual(200); expect(audit.r.length).toBeLessThanOrEqual(300); expect(people.r.length).toBeLessThanOrEqual(HR.LIST_MAX);
    expect(dash.r.pipeline!.pipeline.reduce((t, p) => t + p.n, 0)).toBe(N + 3);
    for (const [name, x] of Object.entries({ leads, tasks, audit, people })) expect(x.ms, `${name} took ${x.ms} ms`).toBeLessThan(1500);
    expect(dash.ms, `dashboard took ${dash.ms} ms`).toBeLessThan(4000);
    // a download of a big list is cut at the limit and says so
    await db.delete(schema.exportLog);
    const out = await EXP.runExport(mgr, "leads", {});
    expect(out).toMatchObject({ ok: true, rows: 100, truncated: true });
  });
});

describe("migration 0088", () => {
  it("rollback removes exactly what the migration added and leaves candidates intact", async () => {
    const c2 = new PGlite();
    await migrate(drizzle(c2), { migrationsFolder: "./migrations" });
    const tables = async () => (await c2.query<{ table_name: string }>(`select table_name from information_schema.tables where table_schema = 'public'`)).rows.map((r) => r.table_name).sort();
    const cols = async (t: string) => (await c2.query<{ column_name: string }>(`select column_name from information_schema.columns where table_name = '${t}'`)).rows.map((r) => r.column_name).sort();
    const idx = async () => (await c2.query<{ indexname: string }>(`select indexname from pg_indexes where schemaname = 'public'`)).rows.map((r) => r.indexname).sort();
    const added = ["export_log", "retention_runs"], addedIdx = ["applications_status_updated_idx", "expense_claims_status_idx", "employees_status_idx"];
    expect(await tables()).toEqual(expect.arrayContaining(added));
    expect(await cols("candidates")).toContain("removed_at");
    expect(await idx()).toEqual(expect.arrayContaining(addedIdx));
    await c2.exec(`insert into candidates (id, name, email) values ('cand_keep', 'Synthetic Keep', 'keep@example.test')`);
    const tablesBefore = (await tables()).filter((t) => !added.includes(t));
    const colsBefore = (await cols("candidates")).filter((c) => c !== "removed_at");
    await c2.exec(readFileSync("./migrations/rollback/0088_team_owner.down.sql", "utf8"));
    expect(await tables()).toEqual(tablesBefore);
    expect(await cols("candidates")).toEqual(colsBefore);
    expect((await idx()).filter((i) => addedIdx.includes(i) || i.startsWith("export_log"))).toEqual([]);
    expect((await c2.query(`select id from candidates where id = 'cand_keep'`)).rows.length).toBe(1);
  });
});
