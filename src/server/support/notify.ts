import "server-only";
import { and, asc, desc, eq, inArray, notInArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { can, type StaffRole } from "@/server/auth/rbac";
import { hideProviders } from "@/server/customer-safe";
import { newId } from "@/server/util/ids";
import { CANCEL_BOT, NDR_BOT, parseEmails, PICKUP_BOT } from "@/lib/support-agent";
import { WAITS_FOR, whyOpen, categoryLabel } from "@/lib/support";

/**
 * Ticket emails (owner 2026-12-04: "every ticket on mail, formal, like our mail templates"):
 *  - customer: "ticket received" (2 minutes after the ticket, so the first answer — AI or team — is in the same mail),
 *    every later reply from Vishwaship, and "resolved / closed — thank you, rate us";
 *  - support team: every new ticket and every new customer message, and at 9 AM IST the list of pending tickets
 *    (plus an Admin bell alert).
 * Templates and ON/OFF: Admin → Email & Sign-in. Runs in the "ticket.notify" job so a slow mail server never slows a reply.
 */

const appUrl = () => (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
/** The first answer within this time after the ticket is sent inside the "ticket received" mail, not as a mail of its own. */
export const RECEIVED_DELAY_MS = 2 * 60_000;
export const PENDING_EXCLUDED = ["resolved", "closed"];
const isAck = (m: { clientId: string | null }) => !!m.clientId?.startsWith("ack_");

export type TicketNotice =
  | { kind: "team"; ticketId: string; messageId: string; first: boolean }
  | { kind: "received"; ticketId: string }
  | { kind: "reply"; ticketId: string; messageId: string }
  | { kind: "status"; ticketId: string; status: "resolved" | "closed"; messageId: string | null; at: number };

/** Queue a ticket email (job "ticket.notify"). Never throws: a mail problem must not fail the ticket itself. */
export async function queueTicketNotice(n: TicketNotice) {
  try {
    const { enqueue } = await import("@/server/jobs/runner");
    const key = n.kind === "received" ? n.ticketId : n.kind === "status" ? `${n.ticketId}:${n.status}:${n.at}` : n.messageId;
    await enqueue("ticket.notify", n as unknown as Record<string, unknown>, { dedupeKey: `ticket.notify:${n.kind}:${key}`, runAt: n.kind === "received" ? new Date(Date.now() + RECEIVED_DELAY_MS) : undefined });
  } catch (e) { console.error("[ticket notify] queue", (e as Error).message); }
}

/** Who answers tickets: Admin → Support Agent → Settings "team emails", else active staff who can reply to tickets. */
export async function ticketTeamEmails() {
  const { getAgentSettings } = await import("@/server/support-agent/agent");
  const set = parseEmails((await getAgentSettings()).teamEmails);
  if (set.length) return set;
  const db = await getDb();
  const staff = await db.select({ email: schema.users.email, role: schema.users.staffRole }).from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.active, true)));
  return parseEmails(staff.filter((u) => u.email && u.role && can(u.role as StaffRole, "tickets.write")).map((u) => u.email!));
}

/** The customer's email: whoever raised the ticket, else the account's first active login. */
async function customerContact(t: { orgId: string }, authorUserId: string | null) {
  const db = await getDb();
  const [o] = await db.select({ b: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, t.orgId));
  const [u] = authorUserId && !authorUserId.startsWith("system:")
    ? await db.select({ email: schema.users.email, name: schema.users.name }).from(schema.users).where(and(eq(schema.users.id, authorUserId), eq(schema.users.orgId, t.orgId)))
    : [];
  const [any] = u?.email ? [u] : await db.select({ email: schema.users.email, name: schema.users.name }).from(schema.users)
    .where(and(eq(schema.users.orgId, t.orgId), eq(schema.users.kind, "customer"), eq(schema.users.active, true))).orderBy(asc(schema.users.createdAt)).limit(1);
  const first = (any?.name ?? "").trim().split(/\s+/)[0];
  return { email: any?.email ?? null, name: first.length > 1 ? first : o?.b || "Customer", business: o?.b ?? "" };
}

const refLine = (t: { orderNumber: string | null; awb: string | null }) => [t.orderNumber ? `Order ID: ${t.orderNumber}` : "", t.awb ? `AWB: ${t.awb}` : ""].filter(Boolean).join(" · ");

/** Job "ticket.notify": send one ticket email. Returns what happened (for logs / tests). */
export async function sendTicketNotice(n: TicketNotice): Promise<string[]> {
  const db = await getDb();
  const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, n.ticketId));
  if (!t) return ["no ticket"];
  const msgs = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, t.id)).orderBy(asc(schema.ticketMessages.createdAt));
  const firstCustomer = msgs.find((m) => m.authorKind === "customer");
  const who = await customerContact(t, firstCustomer?.authorUserId ?? null);
  const { sendEmail } = await import("@/server/email/service");
  const link = `${appUrl()}/portal/support/${t.id}/`;
  const base = { customer_name: who.name, ticket_number: t.number, category: categoryLabel(t.category), reference_line: refLine(t), tracking_link: link };
  const out: string[] = [];

  if (n.kind === "team") {
    const m = msgs.find((x) => x.id === n.messageId);
    if (!m) return ["no message"];
    const { getAgentSettings } = await import("@/server/support-agent/agent");
    const st = await getAgentSettings();
    const ai = st.enabled && (st.customerAutoReply || st.mode === "auto")
      ? "Our AI support agent answers the customer within a minute — please check its reply and follow up where needed."
      : st.instantAck ? "The customer got an automatic “we have received your ticket” reply — please answer them." : "Nobody has answered yet — please reply to the customer.";
    for (const to of await ticketTeamEmails()) {
      const r = await sendEmail({ event: "ticket_staff_alert", to, toKind: "client", orgId: t.orgId, dedupeKey: `ticket_staff_alert:${m.id}:${to}`,
        vars: { ...base, customer_name: who.business || who.name, title: n.first ? `New ticket ${t.number} from ${who.business || who.name}` : `${who.business || who.name} wrote again on ticket ${t.number}`,
          message: m.body || "(attachment only)", ai_line: ai, link: `${appUrl()}/admin/tickets/?open=${t.id}` } });
      out.push(`team:${to}:${r.status}`);
    }
    return out;
  }

  if (!who.email) return ["no customer email"];
  if (n.kind === "received") {
    const firstReply = msgs.find((m) => m.authorKind === "staff" && !isAck(m) && m.body.trim());
    const r = await sendEmail({ event: "ticket_received", to: who.email, toKind: "client", orgId: t.orgId, dedupeKey: `ticket_received:${t.id}`,
      vars: { ...base, message: firstCustomer?.body || t.subject, reply_block: firstReply ? `Our response:\n${hideProviders(firstReply.body)}` : "" } });
    return [`received:${r.status}`];
  }
  if (n.kind === "reply") {
    const m = msgs.find((x) => x.id === n.messageId);
    if (!m || m.authorKind !== "staff" || !m.body.trim() || isAck(m) || [PICKUP_BOT, NDR_BOT, CANCEL_BOT].includes(m.authorUserId ?? "")) return ["skip"];
    // the first answer within 2 minutes already went inside the "ticket received" mail
    if (m.createdAt.getTime() - t.createdAt.getTime() < RECEIVED_DELAY_MS && firstCustomer && t.category !== "chat") return ["in received mail"];
    const r = await sendEmail({ event: "ticket_reply", to: who.email, toKind: "client", orgId: t.orgId, dedupeKey: `ticket_reply:${m.id}`, vars: { ...base, reply: hideProviders(m.body) } });
    return [`reply:${r.status}`];
  }
  // resolved / closed: thank you + rate us (the closing note, when there is one, is in the same mail)
  const m = n.messageId ? msgs.find((x) => x.id === n.messageId) : null;
  if ([PICKUP_BOT, NDR_BOT, CANCEL_BOT].includes(m?.authorUserId ?? "")) return ["skip"]; // automatic pickup complaint: bell only, the email limit is for OTPs, COD and replies
  const r = await sendEmail({ event: "ticket_resolved", to: who.email, toKind: "client", orgId: t.orgId, dedupeKey: `ticket_resolved:${t.id}:${n.status}:${n.at}`,
    vars: { ...base, tracking_link: `${link}#rate`, status: n.status, reply_block: m?.body.trim() ? hideProviders(m.body) : "",
      reopen_line: n.status === "resolved" ? "If anything is still pending, simply reply on the ticket and we will take it up again right away." : "If you need any further help, you can raise a new ticket from the Support section at any time." } });
  return [`status:${r.status}`];
}

// ------------------------------------------------------------------ pending tickets (nav badge, popup, 9 AM reminder)

export async function pendingTickets(limit = 200) {
  const db = await getDb();
  const T = schema.tickets;
  const rows = await db.select({ id: T.id, number: T.number, category: T.category, createdAt: T.createdAt, updatedAt: T.updatedAt, status: T.status, shipmentId: T.shipmentId, care: T.care, business: schema.orgs.businessName })
    .from(T).innerJoin(schema.orgs, eq(schema.orgs.id, T.orgId)).where(notInArray(T.status, PENDING_EXCLUDED)).orderBy(asc(T.createdAt)).limit(limit);
  if (!rows.length) return [];
  const M = schema.ticketMessages;
  // the last message of each pending ticket (one row per ticket)
  const last = await db.selectDistinctOn([M.ticketId], { ticketId: M.ticketId, kind: M.authorKind, userId: M.authorUserId })
    .from(M).where(inArray(M.ticketId, rows.map((r) => r.id))).orderBy(M.ticketId, desc(M.createdAt));
  const lastBy = new Map(last.map((m) => [m.ticketId, m]));
  // "waiting for us": the last word is the customer's, or only the AI / auto-reply has answered
  return rows.map((r) => {
    const l = lastBy.get(r.id);
    return { ...r, waitingForUs: !l || l.kind === "customer" || l.userId.startsWith("system:") };
  });
}

/** Admin nav badge + popup: how many tickets are pending, and the oldest one. */
export async function pendingSummary() {
  const list = await pendingTickets(500);
  return { count: list.length, waiting: list.filter((t) => t.waitingForUs).length, oldest: list[0] ? { id: list[0].id, number: list[0].number, since: list[0].createdAt.toISOString() } : null };
}

const waited = (d: Date, now: Date) => {
  const h = Math.floor((now.getTime() - d.getTime()) / 3600_000);
  return h < 1 ? "under an hour" : h < 48 ? `${h} hour${h === 1 ? "" : "s"}` : `${Math.floor(h / 24)} days`;
};

/** 9 AM IST, once a day: bell alert + email listing every pending ticket (nothing when none are pending). */
export async function sendDailyDigest(now = new Date()) {
  const { getAgentSettings } = await import("@/server/support-agent/agent");
  if (!(await getAgentSettings()).dailyDigest) return { count: 0, sent: 0, off: true };
  const list = await pendingTickets(500);
  if (!list.length) return { count: 0, sent: 0 };
  const date = now.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
  const db = await getDb();
  await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "tickets_pending", title: `${list.length} ticket(s) pending today — reply to each of them`, href: "/admin/tickets/", perm: "tickets.read" });
  const { ticketStates } = await import("./state");
  const states = await ticketStates(list);
  const reason = (t: (typeof list)[number]) => { const w = whyOpen(t, states.get(t.id)!); return w ? `\n   Waiting for: ${WAITS_FOR[w.on]}. ${w.why}. Next: ${w.next}` : ""; };
  const lines = list.slice(0, 60).map((t) => `• ${t.number} · ${t.business} · ${categoryLabel(t.category)} · open for ${waited(t.createdAt, now)}${reason(t)}`);
  if (list.length > 60) lines.push(`… and ${list.length - 60} more`);
  const { sendEmail } = await import("@/server/email/service");
  let sent = 0;
  const day = new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  for (const to of await ticketTeamEmails()) {
    const r = await sendEmail({ event: "ticket_daily_digest", to, toKind: "client", dedupeKey: `ticket_digest:${day}:${to}`,
      vars: { count: String(list.length), date, ticket_list: lines.join("\n"), link: `${appUrl()}/admin/tickets/` } });
    if (r.status === "sent") sent++;
  }
  return { count: list.length, sent };
}
