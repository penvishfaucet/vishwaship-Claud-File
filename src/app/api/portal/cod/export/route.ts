import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { codExport } from "@/server/cod/downloads";

/** GET /api/portal/cod/export?which=in_transit|delivered|awaiting_courier|courier_paid|next|paid|all — the client's COD orders as Excel. */
export async function GET(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  return codExport(new URL(req.url).searchParams.get("which") ?? "all", s.orgId, false);
}
