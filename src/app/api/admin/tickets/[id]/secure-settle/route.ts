import { NextResponse } from "next/server";
import { z } from "zod";
import { apiStaff } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { SecureClaimError, settleSecureClaim } from "@/server/secure-claims";

/** Admin → Tickets → Vishwaship Secure claim: credit the assessed (capped) payout to the wallet once and resolve the ticket. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiStaff("finance.adjust");
  if (!s) return apiError(403, "forbidden", "Only finance staff can settle Secure claims");
  const p = await parseJson(req, z.object({ lossRupees: z.number().positive().max(5_00_000), note: z.string().max(400).optional() }));
  if (!p.ok) return p.res;
  const { id } = await params;
  try {
    const r = await settleSecureClaim({ ticketId: id, lossPaise: Math.round(p.data.lossRupees * 100), staffUserId: s.userId, note: p.data.note });
    return NextResponse.json(r);
  } catch (e) {
    if (e instanceof SecureClaimError) return apiError(e.status, e.status === 404 ? "not_found" : "validation_error", e.message);
    throw e;
  }
}
