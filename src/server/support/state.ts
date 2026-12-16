import "server-only";
import { and, desc, inArray, isNotNull, isNull, not, like, or } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { type TicketState, ticketState } from "@/lib/support";

/**
 * Where each ticket stands right now (owner 2026-12-16: the status must show on every ticket, for us and the customer).
 * Nothing is stored: it follows from the ticket, who wrote last, and the open complaint with the courier partner.
 */
export async function ticketStates(list: Array<{ id: string; status: string; shipmentId: string | null }>): Promise<Map<string, TicketState>> {
  const open = list.filter((t) => t.status !== "resolved" && t.status !== "closed");
  const out = new Map<string, TicketState>(list.map((t) => [t.id, ticketState({ status: t.status, lastFrom: null, courier: null })]));
  if (!open.length) return out;
  const db = await getDb(), M = schema.ticketMessages, E = schema.partnerEscalations;
  const ids = open.map((t) => t.id), ships = open.flatMap((t) => (t.shipmentId ? [t.shipmentId] : []));
  const [last, escs] = await Promise.all([
    // the "we received your ticket" / "complaint raised" notes are not answers (same rule as the support agent)
    db.selectDistinctOn([M.ticketId], { ticketId: M.ticketId, kind: M.authorKind }).from(M)
      .where(and(inArray(M.ticketId, ids), or(isNull(M.clientId), and(not(like(M.clientId, "ack\\_%")), not(like(M.clientId, "raised\\_%"))))))
      .orderBy(M.ticketId, desc(M.createdAt), desc(M.id)),
    db.select({ ticketId: E.ticketId, shipmentId: E.shipmentId, status: E.status }).from(E)
      .where(and(isNotNull(E.lastSentAt), inArray(E.status, ["awaiting_reply", "replied"]), ships.length ? or(inArray(E.ticketId, ids), inArray(E.shipmentId, ships)) : inArray(E.ticketId, ids)))
      .orderBy(desc(E.createdAt)),
  ]);
  const lastBy = new Map(last.map((m) => [m.ticketId, m.kind === "customer" ? "customer" as const : "us" as const]));
  for (const t of open) {
    const e = escs.find((x) => x.ticketId === t.id) ?? escs.find((x) => !!t.shipmentId && x.shipmentId === t.shipmentId);
    out.set(t.id, ticketState({ status: t.status, lastFrom: lastBy.get(t.id) ?? null, courier: e ? (e.status === "replied" ? "replied" : "waiting") : null }));
  }
  return out;
}
