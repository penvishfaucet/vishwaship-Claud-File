import "server-only";
import { and, asc, desc, eq, inArray, ne, notInArray, or, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { categoryLabel } from "@/lib/support";

/**
 * One running ticket per complaint (owner 2026-12-17): the same problem on the same AWB is not registered twice. The customer is
 * given the running ticket's number and replies there; the second one is never sent to the courier.
 *  - Raise Ticket form and a new chat with a quick reply: refused at once (sameComplaint).
 *  - A chat or ticket whose problem only Claude can tell: it compares it with the running ones (runningOthers), answers with that
 *    ticket's number and the new one is marked with duplicate_of and Solved.
 */
const T = schema.tickets, M = schema.ticketMessages;
const DONE = ["resolved", "closed"];
/** Categories that name one clear problem of a parcel. Billing, tech and account can be many things: Claude compares those. */
const ONE_PROBLEM = ["shipment", "pickup", "reattempt", "return", "pod", "lost_damage", "edit_order", "secure_claim"];
/** The chat's quick replies that are the same problem as a category. */
export const TOPIC_CATEGORY: Record<string, string> = { delay: "shipment", ndr: "reattempt", pickup: "pickup" };

/** The running ticket / chat about the same problem on the same shipment (or on the order, when it is not booked yet). */
export async function sameComplaint(a: { orgId: string; category: string; shipmentId: string | null; orderId: string | null; chats: boolean }) {
  if (!ONE_PROBLEM.includes(a.category) || (!a.shipmentId && !a.orderId)) return null;
  const topics = Object.keys(TOPIC_CATEGORY).filter((k) => TOPIC_CATEGORY[k] === a.category);
  const same: SQL[] = [eq(T.category, a.category)];
  if (a.chats && topics.length) same.push(and(eq(T.category, "chat"), inArray(T.chatTopic, topics))!);
  const db = await getDb();
  const [t] = await db.select({ id: T.id, number: T.number, awb: T.awb, orderNumber: T.orderNumber }).from(T)
    .where(and(eq(T.orgId, a.orgId), notInArray(T.status, DONE), a.shipmentId ? eq(T.shipmentId, a.shipmentId) : eq(T.orderId, a.orderId!), or(...same)))
    .orderBy(asc(T.createdAt)).limit(1);
  return t ?? null;
}

/**
 * Running tickets on this ticket's shipment that it may repeat: the older ones, or any when it was linked to the shipment just now.
 * A ticket that itself repeats this one is left out, so two tickets never send the customer back and forth.
 */
export async function runningOthers(t: typeof T.$inferSelect, justLinked: boolean) {
  if (!t.shipmentId || t.category === "secure_claim" || t.category === "wallet_recharge") return [];
  const db = await getDb();
  const rows = await db.select().from(T)
    .where(and(eq(T.orgId, t.orgId), eq(T.shipmentId, t.shipmentId), ne(T.id, t.id), notInArray(T.status, DONE), notInArray(T.category, ["secure_claim", "wallet_recharge"])))
    .orderBy(asc(T.createdAt)).limit(10);
  return rows.filter((x) => x.duplicateOf !== t.id && (justLinked || x.id === t.duplicateOf || x.createdAt < t.createdAt)).slice(0, 5);
}

/** What Claude reads about each of them: the number, the category, what the customer wrote and our latest answer. */
export async function othersBrief(list: Array<typeof T.$inferSelect>): Promise<string | null> {
  if (!list.length) return null;
  const db = await getDb(), out: string[] = [];
  for (const x of list) {
    const msgs = await db.select({ who: M.authorKind, body: M.body, by: M.authorUserId }).from(M).where(eq(M.ticketId, x.id)).orderBy(desc(M.createdAt)).limit(30);
    const said = msgs.filter((m) => m.who === "customer" && m.body.trim()).reverse().slice(-5).map((m) => `Customer: ${m.body.trim().slice(0, 500)}`);
    const ours = msgs.find((m) => m.who === "staff" && m.by !== "system:chat-bot" && m.body.trim());
    out.push(`<running_ticket number="${x.number}" category="${categoryLabel(x.category)}">\n${[...said, ours ? `Vishwaship support (latest): ${ours.body.trim().slice(0, 800)}` : null].filter(Boolean).join("\n")}\n</running_ticket>`);
  }
  return out.join("\n");
}

/** The running or finished ticket this one repeats (for the link shown on it). */
export async function duplicateTarget(t: { orgId: string; duplicateOf: string | null }) {
  if (!t.duplicateOf) return null;
  const db = await getDb();
  const [o] = await db.select({ id: T.id, number: T.number }).from(T).where(and(eq(T.id, t.duplicateOf), eq(T.orgId, t.orgId)));
  return o ?? null;
}
