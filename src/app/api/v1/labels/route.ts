import { apiKeyAuth, v1Error } from "@/server/api/auth";
import { apiShipmentsOwned } from "@/server/api/v1-orders";
import { labelResponse } from "@/server/labels/respond";

/** GET /api/v1/labels/?ids=<shipment_id,…>&format=thermal_4x6|a4_4up — PDF with your branded labels (up to 100). */
export async function GET(req: Request) {
  const a = await apiKeyAuth(req, "labels:read");
  if (!a.ok) return a.res;
  const url = new URL(req.url);
  if (!url.searchParams.get("format")) url.searchParams.set("format", "thermal_4x6");
  const ids = (url.searchParams.get("ids") ?? "").split(",").map((x) => x.trim()).filter(Boolean).slice(0, 100);
  const own = await apiShipmentsOwned(a.orgId, ids);
  if (!own.length) return v1Error(404, "not_found", "No shipment of your account found for these ids");
  url.searchParams.set("ids", own.map((s) => s.id).join(","));
  return labelResponse(a.orgId, url, { customerSafe: true });
}
