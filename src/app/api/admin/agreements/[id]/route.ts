import { apiStaff } from "@/server/auth/session";
import { agreementFile, allAgreementFiles } from "@/server/client-agreement";
import { agreementPdf, pdfResponse, SAMPLE_PARTY } from "@/server/client-agreement-pdf";
import { apiError } from "@/server/http";
import { zip } from "@/server/zip";

export const dynamic = "force-dynamic";

/** Vishwaship's copy of a signed agreement, /sample for an unsigned example of the current text, or /all for a ZIP of every signed copy. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await apiStaff("customers.read"))) return apiError(403, "forbidden", "Not allowed");
  const { id } = await params, download = !!new URL(req.url).searchParams.get("download");
  if (id === "sample") return pdfResponse(await agreementPdf(SAMPLE_PARTY, null), "Vishwaship-Client-Agreement-Sample", download);
  if (id === "all") {
    const files = await allAgreementFiles();
    if (!files.length) return apiError(404, "not_found", "No agreement has been signed yet");
    return new Response(new Uint8Array(zip(files)), { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="Client-Agreements-${new Date().toISOString().slice(0, 10)}.zip"`, "cache-control": "private, no-store" } });
  }
  const f = await agreementFile(id);
  if (!f) return apiError(404, "not_found", "Agreement not found");
  return pdfResponse(f.pdf, f.number, download);
}
