import { NextResponse } from "next/server";
import { apiKeyAuth, v1Error } from "@/server/api/auth";
import { apiOrderView } from "@/server/api/v1-orders";

/** GET /api/v1/orders/{id} — by Vishwaship order id or your own order number. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await apiKeyAuth(req, "orders:read");
  if (!a.ok) return a.res;
  const { id } = await params;
  const v = await apiOrderView(a.orgId, decodeURIComponent(id).slice(0, 80));
  if (!v) return v1Error(404, "not_found", "Order not found in your account");
  return NextResponse.json({ data: v });
}
