"use server";
import { run, str, withMsg } from "./action-helpers";
import { kickAutomation } from "./automation";
import { checkIn, checkOut, correctAttendance } from "./work/attendance";
import { cancelCall, completeCall, rescheduleCall, scheduleCall } from "./work/calls";
import { cancelLeave, requestLeave } from "./work/leave";
import { acknowledgePolicy } from "./work/onboarding";
import { createRequest, handleRequest, payslipLink, publishAnnouncement, uploadPayslip, withdrawAnnouncement } from "./work/selfservice";
import { closeStaffing, createStaffingRequest, hrAcceptStaffing } from "./work/staffing";
import { addTaskAttachment, addTaskComment, createTask, handoverTask, saveTaskTemplate, setTaskStatus, setTemplateActive, taskAttachmentLink, toggleChecklistItem } from "./work/tasks";

/** Every daily-work button posts to one of these. The service checks the permission on the record; nothing is decided here. */
const file = (fd: FormData, k: string) => { const f = fd.get(k); return f instanceof File ? f : null; };

// ---------- tasks ----------
export async function taskCreateAction(fd: FormData) {
  return run(fd, "", async (ctx) => {
    const id = await createTask(ctx, { title: str(fd, "title"), description: str(fd, "description"), ownerUserId: str(fd, "ownerUserId") === "auto" ? undefined : str(fd, "ownerUserId"), autoAssign: str(fd, "ownerUserId") === "auto", departmentId: str(fd, "departmentId") || undefined,
      priority: str(fd, "priority"), dueDay: str(fd, "dueDay") || undefined, dueTime: str(fd, "dueTime") || undefined, slaHours: Number(str(fd, "slaHours")) || undefined, checklist: String(fd.get("checklist") ?? "") });
    return withMsg(`/team/tasks/${id}/`, "ok", "Task created.");
  }, "/team/tasks/");
}
export async function taskStatusAction(fd: FormData) { const s = str(fd, "status"); return run(fd, s === "done" ? "Marked done." : "Updated.", (ctx) => setTaskStatus(ctx, str(fd, "id"), s, str(fd, "note") || undefined)); }
export async function taskCheckAction(fd: FormData) { return run(fd, "Saved.", async (ctx) => { await toggleChecklistItem(ctx, str(fd, "itemId"), str(fd, "done") === "1"); }); }
export async function taskCommentAction(fd: FormData) { return run(fd, "Comment added.", (ctx) => addTaskComment(ctx, str(fd, "id"), String(fd.get("body") ?? ""))); }
export async function taskAttachAction(fd: FormData) { return run(fd, "File attached.", (ctx) => addTaskAttachment(ctx, str(fd, "id"), file(fd, "file"))); }
export async function taskFileAction(fd: FormData) { return run(fd, "", (ctx) => taskAttachmentLink(ctx, str(fd, "attachmentId"))); }
export async function taskHandoverAction(fd: FormData) { return run(fd, "Handed over. The new owner has been told.", (ctx) => handoverTask(ctx, str(fd, "id"), { toUserId: str(fd, "toUserId"), note: String(fd.get("note") ?? "") }), "/team/tasks/"); }
export async function taskTemplateSaveAction(fd: FormData) {
  return run(fd, "Repeating task saved. Tasks are created from the next due day.", async (ctx) => {
    await saveTaskTemplate(ctx, { id: str(fd, "id") || undefined, title: str(fd, "title"), description: str(fd, "description"), departmentId: str(fd, "departmentId") || undefined, roleKey: str(fd, "roleKey") || undefined, recurrence: str(fd, "recurrence"),
      weekday: Number(str(fd, "weekday")) || undefined, monthDay: Number(str(fd, "monthDay")) || undefined, dueHour: Number(str(fd, "dueHour")) || undefined, priority: str(fd, "priority"), checklist: String(fd.get("checklist") ?? ""), assignMode: str(fd, "assignMode") });
  }, "/team/tasks/templates/");
}
export async function taskTemplateToggleAction(fd: FormData) { const on = str(fd, "active") === "1"; return run(fd, on ? "Switched on." : "Paused. No new tasks will be created.", (ctx) => setTemplateActive(ctx, str(fd, "id"), on), "/team/tasks/templates/"); }

// ---------- calls ----------
export async function callScheduleAction(fd: FormData) {
  return run(fd, "Call scheduled.", async (ctx) => { await scheduleCall(ctx, { kind: str(fd, "kind"), subject: str(fd, "subject"), contactName: str(fd, "contactName"), assigneeUserId: str(fd, "assigneeUserId") || undefined, day: str(fd, "day"), time: str(fd, "time") || undefined, relatedId: str(fd, "relatedId") || undefined, notes: str(fd, "notes") || undefined }); }, "/team/calls/");
}
export async function callDoneAction(fd: FormData) {
  return run(fd, "", async (ctx) => { const r = await completeCall(ctx, str(fd, "id"), { outcome: str(fd, "outcome"), notes: str(fd, "notes") || undefined, nextDay: str(fd, "nextDay") || undefined, nextTime: str(fd, "nextTime") || undefined }); return r.followUpId ? "Saved. The next follow-up call was created for you." : "Saved."; }, "/team/calls/");
}
export async function callRescheduleAction(fd: FormData) { return run(fd, "Call moved.", (ctx) => rescheduleCall(ctx, str(fd, "id"), str(fd, "day"), str(fd, "time") || undefined), "/team/calls/"); }
export async function callCancelAction(fd: FormData) { return run(fd, "Call cancelled.", (ctx) => cancelCall(ctx, str(fd, "id"), str(fd, "reason")), "/team/calls/"); }

// ---------- attendance and leave ----------
export async function checkInAction(fd: FormData) { return run(fd, "Checked in. Have a good day.", (ctx) => checkIn(ctx)); }
export async function checkOutAction(fd: FormData) { return run(fd, "", async (ctx) => { const r = await checkOut(ctx); return r.halfDay ? `Checked out after ${r.hours} hours. This counts as a half day; ask HR if that is wrong.` : `Checked out after ${r.hours} hours.`; }); }
export async function attendanceCorrectAction(fd: FormData) { return run(fd, "Attendance corrected.", (ctx) => correctAttendance(ctx, { userId: str(fd, "userId"), day: str(fd, "day"), status: str(fd, "status"), note: str(fd, "note") }), "/team/attendance/"); }
export async function leaveRequestAction(fd: FormData) {
  return run(fd, "", async (ctx) => {
    const r = await requestLeave(ctx, { leaveType: str(fd, "leaveType"), fromDay: str(fd, "fromDay"), toDay: str(fd, "toDay") || undefined, halfDay: fd.get("halfDay") === "on", reason: str(fd, "reason") });
    return r.exception ? `Sent to HR for approval, because it is ${r.exception}.` : `Sent to ${r.approver} for approval.`;
  }, "/team/leave/");
}
export async function leaveCancelAction(fd: FormData) { return run(fd, "Leave request withdrawn.", (ctx) => cancelLeave(ctx, str(fd, "id")), "/team/leave/"); }

// ---------- self-service ----------
export async function requestCreateAction(fd: FormData) { return run(fd, "Sent to HR. You will be told when it is answered.", async (ctx) => { await createRequest(ctx, { kind: str(fd, "kind"), subject: str(fd, "subject"), details: String(fd.get("details") ?? "") }); }, "/team/me/?tab=requests"); }
export async function requestHandleAction(fd: FormData) { return run(fd, "Saved. The person has been told.", (ctx) => handleRequest(ctx, str(fd, "id"), { status: str(fd, "status"), response: String(fd.get("response") ?? "") }), "/team/requests/"); }
export async function policyAckAction(fd: FormData) { return run(fd, "Thank you. Your acknowledgement is recorded.", async (ctx) => { if (fd.get("agree") !== "on") return; await acknowledgePolicy(ctx.userId, str(fd, "key")); }, "/team/me/?tab=policies"); }
export async function payslipUploadAction(fd: FormData) { return run(fd, "Payslip saved. The person has been told.", (ctx) => uploadPayslip(ctx, { employeeId: str(fd, "employeeId"), period: str(fd, "period"), file: file(fd, "file") }), "/team/payslips/"); }
export async function payslipOpenAction(fd: FormData) { return run(fd, "", (ctx) => payslipLink(ctx, str(fd, "id")), "/team/me/?tab=payslips"); }
export async function announcePublishAction(fd: FormData) { return run(fd, "Posted.", async (ctx) => { await publishAnnouncement(ctx, { title: str(fd, "title"), body: String(fd.get("body") ?? ""), departmentId: str(fd, "departmentId") || undefined, days: Number(str(fd, "days")) || undefined }); }, "/team/announcements/"); }
export async function announceWithdrawAction(fd: FormData) { return run(fd, "Taken down.", (ctx) => withdrawAnnouncement(ctx, str(fd, "id")), "/team/announcements/"); }

// ---------- Add Staff ----------
export async function staffingCreateAction(fd: FormData) {
  return run(fd, "", async (ctx) => {
    const id = await createStaffingRequest(ctx, { kind: str(fd, "kind"), departmentId: str(fd, "departmentId"), vacancyId: str(fd, "vacancyId") || undefined, employeeId: str(fd, "employeeId") || undefined, personName: str(fd, "personName"), personEmail: str(fd, "personEmail"), personMobile: str(fd, "personMobile"),
      roleTitle: str(fd, "roleTitle"), reportingManagerId: str(fd, "reportingManagerId") || undefined, location: str(fd, "location"), requestedRoleKey: str(fd, "requestedRoleKey"), requestedAccessNote: str(fd, "requestedAccessNote"), reason: str(fd, "reason") });
    return withMsg(`/team/staffing/${id}/`, "ok", "Sent to HR.");
  }, "/team/staffing/new/");
}
export async function staffingAcceptAction(fd: FormData) {
  return run(fd, "", async (ctx) => { const r = await hrAcceptStaffing(ctx, str(fd, "id"), str(fd, "note") || undefined); await kickAutomation(); return r.applicationId ? "Accepted. The person is now a candidate; continue under Candidates." : "Accepted and sent to the Super Admin for approval."; });
}
export async function staffingCloseAction(fd: FormData) { const a = str(fd, "do") === "cancel" ? "cancel" : "reject"; return run(fd, a === "cancel" ? "Request withdrawn." : "Request turned down. The manager has been told.", (ctx) => closeStaffing(ctx, str(fd, "id"), a, str(fd, "reason"))); }
