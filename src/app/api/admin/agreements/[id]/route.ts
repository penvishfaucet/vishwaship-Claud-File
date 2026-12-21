import { apiStaff } from "@/server/auth/session";
import { agreementFile } from "@/server/client-agreement";
import { agreementPdf, pdfResponse, SAMPLE_PARTY } from "@/server/client-agreement-pdf";
import { apiError } from "@/server/http";

export const dynamic = "force-dynamic";

/** Vishwaship's copy of a signed agreement, or /sample for an unsigned example of the current text. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await apiStaff("customers.read"))) return apiError(403, "forbidden", "Not allowed");
  const { id } = await params, download = !!new URL(req.url).searchParams.get("download");
  if (id === "sample") return pdfResponse(await agreementPdf(SAMPLE_PARTY, null), "Vishwaship-Client-Agreement-Sample", download);
  const f = await agreementFile(id);
  if (!f) return apiError(404, "not_found", "Agreement not found");
  return pdfResponse(f.pdf, f.number, download);
}
