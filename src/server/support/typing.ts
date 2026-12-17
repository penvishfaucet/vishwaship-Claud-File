import "server-only";
import { and, eq, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * "Typing…" for the customer (owner 2026-12-17): shown only while a reply from our side is really being prepared — the AI
 * agent writing an answer that will be sent by itself, or our team typing in Admin → Support Chat. Never for a draft that
 * waits for approval. tickets.typing_until always runs out by itself, so a stopped server never leaves it on.
 */

/** Our team: the screen repeats the signal every few seconds while somebody types. */
export const STAFF_TYPING_MS = 10_000;
const AI_TYPING_MS = 45_000;
const AI_BEAT_MS = 20_000;

const T = schema.tickets;

export async function setTyping(ticketId: string, ms: number) {
  const db = await getDb();
  await db.update(T).set({ typingUntil: ms > 0 ? new Date(Date.now() + ms) : null }).where(and(eq(T.id, ticketId), ne(T.status, "closed")));
}

export const isTyping = (t: { typingUntil: Date | null; status: string }, now = Date.now()) => t.status !== "closed" && !!t.typingUntil && t.typingUntil.getTime() > now;

/** For the ticket page: is a reply being written, and how many messages are there (a new one → the page refreshes). */
export async function typingState(orgId: string, ticketId: string) {
  const db = await getDb();
  const [t] = await db.select({ typingUntil: T.typingUntil, status: T.status, n: sql<number>`(select count(*)::int from ticket_messages um where um.ticket_id = "tickets"."id")` })
    .from(T).where(and(eq(T.id, ticketId), eq(T.orgId, orgId)));
  return t ? { typing: isTyping(t), messages: Number(t.n) } : null;
}

/** The AI's typing: start() when it begins an answer that will be sent, stop() when it is sent or given up. Never throws. */
export function aiTyping(ticketId: string) {
  let timer: ReturnType<typeof setInterval> | null = null;
  let last: Promise<void> = Promise.resolve();
  const put = (ms: number) => (last = last.then(() => setTyping(ticketId, ms)).catch((e) => console.error("[typing]", (e as Error).message)));
  return {
    start: async () => {
      if (timer) return;
      timer = setInterval(() => void put(AI_TYPING_MS), AI_BEAT_MS);
      timer.unref?.();
      await put(AI_TYPING_MS);
    },
    stop: async () => {
      if (!timer) return;
      clearInterval(timer); timer = null;
      await put(0);
    },
  };
}
