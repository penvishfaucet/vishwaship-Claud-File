"use server";
import { run, str } from "./action-helpers";
import { kickAutomation } from "./automation";
import { addPayable, adjustPayrollLine, checkPayroll, confirmPayrollInputs, markExpensePaid, markPayablePaid, expenseFileLink, markPayrollPaid, preparePayroll, returnPayrollInputs, submitExpense, submitPayroll } from "./dept/finance";
import { assignTraining, completeExit, decideProbation, ensureProbationReviews, proposeSalary, requestExit } from "./dept/hr";
import { addLead, creativeFileLink, createCampaign, handoffLead, recordSpend, requestBudget, sendLeadBack, setCampaignStatus, simulateIntake, submitCreative } from "./dept/marketing";
import { acceptLead, closeQuote, createQuote, handoffWon, markLost, requestRateException, saveDiscovery, scheduleLeadCall, sendQuote } from "./dept/sales";
import { authorize } from "./authz";

/** Every department-workspace button posts to one of these. The service checks the permission on the record; nothing is decided here. */
const file = (fd: FormData, k: string) => { const f = fd.get(k); return f instanceof File ? f : null; };
const text = (fd: FormData, k: string) => String(fd.get(k) ?? "");

// ---------- HR ----------
export async function probationDecideAction(fd: FormData) {
  return run(fd, "", async (ctx) => { const r = await decideProbation(ctx, str(fd, "id"), { outcome: str(fd, "outcome"), rating: Number(str(fd, "rating")) || undefined, notes: text(fd, "notes"), extendedTo: str(fd, "extendedTo") || undefined }); return r.exitId ? "Review recorded. An exit request has gone to HR for approval." : "Review recorded. The person has been told."; });
}
export async function probationRefreshAction(fd: FormData) { return run(fd, "", async (ctx) => { authorize(ctx, "probation", "edit"); const r = await ensureProbationReviews(); return `Checked. ${r.created} new review(s), ${r.tasks} reminder task(s).`; }); }
export async function trainingAssignAction(fd: FormData) {
  return run(fd, "", async (ctx) => { const r = await assignTraining(ctx, { userIds: fd.getAll("userIds").map(String), title: str(fd, "title"), description: text(fd, "description"), dueDay: str(fd, "dueDay"), checklist: text(fd, "checklist") }); return `Training given to ${r.created} ${r.created === 1 ? "person" : "people"}. It is on their My Day.`; });
}
export async function exitRequestAction(fd: FormData) {
  return run(fd, "Exit request sent to HR for approval.", async (ctx) => { await requestExit(ctx, { employeeId: str(fd, "employeeId"), kind: str(fd, "kind"), reason: text(fd, "reason"), noticeDay: str(fd, "noticeDay") || undefined, lastWorkingDay: str(fd, "lastWorkingDay"), handoverToUserId: str(fd, "handoverToUserId") || undefined }); });
}
export async function exitCompleteAction(fd: FormData) {
  return run(fd, "", async (ctx) => { const r = await completeExit(ctx, str(fd, "id"), { handoverNote: text(fd, "handoverNote"), handoverToUserId: str(fd, "handoverToUserId") || undefined }); return `Exit completed. Moved ${r.tasks} task(s), ${r.calls} call(s) and ${r.approvals} approval(s). Portal access is closed.`; });
}
export async function payrollInputsConfirmAction(fd: FormData) {
  return run(fd, "", async (ctx) => { const r = await confirmPayrollInputs(ctx, str(fd, "period")); return `Confirmed for ${r.people} people and sent to Finance.`; });
}

export async function salaryProposeAction(fd: FormData) { return run(fd, "Sent to the owner for approval. Nothing changes until it is approved.", async (ctx) => { await proposeSalary(ctx, { employeeId: str(fd, "employeeId"), annualRupees: str(fd, "annualRupees"), effectiveDay: str(fd, "effectiveDay"), reason: text(fd, "reason") }); }); }

export async function expenseFileOpenAction(fd: FormData) { return run(fd, "", (ctx) => expenseFileLink(ctx, str(fd, "id"))); }
export async function creativeFileOpenAction(fd: FormData) { return run(fd, "", (ctx) => creativeFileLink(ctx, str(fd, "id"))); }

// ---------- Marketing ----------
export async function campaignCreateAction(fd: FormData) {
  return run(fd, "", async (ctx) => { const id = await createCampaign(ctx, { name: str(fd, "name"), channel: str(fd, "channel"), objective: str(fd, "objective"), startDay: str(fd, "startDay"), endDay: str(fd, "endDay") || undefined, notes: text(fd, "notes") }); return `/team/marketing/?c=${id}&ok=${encodeURIComponent("Campaign created. Next: add a creative and ask for a budget.")}`; });
}
export async function campaignStatusAction(fd: FormData) { return run(fd, "Campaign updated.", (ctx) => setCampaignStatus(ctx, str(fd, "id"), str(fd, "status"))); }
export async function creativeSubmitAction(fd: FormData) { return run(fd, "Creative sent for approval.", async (ctx) => { await submitCreative(ctx, { campaignId: str(fd, "campaignId"), title: str(fd, "title"), link: str(fd, "link"), file: file(fd, "file") }); }); }
export async function budgetRequestAction(fd: FormData) { return run(fd, "", async (ctx) => { const r = await requestBudget(ctx, { campaignId: str(fd, "campaignId"), amountRupees: str(fd, "amount"), reason: text(fd, "reason") }); return `Budget request sent to ${r.approver}.`; }); }
export async function spendRecordAction(fd: FormData) { return run(fd, "Spend recorded.", (ctx) => recordSpend(ctx, { campaignId: str(fd, "campaignId"), day: str(fd, "day"), amountRupees: str(fd, "amount"), note: str(fd, "note") })); }
export async function leadAddAction(fd: FormData) {
  return run(fd, "", async (ctx) => { const r = await addLead(ctx, { name: str(fd, "name"), mobile: str(fd, "mobile") || undefined, email: str(fd, "email") || undefined, company: str(fd, "company") || undefined, city: str(fd, "city") || undefined, volume: str(fd, "volume") || undefined, source: str(fd, "source") || undefined, campaignId: str(fd, "campaignId") || undefined, note: str(fd, "note") || undefined }); return r.duplicate ? "This person is already a lead, so no second lead was made. A note was added to the existing one." : "Lead added."; });
}
export async function leadSimulateAction(fd: FormData) { return run(fd, "", async (ctx) => { const r = await simulateIntake(ctx, str(fd, "campaignId")); return r.duplicate ? "Simulated lead matched an existing one (no duplicate made)." : "One simulated test lead was added. It is clearly labelled and is not a real person."; }); }
export async function leadHandoffAction(fd: FormData) { return run(fd, "Handed to Sales. The salesperson has been told and has a call to make.", async (ctx) => { await handoffLead(ctx, str(fd, "id"), { note: text(fd, "note"), toUserId: str(fd, "toUserId") || undefined }); }); }

// ---------- Sales ----------
export async function leadSendBackAction(fd: FormData) { return run(fd, "Sent back to Marketing with your note.", async (ctx) => { await sendLeadBack(ctx, str(fd, "id"), text(fd, "reason")); return undefined; }, "/team/sales/"); }
export async function leadAcceptAction(fd: FormData) { return run(fd, "Accepted. The lead is yours.", (ctx) => acceptLead(ctx, str(fd, "id"))); }
export async function discoverySaveAction(fd: FormData) { return run(fd, "Discovery saved.", (ctx) => saveDiscovery(ctx, str(fd, "id"), { segment: str(fd, "segment"), lanes: text(fd, "lanes"), monthlyShipments: str(fd, "monthlyShipments"), avgWeightKg: str(fd, "avgWeightKg"), codNeed: str(fd, "codNeed"), currentCourier: str(fd, "currentCourier") })); }
export async function leadCallAction(fd: FormData) { return run(fd, "Call added to the queue.", (ctx) => scheduleLeadCall(ctx, str(fd, "id"), { day: str(fd, "day"), time: str(fd, "time") || undefined, subject: str(fd, "subject") || undefined })); }
export async function leadLostAction(fd: FormData) { return run(fd, "Marked as lost.", (ctx) => markLost(ctx, str(fd, "id"), { reason: str(fd, "reason"), note: str(fd, "note") })); }
export async function quoteCreateAction(fd: FormData) { return run(fd, "", async (ctx) => { const r = await createQuote(ctx, { leadId: str(fd, "leadId"), title: str(fd, "title"), offerText: text(fd, "offerText"), markupPercent: str(fd, "markupPercent"), validUntil: str(fd, "validUntil") || undefined }); return r.needsException ? "Quote saved as a draft. Its margin is below standard, so ask for a rate exception before sending it." : "Quote saved as a draft."; }); }
export async function quoteSendAction(fd: FormData) { return run(fd, "Marked as sent. Send it to the client yourself: the portal does not message clients.", (ctx) => sendQuote(ctx, str(fd, "id"))); }
export async function quoteCloseAction(fd: FormData) { return run(fd, "Quote updated.", (ctx) => closeQuote(ctx, str(fd, "id"), { outcome: str(fd, "outcome"), lostReason: str(fd, "lostReason") || undefined })); }
export async function rateExceptionAction(fd: FormData) { return run(fd, "", async (ctx) => { const r = await requestRateException(ctx, { leadId: str(fd, "leadId"), quoteId: str(fd, "quoteId") || undefined, requestedPercent: str(fd, "requestedPercent"), expectedMonthlyShipments: str(fd, "expectedMonthlyShipments"), reason: text(fd, "reason") }); return `Rate exception sent to ${r.approver}.`; }); }
export async function wonHandoffAction(fd: FormData) { return run(fd, "", async (ctx) => { const r = await handoffWon(ctx, str(fd, "leadId"), { summary: text(fd, "summary") }); return r.linked ? "Handed to client onboarding. Your note is on the client's account." : "Saved. Your note will be put on the client's account as soon as they sign up."; }); }

// ---------- Finance ----------
export async function payrollPrepareAction(fd: FormData) {
  return run(fd, "", async (ctx) => { const r = await preparePayroll(ctx, str(fd, "period")); return `/team/finance/?tab=payroll&run=${r.id}&ok=${encodeURIComponent(`Prepared for ${r.lines} people.${r.missing.length ? ` ${r.missing.length} left out: no approved salary on record.` : ""}`)}`; });
}
export async function payrollInputsReturnAction(fd: FormData) { return run(fd, "Sent back to HR with your note.", (ctx) => returnPayrollInputs(ctx, str(fd, "period"), text(fd, "reason"))); }
export async function payrollAdjustAction(fd: FormData) { return run(fd, "Line updated.", (ctx) => adjustPayrollLine(ctx, str(fd, "lineId"), { amountRupees: str(fd, "amount"), note: str(fd, "note") })); }
export async function payrollSubmitAction(fd: FormData) { return run(fd, "Sent for checking.", (ctx) => submitPayroll(ctx, str(fd, "id"))); }
export async function payrollCheckAction(fd: FormData) { const d = str(fd, "decision"); return run(fd, d === "ok" ? "Checked. It is now waiting for the owner's release." : "Sent back to the maker.", (ctx) => checkPayroll(ctx, str(fd, "id"), { decision: d, note: str(fd, "note") })); }
export async function payrollPaidAction(fd: FormData) { return run(fd, "Recorded as paid.", (ctx) => markPayrollPaid(ctx, str(fd, "id"), str(fd, "ref"))); }
export async function expenseSubmitAction(fd: FormData) { return run(fd, "", async (ctx) => { const r = await submitExpense(ctx, { day: str(fd, "day"), category: str(fd, "category"), amountRupees: str(fd, "amount"), note: text(fd, "note"), file: file(fd, "file") }); return `Expense sent to ${r.approver} for approval.`; }); }
export async function expensePaidAction(fd: FormData) { return run(fd, "Recorded as paid.", (ctx) => markExpensePaid(ctx, str(fd, "id"), str(fd, "ref"))); }
export async function payableAddAction(fd: FormData) { return run(fd, "", async (ctx) => { const r = await addPayable(ctx, { vendor: str(fd, "vendor"), reference: str(fd, "reference"), category: str(fd, "category"), amountRupees: str(fd, "amount"), dueDay: str(fd, "dueDay") || undefined, note: str(fd, "note") }); return `Bill recorded and sent to ${r.approver} for approval.`; }); }
export async function payablePaidAction(fd: FormData) { return run(fd, "Recorded as paid.", (ctx) => markPayablePaid(ctx, str(fd, "id"), str(fd, "ref"))); }

/** Run the pending automation now (used after a decision, so its follow-up shows at once). */
export async function deptKickAction(fd: FormData) { return run(fd, "Up to date.", async () => { await kickAutomation(); }); }
