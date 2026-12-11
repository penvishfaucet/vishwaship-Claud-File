import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { annexureZip } from "@/server/gst/annexure";
import { documentById } from "@/server/gst/reports";

export const dynamic = "force-dynamic";

/** Admin: the AWB-details ZIP of any invoice (same file the customer downloads). */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await apiStaff("finance.read"))) return apiError(403, "forbidden", "Not allowed");
  const { id } = await params;
  const doc = await documentById(id);
  if (!doc) return apiError(404, "not_found", "Document not found");
  const z = await annexureZip(doc);
  return new Response(new Uint8Array(z.data), { headers: { "content-type": "application/zip", "content-disposition": `attachment; filename="${z.name}"`, "cache-control": "no-store" } });
}
