"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requireStaff } from "@/server/auth/session";
import { AttendanceError, cancelLeave, closeMonth, fixDay, markPaid, reopenMonth, setAdjust, setHoliday, tellLeave } from "./staff-attendance";
import { JoiningError } from "./staff-joining";
import { reviewKyc } from "./staff-kyc";

/** Forms of My Day, Attendance, Salary and the KYC check. The result is shown under the form. */
export type HrState = { ok?: string; error?: string } | undefined;
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "");
async function run(fn: () => Promise<string>): Promise<HrState> {
  try { const ok = await fn(); revalidatePath("/admin", "layout"); return { ok }; }
  catch (e) { if (e instanceof AttendanceError || e instanceof JoiningError) return { error: e.message }; throw e; }
}

export async function leaveAction(_: HrState, fd: FormData) {
  const s = await requireStaff();
  if (s.impersonatorId) return { error: "Please log in again." };
  return run(async () => { await tellLeave(s.userId, str(fd, "day"), str(fd, "reason")); return "Leave saved. Your manager can see it."; });
}
export async function cancelLeaveAction(fd: FormData) {
  const s = await requireStaff();
  await cancelLeave(s.userId, str(fd, "day"));
  redirect("/admin/my-day/");
}
export async function fixDayAction(_: HrState, fd: FormData) {
  const s = await requireStaff("staff.attendance");
  return run(async () => { await fixDay(s, { userId: str(fd, "userId"), day: str(fd, "day"), fix: str(fd, "fix"), from: str(fd, "from"), to: str(fd, "to"), note: str(fd, "note") }); return "Saved."; });
}
export async function holidayAction(_: HrState, fd: FormData) {
  const s = await requireStaff("staff.attendance");
  return run(async () => { const remove = !!fd.get("remove"); await setHoliday(s.userId, str(fd, "day"), remove ? null : str(fd, "name")); return remove ? "Holiday removed." : "Holiday saved."; });
}
export async function salaryAction(_: HrState, fd: FormData) {
  const s = await requireStaff("staff.manage");
  const id = str(fd, "userId"), month = str(fd, "month"), op = str(fd, "op");
  return run(async () => {
    if (op === "adjust") { await setAdjust(s.userId, id, month, str(fd, "rupees"), str(fd, "note")); return "Saved."; }
    if (op === "close") { await closeMonth(s.userId, id, month); return "Month closed. The payslip is ready."; }
    if (op === "reopen") { await reopenMonth(s.userId, id, month); return "Opened again."; }
    if (op === "paid") { const r = await markPaid(s.userId, id, month, { paidOn: str(fd, "paidOn"), ref: str(fd, "ref") }); return r.mail ? "Marked as paid. The payslip mail was sent." : "Marked as paid. The payslip mail could not be sent; the person can see it in My Day."; }
    throw new AttendanceError("Please try again.");
  });
}
export async function kycAction(_: HrState, fd: FormData) {
  const s = await requireStaff("staff.manage");
  return run(async () => {
    const ok = str(fd, "op") === "approve", r = await reviewKyc(s.userId, str(fd, "userId"), ok, str(fd, "note"));
    return ok ? "KYC approved." : r.mail ? "Sent back. A mail was sent to the person." : "Sent back, but the mail could not be sent. Please tell the person.";
  });
}
