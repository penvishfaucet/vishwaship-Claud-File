import { audit } from "@/server/audit";
import { apiError } from "@/server/http";
import { apiActor } from "@/server/sales360/actor";
import { isMgr } from "@/server/sales360/core";
import { exportRows } from "@/server/sales360/export";

/**
 * Sales360 → Export (XLSX, or CSV with format=csv) of the tab and filters on screen. Owner / sales manager only (as
 * before); finance and executives cannot export lead lists. No KYC, bank or wallet details; formula-injection safe.
 */
export async function GET(req: Request) {
  const a = await apiActor();
  if (!a) return apiError(401, "unauthorized", "Sign in again");
  if (!isMgr(a)) return apiError(403, "forbidden", "Only the owner or a sales manager can export leads");
  const sp = new URL(req.url).searchParams;
  const f = Object.fromEntries(["stage", "biz", "ship", "fu", "call", "wait", "reason", "q", "owner", "quality", "source", "campaign", "view", "from", "to", "list"].map((k) => [k, sp.get(k) ?? undefined]));
  const csv = sp.get("format") === "csv";
  const { buf, count, name } = await exportRows(a, f, csv ? "csv" : "xlsx");
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.export", targetType: "crm_lead", targetId: f.stage || "all", details: { filters: f, count, format: csv ? "csv" : "xlsx" } });
  return new Response(buf, { headers: {
    "content-type": csv ? "text/csv; charset=utf-8" : "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store",
  } });
}
