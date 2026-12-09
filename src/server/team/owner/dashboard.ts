import "server-only";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { approvalQueue } from "../approvals";
import { authorize, can, listScope, type TeamContext } from "../authz";
import { automationHealth } from "../automation";
import { DEP, listFlows } from "../dept/core";
import { financeOverview, listPayroll } from "../dept/finance";
import { hrKpis } from "../dept/hr";
import { marketingKpis } from "../dept/marketing";
import { salesKpis } from "../dept/sales";
import { managerOverview } from "../work/manager";
import { backupOverview } from "./retention";

/**
 * The owner dashboard. It adds NO new way of reading data: every part calls the same service the department screen
 * uses, with the viewer's own access. A part the viewer may not see comes back as null and is not drawn. So if the
 * Super Admin gives this page to a manager, that manager sees only their own department's parts and rows.
 */
const part = async <T>(allowed: boolean, fn: () => Promise<T>): Promise<T | null> => {
  if (!allowed) return null;
  try { return await fn(); } catch (e) {
    if (e instanceof Error && e.name === "Forbidden") return null;
    throw e;
  }
};
const KIND_LABEL: Record<string, string> = { headcount: "Hiring requests", compensation: "Offers and pay", exception: "Exceptions", joining: "Joining", leave: "Leave", staffing: "Add Staff", exit: "Exits", creative: "Creatives",
  budget: "Campaign budgets", payroll: "Payroll release", expense: "Expenses", payable: "Bills to pay", rate_exception: "Rate exceptions", salary: "Salaries" };

export async function ownerDashboard(ctx: TeamContext, now = new Date()) {
  authorize(ctx, "owner_dashboard", "view");
  const db = await getDb();
  const since30 = new Date(+now - 30 * 86400_000);

  const pipeline = await part(can(ctx, "lead", "view", { departmentId: DEP.sales, assignedUserIds: [ctx.userId] }), () => salesKpis(ctx, 30, now));

  // hiring and headcount figures are company-wide, so this part is only for people who may see every employee
  const hiring = await part(listScope(ctx, "employee").all && can(ctx, "hiring", "view"), async () => {
    const k = await hrKpis(ctx, now);
    const sc = listScope(ctx, "application");
    const A = schema.applications;
    const stages = sc.none ? [] : await db.select({ status: A.status, n: sql<number>`count(*)::int` }).from(A)
      .where(and(sql`${A.status} not in ('rejected','withdrawn','joined')`, sc.all ? undefined : sc.departmentIds.length ? inArray(A.departmentId, sc.departmentIds) : eq(A.assignedTo, ctx.userId))).groupBy(A.status);
    return { ...k, inProgress: stages.reduce((t, s) => t + s.n, 0), stages };
  });

  const attendance = await part(can(ctx, "team", "view"), async () => {
    const m = await managerOverview(ctx, now);
    return { people: m.people.length, checkedIn: m.people.filter((p) => p.checkedIn).length, onLeave: m.people.filter((p) => p.onLeave).length, exceptions: m.attendanceExceptions.slice(0, 12), exceptionCount: m.attendanceExceptions.length,
      lateTasks: m.slaBreaches.length, pendingLeave: m.pendingLeave.length };
  });

  const marketing = await part(can(ctx, "campaign", "view", { departmentId: DEP.marketing }), () => marketingKpis(ctx, 30, now));

  const money = await part(can(ctx, "finance_report", "view"), async () => {
    const f = await financeOverview(ctx, now);
    const pr = can(ctx, "payroll", "view") ? await listPayroll(ctx) : null;
    // payments and COD, read-only, from the tables the Admin console already keeps
    const R = schema.recharges, CR = schema.codRemittances;
    const [credited] = await db.select({ n: sql<number>`count(*)::int`, sum: sql<string>`coalesce(sum(${R.amountPaise}), 0)::text` }).from(R).where(and(eq(R.status, "credited"), gte(R.createdAt, since30)));
    const [toVerify] = await db.select({ n: sql<number>`count(*)::int`, sum: sql<string>`coalesce(sum(${R.amountPaise}), 0)::text` }).from(R).where(inArray(R.status, ["pending_verification", "info_required", "mismatch"]));
    const [codDue] = await db.select({ n: sql<number>`count(*)::int`, sum: sql<string>`coalesce(sum(${CR.netPaise}), 0)::text`, late: sql<number>`count(*) filter (where ${CR.expectedPayoutAt} < ${now.toISOString()}::timestamptz)::int` }).from(CR).where(eq(CR.status, "scheduled"));
    const [codPaid] = await db.select({ n: sql<number>`count(*)::int`, sum: sql<string>`coalesce(sum(${CR.netPaise}), 0)::text` }).from(CR).where(and(eq(CR.status, "paid"), gte(CR.paidAt, since30)));
    return { ...f, payroll: pr ? pr.runs.slice(0, 3).map((r) => ({ id: r.id, period: r.period, status: r.status, totalPaise: r.totalPaise })) : null,
      payments: { credited: { n: credited?.n ?? 0, paise: Number(credited?.sum ?? 0) }, toVerify: { n: toVerify?.n ?? 0, paise: Number(toVerify?.sum ?? 0) } },
      cod: { due: { n: codDue?.n ?? 0, paise: Number(codDue?.sum ?? 0), late: codDue?.late ?? 0 }, paid30: { n: codPaid?.n ?? 0, paise: Number(codPaid?.sum ?? 0) } } };
  });

  const approvals = await part(can(ctx, "approval", "view"), async () => {
    const q = (await approvalQueue(ctx, "pending")).filter((a) => a.canDecide || ctx.isSuperAdmin);
    const kinds = [...new Set(q.map((a) => a.kind))].map((k) => { const rows = q.filter((a) => a.kind === k); return { kind: k, label: KIND_LABEL[k] ?? k, n: rows.length, late: rows.filter((a) => a.dueAt && a.dueAt < now).length, mine: rows.filter((a) => a.canDecide).length }; }).sort((a, b) => b.n - a.n);
    const oldest = q.reduce<Date | null>((o, a) => (!o || a.createdAt < o ? a.createdAt : o), null);
    return { total: q.length, forMe: q.filter((a) => a.canDecide).length, late: q.filter((a) => a.dueAt && a.dueAt < now).length, oldest, kinds };
  });

  const handoffs = await part(can(ctx, "flow", "view"), async () => { const f = await listFlows(ctx, { status: "open" }); return { open: f.length, late: f.filter((x) => x.late).length, failed: f.filter((x) => x.status === "failed").length }; });
  const automation = await part(can(ctx, "automation", "view"), async () => { const h = await automationHealth(); return { failed: h.failed.length, pendingEvents: h.pendingEvents, rulesOn: h.rules.filter((r) => r.enabled).length, rules: h.rules.length }; });
  const backup = await part(can(ctx, "data", "view"), async () => { const b = await backupOverview(ctx, now); return { lastDay: b.last?.day ?? null, missingToday: b.missingToday, error: b.error }; });

  return { at: now, pipeline, hiring, attendance, marketing, money, approvals, handoffs, automation, backup };
}
export type OwnerDashboard = Awaited<ReturnType<typeof ownerDashboard>>;

/** The dashboard as rows for a download. Only the parts the viewer could see on screen are in it. */
export function dashboardRows(d: OwnerDashboard): Array<[string, string, string | number]> {
  const r: Array<[string, string, string | number]> = [];
  const rs = (p: number) => (p / 100).toFixed(2);
  if (d.pipeline) { r.push(["Sales", "Open leads", d.pipeline.pipeline.reduce((t, s) => t + s.n, 0)], ["Sales", "Shipments a month in open leads", d.pipeline.pipelineShipments], ["Sales", "Signed up (30 days)", d.pipeline.signedUp], ["Sales", "Started shipping (30 days)", d.pipeline.activated], ["Sales", "Lost (30 days)", d.pipeline.lost]); }
  if (d.hiring) { r.push(["Hiring", "Open roles", d.hiring.openRoles], ["Hiring", "Candidates in progress", d.hiring.inProgress], ["Hiring", "People working now", d.hiring.headcount]); }
  if (d.attendance) { r.push(["Attendance", "People", d.attendance.people], ["Attendance", "Checked in today", d.attendance.checkedIn], ["Attendance", "On leave today", d.attendance.onLeave], ["Attendance", "Exceptions", d.attendance.exceptionCount]); }
  if (d.marketing) { r.push(["Marketing", "Spend, 30 days (Rs)", rs(d.marketing.spentPaise)], ["Marketing", "Leads, 30 days", d.marketing.leads], ["Marketing", "Leads with unknown source", d.marketing.unknown]); }
  if (d.money) {
    r.push(["Money", "Clients owing (count)", d.money.receivables.clients], ["Money", "Clients owing (Rs)", rs(d.money.receivables.paise)], ["Money", "Wallet payments credited, 30 days (Rs)", rs(d.money.payments.credited.paise)], ["Money", "Wallet payments to verify", d.money.payments.toVerify.n],
      ["COD", "To pay to clients (Rs)", rs(d.money.cod.due.paise)], ["COD", "Payouts past their date", d.money.cod.due.late], ["COD", "Paid to clients, 30 days (Rs)", rs(d.money.cod.paid30.paise)]);
    for (const m of d.money.months) r.push(["Profit", `${m.month} shipment profit, as in Admin P&L (Rs)`, rs(m.marginPaise)], ["Profit", `${m.month} net profit, as in Admin P&L (Rs)`, rs(m.netProfitPaise)]);
  }
  if (d.approvals) { r.push(["Approvals", "Waiting", d.approvals.total], ["Approvals", "Past their due time", d.approvals.late]); for (const k of d.approvals.kinds) r.push(["Approvals", k.label, k.n]); }
  if (d.handoffs) r.push(["Handoffs", "Open", d.handoffs.open], ["Handoffs", "Late", d.handoffs.late]);
  return r;
}
