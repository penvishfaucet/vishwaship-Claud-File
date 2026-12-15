import { eq } from "drizzle-orm";
import { apiStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { getPrivate } from "@/server/storage";
import type { TicketAttachment } from "@/lib/support";

/** Open one file of a support-agent message: the customer's proof sent to the partner, or what the partner attached (?i=index). */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiStaff("tickets.read");
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const { id } = await params;
  const i = Number(new URL(req.url).searchParams.get("i") ?? "0");
  const db = await getDb();
  const [m] = await db.select({ a: schema.supportAgentMessages.attachments }).from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.id, id));
  const att = (m?.a as TicketAttachment[] | undefined)?.[Number.isInteger(i) ? i : -1];
  if (!att) return apiError(404, "not_found", "File not found");
  const buf = await getPrivate(att.key);
  const inline = att.kind !== "document" || att.mime === "application/pdf";
  return new Response(new Uint8Array(buf), {
    headers: {
      "content-type": att.mime, "cache-control": "private, no-store", "x-content-type-options": "nosniff",
      "content-disposition": `${inline ? "inline" : "attachment"}; filename="${att.name.replace(/"/g, "")}"`,
      "content-security-policy": "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox",
    },
  });
}
