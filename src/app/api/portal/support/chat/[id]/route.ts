import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { customerThread } from "@/server/support/chat";
import { ticketErrorResponse } from "@/server/support/http";

export const dynamic = "force-dynamic";

/** One chat (polled while it is open on screen); ?read=1 marks our replies read (blue ✓✓ on our side). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const { id } = await params;
  try {
    const markRead = new URL(req.url).searchParams.get("read") === "1" && !s.impersonatorId;
    return NextResponse.json(await customerThread(s.orgId, id, { markRead }), { headers: { "cache-control": "no-store" } });
  } catch (e) {
    return ticketErrorResponse(e) ?? apiError(500, "internal_error", "Could not load the chat");
  }
}
