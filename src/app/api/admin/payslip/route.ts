import { can } from "@/server/auth/rbac";
import { apiStaff } from "@/server/auth/session";
import { pdfResponse } from "@/server/client-agreement-pdf";
import { apiError } from "@/server/http";
import { isMonth } from "@/lib/staff-pay";
import { payMonth } from "@/server/staff-attendance";
import { payslipPdf } from "@/server/staff-payslip-pdf";

export const dynamic = "force-dynamic";

/** GET ?month=YYYY-MM&user=: the payslip PDF of a closed month. Your own, or anybody's for who manages staff. */
export async function GET(req: Request) {
  const me = await apiStaff();
  if (!me) return apiError(401, "unauthorized", "Please log in");
  const q = new URL(req.url).searchParams, user = q.get("user") ?? me.userId, month = q.get("month") ?? "";
  if (!isMonth(month) || (user !== me.userId && !can(me.role, "staff.manage"))) return apiError(404, "not_found", "Payslip not found");
  const m = await payMonth(user, month);
  if (!m || m.status === "open") return apiError(404, "not_found", "This payslip is not ready yet");
  return pdfResponse(await payslipPdf(m), `Payslip-${m.person.code}-${month}`, true);
}
