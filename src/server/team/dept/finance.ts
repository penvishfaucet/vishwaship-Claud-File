import "server-only";
import { and, desc, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { decryptJson, encryptJson } from "@/server/security/crypto";
import { newId } from "@/server/util/ids";
import { onApprovalDecided, requestApproval } from "../approvals";
import { teamAudit } from "../audit";
import { authorize, can, canSeeField, listScope, logSensitiveView, requireStepUp, type TeamContext } from "../authz";
import { emitEvent, type Tx } from "../events";
import { FileError, issueFileLink, saveTeamFile } from "../files";
import { fmtDate, fmtINR, superAdminIds, tellStaff } from "../hiring/core";
import { renderLetterPdf } from "../hiring/offer-pdf";
import { COMPANY_NAME } from "../notifications";
import { payrollInputs, type PayrollInput } from "../work/attendance";
import { addDays, isDay, istDay, memberOf, need, usersWithRole, WorkError } from "../work/core";
import { acceptFlow, completeFlow, DEP, deptSettings, failFlow, financeApprovers, getFlow, rupeesToPaise, startFlow } from "./core";

/**
 * Finance workspace: payroll (prepared from approved salary and HR-confirmed attendance, then maker → checker → owner
 * release), payslips, expense claims, bills to pay, and read-only money and margin reports.
 * NOTHING IS PAID HERE. The portal prepares, records approvals and records that a payment was made outside it.
 */
const PERIOD = /^\d{4}-(0[1-9]|1[0-2])$/;
const monthEnd = (period: string) => addDays(new Date(Date.UTC(Number(period.slice(0, 4)), Number(period.slice(5, 7)), 1)).toISOString().slice(0, 10), -1);
const monthName = (period: string) => new Date(`${period}-01T00:00:00Z`).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
export interface LineAmounts { monthlyPaise: number; grossPaise: number; adjustmentPaise: number; adjustmentNote: string; netPaise: number }
export type RunRow = typeof schema.payrollRuns.$inferSelect;
export const RUN_STATUS: Record<string, { label: string; next: string; owner: string }> = {
  draft: { label: "Being prepared", next: "Finance checks each line and sends it for checking", owner: "Finance (maker)" },
  submitted: { label: "Waiting for the checker", next: "A second Finance person checks it", owner: "Finance Manager (checker)" },
  checked: { label: "Checked, waiting for the owner", next: "The owner releases it in Approvals", owner: "Owner" },
  released: { label: "Released by the owner", next: "Pay salaries from the bank, then record the payment reference here", owner: "Finance" },
  paid: { label: "Paid and recorded", next: "Nothing more to do", owner: "—" },
  rejected: { label: "Sent back", next: "Finance corrects it and sends it again", owner: "Finance (maker)" },
};

// ------------------------------------------------------------------ HR → Finance: payroll inputs

/** HR confirms the month's attendance and approved leave. That snapshot (no salary figures) is what Finance pays on. */
export async function confirmPayrollInputs(ctx: TeamContext, period: string, now = new Date()): Promise<{ flowId: string; people: number; restarted: boolean }> {
  authorize(ctx, "attendance", "edit");
  if (!PERIOD.test(period)) throw new WorkError("Choose the month.");
  if (monthEnd(period) >= istDay(now)) throw new WorkError("A month can be confirmed after it has ended.");
  const db = await getDb();
  const [run] = await db.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.period, period));
  if (run && !["draft", "rejected"].includes(run.status)) throw new WorkError("Payroll for this month is already with the checker or the owner. Ask Finance to send it back first.");
  const inputs = await payrollInputs(ctx, period, now);
  if (!inputs.length) throw new WorkError("There is nobody with attendance in this month.");
  const s = await deptSettings();
  const f = await db.transaction(async (txx) => startFlow(txx as unknown as Tx, { flow: "payroll_inputs", recordType: "payroll_period", recordId: period, title: `Payroll inputs for ${monthName(period)} (${inputs.length} people)`, ownerRole: "finance_manager", slaHours: s.payrollInputsSlaHours, startedBy: ctx.userId, payload: { period, inputs, confirmedBy: ctx.name } }, now));
  const fin = [...new Set([...(await usersWithRole("finance_manager")), ...(await usersWithRole("finance_staff"))])].filter((u) => u !== ctx.userId);
  await tellStaff(fin.length ? fin : await superAdminIds(), `payroll_inputs:${period}:${f.restarted ? Date.now() : 1}`, { title: `Attendance for ${monthName(period)} is confirmed. Payroll can be prepared.`, link: "/team/finance/?tab=payroll", record: { type: "payroll_period", id: period } });
  return { flowId: f.id, people: inputs.length, restarted: f.restarted };
}
/** Finance sends the inputs back to HR with what is wrong. HR corrects attendance and confirms again. */
export async function returnPayrollInputs(ctx: TeamContext, period: string, reason: string) {
  authorize(ctx, "payroll", "create");
  const why = need(reason, "Say what is wrong with the attendance.");
  const db = await getDb();
  const [run] = await db.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.period, period));
  if (run && !["draft", "rejected"].includes(run.status)) throw new WorkError("This payroll has already gone for checking.");
  const f = await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const r = await failFlow(tx, { flow: "payroll_inputs", recordType: "payroll_period", recordId: period }, ctx.userId, why);
    if (r && run) { await tx.delete(schema.payrollLines).where(eq(schema.payrollLines.runId, run.id)); await tx.delete(schema.payrollRuns).where(eq(schema.payrollRuns.id, run.id)); }
    return r;
  });
  if (!f) throw new WorkError("There are no confirmed inputs for this month to send back.");
  await tellStaff([f.startedBy, ...(await usersWithRole("hr_manager"))], `payroll_inputs.back:${period}:${Date.now()}`, { title: `Finance sent back the attendance for ${monthName(period)}: ${why}`, link: "/team/hr/?tab=payroll", record: { type: "payroll_period", id: period } });
}

// ------------------------------------------------------------------ payroll: maker

const salaryGate = (ctx: TeamContext) => { if (!canSeeField(ctx, "salary")) throw new WorkError("Payroll amounts need the salary access grant. Ask the Super Admin."); };

/**
 * Maker: build (or rebuild) the month's payroll from the confirmed attendance and each person's approved salary.
 * Pay for the month = yearly salary ÷ 12 × payable days ÷ working days. Statutory deductions are NOT calculated here.
 */
export async function preparePayroll(ctx: TeamContext, period: string): Promise<{ id: string; lines: number; missing: string[] }> {
  authorize(ctx, "payroll", "create");
  salaryGate(ctx);
  if (!PERIOD.test(period)) throw new WorkError("Choose the month.");
  const flow = await getFlow({ flow: "payroll_inputs", recordType: "payroll_period", recordId: period });
  if (!flow || !["open", "accepted"].includes(flow.status)) throw new WorkError("HR has not confirmed the attendance for this month yet (or it was sent back). Payroll is prepared only from confirmed attendance.");
  const db = await getDb();
  const [ex] = await db.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.period, period));
  if (ex && !["draft", "rejected"].includes(ex.status)) throw new WorkError("This payroll has already gone for checking. It can be changed only if it is sent back.");
  const inputs = (flow.payload as { inputs?: PayrollInput[] }).inputs ?? [];
  const emps = await db.select().from(schema.employees);
  const comps = await db.select().from(schema.employeeCompensation).orderBy(desc(schema.employeeCompensation.effectiveFrom));
  const end = new Date(`${monthEnd(period)}T23:59:59+05:30`);
  const id = ex?.id ?? newId("pay");
  const missing: string[] = [];
  const lines: Array<{ employeeId: string; userId: string; workingDays: number; payableHalfDays: number; amounts: LineAmounts }> = [];
  for (const i of inputs) {
    const e = emps.find((x) => x.userId === i.userId);
    const c = e ? comps.find((x) => x.employeeId === e.id && x.effectiveFrom <= end) : undefined;
    if (!e || !c) { missing.push(i.name); continue; }
    const monthlyPaise = Math.round(Number(decryptJson<number>(c.annualCtcPaiseEnc)) / 12);
    const grossPaise = i.workingDays > 0 ? Math.round((monthlyPaise * Math.min(i.payableDays, i.workingDays)) / i.workingDays) : 0;
    lines.push({ employeeId: e.id, userId: i.userId, workingDays: i.workingDays, payableHalfDays: Math.round(i.payableDays * 2), amounts: { monthlyPaise, grossPaise, adjustmentPaise: 0, adjustmentNote: "", netPaise: grossPaise } });
  }
  if (!lines.length) throw new WorkError("Nobody in this month has an approved salary on record, so there is nothing to prepare.");
  const total = lines.reduce((t, l) => t + l.amounts.netPaise, 0);
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    if (ex) { await tx.delete(schema.payrollLines).where(eq(schema.payrollLines.runId, id)); await tx.update(schema.payrollRuns).set({ status: "draft", version: ex.version + 1, headcount: lines.length, totalsEnc: encryptJson({ netPaise: total, missing }), preparedBy: ctx.userId, submittedAt: null, checkedBy: null, checkedAt: null, checkNote: null, inputsFlowId: flow.id, updatedAt: new Date() }).where(eq(schema.payrollRuns.id, id)); }
    else await tx.insert(schema.payrollRuns).values({ id, period, headcount: lines.length, totalsEnc: encryptJson({ netPaise: total, missing }), preparedBy: ctx.userId, inputsFlowId: flow.id });
    for (const l of lines) await tx.insert(schema.payrollLines).values({ id: newId("pyl"), runId: id, employeeId: l.employeeId, userId: l.userId, workingDays: l.workingDays, payableHalfDays: l.payableHalfDays, amountsEnc: encryptJson(l.amounts) });
    await acceptFlow(tx, { flow: "payroll_inputs", recordType: "payroll_period", recordId: period }, ctx.userId);
    // amounts are never written to the audit log: only that payroll was prepared, for how many people
    await teamAudit({ actorUserId: ctx.userId, action: "payroll.prepared", targetType: "payroll_run", targetId: id, after: { status: "draft" }, details: { period, headcount: lines.length, missing: missing.length, version: (ex?.version ?? 0) + 1 } }, tx);
  });
  return { id, lines: lines.length, missing };
}

async function runFor(id: string): Promise<RunRow> {
  const db = await getDb();
  const [r] = await db.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, id));
  if (!r) throw new WorkError("Payroll not found.", "not_found");
  return r;
}
const retotal = async (tx: Tx, runId: string) => {
  const ls = await tx.select().from(schema.payrollLines).where(eq(schema.payrollLines.runId, runId));
  const [r] = await tx.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, runId));
  const prev = r?.totalsEnc ? decryptJson<{ missing?: string[] }>(r.totalsEnc) : {};
  await tx.update(schema.payrollRuns).set({ totalsEnc: encryptJson({ netPaise: ls.reduce((t, l) => t + decryptJson<LineAmounts>(l.amountsEnc).netPaise, 0), missing: prev.missing ?? [] }), updatedAt: new Date() }).where(eq(schema.payrollRuns.id, runId));
};
/** Maker: add or take off an amount on one line (an advance recovered, a bonus, a deduction), always with a note. */
export async function adjustPayrollLine(ctx: TeamContext, lineId: string, a: { amountRupees: string; note: string }) {
  authorize(ctx, "payroll", "edit");
  salaryGate(ctx);
  const db = await getDb();
  const [l] = await db.select().from(schema.payrollLines).where(eq(schema.payrollLines.id, lineId));
  if (!l) throw new WorkError("Line not found.", "not_found");
  const run = await runFor(l.runId);
  if (!["draft", "rejected"].includes(run.status)) throw new WorkError("This payroll has gone for checking and cannot be changed.");
  if (l.userId === ctx.userId) throw new WorkError("You cannot change your own pay line. Ask another Finance person.");
  const n = Number(String(a.amountRupees).replace(/[,\s₹]/g, ""));
  if (!isFinite(n) || Math.abs(n) > 10_000_000) throw new WorkError("Enter the amount in rupees. Use a minus sign for a deduction.");
  const note = n === 0 ? "" : need(a.note, "Write what this adjustment is for.");
  const am = decryptJson<LineAmounts>(l.amountsEnc);
  const adjustmentPaise = Math.round(n * 100);
  if (am.grossPaise + adjustmentPaise < 0) throw new WorkError("The deduction is more than the pay for the month.");
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.update(schema.payrollLines).set({ amountsEnc: encryptJson({ ...am, adjustmentPaise, adjustmentNote: note.slice(0, 200), netPaise: am.grossPaise + adjustmentPaise }) }).where(eq(schema.payrollLines.id, lineId));
    await retotal(tx, l.runId);
    await teamAudit({ actorUserId: ctx.userId, action: "payroll.line_adjusted", targetType: "payroll_run", targetId: l.runId, reason: note || null, details: { employeeId: l.employeeId } }, tx);
  });
}
/** Maker: send for checking. */
export async function submitPayroll(ctx: TeamContext, id: string) {
  authorize(ctx, "payroll", "create");
  const run = await runFor(id);
  if (!["draft", "rejected"].includes(run.status)) throw new WorkError("This payroll was already sent for checking.");
  if (run.preparedBy !== ctx.userId) throw new WorkError("Only the person who prepared this payroll can send it for checking.");
  const db = await getDb();
  await db.update(schema.payrollRuns).set({ status: "submitted", submittedAt: new Date(), updatedAt: new Date() }).where(and(eq(schema.payrollRuns.id, id), inArray(schema.payrollRuns.status, ["draft", "rejected"])));
  await teamAudit({ actorUserId: ctx.userId, action: "payroll.submitted", targetType: "payroll_run", targetId: id, before: { status: run.status }, after: { status: "submitted" }, details: { version: run.version } });
  await tellStaff((await usersWithRole("finance_manager")).filter((u) => u !== ctx.userId), `payroll.submitted:${id}:${run.version}`, { title: `Payroll for ${monthName(run.period)} is ready to check`, link: "/team/finance/?tab=payroll", record: { type: "payroll_run", id } });
}

// ------------------------------------------------------------------ payroll: checker and owner

/** Checker: a second person (never the maker) confirms the payroll or sends it back. Confirming puts it in the owner's queue. */
export async function checkPayroll(ctx: TeamContext, id: string, a: { decision: string; note?: string }) {
  authorize(ctx, "payroll", "approve");
  salaryGate(ctx);
  const run = await runFor(id);
  if (run.status !== "submitted") throw new WorkError("This payroll is not waiting to be checked.");
  if (run.preparedBy === ctx.userId) throw new WorkError("You prepared this payroll, so someone else must check it.");
  if (a.decision !== "ok" && a.decision !== "back") throw new WorkError("Choose: checked and correct, or send back.");
  const note = a.decision === "back" ? need(a.note ?? "", "Say what needs to be corrected.") : (a.note ?? "").trim();
  const db = await getDb();
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const won = await tx.update(schema.payrollRuns).set({ status: a.decision === "ok" ? "checked" : "rejected", checkedBy: ctx.userId, checkedAt: new Date(), checkNote: note || null, updatedAt: new Date() }).where(and(eq(schema.payrollRuns.id, id), eq(schema.payrollRuns.status, "submitted"))).returning({ id: schema.payrollRuns.id });
    if (!won.length) throw new WorkError("Someone else checked this payroll a moment ago.");
    await teamAudit({ actorUserId: ctx.userId, action: a.decision === "ok" ? "payroll.checked" : "payroll.sent_back", targetType: "payroll_run", targetId: id, before: { status: "submitted" }, after: { status: a.decision === "ok" ? "checked" : "rejected" }, reason: note || null, details: { version: run.version } }, tx);
    // owner decision (08 Dec 2026): EVERY payroll release needs the owner. The total is NOT copied into the approval row
    // (it would be readable there without the salary grant); the Approvals screen reads it through payrollTotalFor.
    if (a.decision === "ok") await requestApproval(tx, { kind: "payroll", recordType: "payroll_run", recordId: id, recordVersion: run.version, departmentId: DEP.finance, requestedBy: ctx.userId, ownerRole: "super_admin", title: `Release payroll for ${monthName(run.period)} (${run.headcount} people)`, summary: `Prepared and checked by two different people in Finance.${note ? `\nChecker's note: ${note}` : ""}\nReleasing does not move money: salaries are paid from the bank afterwards.` });
  });
  if (a.decision === "ok") await tellStaff(await superAdminIds(), `payroll.checked:${id}:${run.version}`, { title: `Payroll for ${monthName(run.period)} is waiting for your release`, link: "/team/approvals/", record: { type: "payroll_run", id } });
  else await tellStaff([run.preparedBy], `payroll.back:${id}:${run.version}`, { title: `Payroll for ${monthName(run.period)} was sent back: ${note}`, link: "/team/finance/?tab=payroll", record: { type: "payroll_run", id } });
}

onApprovalDecided("payroll_run", async (tx, a, decision, ctx, reason) => {
  const [run] = await tx.select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, a.recordId));
  if (!run || run.status !== "checked") return;
  if (decision === "approved") {
    if (!ctx.isSuperAdmin) throw new WorkError("Only the owner can release payroll.");
    if (run.preparedBy === ctx.userId || run.checkedBy === ctx.userId) throw new WorkError("The person who prepared or checked a payroll cannot also release it.");
    if (a.recordVersion !== run.version) throw new WorkError("This payroll changed after it was sent to you. Ask Finance to send it again.");
    await requireStepUp(ctx, tx);
    await tx.update(schema.payrollRuns).set({ status: "released", releasedBy: ctx.userId, releasedAt: new Date(), updatedAt: new Date() }).where(and(eq(schema.payrollRuns.id, run.id), eq(schema.payrollRuns.status, "checked")));
    await completeFlow(tx, { flow: "payroll_inputs", recordType: "payroll_period", recordId: run.period }, ctx.userId);
    await emitEvent(tx, { type: "payroll.released", recordType: "payroll_run", recordId: run.id, actorUserId: ctx.userId, payload: { period: run.period } });
  } else {
    await tx.update(schema.payrollRuns).set({ status: "rejected", checkNote: reason, updatedAt: new Date() }).where(and(eq(schema.payrollRuns.id, run.id), eq(schema.payrollRuns.status, "checked")));
    await emitEvent(tx, { type: "payroll.sent_back", recordType: "payroll_run", recordId: run.id, actorUserId: ctx.userId, payload: { period: run.period } });
  }
});

/** After the owner's release: one payslip PDF per person, visible only to them and Finance. Safe to run again (retry makes only the missing ones). */
export async function generatePayslips(runId: string): Promise<{ made: number; already: number }> {
  const db = await getDb();
  const run = await runFor(runId);
  if (!["released", "paid"].includes(run.status)) return { made: 0, already: 0 };
  const lines = await db.select().from(schema.payrollLines).where(eq(schema.payrollLines.runId, runId));
  const emps = await db.select({ e: schema.employees, name: schema.users.name }).from(schema.employees).leftJoin(schema.users, eq(schema.users.id, schema.employees.userId)).where(inArray(schema.employees.id, lines.map((l) => l.employeeId)));
  let made = 0, already = 0;
  for (const l of lines) {
    if (l.payslipFileId) { already++; continue; }
    const who = emps.find((x) => x.e.id === l.employeeId);
    const am = decryptJson<LineAmounts>(l.amountsEnc);
    const body = [`Employee: ${who?.name ?? "—"} (${who?.e.employeeCode ?? "—"})`, `Job title: ${who?.e.jobTitle || "—"}`, `Month: ${monthName(run.period)}`, "", `Working days in the month: ${l.workingDays}`, `Payable days: ${l.payableHalfDays / 2}`, "", `Monthly salary: ${fmtINR(am.monthlyPaise)}`, `Pay for payable days: ${fmtINR(am.grossPaise)}`,
      ...(am.adjustmentPaise ? [`Adjustment (${am.adjustmentNote}): ${am.adjustmentPaise < 0 ? "-" : ""}${fmtINR(Math.abs(am.adjustmentPaise))}`] : []), "", `Net pay: ${fmtINR(am.netPaise)}`, "", "Statutory deductions, if any, are shown in your salary statement from Accounts."].join("\n");
    const buffer = await renderLetterPdf({ title: `Payslip, ${monthName(run.period)}`, body, footer: `${COMPANY_NAME}. Generated by the internal portal on ${fmtDate(new Date())}.` });
    const f = await saveTeamFile({ ownerType: "employee", ownerId: l.employeeId, kind: "payslip", file: { name: `payslip-${run.period}.pdf`, buffer }, uploadedBy: null });
    await db.insert(schema.payslips).values({ id: newId("psl"), employeeId: l.employeeId, period: run.period, fileId: f.id, uploadedBy: null }).onConflictDoUpdate({ target: [schema.payslips.employeeId, schema.payslips.period], set: { fileId: f.id, uploadedBy: null, createdAt: new Date() } });
    await db.update(schema.payrollLines).set({ payslipFileId: f.id }).where(eq(schema.payrollLines.id, l.id));
    await tellStaff([l.userId], `payslip:${l.employeeId}:${run.period}:${f.id}`, { title: `Your payslip for ${monthName(run.period)} is ready`, link: "/team/me/?tab=payslips", record: { type: "employee", id: l.employeeId } });
    made++;
  }
  await db.update(schema.payrollRuns).set({ payslipsAt: new Date() }).where(eq(schema.payrollRuns.id, runId));
  await tellStaff([run.preparedBy, run.checkedBy], `payroll.released:${runId}`, { title: `Payroll for ${monthName(run.period)} is released. Pay salaries, then record the payment reference.`, link: "/team/finance/?tab=payroll", record: { type: "payroll_run", id: runId } });
  return { made, already };
}

/** Finance records that salaries were paid from the bank (reference required). Possible only after the owner's release. */
export async function markPayrollPaid(ctx: TeamContext, id: string, ref: string) {
  authorize(ctx, "payroll", "edit");
  const run = await runFor(id);
  if (run.status !== "released") throw new WorkError("Payroll can be marked paid only after the owner has released it.");
  const reference = need(ref, "Enter the bank reference of the salary payment.");
  const db = await getDb();
  const won = await db.update(schema.payrollRuns).set({ status: "paid", paidBy: ctx.userId, paidAt: new Date(), paymentRef: reference.slice(0, 120), updatedAt: new Date() }).where(and(eq(schema.payrollRuns.id, id), eq(schema.payrollRuns.status, "released"))).returning({ id: schema.payrollRuns.id });
  if (!won.length) throw new WorkError("This payroll was already marked paid.");
  await teamAudit({ actorUserId: ctx.userId, action: "payroll.paid", targetType: "payroll_run", targetId: id, before: { status: "released" }, after: { status: "paid" }, details: { period: run.period, reference: reference.slice(0, 120) } });
}

export async function listPayroll(ctx: TeamContext) {
  authorize(ctx, "payroll", "view");
  const db = await getDb();
  const runs = await db.select().from(schema.payrollRuns).orderBy(desc(schema.payrollRuns.period)).limit(24);
  const flows = await db.select().from(schema.deptFlows).where(eq(schema.deptFlows.flow, "payroll_inputs")).orderBy(desc(schema.deptFlows.recordId)).limit(24);
  const sees = canSeeField(ctx, "salary");
  return { sees, runs: runs.map((r) => ({ ...r, totalPaise: sees && r.totalsEnc ? decryptJson<{ netPaise: number }>(r.totalsEnc).netPaise : null, totalsEnc: null })), inputs: flows.map((f) => ({ period: f.recordId, status: f.status, attempts: f.attempts, lastError: f.lastError, people: ((f.payload as { inputs?: unknown[] }).inputs ?? []).length, hasRun: runs.some((r) => r.period === f.recordId) })) };
}
/** One payroll with its lines. Amounts are shown only with the salary grant, and each view is logged. */
export async function getPayroll(ctx: TeamContext, id: string) {
  authorize(ctx, "payroll", "view");
  const run = await runFor(id);
  const db = await getDb();
  const sees = canSeeField(ctx, "salary");
  if (sees) await logSensitiveView(ctx, "salary", "payroll_run", id);
  const lines = await db.select({ l: schema.payrollLines, e: schema.employees, name: schema.users.name }).from(schema.payrollLines).innerJoin(schema.employees, eq(schema.employees.id, schema.payrollLines.employeeId)).leftJoin(schema.users, eq(schema.users.id, schema.employees.userId)).where(eq(schema.payrollLines.runId, id)).orderBy(schema.employees.employeeCode);
  const totals = run.totalsEnc ? decryptJson<{ netPaise: number; missing?: string[] }>(run.totalsEnc) : { netPaise: 0, missing: [] };
  return { run: { ...run, totalsEnc: null }, sees, totalPaise: sees ? totals.netPaise : null, missing: totals.missing ?? [],
    lines: lines.map(({ l, e, name }) => ({ id: l.id, code: e.employeeCode, name: name ?? "—", workingDays: l.workingDays, payableDays: l.payableHalfDays / 2, hasPayslip: !!l.payslipFileId, own: l.userId === ctx.userId, amounts: sees ? decryptJson<LineAmounts>(l.amountsEnc) : null })),
    canPrepare: can(ctx, "payroll", "create") && sees, canCheck: can(ctx, "payroll", "approve") && sees && run.preparedBy !== ctx.userId, isMaker: run.preparedBy === ctx.userId };
}

// ------------------------------------------------------------------ expense claims

export const EXPENSE_CATEGORIES = [{ key: "travel", label: "Travel" }, { key: "food", label: "Food" }, { key: "office", label: "Office supplies" }, { key: "phone", label: "Phone and internet" }, { key: "client", label: "Client meeting" }, { key: "courier", label: "Courier and packing" }, { key: "other", label: "Other" }] as const;
export const EXPENSE_STATUS: Record<string, { label: string; next: string }> = { pending: { label: "Waiting for approval", next: "Your manager decides" }, approved: { label: "Approved", next: "Finance pays it and records the reference" }, rejected: { label: "Not approved", next: "Nothing more to do" }, changes_requested: { label: "Changes asked", next: "Submit it again with the correction" }, paid: { label: "Paid", next: "Nothing more to do" }, cancelled: { label: "Withdrawn", next: "Nothing more to do" } };

/** Anyone can claim an expense of their own. Their manager decides; without a manager, Finance; above the owner limit, the owner. */
export async function submitExpense(ctx: TeamContext, a: { day: string; category: string; amountRupees: string; note: string; file?: File | null }): Promise<{ id: string; approver: string }> {
  authorize(ctx, "expense", "create", { selfUserId: ctx.userId });
  if (!isDay(a.day) || a.day > istDay(new Date())) throw new WorkError("Choose the date of the expense (not a future date).");
  if (a.day < addDays(istDay(new Date()), -90)) throw new WorkError("Expenses can be claimed up to 90 days back.");
  const cat = EXPENSE_CATEGORIES.find((c) => c.key === a.category);
  if (!cat) throw new WorkError("Choose the kind of expense.");
  const amountPaise = rupeesToPaise(a.amountRupees);
  const note = need(a.note, "Say what the expense was for.");
  const s = await deptSettings();
  if (amountPaise > 50_000 && !(a.file && a.file.size)) throw new WorkError("Attach the bill for an expense above ₹500.");
  const me = await memberOf(ctx.userId);
  const db = await getDb();
  const id = newId("exp");
  let fileId: string | null = null;
  if (a.file && a.file.size) { try { fileId = (await saveTeamFile({ ownerType: "expense_claim", ownerId: id, kind: "expense", file: a.file, uploadedBy: ctx.userId })).id; } catch (e) { if (e instanceof FileError) throw new WorkError(e.message); throw e; } }
  const toOwner = amountPaise > s.expenseOwnerAbovePaise;
  const mgr = !toOwner && me?.managerUserId && me.managerUserId !== ctx.userId ? me.managerUserId : null;
  const fin = !toOwner && !mgr && !ctx.roles.some((r) => r.key === "finance_manager");
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.insert(schema.expenseClaims).values({ id, userId: ctx.userId, employeeId: me?.employeeId ?? null, departmentId: me?.departmentId ?? null, day: a.day, category: cat.key, amountPaise, note: note.slice(0, 500), fileId });
    await requestApproval(tx, { kind: "expense", recordType: "expense_claim", recordId: id, recordVersion: 1, departmentId: me?.departmentId ?? null, requestedBy: ctx.userId, amountPaise, ownerUserId: mgr, ownerRole: mgr ? "department_manager" : fin ? "finance_manager" : "super_admin", title: `Expense: ${ctx.name}, ${fmtINR(amountPaise)} (${cat.label.toLowerCase()})`, summary: note });
  });
  await tellStaff(mgr ? [mgr] : fin ? await financeApprovers(ctx.userId) : await superAdminIds(), `expense.submitted:${id}`, { title: `Expense to approve: ${ctx.name}, ${fmtINR(amountPaise)}`, link: "/team/approvals/", record: { type: "expense_claim", id } });
  return { id, approver: mgr ? "your manager" : fin ? "Finance" : "the owner" };
}
onApprovalDecided("expense_claim", async (tx, a, decision, ctx, reason) => {
  const [c] = await tx.select().from(schema.expenseClaims).where(eq(schema.expenseClaims.id, a.recordId));
  if (!c || c.status !== "pending") return;
  if (c.userId === ctx.userId) throw new WorkError("You cannot approve your own expense.");
  await tx.update(schema.expenseClaims).set({ status: decision, decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: reason }).where(and(eq(schema.expenseClaims.id, c.id), eq(schema.expenseClaims.status, "pending")));
  await emitEvent(tx, { type: "expense.decided", recordType: "expense_claim", recordId: c.id, actorUserId: ctx.userId, payload: { decision, userId: c.userId } });
});
/** Finance records that an approved expense was paid back (reference required). Never before approval, never one's own. */
export async function markExpensePaid(ctx: TeamContext, id: string, ref: string) {
  authorize(ctx, "expense", "edit", { departmentId: DEP.finance });
  const db = await getDb();
  const [c] = await db.select().from(schema.expenseClaims).where(eq(schema.expenseClaims.id, id));
  if (!c) throw new WorkError("Expense not found.", "not_found");
  if (c.status !== "approved") throw new WorkError("Only an approved expense can be paid.");
  if (c.userId === ctx.userId) throw new WorkError("You cannot mark your own expense as paid. Ask another Finance person.");
  const reference = need(ref, "Enter the payment reference.");
  const won = await db.update(schema.expenseClaims).set({ status: "paid", paidBy: ctx.userId, paidAt: new Date(), paymentRef: reference.slice(0, 120) }).where(and(eq(schema.expenseClaims.id, id), eq(schema.expenseClaims.status, "approved"))).returning({ id: schema.expenseClaims.id });
  if (!won.length) throw new WorkError("This expense was already marked paid.");
  await teamAudit({ actorUserId: ctx.userId, action: "expense.paid", targetType: "expense_claim", targetId: id, before: { status: "approved" }, after: { status: "paid" }, details: { amountPaise: c.amountPaise, reference: reference.slice(0, 120) } });
  await tellStaff([c.userId], `expense.paid:${id}`, { title: `Your expense of ${fmtINR(c.amountPaise)} was paid`, link: "/team/expenses/", record: { type: "expense_claim", id } });
}
export const myExpenses = async (userId: string) => (await getDb()).select().from(schema.expenseClaims).where(eq(schema.expenseClaims.userId, userId)).orderBy(desc(schema.expenseClaims.createdAt)).limit(100);
export async function allExpenses(ctx: TeamContext, f: { status?: string } = {}) {
  authorize(ctx, "expense", "view");
  const sc = listScope(ctx, "expense");
  const db = await getDb();
  const rows = await db.select({ c: schema.expenseClaims, name: schema.users.name }).from(schema.expenseClaims).leftJoin(schema.users, eq(schema.users.id, schema.expenseClaims.userId)).orderBy(desc(schema.expenseClaims.createdAt)).limit(300);
  return rows.filter(({ c }) => sc.all || (c.departmentId && sc.departmentIds.includes(c.departmentId)) || c.userId === ctx.userId).filter(({ c }) => !f.status || f.status === "all" || c.status === f.status).map(({ c, name }) => ({ ...c, name: name ?? "—", canPay: c.status === "approved" && c.userId !== ctx.userId && can(ctx, "expense", "edit", { departmentId: DEP.finance }) }));
}

// ------------------------------------------------------------------ bills to pay (payables)

export const PAYABLE_CATEGORIES = [{ key: "courier", label: "Courier partner" }, { key: "software", label: "Software and tools" }, { key: "rent", label: "Rent and utilities" }, { key: "marketing", label: "Marketing" }, { key: "professional", label: "Professional fees" }, { key: "other", label: "Other" }] as const;
/** Finance records a bill. A different person approves it (the owner above the limit, or when the Finance Manager recorded it). Only then can it be marked paid. */
export async function addPayable(ctx: TeamContext, a: { vendor: string; reference?: string; category: string; amountRupees: string; dueDay?: string; note?: string }): Promise<{ id: string; approver: string }> {
  authorize(ctx, "payable", "create");
  const vendor = need(a.vendor, "Enter who the bill is from.");
  if (!PAYABLE_CATEGORIES.some((c) => c.key === a.category)) throw new WorkError("Choose the kind of bill.");
  const amountPaise = rupeesToPaise(a.amountRupees);
  if (a.dueDay && !isDay(a.dueDay)) throw new WorkError("Choose a valid due date.");
  const s = await deptSettings();
  const toOwner = amountPaise > s.payableOwnerAbovePaise || ctx.roles.some((r) => r.key === "finance_manager");
  const db = await getDb();
  const id = newId("pbl");
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.insert(schema.payables).values({ id, vendor: vendor.slice(0, 160), reference: (a.reference ?? "").slice(0, 80), category: a.category, amountPaise, dueDay: a.dueDay || null, note: a.note?.slice(0, 500) || null, createdBy: ctx.userId });
    await requestApproval(tx, { kind: "payable", recordType: "payable", recordId: id, recordVersion: 1, departmentId: DEP.finance, requestedBy: ctx.userId, amountPaise, ownerRole: toOwner ? "super_admin" : "finance_manager", title: `Bill: ${vendor.slice(0, 80)}, ${fmtINR(amountPaise)}`, summary: a.note ?? "" });
  });
  await tellStaff(toOwner ? await superAdminIds() : await financeApprovers(ctx.userId), `payable.added:${id}`, { title: `Bill to approve: ${vendor.slice(0, 80)}, ${fmtINR(amountPaise)}`, link: "/team/approvals/", record: { type: "payable", id } });
  return { id, approver: toOwner ? "the owner" : "the Finance Manager" };
}
onApprovalDecided("payable", async (tx, a, decision, ctx, reason) => {
  await tx.update(schema.payables).set({ status: decision, decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: reason }).where(and(eq(schema.payables.id, a.recordId), eq(schema.payables.status, "pending")));
});
export async function markPayablePaid(ctx: TeamContext, id: string, ref: string) {
  authorize(ctx, "payable", "edit");
  const db = await getDb();
  const [p] = await db.select().from(schema.payables).where(eq(schema.payables.id, id));
  if (!p) throw new WorkError("Bill not found.", "not_found");
  if (p.status !== "approved") throw new WorkError("Only an approved bill can be marked paid.");
  const reference = need(ref, "Enter the payment reference.");
  const won = await db.update(schema.payables).set({ status: "paid", paidBy: ctx.userId, paidAt: new Date(), paymentRef: reference.slice(0, 120) }).where(and(eq(schema.payables.id, id), eq(schema.payables.status, "approved"))).returning({ id: schema.payables.id });
  if (!won.length) throw new WorkError("This bill was already marked paid.");
  await teamAudit({ actorUserId: ctx.userId, action: "payable.paid", targetType: "payable", targetId: id, before: { status: "approved" }, after: { status: "paid" }, details: { amountPaise: p.amountPaise, reference: reference.slice(0, 120) } });
}
export async function listPayables(ctx: TeamContext, f: { status?: string } = {}) {
  authorize(ctx, "payable", "view");
  const db = await getDb();
  const rows = await db.select().from(schema.payables).orderBy(desc(schema.payables.createdAt)).limit(300);
  const today = istDay(new Date());
  return rows.filter((p) => !f.status || f.status === "all" || p.status === f.status).map((p) => ({ ...p, overdue: !!p.dueDay && p.dueDay < today && ["pending", "approved"].includes(p.status), canPay: p.status === "approved" && can(ctx, "payable", "edit") }));
}

// ------------------------------------------------------------------ read-only money and margin reports

/**
 * What Finance needs to see from the shipping side, READ-ONLY: money clients owe (negative wallets), money to pay out,
 * and the margin per month and courier. The existing Admin screens stay the place where this money is actually handled.
 */
export async function financeOverview(ctx: TeamContext, now = new Date()) {
  authorize(ctx, "finance_report", "view");
  const db = await getDb();
  const W = schema.wallets, S = schema.shipments;
  const [neg] = await db.select({ n: sql<number>`count(*)::int`, sum: sql<string>`coalesce(sum(-${W.postedPaise}), 0)::text` }).from(W).where(lt(W.postedPaise, 0));
  const pay = await db.select({ status: schema.payables.status, n: sql<number>`count(*)::int`, sum: sql<string>`coalesce(sum(${schema.payables.amountPaise}), 0)::text` }).from(schema.payables).where(inArray(schema.payables.status, ["pending", "approved"])).groupBy(schema.payables.status);
  const exp = await db.select({ n: sql<number>`count(*)::int`, sum: sql<string>`coalesce(sum(${schema.expenseClaims.amountPaise}), 0)::text` }).from(schema.expenseClaims).where(eq(schema.expenseClaims.status, "approved"));
  const [disputes] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.weightDisputes).where(inArray(schema.weightDisputes.status, ["open", "disputed"]));
  // Profit comes from the Admin P&L (src/server/finance/pnl.ts), so this page and Admin -> Profit & Loss always agree:
  // everything charged to clients, less every cost and the GST payable; the owner's own accounts are left out.
  const { pnlByOrg, pnlShipments } = await import("@/server/finance/pnl");
  const { ownAccountIds } = await import("@/server/finance/own-accounts");
  const own = new Set(await ownAccountIds());
  const pct = (profit: number, charged: number) => (charged > 0 ? Math.round((profit * 1000) / charged) / 10 : null);
  const months: Array<{ month: string; shipments: number; sellPaise: number; costPaise: number; gstPaise: number; marginPaise: number; marginPct: number | null; netProfitPaise: number }> = [];
  const rows: Array<{ month: string; carrier: string; shipments: number; sellPaise: number; costPaise: number; marginPaise: number; marginPct: number | null }> = [];
  const ist = new Date(now.getTime() + 330 * 60_000), y = ist.getUTCFullYear(), mo = ist.getUTCMonth();
  for (let i = 0; i < 3; i++) {
    // one calendar month in India time
    const from = new Date(Date.UTC(y, mo - i, 1) - 330 * 60_000), to = new Date(Date.UTC(y, mo - i + 1, 1) - 330 * 60_000 - 1);
    const label = new Date(Date.UTC(y, mo - i, 1)).toISOString().slice(0, 7);
    const { total } = await pnlByOrg({ from, to });
    if (!total.shipments && !total.netProfit) continue;
    months.push({ month: label, shipments: total.shipments, sellPaise: total.charged, costPaise: total.cost, gstPaise: total.gstNet, marginPaise: total.profit, marginPct: total.marginPct, netProfitPaise: total.netProfit });
    const by = new Map<string, { n: number; charged: number; cost: number; profit: number }>();
    for (const sh of (await pnlShipments({ from, to })).rows) {
      if (own.has(sh.orgId)) continue;
      const c = by.get(sh.carrierName) ?? { n: 0, charged: 0, cost: 0, profit: 0 };
      c.n++; c.charged += sh.charged; c.cost += sh.cost; c.profit += sh.profit; by.set(sh.carrierName, c);
    }
    for (const [carrier, c] of [...by].sort((p, q) => q[1].profit - p[1].profit)) rows.push({ month: label, carrier, shipments: c.n, sellPaise: c.charged, costPaise: c.cost, marginPaise: c.profit, marginPct: pct(c.profit, c.charged) });
  }
  return { receivables: { clients: neg?.n ?? 0, paise: Number(neg?.sum ?? 0) }, payables: { pending: pay.find((p) => p.status === "pending") ?? null, approved: pay.find((p) => p.status === "approved") ?? null }, expensesToPay: { n: exp[0]?.n ?? 0, paise: Number(exp[0]?.sum ?? 0) }, openWeightDisputes: disputes?.n ?? 0, months, byCarrier: rows };
}

/** The total of a payroll, for the Approvals screen: null unless the person may see salary amounts. */
export async function payrollTotalFor(ctx: TeamContext, runId: string): Promise<number | null> {
  if (!canSeeField(ctx, "salary")) return null;
  const db = await getDb();
  const [r] = await db.select({ t: schema.payrollRuns.totalsEnc }).from(schema.payrollRuns).where(eq(schema.payrollRuns.id, runId));
  if (!r?.t) return null;
  await logSensitiveView(ctx, "salary", "payroll_run", runId);
  return decryptJson<{ netPaise: number }>(r.t).netPaise;
}

/** Open the bill attached to an expense claim: the person who claimed it, or someone who may see or approve claims of that department. Recorded. */
export async function expenseFileLink(ctx: TeamContext, id: string): Promise<string> {
  const db = await getDb();
  const [c] = await db.select().from(schema.expenseClaims).where(eq(schema.expenseClaims.id, id));
  if (!c) throw new WorkError("Claim not found.", "not_found");
  const facts = { departmentId: c.departmentId, selfUserId: c.userId };
  if (c.userId !== ctx.userId && !can(ctx, "expense", "approve", facts) && !can(ctx, "expense", "edit", { departmentId: DEP.finance })) authorize(ctx, "expense", "view", { departmentId: c.departmentId });
  if (!c.fileId) throw new WorkError("No bill was attached to this claim.");
  return issueFileLink({ fileId: c.fileId, viewerId: ctx.userId, viewerKind: "staff", purpose: "expense bill" });
}
