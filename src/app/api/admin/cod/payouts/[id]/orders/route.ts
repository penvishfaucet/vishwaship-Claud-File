import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { payoutOrdersCsv } from "@/server/cod/dashboard";
import { payoutDownload } from "@/server/cod/downloads";

/** Orders inside one COD payout (Admin): ?format=xlsx (statement), pdf, or csv. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiStaff("finance.read");
  if (!s) return apiError(403, "forbidden", "You do not have permission for this action");
  const id = (await params).id;
  const format = new URL(req.url).searchParams.get("format");
  if (format === "xlsx" || format === "pdf") return (await payoutDownload(id, format)) ?? apiError(404, "not_found", "Payout not found");
  const r = await payoutOrdersCsv(id);
  if (!r) return apiError(404, "not_found", "Payout not found");
  return new Response(r.csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${r.name}"` } });
}
