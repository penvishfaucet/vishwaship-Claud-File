import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { payoutOrdersCsv } from "@/server/cod/dashboard";

/** Orders inside one of the client's own COD payouts, as CSV. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const r = await payoutOrdersCsv((await params).id, s.orgId);
  if (!r) return apiError(404, "not_found", "Payout not found");
  return new Response(r.csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${r.name}"` } });
}
