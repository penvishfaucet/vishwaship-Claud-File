import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, parseJson } from "@/server/http";
import { stopPromise } from "@/server/owner-promise";
import { apiSupport } from "@/server/support/access";
import { maySee } from "@/server/support/boxes";
import { staffReply } from "@/server/support/chat";
import { newId } from "@/server/util/ids";

/** "Call done" on a ticket of the Urgent call box: our team spoke to the customer, reminders stop; `solved` also solves the ticket. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await apiSupport();
  if (!a?.canWrite) return apiError(403, "forbidden", "Not allowed");
  const p = await parseJson(req, z.object({ solved: z.boolean() }));
  if (!p.ok) return p.res;
  const { id } = await params;
  if (!(await maySee(a, id)) || !(await stopPromise(id, { userId: a.userId }))) return apiError(404, "not_found", "Ticket not found");
  if (p.data.solved) await staffReply({ ticketId: id, userId: a.userId, actor: null, body: "", clientId: newId("call"), status: "resolved" });
  return NextResponse.json({ ok: true });
}
