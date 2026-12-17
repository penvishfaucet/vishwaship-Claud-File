import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { typingState } from "@/server/support/typing";

export const dynamic = "force-dynamic";

/** Ticket page (polled while it is open): is our reply being written, and did a new message arrive? Own tickets only. */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const r = await typingState(s.orgId, (await params).id);
  return r ? NextResponse.json(r, { headers: { "cache-control": "no-store" } }) : apiError(404, "not_found", "Ticket not found");
}
