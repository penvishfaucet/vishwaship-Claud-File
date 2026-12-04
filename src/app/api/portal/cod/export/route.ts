import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { codExport } from "@/server/cod/downloads";
import { codRange } from "@/lib/cod-period";

/** GET /api/portal/cod/export?which=…&period=this_month|…|custom&from=&to= — the client's COD orders as Excel. */
export async function GET(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const q = new URL(req.url).searchParams;
  return codExport(q.get("which") ?? "all", s.orgId, false, codRange(q.get("period"), q.get("from"), q.get("to")));
}
