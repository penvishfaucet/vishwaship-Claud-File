import { NextResponse } from "next/server";
import { z } from "zod";
import { apiStaff } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { sendCourierTicket, updateCourierTicket } from "@/server/support/courier-tickets";
import { ticketErrorResponse } from "@/server/support/http";

const Body = z.object({ action: z.enum(["send", "reminder", "close", "reopen", "ref"]), partnerRef: z.string().max(60).optional() });

/** One courier ticket: send again / send reminder, close / reopen, or note the partner's own ticket number. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiStaff("tickets.write");
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const { id } = await params;
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  try {
    const { action, partnerRef } = p.data;
    if (action === "send" || action === "reminder") {
      const r = await sendCourierTicket(id, action === "send" ? "new" : "reminder", s.userId);
      return r.ok ? NextResponse.json(r) : apiError(422, "validation_error", r.message);
    }
    if (action === "ref") await updateCourierTicket(id, { partnerRef: partnerRef ?? "" }, s.userId);
    else await updateCourierTicket(id, { status: action === "close" ? "closed" : "open" }, s.userId);
    return NextResponse.json({ ok: true, message: "Saved" });
  } catch (e) {
    return ticketErrorResponse(e) ?? apiError(500, "internal_error", "Could not update the ticket");
  }
}
