import { NextResponse } from "next/server";
import { asc, eq } from "drizzle-orm";
import { z } from "zod";
import { apiStaff } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { hideProviders } from "@/server/customer-safe";
import { apiError, parseJson } from "@/server/http";
import { categoryLabel } from "@/lib/support";

/**
 * Admin → Tickets: the team member's quick note (typed, or spoken into the mic in Hindi / English) → the formal reply
 * in the customer's language, ready to send. Nothing is posted here; the composer sends the result.
 * Without the Claude key the note is only wrapped in the formal greeting and sign-off.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiStaff("tickets.write");
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const p = await parseJson(req, z.object({ text: z.string().trim().min(2, "Type or speak the reply first").max(4000) }));
  if (!p.ok) return p.res;
  const { id } = await params;
  const db = await getDb();
  const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, id));
  if (!t) return apiError(404, "not_found", "Ticket not found");
  const msgs = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, id)).orderBy(asc(schema.ticketMessages.createdAt));
  const firstAuthor = msgs.find((m) => m.authorKind === "customer")?.authorUserId;
  const [u] = firstAuthor ? await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, firstAuthor)) : [];
  const [o] = await db.select({ b: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, t.orgId));
  const first = (u?.name ?? "").trim().split(/\s+/)[0];
  const name = first.length > 1 ? first : o?.b ?? null;
  const { aiReady, formalizeReply, AgentAiError } = await import("@/server/support-agent/ai");
  if (await aiReady()) {
    try {
      const r = await formalizeReply({ chat: t.category === "chat", note: p.data.text, customerName: name, category: categoryLabel(t.category),
        messages: msgs.filter((m) => m.body.trim() && !m.clientId?.startsWith("ack_")).map((m) => ({ who: m.authorKind === "customer" ? "customer" as const : "support" as const, text: m.body })) });
      return NextResponse.json({ text: hideProviders(r.reply), language: r.language, ai: true });
    } catch (e) {
      if (!(e instanceof AgentAiError)) console.error("[formal]", (e as Error).message);
      return apiError(502, "provider_error", e instanceof AgentAiError ? e.message : "AI could not write the reply right now — send it as written or try again.");
    }
  }
  const hindi = /[ऀ-ॿ]/.test(p.data.text);
  const text = hindi
    ? `${name ? `नमस्ते ${name} जी,` : "नमस्ते,"}\n\n${p.data.text}\n\nसादर,\nVishwaship Support Team`
    : `${name ? `Dear ${name},` : "Dear Customer,"}\n\n${p.data.text}\n\nWarm regards,\nVishwaship Support Team`;
  return NextResponse.json({ text: hideProviders(text), ai: false, note: "Claude key not set — only the greeting and sign-off were added (Admin → API Keys & Services → Claude AI)." });
}
