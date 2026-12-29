import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, asc, desc, eq, gt, inArray, isNull, like, ne, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { audit } from "@/server/audit";
import { nextReminder, teamPromise } from "@/lib/owner-call";
import type { TicketCare } from "@/lib/support";
import { COURIER_ISSUES } from "@/lib/support-agent";

/**
 * OWNER RULE 2026-12-28: when a customer is told "our team is checking and will tell you", the owner gets that ticket by
 * mail at once, and reminders after 2, 3 and 4 hours and then every 2 hours, until a person has answered the customer,
 * the ticket is solved, or he presses "Ho gaya" in the mail. Never leave such a promise without him knowing.
 *
 * Since 2026-12-29 not for a pickup, delivery or return problem that is already with the courier partner: the partner is
 * reminded instead, and the owner hears of it only when it really needs our team (`force`).
 *
 * One chain of "owner.promise" jobs per promise: step 0 is the mail, each step plans the next one. The sweep every
 * 5 minutes starts a chain that was missed, so a lost job never means a lost customer.
 */
const T = schema.tickets, M = schema.ticketMessages, J = schema.jobs, A = schema.auditLog, L = schema.emailLogs;
const QUEUE = "owner.promise", HANDLED = "owner_promise.handled", MIN = 60_000, H = 60 * MIN;
type Msg = typeof M.$inferSelect;
export type PromiseJob = { ticketId: string; key: string; since: string; start: string; step: number };

const automatic = (m: Msg) => m.authorKind === "staff" && m.authorUserId.startsWith("system:");
const isAck = (m: Msg) => !!m.clientId?.startsWith("ack_");
/** A courier complaint notice and the chat's first question promise nothing from the team. */
const isNotice = (m: Msg) => !!m.clientId && (m.clientId.startsWith("raised_") || m.clientId.startsWith("bot_"));
/** Written by the AI, also when staff pressed "Approve": its "team will tell you" is a promise, not the answer. */
const isPromise = (m: Msg) => m.authorKind === "staff" && !isAck(m) && !isNotice(m) && (automatic(m) || !!m.clientId?.startsWith("sam_")) && teamPromise(m.body);
const isAnswer = (m: Msg) => m.authorKind === "staff" && !automatic(m) && !isPromise(m);

async function handledAt(ticketId: string) {
  const [r] = await (await getDb()).select({ at: A.createdAt }).from(A).where(and(eq(A.action, HANDLED), eq(A.targetId, ticketId))).orderBy(desc(A.createdAt)).limit(1);
  return r?.at ?? null;
}

/** The courier partner has this parcel's pickup / delivery / return problem and has not answered yet. */
async function withCourier(t: typeof T.$inferSelect): Promise<boolean> {
  if (!t.shipmentId || (t.care as TicketCare | null)?.on === "team") return false;
  const db = await getDb(), E = schema.partnerEscalations, X = schema.supportAgentMessages;
  const [e] = await db.select().from(E).where(and(eq(E.shipmentId, t.shipmentId), inArray(E.status, ["draft", "awaiting_reply", "replied"]))).orderBy(desc(E.createdAt)).limit(1);
  if (!e || e.status === "replied" || !COURIER_ISSUES.includes(e.issueType)) return false;
  if (e.status === "awaiting_reply" && e.lastSentAt) return true;
  // waits for the daily mail; while the mails are paused the partner knows nothing, so the owner still has to
  const { getAgentSettings } = await import("@/server/support-agent/agent");
  if ((await getAgentSettings()).partnerMails !== "digest") return false;
  const [held] = await db.select({ id: X.id }).from(X).where(and(eq(X.escalationId, e.id), eq(X.status, "held"))).limit(1);
  return !!held;
}

/**
 * Starts the mails for a ticket when a promise is open on it. `force`: only the team can go on (a person was asked for,
 * a voice message, a money decision), whatever the words of the answer were. Never throws.
 */
export async function watchPromise(ticketId: string, opts: { force?: boolean; now?: Date; maxAgeH?: number } = {}): Promise<boolean> {
  try {
    const db = await getDb(), now = opts.now ?? new Date();
    const [t] = await db.select().from(T).where(eq(T.id, ticketId));
    if (!t || t.status === "resolved" || t.status === "closed" || t.category === "wallet_recharge") return false;
    const [running] = await db.select({ id: J.id }).from(J).where(and(eq(J.queue, QUEUE), inArray(J.status, ["queued", "running"]), sql`${J.payload}->>'ticketId' = ${ticketId}`)).limit(1);
    if (running) return false;
    const msgs = await db.select().from(M).where(eq(M.ticketId, ticketId)).orderBy(asc(M.createdAt));
    const done = Math.max(msgs.filter(isAnswer).at(-1)?.createdAt.getTime() ?? 0, (await handledAt(ticketId))?.getTime() ?? 0);
    const open = msgs.filter((m) => m.createdAt.getTime() > done);
    let hit = open.find(isPromise);
    // "we received your ticket, our team is looking into it" and then nothing: the AI answer did not come
    if (!hit && !open.some((m) => automatic(m) && !isAck(m) && !isNotice(m))) hit = open.find((m) => isAck(m) && now.getTime() - m.createdAt.getTime() > 20 * MIN);
    if (hit && opts.maxAgeH && now.getTime() - hit.createdAt.getTime() > opts.maxAgeH * H) return false;
    const asked = msgs.filter((m) => m.authorKind === "customer").at(-1);
    if (!hit && !(opts.force && asked && asked.createdAt.getTime() > done)) return false;
    if (!opts.force && hit && !isAck(hit) && (await withCourier(t))) return false;
    const { enqueue } = await import("@/server/jobs/runner");
    const key = hit?.id ?? `care_${asked!.id}`;
    // a minute and a half: a mail about the same answer (upset, wants a person) that is just being written goes first
    await enqueue(QUEUE, { ticketId, key, since: (hit?.createdAt ?? now).toISOString(), start: now.toISOString(), step: 0 } satisfies PromiseJob, { dedupeKey: `${QUEUE}:${ticketId}:${key}:0`, runAt: new Date(now.getTime() + 90_000) });
    return true;
  } catch (e) { console.error("[owner promise]", ticketId, (e as Error).message); return false; }
}

/** Job "owner.promise": one mail (and phone alert), then the next reminder is planned. */
export async function promiseStep(p: PromiseJob, now = new Date()): Promise<string> {
  const db = await getDb(), since = new Date(p.since);
  const [t] = await db.select().from(T).where(eq(T.id, p.ticketId));
  if (!t || t.status === "resolved" || t.status === "closed") return "solved";
  const later = await db.select().from(M).where(and(eq(M.ticketId, p.ticketId), gt(M.createdAt, since)));
  if (later.some(isAnswer)) return "answered";
  const handled = await handledAt(p.ticketId);
  if (handled && handled > since) return "handled";

  // planned before the mail goes out: a mail server that hangs never ends the reminders
  const { enqueue } = await import("@/server/jobs/runner");
  await enqueue(QUEUE, { ...p, step: p.step + 1 }, { dedupeKey: `${QUEUE}:${p.ticketId}:${p.key}:${p.step + 1}`, runAt: nextReminder(new Date(p.start), p.step + 1, now) });
  if (p.step === 0) {
    // the mail about this same answer (upset, wants a person, team) has just gone: the reminders are enough
    const [just] = await db.select({ id: L.id }).from(L).where(and(eq(L.event, "owner_call"), eq(L.status, "sent"), like(L.dedupeKey, `owner\\_call:${p.ticketId.replace(/_/g, "\\_")}:%`), gt(L.createdAt, new Date(now.getTime() - 15 * MIN)))).limit(1);
    if (just) return "told already";
  }
  const { sendOwnerCall } = await import("@/server/owner-call");
  return sendOwnerCall({ reason: "promise", ticketId: p.ticketId, promise: { key: p.key, step: p.step, hours: Math.max(1, Math.round((now.getTime() - since.getTime()) / H)) } }, now);
}

/** Every 5 minutes: promises of the last three days whose mails never started. */
export async function sweepPromises(now = new Date()) {
  const db = await getDb();
  const open = await db.select({ id: T.id }).from(T).where(and(notInArray(T.status, ["resolved", "closed"]), ne(T.category, "wallet_recharge"), isNull(T.duplicateOf), gt(T.updatedAt, new Date(now.getTime() - 72 * H)))).limit(500);
  let n = 0;
  for (const t of open) if (await watchPromise(t.id, { now, maxAgeH: 72 })) n++;
  return n;
}

// ---- "Ho gaya" button in the mail: he spoke to the customer on the phone. Works without a login, for this ticket only.
const sign = (ticketId: string) => createHmac("sha256", process.env.APP_ENCRYPTION_KEY || "vishwaship-dev").update(`owner-promise:${ticketId}`).digest("base64url").slice(0, 32);
export const promiseDoneLink = (base: string, ticketId: string) => `${base}/api/public/owner-done/?t=${encodeURIComponent(ticketId)}&s=${sign(ticketId)}`;
export function promiseLinkOk(ticketId: string, s: string) {
  const a = Buffer.from(sign(ticketId)), b = Buffer.from(s);
  return a.length === b.length && timingSafeEqual(a, b);
}
export async function stopPromise(ticketId: string): Promise<string | null> {
  const db = await getDb();
  const [t] = await db.select({ number: T.number, orgId: T.orgId }).from(T).where(eq(T.id, ticketId));
  if (!t) return null;
  await audit({ actorKind: "system", orgId: t.orgId, action: HANDLED, targetType: "ticket", targetId: ticketId, details: { by: "button in the owner's mail" } });
  await db.update(J).set({ status: "done" }).where(and(eq(J.queue, QUEUE), eq(J.status, "queued"), sql`${J.payload}->>'ticketId' = ${ticketId}`));
  return t.number;
}
