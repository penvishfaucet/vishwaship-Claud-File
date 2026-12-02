import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { payoutOrdersCsv } from "@/server/cod/dashboard";
import { payoutDownload } from "@/server/cod/downloads";

/** Orders inside one of the client's own COD payouts: ?format=xlsx (statement), pdf, or csv. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const id = (await params).id;
  const format = new URL(req.url).searchParams.get("format");
  if (format === "xlsx" || format === "pdf") return (await payoutDownload(id, format, s.orgId)) ?? apiError(404, "not_found", "Payout not found");
  const r = await payoutOrdersCsv(id, s.orgId);
  if (!r) return apiError(404, "not_found", "Payout not found");
  return new Response(r.csv, { headers: { "content-type": "text/csv; charset=utf-8", "content-disposition": `attachment; filename="${r.name}"` } });
}
