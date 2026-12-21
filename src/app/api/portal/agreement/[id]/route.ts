import { apiCustomer, FRANCHISE_BLOCKED, franchiseActing } from "@/server/auth/session";
import { agreementFile } from "@/server/client-agreement";
import { pdfResponse } from "@/server/client-agreement-pdf";
import { apiError } from "@/server/http";

export const dynamic = "force-dynamic";

/** The customer's own signed agreement as a PDF. ?download=1 saves it. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (franchiseActing(s)) return apiError(403, "forbidden", FRANCHISE_BLOCKED);
  const f = await agreementFile((await params).id, s.orgId);
  if (!f) return apiError(404, "not_found", "Agreement not found");
  return pdfResponse(f.pdf, f.number, !!new URL(req.url).searchParams.get("download"));
}
