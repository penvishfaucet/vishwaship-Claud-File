import "server-only";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { STATUS_LABEL } from "@/lib/team/transitions";
import type { Resource } from "@/lib/team/permissions";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { approvalQueue } from "../approvals";
import { teamAudit } from "../audit";
import { authorize, type TeamContext } from "../authz";
import { allExpenses, listPayables } from "../dept/finance";
import { listCampaigns } from "../dept/marketing";
import { listLeads } from "../dept/sales";
import { listApplications } from "../hiring/applications";
import { upcomingInterviews } from "../hiring/interviews";
import { listOpenings } from "../hiring/requisitions";
import { saveTeamSetting, teamSetting } from "../settings";
import { payrollInputs } from "../work/attendance";
import { WorkError } from "../work/core";
import { dashboardRows, ownerDashboard } from "./dashboard";

/**
 * Downloads from the team portal: limited and logged.
 * - A download uses the SAME list function as the screen, called with the person's own access, so a file can never hold
 *   more than the person can see on screen.
 * - Each person has a daily number of downloads and each file a maximum number of rows (both set by the Super Admin).
 * - Every download, and every refusal, is written to the download log and to the audit log.
 * - Salary, KYC and bank details are never in any file from here.
 */
export interface DataSettings { exportsPerDay: number; exportMaxRows: number }
export const DATA_DEFAULTS: DataSettings = { exportsPerDay: 20, exportMaxRows: 5000 };
export const dataSettings = async (): Promise<DataSettings> => ({ ...DATA_DEFAULTS, ...(await teamSetting<Partial<DataSettings>>("team_data", {})) });
export async function saveDataSettings(ctx: TeamContext, a: { exportsPerDay: number; exportMaxRows: number }) {
  authorize(ctx, "data", "edit");
  const before = await dataSettings();
  const n = (v: number, lo: number, hi: number, what: string) => { if (!Number.isInteger(v) || v < lo || v > hi) throw new WorkError(`${what} must be a whole number from ${lo} to ${hi}.`); return v; };
  const after: DataSettings = { exportsPerDay: n(a.exportsPerDay, 1, 200, "Downloads a day"), exportMaxRows: n(a.exportMaxRows, 100, 50_000, "Rows in one file") };
  await saveTeamSetting("team_data", after);
  await teamAudit({ actorUserId: ctx.userId, action: "security.download_limits_changed", targetType: "settings", targetId: "team_data", before: { ...before }, after: { ...after } });
}

type Table = { head: string[]; rows: unknown[][] };
type Params = Record<string, string>;
const day = (d: Date | null | undefined) => (d ? new Date(+d + 5.5 * 3600_000).toISOString().slice(0, 10) : "");
const rupees = (paise: number | null | undefined) => (paise == null ? "" : (paise / 100).toFixed(2));

export interface ExportDef { label: string; resource: Resource; where: string; params: string[]; build: (ctx: TeamContext, p: Params) => Promise<Table> }
export const EXPORTS: Record<string, ExportDef> = {
  candidates: { label: "Candidates", resource: "application", where: "Candidates", params: ["q", "status", "departmentId", "vacancyId", "mine"], build: async (ctx, p) => {
    const list = await listApplications(ctx, { q: p.q || undefined, status: p.status || undefined, departmentId: p.departmentId || undefined, vacancyId: p.vacancyId || undefined, assignedToMe: p.mine === "1" });
    return { head: ["Reference", "Name", "Email", "Mobile", "Opening", "Department", "Stage", "Source", "Applied on"],
      rows: list.map((r) => [r.app.referenceId, r.cand.name, r.cand.email, r.cand.mobile, r.vac.title, r.dep.name, STATUS_LABEL[r.app.status] ?? r.app.status, r.app.source === "added_by_hr" ? "Added by HR" : "Application link", day(r.app.createdAt)]) };
  } },
  openings: { label: "Openings", resource: "report", where: "Reports", params: [], build: async (ctx) => {
    const list = await listOpenings(ctx);
    return { head: ["Number", "Role", "Department", "Positions", "Filled", "Request status", "Vacancy status", "Target date", "Raised on"],
      rows: list.map(({ r, v, d }) => [r.number, r.title, d.name, v?.openings ?? r.headcount, v?.filled ?? 0, STATUS_LABEL[r.status] ?? r.status, v ? STATUS_LABEL[v.status] ?? v.status : "Not published", day(r.targetDate), day(r.createdAt)]) };
  } },
  interviews: { label: "Upcoming interviews", resource: "report", where: "Reports", params: [], build: async (ctx) => {
    const list = await upcomingInterviews(ctx);
    return { head: ["Candidate", "Opening", "Round", "Starts (India time)", "Mode", "Panel", "Scorecards done"],
      rows: list.map((r) => [r.cand.name, r.vac.title, r.i.round, new Date(+r.i.startsAt + 5.5 * 3600_000).toISOString().slice(0, 16).replace("T", " "), r.i.mode, r.panel.map((x) => x.name).join("; "), `${r.scorecardsDone}/${r.scorecardsTotal}`]) };
  } },
  // attendance and APPROVED leave for one month: what Finance needs for payroll. No salary figures.
  "payroll-inputs": { label: "Attendance for payroll", resource: "attendance", where: "Reports", params: ["month"], build: async (ctx, p) => {
    const month = /^\d{4}-\d{2}$/.test(p.month ?? "") ? p.month : day(new Date()).slice(0, 7);
    const list = await payrollInputs(ctx, month);
    return { head: ["Month", "Employee code", "Name", "Department", "Working days", "Present", "Half days", "Paid leave", "Unpaid leave", "Not recorded or absent", "Payable days"],
      rows: list.map((r) => [month, r.employeeCode, r.name, r.department, r.workingDays, r.present, r.halfDays, r.paidLeave, r.unpaidLeave, r.notRecorded, r.payableDays]) };
  } },
  leads: { label: "Sales leads", resource: "lead", where: "Sales", params: ["view", "q"], build: async (ctx, p) => {
    const list = await listLeads(ctx, { view: ["open", "won", "lost", "all"].includes(p.view) ? p.view : "open", q: p.q || undefined });
    return { head: ["Name", "Company", "Mobile", "City", "Status", "Owner", "Source", "Shipments a month", "Handed over on", "Last change"],
      rows: list.map((l) => [l.name, l.company, l.mobile, l.city, l.status, l.owner, l.sourceKey ?? "unknown", l.monthlyShipments, day(l.handedOffAt), day(l.updatedAt)]) };
  } },
  campaigns: { label: "Campaigns", resource: "campaign", where: "Marketing", params: [], build: async (ctx) => {
    const list = await listCampaigns(ctx, { status: "all" });
    return { head: ["Campaign", "Channel", "Starts", "Ends", "Status", "Approved budget (Rs)", "Spent (Rs)", "Leads", "Qualified", "Signed up", "Cost per lead (Rs)"],
      rows: list.map((c) => [c.name, c.channel, c.startDay, c.endDay, c.status, rupees(c.approvedBudgetPaise), rupees(c.spentPaise), c.leads, c.qualified, c.won, rupees(c.cplPaise)]) };
  } },
  expenses: { label: "Expense claims", resource: "expense", where: "Finance", params: ["status"], build: async (ctx, p) => {
    const list = await allExpenses(ctx, { status: p.status || "all" });
    return { head: ["Person", "Date", "Kind", "Amount (Rs)", "What for", "Status", "Decided on", "Paid on", "Payment reference"],
      rows: list.map((c) => [c.name, c.day, c.category, rupees(c.amountPaise), c.note, c.status, day(c.decidedAt), day(c.paidAt), c.paymentRef]) };
  } },
  payables: { label: "Bills to pay", resource: "finance_report", where: "Finance", params: ["status"], build: async (ctx, p) => {
    const list = await listPayables(ctx, { status: p.status || "all" });
    return { head: ["Vendor", "Bill number", "Kind", "Amount (Rs)", "Due", "Status", "Decided on", "Paid on", "Payment reference"],
      rows: list.map((b) => [b.vendor, b.reference, b.category, rupees(b.amountPaise), b.dueDay, b.status, day(b.decidedAt), day(b.paidAt), b.paymentRef]) };
  } },
  // the approval queue as the person sees it; amounts only where the request itself carries one (never salary or payroll totals)
  approvals: { label: "Approvals", resource: "owner_dashboard", where: "Owner dashboard", params: ["status"], build: async (ctx, p) => {
    const list = await approvalQueue(ctx, p.status === "all" ? "all" : "pending");
    return { head: ["Request", "Kind", "Status", "Decided by role", "Asked on", "Due"],
      rows: list.map((a) => [a.title, a.kind, a.status, a.ownerRole, day(a.createdAt), day(a.dueAt)]) };
  } },
  // the owner dashboard as rows: only the parts the person can see on screen
  "owner-summary": { label: "Owner dashboard summary", resource: "owner_dashboard", where: "Owner dashboard", params: [], build: async (ctx) => ({ head: ["Area", "Figure", "Value"], rows: dashboardRows(await ownerDashboard(ctx)) }) },
};

/** True when the person holds the "export" permission for this kind at any scope. The list function then narrows the rows. */
export const mayExport = (ctx: TeamContext, kind: string): boolean => {
  const def = EXPORTS[kind];
  return !!def && !ctx.preview && (ctx.isSuperAdmin || ctx.grants.some((g) => g.resource === def.resource && g.action === "export"));
};

const cell = (v: unknown) => { const s = v == null ? "" : String(v); const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };

export type ExportResult = { ok: true; csv: string; fileName: string; rows: number; truncated: boolean } | { ok: false; status: 400 | 403 | 429; error: string };
export async function runExport(ctx: TeamContext, kind: string, raw: Params, now = new Date()): Promise<ExportResult> {
  const def = EXPORTS[kind];
  if (!def) return { ok: false, status: 400, error: "Unknown download." };
  if (!mayExport(ctx, kind)) return { ok: false, status: 403, error: "You do not have permission to download this." };
  const db = await getDb();
  const s = await dataSettings();
  const filters: Params = {};
  for (const k of def.params) if (raw[k]) filters[k] = String(raw[k]).slice(0, 120);
  const [used] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.exportLog).where(and(eq(schema.exportLog.userId, ctx.userId), eq(schema.exportLog.outcome, "downloaded"), gte(schema.exportLog.createdAt, new Date(+now - 86400_000))));
  if ((used?.n ?? 0) >= s.exportsPerDay) {
    await db.insert(schema.exportLog).values({ id: newId("exp"), userId: ctx.userId, kind, filters, rowCount: 0, outcome: "refused_limit", createdAt: now });
    await teamAudit({ actorUserId: ctx.userId, action: "report.export_refused", targetType: "export", targetId: kind, reason: "daily limit reached", details: { limit: s.exportsPerDay } });
    return { ok: false, status: 429, error: `You have reached today's limit of ${s.exportsPerDay} downloads. Try again tomorrow, or ask the Super Admin.` };
  }
  let table: Table;
  try { table = await def.build(ctx, filters); } catch (e) {
    if (e instanceof Error && /permission|access|not allowed/i.test(e.message)) return { ok: false, status: 403, error: "You do not have permission to download this." };
    throw e;
  }
  const truncated = table.rows.length > s.exportMaxRows;
  const rows = truncated ? table.rows.slice(0, s.exportMaxRows) : table.rows;
  await db.insert(schema.exportLog).values({ id: newId("exp"), userId: ctx.userId, kind, filters, rowCount: rows.length, truncated, createdAt: now });
  await teamAudit({ actorUserId: ctx.userId, action: "report.export", targetType: "export", targetId: kind, details: { rows: rows.length, truncated, filters } });
  const csv = "﻿" + [table.head, ...rows].map((r) => r.map(cell).join(",")).join("\r\n");
  return { ok: true, csv, fileName: `vishwaship-${kind}-${day(now)}.csv`, rows: rows.length, truncated };
}

/** The download log, newest first. The Super Admin sees everyone; anyone else only their own downloads. */
export async function exportLogList(ctx: TeamContext, limit = 200) {
  const db = await getDb();
  const all = ctx.isSuperAdmin || ctx.grants.some((g) => g.resource === "data" && g.action === "view");
  const rows = await db.select({ e: schema.exportLog, name: schema.users.name }).from(schema.exportLog).leftJoin(schema.users, eq(schema.users.id, schema.exportLog.userId))
    .where(all ? undefined : eq(schema.exportLog.userId, ctx.userId)).orderBy(desc(schema.exportLog.createdAt)).limit(Math.min(limit, 500));
  return rows.map(({ e, name }) => ({ ...e, name: name ?? "—", label: EXPORTS[e.kind]?.label ?? e.kind }));
}
/** How many downloads the person has left today. */
export async function exportsLeft(ctx: TeamContext, now = new Date()): Promise<{ left: number; perDay: number }> {
  const db = await getDb();
  const s = await dataSettings();
  const [used] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.exportLog).where(and(eq(schema.exportLog.userId, ctx.userId), eq(schema.exportLog.outcome, "downloaded"), gte(schema.exportLog.createdAt, new Date(+now - 86400_000))));
  return { left: Math.max(0, s.exportsPerDay - (used?.n ?? 0)), perDay: s.exportsPerDay };
}
