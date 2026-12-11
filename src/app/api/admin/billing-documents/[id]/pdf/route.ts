import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { documentById } from "@/server/gst/reports";
import { documentPdf, pdfFileName } from "@/server/gst/pdf";
import { companyTax } from "@/server/gst/posting";

export const dynamic = "force-dynamic";

/** Admin: PDF of any Vishwaship invoice / credit note / debit note. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await apiStaff("finance.read"))) return apiError(403, "forbidden", "Not allowed");
  const { id } = await params;
  const row = await documentById(id);
  if (!row) return apiError(404, "not_found", "Document not found");
  const pdf = await documentPdf(row, await companyTax());
  const how = new URL(req.url).searchParams.get("download") ? "attachment" : "inline";
  return new Response(new Uint8Array(pdf), { headers: { "content-type": "application/pdf", "content-disposition": `${how}; filename="${pdfFileName(row.number)}"`, "cache-control": "no-store" } });
}
