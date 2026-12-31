import { NextResponse } from "next/server";
import { apiSupport } from "@/server/support/access";
import { apiError } from "@/server/http";
import { staffReply, staffThread } from "@/server/support/chat";
import { field, fileField, ticketErrorResponse } from "@/server/support/http";

export const dynamic = "force-dynamic";

/** One chat with the customer and the shipment; opening it marks the customer's messages read. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiSupport();
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const { id } = await params;
  const t = await staffThread(id, { actor: s, markRead: new URL(req.url).searchParams.get("read") === "1" });
  if (!t) return apiError(404, "not_found", "Chat not found");
  return NextResponse.json(t, { headers: { "cache-control": "no-store" } });
}

/** Our reply (text / file) and / or Open · Closed. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiSupport();
  if (!s?.canWrite) return apiError(403, "forbidden", "Not allowed");
  const { id } = await params;
  const fd = await req.formData().catch(() => null);
  if (!fd) return apiError(400, "validation_error", "Could not read the reply");
  const cid = field(fd, "cid");
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(cid)) return apiError(400, "validation_error", "Missing message key, reload the page");
  const st = field(fd, "status");
  const status = st === "open" || st === "resolved" || st === "closed" ? st : undefined;
  try {
    const r = await staffReply({ actor: s, ticketId: id, userId: s.userId, body: field(fd, "body"), file: fileField(fd, "file"), clientId: cid, status });
    return NextResponse.json({ id: r.id, replay: r.replay, status: r.status });
  } catch (e) {
    return ticketErrorResponse(e) ?? apiError(500, "internal_error", "Could not send the reply");
  }
}
