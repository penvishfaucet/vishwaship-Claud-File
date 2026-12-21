import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { awbNow } from "@/server/booking/reconcile";
import { apiError } from "@/server/http";
import { rateLimit } from "@/server/security/rate-limit";

/** The screen after booking asks here every few seconds until the courier has given the AWB / LR. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const { id } = await params;
  if (!(await rateLimit(`awb:${s.orgId}`, 60, 60)).ok) return apiError(429, "rate_limited", "Please wait a moment");
  const r = await awbNow(id, s.orgId);
  if (!r) return apiError(404, "not_found", "Order not found");
  return NextResponse.json({ awb: r.awb, state: r.bookingStatus });
}
