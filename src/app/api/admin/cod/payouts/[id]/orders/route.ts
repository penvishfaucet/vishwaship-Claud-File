import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { payoutOrdersCsv } from "@/server/cod/dashboard";

/** Orders inside one COD payout, as CSV (Admin). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiStaff("finance.read");
  if (!s) return apiError(403, "forbidden", "You do not have permission for this action");
  const r = await payoutOrdersCsv((await params).id);
  if (!r) return apiError(404, "not_found", "Payout not found");
  return new Response(r.csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${r.name}"` } });
}
