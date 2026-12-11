import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { annexureZip } from "@/server/gst/annexure";
import { documentById } from "@/server/gst/reports";

export const dynamic = "force-dynamic";

/** "Download AWB details" of one of the customer's own invoices: ZIP with the AWB-wise billing Excel + the invoice PDF. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const { id } = await params;
  const doc = await documentById(id, s.orgId);
  if (!doc) return apiError(404, "not_found", "Document not found");
  const z = await annexureZip(doc);
  return new Response(new Uint8Array(z.data), { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${z.name}"`, "cache-control": "no-store" } });
}
