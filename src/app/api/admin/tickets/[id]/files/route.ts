import { apiError } from "@/server/http";
import { apiSupport } from "@/server/support/access";
import { maySee } from "@/server/support/boxes";
import { serveAttachment } from "@/server/support/http";

/** Ticket attachment for support staff, and for a person given this ticket's box. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiSupport();
  const { id } = await params;
  if (!s || !(await maySee(s, id))) return apiError(403, "forbidden", "Not allowed");
  return serveAttachment(id, new URL(req.url), req.headers.get("range"));
}
