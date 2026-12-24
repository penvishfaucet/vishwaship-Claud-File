import { NextResponse } from "next/server";
import { z } from "zod";
import { apiStaff } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { confirmPartnerCancel } from "@/server/shipments/cancel";

/** Staff saw the cancellation in the courier partner's panel (or got it in writing): close it here and refund the customer. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiStaff("finance.adjust");
  if (!s) return apiError(403, "forbidden", "You don't have permission to confirm a cancellation");
  const p = await parseJson(req, z.object({ proof: z.string().trim().min(3).max(200) }));
  if (!p.ok) return p.res;
  const r = await confirmPartnerCancel((await params).id, s.userId, p.data.proof);
  return r.ok ? NextResponse.json(r) : apiError(409, "conflict", r.message);
}
