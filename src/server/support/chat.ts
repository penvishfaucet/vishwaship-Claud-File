import "server-only";
import { openCalls } from "@/server/owner-promise";
import { and, desc, eq, gt, inArray, isNull, ne, notInArray, or, ilike, sql, type SQL } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { customerStatus, fileLabel, isVoiceNote, type TicketAttachment, type TicketState } from "@/lib/support";
import { supportBox } from "@/lib/support-boxes";
import { type SupportActor, activeStaff, scopeOf } from "./boxes";
import { ticketStates } from "./state";
import { isTyping } from "./typing";
import {
  CHAT_BOT_USER, CHAT_CATEGORY, CHAT_MAX, type ChatMessage, type ChatSummary, type ChatTopic, chatTopic, isChatTopic,
} from "@/lib/support-chat";
import { TOPIC_CATEGORY, duplicateTarget, sameComplaint } from "./duplicates";
import { DuplicateTicketError, TicketError, aboutShipment, addMessage, isUnique, nextNumber } from "./tickets";

/**
 * Support Chat (WhatsApp-style, owner 2026-12-06). A chat IS a support ticket (category "chat") with its messages, so the
 * Tickets desk, the AI support agent, the ticket emails and the 9 AM pending list all keep working on it.
 *  - The customer opens it from an AWB (or the Support icon); the quick reply they pick and the bot's answer are saved
 *    with their first typed message (no empty tickets from a customer who only tapped a button).
 *  - tickets.customer_read_at / staff_read_at give both sides unread counts and the blue ✓✓.
 *  - One open chat per shipment (and one general chat): a new message continues it; a closed chat starts a new one.
 */

const T = schema.tickets;
const M = schema.ticketMessages;
const EPOCH = sql`'epoch'::timestamptz`;

const fromOf = (m: { authorKind: string; authorUserId: string }): ChatMessage["from"] =>
  m.authorKind === "customer" ? "customer" : m.authorUserId === CHAT_BOT_USER ? "bot" : "support";

const attachmentsOf = (a: unknown) => ((a as TicketAttachment[] | null) ?? []).map((x) => ({ name: x.name, kind: x.kind, mime: x.mime }));

const preview = (body: string, atts: unknown) => body.trim() ? body.trim().slice(0, 140) : (attachmentsOf(atts)[0] ? `${isVoiceNote(attachmentsOf(atts)[0]) ? "🎤" : "📎"} ${fileLabel(attachmentsOf(atts)[0])}` : "");

type TicketRow = typeof T.$inferSelect;

function summary(t: TicketRow, last: { body: string; attachments: unknown; authorKind: string; authorUserId: string; createdAt: Date } | undefined, unread: number, state: TicketState): ChatSummary {
  return {
    id: t.id, number: t.number, shipmentId: t.shipmentId, status: customerStatus(t.status), state, awb: t.awb, orderNumber: t.orderNumber, topic: chatTopic(t.chatTopic)?.label ?? null, box: supportBox(t.box).key,
    last: last ? { body: preview(last.body, last.attachments), from: fromOf(last), at: last.createdAt.toISOString() } : null,
    unread,
  };
}

/** The last message of each ticket (one row per ticket). */
async function lastMessages(ids: string[]) {
  if (!ids.length) return new Map<string, { body: string; attachments: unknown; authorKind: string; authorUserId: string; createdAt: Date }>();
  const db = await getDb();
  const rows = await db.selectDistinctOn([M.ticketId], { ticketId: M.ticketId, body: M.body, attachments: M.attachments, authorKind: M.authorKind, authorUserId: M.authorUserId, createdAt: M.createdAt })
    .from(M).where(inArray(M.ticketId, ids)).orderBy(M.ticketId, desc(M.createdAt), desc(M.id));
  return new Map(rows.map((r) => [r.ticketId, r]));
}

/** (columns written out in full: drizzle leaves them unqualified in a one-table select, where "id" would mean the message.) */
/** Messages the customer has not read (ours and the bot's) / our team has not read (the customer's), per ticket. */
const unreadForCustomer = sql<number>`(select count(*)::int from ticket_messages um where um.ticket_id = "tickets"."id" and um.author_kind <> 'customer' and um.created_at > coalesce("tickets"."customer_read_at", ${EPOCH}))`;
const unreadForStaff = sql<number>`(select count(*)::int from ticket_messages um where um.ticket_id = "tickets"."id" and um.author_kind = 'customer' and um.created_at > coalesce("tickets"."staff_read_at", ${EPOCH}))`;

// ------------------------------------------------------------------ customer

/** The customer's own shipment (null when it is not theirs). */
export async function chatShipment(orgId: string, shipmentId: string) {
  const db = await getDb();
  const [s] = await db.select({ id: schema.shipments.id, awb: schema.shipments.awb, orderId: schema.shipments.orderId }).from(schema.shipments)
    .where(and(eq(schema.shipments.id, shipmentId), eq(schema.shipments.orgId, orgId)));
  if (!s) return null;
  const [o] = await db.select({ n: schema.orders.orderNumber }).from(schema.orders).where(and(eq(schema.orders.id, s.orderId), eq(schema.orders.orgId, orgId)));
  return { shipmentId: s.id, awb: s.awb, orderId: s.orderId, orderNumber: o?.n ?? null };
}

/** The open chat about this shipment (or the general chat when no shipment), if there is one. */
export async function findOpenChat(orgId: string, shipmentId: string | null) {
  const db = await getDb();
  const [t] = await db.select().from(T)
    .where(and(eq(T.orgId, orgId), eq(T.category, CHAT_CATEGORY), ne(T.status, "closed"), shipmentId ? eq(T.shipmentId, shipmentId) : isNull(T.shipmentId)))
    .orderBy(desc(T.updatedAt)).limit(1);
  return t ?? null;
}

async function ownChat(orgId: string, ticketId: string) {
  const db = await getDb();
  const [t] = await db.select().from(T).where(and(eq(T.id, ticketId), eq(T.orgId, orgId), eq(T.category, CHAT_CATEGORY)));
  if (!t) throw new TicketError(404, "Chat not found");
  return t;
}

/** The customer's chats, newest first, with unread counts and the last message. */
export async function customerChats(orgId: string, limit = 50): Promise<ChatSummary[]> {
  const db = await getDb();
  const rows = await db.select({ t: T, unread: unreadForCustomer }).from(T).where(and(eq(T.orgId, orgId), eq(T.category, CHAT_CATEGORY))).orderBy(desc(T.updatedAt)).limit(limit);
  const last = await lastMessages(rows.map((r) => r.t.id));
  const states = await ticketStates(rows.map((r) => r.t));
  return rows.map((r) => summary(r.t, last.get(r.t.id), Number(r.unread), states.get(r.t.id)!));
}

async function threadMessages(t: TicketRow, side: "customer" | "staff"): Promise<ChatMessage[]> {
  const db = await getDb();
  const msgs = await db.select({ m: M, name: schema.users.name }).from(M).leftJoin(schema.users, eq(schema.users.id, M.authorUserId))
    .where(eq(M.ticketId, t.id)).orderBy(M.createdAt, M.id);
  return msgs.map(({ m, name }) => {
    const from = fromOf(m);
    // ✓✓ blue: the other side read it after it was sent
    const otherRead = from === "customer" ? t.staffReadAt : t.customerReadAt;
    return {
      id: m.id, from, body: m.body, at: m.createdAt.toISOString(), read: !!otherRead && otherRead >= m.createdAt, attachments: attachmentsOf(m.attachments),
      ...(side === "staff" && from === "support" ? { by: m.authorUserId.startsWith("system:") ? "AI Agent" : name ?? null } : {}),
    };
  });
}

/** One chat for the customer; opening it marks our messages read. */
export async function customerThread(orgId: string, ticketId: string, opts: { markRead?: boolean } = {}) {
  const t = await ownChat(orgId, ticketId);
  if (opts.markRead) {
    const db = await getDb();
    await db.update(T).set({ customerReadAt: new Date() }).where(eq(T.id, t.id));
  }
  return { chat: summary(t, undefined, 0, (await ticketStates([t])).get(t.id)!), typing: isTyping(t), duplicate: await duplicateTarget(t), messages: await threadMessages(t, "customer") };
}

/**
 * The customer sends a message. Without a chat id it continues the open chat about that shipment, or starts one:
 * then the quick reply they picked and the bot's answer are saved first, so the team sees the whole conversation.
 * `clientId` makes a retried send (and a retried chat start) return the same message / chat.
 */
export async function customerSend(a: {
  orgId: string; userId: string; ticketId?: string | null; shipmentId?: string | null; topic?: string | null; body: string; clientId: string; file?: File | null;
}) {
  const body = a.body.trim();
  if (body.length > CHAT_MAX) throw new TicketError(400, `Messages can be up to ${CHAT_MAX} characters.`);
  if (!body && !(a.file && a.file.size > 0)) throw new TicketError(400, "Type a message.");
  const clientId = a.clientId.slice(0, 56);
  const db = await getDb();
  let t: TicketRow | null = a.ticketId ? await ownChat(a.orgId, a.ticketId) : null;
  if (t && t.status === "closed") throw new TicketError(409, "This chat is closed. Start a new chat if you still need help.");
  if (!t) {
    const ref = a.shipmentId ? await chatShipment(a.orgId, a.shipmentId) : null;
    if (a.shipmentId && !ref) throw new TicketError(404, "Shipment not found");
    t = await findOpenChat(a.orgId, ref?.shipmentId ?? null);
    // the picked problem already has a running ticket on this AWB: no second one
    const category = !t && ref ? TOPIC_CATEGORY[a.topic ?? ""] : undefined;
    const running = category && ref ? await sameComplaint({ orgId: a.orgId, category, shipmentId: ref.shipmentId, orderId: null, chats: false }) : null;
    if (running) throw new DuplicateTicketError(running, aboutShipment(running));
    t ??= await createChat({ orgId: a.orgId, userId: a.userId, ref, topic: isChatTopic(a.topic) ? a.topic : null, clientId, first: body || "Attachment" });
  }
  // the team mail says "new chat" for the first typed message (the quick reply alone is not one)
  const [{ n: typed }] = await db.select({ n: sql<number>`count(*)::int` }).from(M)
    .where(and(eq(M.ticketId, t.id), eq(M.authorKind, "customer"), sql`coalesce(${M.clientId}, '') not like 'topic\\_%'`));
  const r = await addMessage({ ticketId: t.id, userId: a.userId, authorKind: "customer", body, file: a.file, clientId, first: Number(typed) === 0 });
  await db.update(T).set({ customerReadAt: new Date() }).where(eq(T.id, t.id));
  return { ticketId: t.id, messageId: r.id, replay: r.replay };
}

async function createChat(a: { orgId: string; userId: string; ref: Awaited<ReturnType<typeof chatShipment>>; topic: ChatTopic | null; clientId: string; first: string }) {
  const db = await getDb();
  const idem = `chat_${a.clientId}`;
  const existing = async () => (await db.select().from(T).where(and(eq(T.orgId, a.orgId), eq(T.idemKey, idem))))[0] ?? null;
  const done = await existing();
  if (done) return done;
  const id = newId("tkt");
  const topic = chatTopic(a.topic);
  const subject = `${topic ? `${topic.label}: ` : ""}${a.first}`.slice(0, 80);
  const base = await nextNumber();
  for (let i = 0; i < 5; i++) {
    try {
      await db.insert(T).values({
        id, orgId: a.orgId, number: `VT${10001 + base + i}`, category: CHAT_CATEGORY, subject, status: "open", idemKey: idem, chatTopic: topic?.key ?? null,
        shipmentId: a.ref?.shipmentId ?? null, awb: a.ref?.awb ?? null, orderId: a.ref?.orderId ?? null, orderNumber: a.ref?.orderNumber ?? null,
      });
      break;
    } catch (e) {
      if (!isUnique(e)) throw e;
      const again = await existing();
      if (again) return again;
      if (i === 4) throw new TicketError(409, "Could not start the chat, please try again.");
    }
  }
  if (topic) {
    // the quick reply and the bot's answer, just before the customer's own message
    await db.insert(M).values([
      { id: newId("tm"), ticketId: id, authorUserId: a.userId, authorKind: "customer", body: topic.label, clientId: `topic_${a.clientId}`, createdAt: sql`now() - interval '2 milliseconds'` },
      { id: newId("tm"), ticketId: id, authorUserId: CHAT_BOT_USER, authorKind: "staff", body: topic.reply, clientId: `bot_${a.clientId}`, createdAt: sql`now() - interval '1 millisecond'` },
    ]);
  }
  await audit({ actorUserId: a.userId, actorKind: "customer", orgId: a.orgId, action: "ticket.create", targetType: "ticket", targetId: id, details: { via: "support_chat", topic: topic?.key ?? null, awb: a.ref?.awb ?? null } });
  const [t] = await db.select().from(T).where(eq(T.id, id));
  return t;
}

/** Portal badge + toast: unread messages from support over all chats, and the newest one. */
export async function customerUnread(orgId: string) {
  const db = await getDb();
  const [row] = await db.select({ n: sql<number>`coalesce(sum(${unreadForCustomer}), 0)::int` }).from(T).where(and(eq(T.orgId, orgId), eq(T.category, CHAT_CATEGORY)));
  const [latest] = await db.select({ id: M.id, ticketId: M.ticketId, body: M.body, attachments: M.attachments, at: M.createdAt, awb: T.awb }).from(M).innerJoin(T, eq(T.id, M.ticketId))
    .where(and(eq(T.orgId, orgId), eq(T.category, CHAT_CATEGORY), ne(M.authorKind, "customer"), gt(M.createdAt, sql`coalesce(${T.customerReadAt}, ${EPOCH})`)))
    .orderBy(desc(M.createdAt)).limit(1);
  return {
    unread: Number(row?.n ?? 0),
    latest: latest ? { id: latest.id, ticketId: latest.ticketId, awb: latest.awb, body: preview(latest.body, latest.attachments), at: latest.at.toISOString() } : null,
  };
}

// ------------------------------------------------------------------ staff (Admin → Support Chat)

export type InboxFilter = "open" | "closed" | "all";

/** Everything (null), or what a person given only some boxes may see. */
type Scope = Pick<SupportActor, "only" | "userId" | "calls"> | null;
const within = (s: Scope | undefined) => (s ? scopeOf(s) : undefined);

/**
 * WhatsApp-Web-like inbox with the customer's name, the last message and our unread count. Since the boxes (owner 2026-12-31)
 * every ticket is here, also those from the Raise Ticket form; `box`: one box, "mine" (given to me) or all.
 */
export async function staffInbox(a: { filter?: InboxFilter; q?: string; limit?: number; box?: string | null; actor?: Scope; userId?: string } = {}) {
  const db = await getDb();
  const conds: Array<SQL | undefined> = [within(a.actor)];
  const calls = a.box === "call" ? await openCalls() : null;
  if (calls) conds.push(calls.length ? inArray(T.id, calls.map((c) => c.ticketId)) : sql`false`);
  else if (a.box === "solved") conds.push(inArray(T.status, ["resolved", "closed"]));
  else if (a.box === "mine") conds.push(eq(T.assignedTo, a.userId ?? ""));
  else if (a.box === "other") conds.push(or(eq(T.box, "other"), isNull(T.box)));
  else if (a.box) conds.push(eq(T.box, a.box));
  if (a.box !== "solved" && (a.filter ?? "open") === "open") conds.push(notInArray(T.status, ["resolved", "closed"]));
  if (a.filter === "closed") conds.push(inArray(T.status, ["resolved", "closed"]));
  const q = (a.q ?? "").trim().slice(0, 60).replace(/[%_\\]/g, "");
  if (q) { const like = `%${q}%`; conds.push(or(ilike(T.number, like), ilike(T.awb, like), ilike(T.orderNumber, like), ilike(schema.orgs.businessName, like), eq(schema.orgs.merchantId, q))!); }
  const rows = await db.select({ t: T, business: schema.orgs.businessName, unread: unreadForStaff, person: schema.users.name }).from(T).innerJoin(schema.orgs, eq(schema.orgs.id, T.orgId)).leftJoin(schema.users, eq(schema.users.id, T.assignedTo))
    .where(and(...conds)).orderBy(desc(T.updatedAt)).limit(a.limit ?? 200);
  // the customer who waits longest for the call is first
  if (calls) rows.sort((x, y) => calls.findIndex((c) => c.ticketId === x.t.id) - calls.findIndex((c) => c.ticketId === y.t.id));
  const last = await lastMessages(rows.map((r) => r.t.id));
  const states = await ticketStates(rows.map((r) => r.t));
  return rows.map((r) => ({ ...summary(r.t, last.get(r.t.id), Number(r.unread), states.get(r.t.id)!), business: r.business, orgId: r.t.orgId, subject: r.t.subject, person: r.person ?? null }));
}

/** One chat for our team, with the customer and the shipment; opening it marks the customer's messages read. */
export async function staffThread(ticketId: string, opts: { markRead?: boolean; actor?: Scope } = {}) {
  const db = await getDb();
  const [t] = await db.select().from(T).where(and(eq(T.id, ticketId), within(opts.actor)));
  if (!t) return null;
  const limited = !!opts.actor?.only;
  if (opts.markRead) {
    const now = new Date();
    await db.update(T).set({ staffReadAt: now }).where(eq(T.id, t.id));
    t.staffReadAt = now;
  }
  const [org] = await db.select({ id: schema.orgs.id, business: schema.orgs.businessName, kyc: schema.orgs.kycStatus }).from(schema.orgs).where(eq(schema.orgs.id, t.orgId));
  const [owner] = await db.select({ name: schema.users.name, email: schema.users.email, mobile: schema.users.mobile }).from(schema.users)
    .where(and(eq(schema.users.orgId, t.orgId), eq(schema.users.kind, "customer"))).orderBy(schema.users.createdAt).limit(1);
  const [w] = await db.select({ p: schema.wallets.postedPaise }).from(schema.wallets).where(eq(schema.wallets.orgId, t.orgId));
  let shipment: null | { id: string; awb: string | null; carrier: string; service: string | null; status: string; orderNumber: string | null; orderId: string; payment: string; codPaise: number; consignee: string; city: string; pincode: string; bookedAt: string } = null;
  if (t.shipmentId) {
    const [s] = await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(eq(schema.shipments.id, t.shipmentId));
    if (s) {
      const c = (s.o.consignee ?? {}) as { name?: string; city?: string; pincode?: string };
      shipment = {
        id: s.s.id, awb: s.s.awb, carrier: s.s.carrierName, service: s.s.serviceName, status: s.s.status, orderNumber: s.o.orderNumber, orderId: s.o.id,
        payment: s.o.paymentType, codPaise: Number(s.o.codAmountPaise ?? 0), consignee: c.name ?? "", city: c.city ?? "", pincode: c.pincode ?? "", bookedAt: s.s.createdAt.toISOString(),
      };
    }
  }
  return {
    chat: { ...summary(t, undefined, 0, (await ticketStates([t])).get(t.id)!), business: org?.business ?? "", orgId: t.orgId, createdAt: t.createdAt.toISOString(), subject: t.subject, category: t.category, assignedTo: t.assignedTo },
    /** a person given only some boxes: no wallet, no links to pages he cannot open, cannot give tickets to others */
    callSince: (await openCalls()).find((c) => c.ticketId === t.id)?.since ?? null,
    limited, staff: limited ? [] : await activeStaff(),
    customer: { business: org?.business ?? "", kyc: org?.kyc ?? "", name: owner?.name ?? null, email: owner?.email ?? null, mobile: owner?.mobile ?? null, walletPaise: limited ? null : Number(w?.p ?? 0) },
    shipment,
    messages: await threadMessages(t, "staff"),
  };
}

/** Our reply (text / file) and / or status change. The customer sees it in the portal at once (badge + popup) and by email. */
export async function staffReply(a: { ticketId: string; userId: string; body: string; clientId: string; file?: File | null; status?: "open" | "resolved" | "closed"; actor?: Scope }) {
  const db = await getDb();
  const [t] = await db.select({ id: T.id, category: T.category }).from(T).where(and(eq(T.id, a.ticketId), within(a.actor)));
  if (!t) throw new TicketError(404, "Chat not found");
  if (a.body.trim().length > CHAT_MAX) throw new TicketError(400, `Messages can be up to ${CHAT_MAX} characters.`);
  const r = await addMessage({ ticketId: a.ticketId, userId: a.userId, authorKind: "staff", body: a.body, file: a.file, clientId: a.clientId, status: a.status });
  await db.update(T).set({ staffReadAt: new Date() }).where(eq(T.id, a.ticketId));
  // a chat has its own badge and popup in the portal; a ticket from the form is told in the bell, as on the Tickets page
  if (!r.replay && r.orgId && t.category !== CHAT_CATEGORY) await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: r.orgId, kind: "ticket", title: `Ticket ${r.number} ${r.id ? "has a new reply" : `is ${r.status}`}`, href: `/portal/support/${a.ticketId}/` });
  if (!r.replay && r.orgId) await audit({ actorUserId: a.userId, actorKind: "staff", orgId: r.orgId, action: "ticket.reply", targetType: "ticket", targetId: a.ticketId, details: { via: "support_chat", status: r.status, message: !!r.id } });
  return r;
}

/** Admin watcher (badge + popup): chats with unread customer messages and the newest message; for a person given boxes: all tickets he may see. */
export async function staffUnread(actor: Scope = null) {
  const db = await getDb();
  const mine = actor?.only ? scopeOf(actor) : eq(T.category, CHAT_CATEGORY);
  const [[row], [latest]] = await Promise.all([db.select({ chats: sql<number>`count(*) filter (where ${unreadForStaff} > 0)::int`, n: sql<number>`coalesce(sum(${unreadForStaff}), 0)::int` })
    .from(T).where(and(mine, ne(T.status, "closed"))),
  db.select({ id: M.id, ticketId: M.ticketId, body: M.body, attachments: M.attachments, at: M.createdAt, business: schema.orgs.businessName, awb: T.awb })
    .from(M).innerJoin(T, eq(T.id, M.ticketId)).innerJoin(schema.orgs, eq(schema.orgs.id, T.orgId))
    .where(and(mine, eq(M.authorKind, "customer"), gt(M.createdAt, sql`coalesce(${T.staffReadAt}, ${EPOCH})`)))
    .orderBy(desc(M.createdAt)).limit(1)]);
  return {
    chats: Number(row?.chats ?? 0), unread: Number(row?.n ?? 0),
    latest: latest ? { id: latest.id, ticketId: latest.ticketId, business: latest.business, awb: latest.awb, body: preview(latest.body, latest.attachments), at: latest.at.toISOString() } : null,
  };
}

/** Urgent calls for the watcher on every Admin page (it rings for a new one). */
export async function staffCalls(actor: Scope = null) {
  const db = await getDb(), all = await openCalls();
  if (!all.length) return { n: 0, list: [] };
  const rows = await db.select({ id: T.id, number: T.number, awb: T.awb, business: schema.orgs.businessName }).from(T).innerJoin(schema.orgs, eq(schema.orgs.id, T.orgId)).where(and(within(actor), inArray(T.id, all.map((c) => c.ticketId))));
  const list = all.flatMap((c) => rows.filter((r) => r.id === c.ticketId).map((r) => ({ ticketId: r.id, key: c.key, since: c.since, business: r.business, number: r.number, awb: r.awb })));
  return { n: list.length, list: list.slice(0, 50) };
}

/** "online" in the chat header: someone of our team has the Admin panel open right now (Team Live heartbeat). */
export async function supportOnline(now = new Date()) {
  const db = await getDb();
  const [r] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.staffPresence).where(gt(schema.staffPresence.lastSeenAt, new Date(now.getTime() - 3 * 60_000)));
  return Number(r?.n ?? 0) > 0;
}
