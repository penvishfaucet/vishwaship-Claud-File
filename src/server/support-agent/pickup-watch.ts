import "server-only";
import { and, eq, gte, inArray, ne, notInArray, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { istClock } from "@/lib/pickup-guarantee";
import { type AgentSettings, CANCEL_BOT, PARTNERS, PICKUP_BOT, partnerLabel } from "@/lib/support-agent";
import { createComplaint, getAgentSettings, sendDraft, staffAlert } from "./agent";
import { type ShipmentFacts, shipmentFacts } from "./context";
import { istAt as at, PICKUP_FROM_HOUR as FROM_HOUR, pickupComplaintAt, PRE_PICKUP } from "./pickup-timing";

/**
 * Pickup watch (owner 2026-12-21): a booking still without a pickup scan after 8 hours is raised with the courier partner
 * by itself, and they are pushed until it is collected.
 *  - The 8 hours run from the booking, or from 9 AM of the pickup day when the courier is to come on a later day (booked in
 *    the evening, on Saturday night, or scheduled by the customer). Mails leave between 9 AM and 8 PM.
 *  - The courier is asked for fresh tracking first. One complaint per shipment: one already running is never repeated.
 *  - As soon as a pickup scan arrives the complaint and its ticket are closed, so no reminder goes out for a collected parcel.
 *  - Mailbox and email limits: at most PER_DAY complaints a day; the customer sees the ticket and a bell, without an email.
 */
const H = 3600_000;
const TO_HOUR = 20;
const LOOK_BACK_DAYS = 3, PER_RUN = 12, PER_DAY = 100;
/** India Post: the sender takes the parcel to the post office, nobody is to come. */
const WATCHED = PARTNERS.map((p) => p.key as string).filter((k) => k !== "indiapost");
const S = schema.shipments, E = schema.partnerEscalations, M = schema.supportAgentMessages, T = schema.tickets;

const istDay = (d: Date) => istClock(d).toISOString().slice(0, 10);

const stamp = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const date = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });

export function pickupMail(f: ShipmentFacts, now = new Date()) {
  const hours = Math.floor((now.getTime() - f.bookedAt.getTime()) / H);
  const facts = [
    `AWB: ${f.awb}${f.lrNumber && f.lrNumber !== f.awb ? ` (LR ${f.lrNumber})` : ""}`, `Courier: ${f.courier} (${f.service})`,
    `Order ID: ${f.orderNumber}${f.providerOrderRef ? ` · your order ref ${f.providerOrderRef}` : ""}`, `Booked on: ${stamp(f.bookedAt)}`,
    f.pickupDate ? `Pickup date: ${date(f.pickupDate)}${f.pickupRef ? ` · pickup request ${f.pickupRef}` : ""}` : null,
    f.pickupCity || f.pickupPincode ? `Pickup from: ${[f.pickupCity, f.pickupPincode].filter(Boolean).join(" ")}` : null,
  ].filter(Boolean).join("\n");
  return {
    subject: `URGENT: Pickup not done — AWB ${f.awb}`,
    body: ["Dear Team,", `AWB ${f.awb} was booked ${hours} hours ago and the tracking still shows no pickup scan.`, facts,
      "Please do the following today:\n1. Send the pickup executive to the pickup address and collect the parcel.\n2. Reply with the pickup time and the executive's name and contact number.\n3. If a pickup was attempted, share the attempt time and the reason it was not done.",
      "If the parcel has already been collected, please update the pickup scan. Our customer is waiting, so please treat this as a priority."].join("\n\n"),
  };
}

/** Collected (or the booking was cancelled): the complaint ends, unsent mails are dropped and the ticket we opened is solved. */
export async function closeCollected(now = new Date()) {
  const db = await getDb();
  const rows = await db.select({ e: E, status: S.status, booking: S.bookingStatus }).from(E).innerJoin(S, eq(S.id, E.shipmentId))
    .where(and(inArray(E.createdBy, [PICKUP_BOT, CANCEL_BOT]), inArray(E.status, ["draft", "awaiting_reply", "replied"]), or(notInArray(S.status, PRE_PICKUP), ne(S.bookingStatus, "confirmed")))).limit(200);
  for (const { e, status, booking } of rows) {
    const cancelled = status === "cancelled" || booking !== "confirmed";
    await db.update(E).set({ status: cancelled ? "closed" : "resolved", nextFollowUpAt: null, replySummary: e.replySummary ?? (cancelled ? "The booking was cancelled" : "Picked up"), updatedAt: now }).where(eq(E.id, e.id));
    await db.update(M).set({ status: "discarded" }).where(and(eq(M.escalationId, e.id), inArray(M.kind, ["partner_email", "partner_update", "partner_followup"]), inArray(M.status, ["draft", "failed", "held"])));
    await audit({ actorKind: "system", action: "support_agent.pickup_watch_closed", targetType: "partner_escalation", targetId: e.id, details: { awb: e.awb, status } });
    if (!e.ticketId) continue;
    // only the ticket this watch opened, and only while the customer has not written on it: their own question needs its own answer
    const [t] = await db.select({ id: T.id, status: T.status, idem: T.idemKey }).from(T).where(eq(T.id, e.ticketId));
    if (!t || t.idem !== `esc_${e.id}`.slice(0, 64) || t.status === "resolved" || t.status === "closed") continue;
    const [spoke] = await db.select({ id: schema.ticketMessages.id }).from(schema.ticketMessages).where(and(eq(schema.ticketMessages.ticketId, t.id), eq(schema.ticketMessages.authorKind, "customer"))).limit(1);
    if (spoke) continue;
    const { addMessage } = await import("@/server/support/tickets");
    const cancelAsked = e.createdBy === CANCEL_BOT;
    await addMessage({ ticketId: t.id, userId: e.createdBy, authorKind: "staff", status: "resolved", clientId: `picked_${e.id}`.slice(0, 64),
      body: cancelAsked ? (cancelled ? `Your shipment AWB ${e.awb} is cancelled and the shipping charge has been refunded to your wallet.` : `The courier collected AWB ${e.awb} before it could be cancelled, so it is on its way. If you want it back, please ask for a return (RTO).`)
        : cancelled ? `This booking (AWB ${e.awb}) was cancelled, so we have closed the pickup complaint.` : `Good news: the courier has picked up your shipment AWB ${e.awb}. This complaint is now solved.` });
  }
  return rows.length;
}

async function due(now: Date, limit: number) {
  const db = await getDb();
  const rows = await db.select({ id: S.id, createdAt: S.createdAt, pickupDate: S.pickupDate }).from(S)
    .where(and(eq(S.bookingStatus, "confirmed"), inArray(S.status, PRE_PICKUP), sql`${S.awb} is not null`, sql`not exists (select 1 from orders o where o.id = ${S.orderId} and o.meta->'cancelRequest' is not null)`, inArray(S.provider, WATCHED), gte(S.createdAt, new Date(now.getTime() - 30 * 24 * H)),
      sql`not exists (select 1 from partner_escalations e where e.shipment_id = ${S.id} and (e.issue_type = 'pickup_delayed' or e.status in ('draft', 'awaiting_reply', 'replied')))`,
      sql`not exists (select 1 from courier_tickets c where c.shipment_id = ${S.id} and c.status = 'open' and c.issue in ('pickup_not_done', 'pickup_not_updated'))`)).orderBy(S.createdAt);
  return rows.filter((s) => { const d = pickupComplaintAt(s).getTime(); return d <= now.getTime() && d > now.getTime() - LOOK_BACK_DAYS * 24 * H; }).slice(0, limit);
}

/** Every 10 minutes. */
export async function sweepPickupWatch(now = new Date(), budgetMs = 50_000) {
  const out = { closed: 0, sent: 0, waiting: 0, failed: 0, held: 0 };
  const settings: AgentSettings = await getAgentSettings();
  if (!settings.enabled) return out;
  out.closed = await closeCollected(now);
  const hour = istClock(now).getUTCHours();
  if (!settings.pickupWatch || hour < FROM_HOUR || hour >= TO_HOUR) return out;

  const db = await getDb(), start = Date.now(), today = istDay(now);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(E).where(and(eq(E.createdBy, PICKUP_BOT), gte(E.createdAt, at(today, 0))));
  const left = PER_DAY - Number(n);
  const list = await due(now, PER_RUN);
  if (list.length && left <= 0) {
    const title = `Pickup complaints: ${PER_DAY} raised on ${today}, the daily limit. The rest go out tomorrow`;
    const [told] = await db.select({ id: schema.staffAlerts.id }).from(schema.staffAlerts).where(eq(schema.staffAlerts.title, title)).limit(1);
    if (!told) await staffAlert(title);
    return out;
  }
  const byHand = new Map<string, number>();
  for (const s of list.slice(0, left)) {
    if (Date.now() - start > budgetMs) break;
    const f = await shipmentFacts(s.id, { refresh: true }); // a late scan: it may have been collected after all
    if (!f || f.bookingStatus !== "confirmed" || !PRE_PICKUP.includes(f.status)) continue;
    const c = await createComplaint({ shipmentId: s.id, issueType: "pickup_delayed", by: PICKUP_BOT, draft: pickupMail(f, now), useAi: false });
    if (!c.ok) continue;
    const [m] = await db.select({ to: M.toEmails }).from(M).where(eq(M.id, c.messageId));
    if (settings.mode !== "auto" || !(m.to as string[]).length) { out.waiting++; byHand.set(f.provider, (byHand.get(f.provider) ?? 0) + 1); continue; }
    const r = await sendDraft(c.messageId, {}, PICKUP_BOT);
    if (!r.ok && r.held) { out.held++; continue; } // recorded: partner mails are paused, or it goes with the daily mail
    if (!r.ok) { out.failed++; console.error("[pickup watch]", f.awb, r.message); break; } // the mailbox is blocked: failed mails are sent again by retryFailedMails
    out.sent++;
    // the first reminder goes the next morning at 10, later ones after the usual hours
    await db.update(E).set({ nextFollowUpAt: new Date(at(today, 10).getTime() + 24 * H) }).where(eq(E.id, c.escalationId));
  }
  for (const [provider, count] of byHand) await staffAlert(`${count} parcel${count === 1 ? "" : "s"} not picked up (${partnerLabel(provider)}): ${settings.mode === "auto" ? "raise in their panel, see To approve" : "approve the complaint"}`);
  return out;
}
