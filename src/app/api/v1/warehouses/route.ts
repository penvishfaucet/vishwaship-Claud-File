import { NextResponse } from "next/server";
import { apiKeyAuth } from "@/server/api/auth";
import { apiWarehouses } from "@/server/api/v1-orders";

/** GET /api/v1/warehouses — your active pickup addresses (use the id as warehouseId when creating an order). */
export async function GET(req: Request) {
  const a = await apiKeyAuth(req, "orders:read");
  if (!a.ok) return a.res;
  return NextResponse.json({ data: await apiWarehouses(a.orgId) });
}
