import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { customerSend } from "@/server/support/chat";
import { field, fileField, ticketErrorResponse } from "@/server/support/http";

/** The customer sends a chat message (text and / or a file). Starts the chat about the shipment when there is none yet. */
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const fd = await req.formData().catch(() => null);
  if (!fd) return apiError(400, "validation_error", "Could not read the message");
  const cid = field(fd, "cid");
  if (!/^[A-Za-z0-9_-]{8,56}$/.test(cid)) return apiError(400, "validation_error", "Missing message key, reload the page");
  try {
    const r = await customerSend({
      orgId: s.orgId, userId: s.userId, ticketId: field(fd, "ticketId") || null, shipmentId: field(fd, "shipmentId") || null, topic: field(fd, "topic") || null,
      body: field(fd, "body"), clientId: cid, file: fileField(fd, "file"),
    });
    return NextResponse.json(r);
  } catch (e) {
    return ticketErrorResponse(e) ?? apiError(500, "internal_error", "Could not send the message");
  }
}
