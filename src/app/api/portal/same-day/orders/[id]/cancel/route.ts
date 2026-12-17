import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { cancelSameDay } from "@/server/same-day/service";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const r = await cancelSameDay({ orgId: s.orgId, id: (await params).id, userId: s.impersonatorId ?? s.userId });
  return r.ok ? NextResponse.json(r) : apiError(r.code === "not_found" ? 404 : 409, r.code === "not_found" ? "not_found" : "conflict", r.message);
}
