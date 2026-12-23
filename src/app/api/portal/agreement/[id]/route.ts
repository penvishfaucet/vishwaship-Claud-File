import { eq } from "drizzle-orm";
import { apiCustomer, FRANCHISE_BLOCKED, franchiseActing } from "@/server/auth/session";
import { agreementFile, agreementInit } from "@/server/client-agreement";
import { agreementPdf, pdfResponse } from "@/server/client-agreement-pdf";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";

export const dynamic = "force-dynamic";

/** The customer's own signed agreement as a PDF, or /unsigned to read it before accepting. ?download=1 saves it. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (franchiseActing(s)) return apiError(403, "forbidden", FRANCHISE_BLOCKED);
  const { id } = await params, download = !!new URL(req.url).searchParams.get("download");
  if (id === "unsigned") {
    const db = await getDb();
    const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, s.orgId));
    if (!org) return apiError(404, "not_found", "Agreement not found");
    return pdfResponse(await agreementPdf((await agreementInit(org, s.userId)).party, null, true), "Vishwaship-Client-Agreement", download);
  }
  const f = await agreementFile(id, s.orgId);
  if (!f) return apiError(404, "not_found", "Agreement not found");
  return pdfResponse(f.pdf, f.number, download);
}
