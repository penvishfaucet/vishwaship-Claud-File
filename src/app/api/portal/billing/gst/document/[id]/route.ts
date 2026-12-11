import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { documentById } from "@/server/gst/reports";
import { documentPdf, pdfFileName } from "@/server/gst/pdf";
import { companyTax } from "@/server/gst/posting";

export const dynamic = "force-dynamic";

/** PDF of one of the customer's own invoices / notes. ?download=1 saves it instead of opening it. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const { id } = await params;
  const row = await documentById(id, s.orgId);
  if (!row) return apiError(404, "not_found", "Document not found");
  const pdf = await documentPdf(row, await companyTax());
  const how = new URL(req.url).searchParams.get("download") ? "attachment" : "inline";
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `${how}; filename="${pdfFileName(row.number)}"`, "cache-control": "no-store" } });
}
