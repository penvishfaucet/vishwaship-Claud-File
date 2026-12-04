import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { codExport } from "@/server/cod/downloads";
import { codRange } from "@/lib/cod-period";

/** GET /api/admin/cod/export?which=…&orgId=… — COD orders of all clients (or one) in one stage, as Excel. */
export async function GET(req: Request) {
  const s = await apiStaff("finance.read");
  if (!s) return apiError(403, "forbidden", "You do not have permission for this action");
  const u = new URL(req.url);
  const which = u.searchParams.get("which") ?? "all";
  const orgId = u.searchParams.get("orgId") || undefined;
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "admin.cod_export", details: { which, orgId: orgId ?? null } });
  const q = u.searchParams;
  return codExport(which, orgId, true, codRange(q.get("period"), q.get("from"), q.get("to")));
}
