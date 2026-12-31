import "server-only";
import { randomBytes } from "node:crypto";
import { and, desc, eq, gte, inArray, isNull, like, notInArray, or } from "drizzle-orm";
import { ownerCopies, parseEmails, partnerLabel } from "@/lib/support-agent";
import { isSupportBox, SUPPORT_BOX_KEYS, type SupportBox, supportBox } from "@/lib/support-boxes";
import { type ShareData, shareLine, type SharePartner, type ShareRow, shareSkip } from "@/lib/support-share";
import { audit } from "@/server/audit";
import { xlsxBook } from "@/server/cod/statement";
import { getDb, schema } from "@/server/db/client";
import { accountLines, getAgentSettings, partnerMailbox, recipientsFor } from "@/server/support-agent/agent";
import { newMessageId, sendFromMailbox } from "@/server/support-agent/mailbox";
import { pickupComplaintAt } from "@/server/support-agent/pickup-timing";
import { newId } from "@/server/util/ids";
import { scopeOf, type SupportActor } from "./boxes";

/**
 * Support Chat → "Send to partner" (owner 2026-12-31): our team takes the open AWBs of a box, per courier partner, and sends
 * them by hand: copied, on WhatsApp, as Excel, or as a mail from here. The automatic daily mails go on as before.
 * A mail from here carries the same reference as a daily mail, so the partner's answer finds its tickets the same way.
 */
const T = schema.tickets, S = schema.shipments, O = schema.orders, M = schema.supportAgentMessages, E = schema.partnerEscalations;
export type ShareBox = SupportBox | "all";
export const isShareBox = (v: unknown): v is ShareBox => v === "all" || isSupportBox(v);
const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");

async function openRows(a: SupportActor, box: ShareBox, now: Date) {
  const db = await getDb();
  const rows = await db.select({ t: T, s: S, o: O, business: schema.orgs.businessName }).from(T).innerJoin(schema.orgs, eq(schema.orgs.id, T.orgId))
    // an older ticket may carry only the AWB
    .leftJoin(S, or(eq(S.id, T.shipmentId), and(isNull(T.shipmentId), eq(S.awb, T.awb), eq(S.orgId, T.orgId)))).leftJoin(O, eq(O.id, S.orderId))
    .where(and(notInArray(T.status, ["resolved", "closed"]), scopeOf(a), box === "all" ? undefined : box === "other" ? or(eq(T.box, "other"), isNull(T.box)) : eq(T.box, box)))
    .orderBy(T.createdAt);
  const out = new Map<string, ShareRow>();
  let without = 0;
  for (const { t, s, o, business } of rows) {
    if (!s?.awb || !o) { without++; continue; }
    const b: SupportBox = isSupportBox(t.box) ? t.box : "other", key = `${b}:${s.id}`;
    if (out.has(key)) continue; // two tickets on one parcel: one line, the oldest
    const to = (o.consignee ?? {}) as Record<string, unknown>, from = (o.pickupSnapshot ?? {}) as Record<string, unknown>;
    const early = b === "pickup" && now < pickupComplaintAt({ createdAt: s.createdAt, pickupDate: s.pickupDate });
    out.set(key, {
      ticketId: t.id, number: t.number, box: b, provider: s.provider, partner: partnerLabel(s.provider), awb: s.awb, courier: s.carrierName, orderNumber: o.orderNumber, partnerRef: s.providerOrderRef,
      business: business ?? "", status: s.status, bookedAt: s.createdAt.toISOString(), /* a ticket can be older than its parcel (booked again): never more days than since the booking */
      daysOpen: Math.max(0, Math.floor((now.getTime() - Math.max(t.createdAt.getTime(), s.createdAt.getTime())) / 86_400_000)),
      pickup: [str(from.city), str(from.pincode ?? from.pin)].filter(Boolean).join(" "), city: str(to.city), pincode: str(to.pincode), location: s.lastLocation,
      skip: s.bookingStatus === "cancelled" ? "Cancelled" : shareSkip(b, s.status) ?? (early ? "Pickup not due yet" : null),
    });
  }
  const at = (r: ShareRow) => SUPPORT_BOX_KEYS.indexOf(r.box);
  return { rows: [...out.values()].sort((x, y) => at(x) - at(y) || y.daysOpen - x.daysOpen), without };
}

/** A person given only some boxes copies and shares his AWBs; mails to partners are for the ticket team. */
const mayMail = (a: SupportActor) => !a.only && a.canWrite;

export async function shareData(a: SupportActor, box: ShareBox, now = new Date()): Promise<ShareData> {
  const { rows, without } = await openRows(a, box, now), mail = mayMail(a);
  const s = await getAgentSettings(), mailbox = mail ? await partnerMailbox(s) : null;
  const count = (k: string) => rows.filter((r) => r.provider === k).length;
  const day = new Date(Math.floor((now.getTime() + 330 * 60_000) / 86_400_000) * 86_400_000 - 330 * 60_000);
  const partners: SharePartner[] = [];
  for (const key of [...new Set(rows.map((r) => r.provider))].sort((x, y) => count(y) - count(x))) {
    const p: SharePartner = { key, label: partnerLabel(key), to: [], cc: [], account: null, mailedAt: null };
    if (mail) {
      const r = await routeOf(key, rows);
      const [last] = await (await getDb()).select({ at: M.sentAt }).from(M).where(and(like(M.dedupeKey, `share:${box}:${key}:%`), eq(M.status, "sent"), gte(M.sentAt, day))).orderBy(desc(M.sentAt)).limit(1);
      Object.assign(p, { to: r.to, cc: [...r.cc, ...ownerCopies(s, [mailbox?.email, ...r.to, ...r.cc])], account: accountLines(key, s), mailedAt: last?.at?.toISOString() ?? null });
    }
    partners.push(p);
  }
  return { rows, partners, without, canMail: mail, from: mailbox?.email ?? null, signature: s.signature };
}
async function routeOf(provider: string, rows: ShareRow[]) {
  const all = await recipientsFor(provider, null);
  if (all.to.length) return all;
  // saved only per courier: right when every parcel here goes with the same one
  const db = await getDb();
  const codes = await db.selectDistinct({ c: S.carrierCode }).from(S).where(and(eq(S.provider, provider), inArray(S.awb, rows.filter((r) => r.provider === provider).map((r) => r.awb))));
  return codes.length === 1 ? recipientsFor(provider, codes[0].c) : all;
}

async function chosen(a: SupportActor, q: { box: ShareBox; provider?: string | null; awbs?: string[] | null }, now: Date) {
  const { rows } = await openRows(a, q.box, now);
  return rows.filter((r) => (!q.provider || r.provider === q.provider) && (!q.awbs || q.awbs.includes(r.awb)));
}

const nice = (s: string) => (s.startsWith("rto") ? `RTO ${s.slice(3)}` : s).replace(/_/g, " ").replace(/\s+/g, " ").trim().replace(/^\w/, (c) => c.toUpperCase());
const HEAD = ["AWB", "Courier", "Problem", "Order number", "Your reference", "Booked on", "Current status", "Last location", "Pickup from", "Deliver to", "PIN code", "Days open"];
/** One sheet per courier partner. It goes to the partner: no customer name, no price. */
const book = (rows: ShareRow[]) => xlsxBook([...new Set(rows.map((r) => r.provider))].map((p) => ({
  name: partnerLabel(p), headers: HEAD, text: [0, 3, 4, 10], widths: [22, 20, 28, 18, 20, 14, 20, 24, 22, 20, 11, 11],
  rows: rows.filter((r) => r.provider === p).map((r) => [r.awb, r.courier, supportBox(r.box).label, r.orderNumber, r.partnerRef,
    new Date(r.bookedAt).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" }), nice(r.status), r.location, r.pickup, r.city, r.pincode, r.daysOpen]),
})));
const fileName = (q: { box: ShareBox; provider?: string | null }, now: Date) =>
  `vishwaship-${q.box}-${q.provider ?? "all-partners"}-${new Date(now.getTime() + 330 * 60_000).toISOString().slice(0, 10)}.xlsx`.replace(/_/g, "-");

export async function shareExcel(a: SupportActor, q: { box: ShareBox; provider?: string | null; awbs?: string[] | null }, now = new Date()) {
  const rows = await chosen(a, q, now);
  return rows.length ? { name: fileName(q, now), data: await book(rows) } : null;
}

const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export type ShareMail = { cid: string; box: ShareBox; provider: string; awbs: string[]; to: string; cc: string; subject: string; body: string };
export async function shareMail(a: SupportActor, q: ShareMail, now = new Date()): Promise<{ ok: true; count: number } | { ok: false; error: string }> {
  if (!mayMail(a)) return { ok: false, error: "Only the ticket team can send mails to partners" };
  const to = parseEmails(q.to), cc = parseEmails(q.cc).filter((e) => !to.includes(e));
  if (!to.length) return { ok: false, error: "Write the partner's email address first" };
  const rows = await chosen(a, q, now);
  if (!rows.length) return { ok: false, error: "These tickets are not open any more. Close this window and open it again." };
  const s = await getAgentSettings(), mailbox = await partnerMailbox(s);
  if (!mailbox) return { ok: false, error: "No mailbox is connected. Connect one in Support Agent, Settings." };

  const db = await getDb(), id = newId("sam"), dedupeKey = `share:${q.box}:${q.provider}:${q.cid}`;
  const ref = `VSD-${[...randomBytes(6)].map((b) => ALPHA[b % ALPHA.length]).join("")}`, messageId = newMessageId(mailbox.email, ref);
  const subject = `${q.subject.replace(/[\r\n]+/g, " ").trim()} [${ref}]`, body = `Ref ${ref}\n\n${q.body.trim()}`;
  // the owner's copies are on every partner mail, also when somebody took them out here (rule 2026-12-22)
  const copies = ownerCopies(s, [mailbox.email, ...to, ...cc]);
  const mine = await db.insert(M).values({ id, kind: "partner_digest", language: "English", dedupeKey, status: "sending", toEmails: to, ccEmails: [...cc, ...copies], subject, body, mailboxId: mailbox.id, fromEmail: mailbox.email, messageId,
    aiNote: `${partnerLabel(q.provider)} (${q.box === "all" ? "All issues" : supportBox(q.box).label}): ${rows.length} shipment(s), sent by ${a.name}`, createdBy: a.userId, approvedBy: a.userId }).onConflictDoNothing().returning({ id: M.id });
  if (!mine.length) {
    // the same click again (slow network): never a second mail
    const [was] = await db.select({ status: M.status, error: M.error }).from(M).where(eq(M.dedupeKey, dedupeKey));
    return was?.status === "sent" ? { ok: true, count: rows.length } : { ok: false, error: was?.error ?? "This mail is still being sent. Check the Sent folder before you try again." };
  }
  const r = await sendFromMailbox(mailbox, { to, cc: [...cc, ...copies], subject, text: body, messageId, attachments: [{ filename: fileName(q, now), content: Buffer.from(await book(rows)) }] });
  if (!r.ok) { await db.update(M).set({ status: "failed", error: r.error }).where(eq(M.id, id)); return { ok: false, error: r.error }; }
  await db.update(M).set({ status: "sent", sentAt: new Date() }).where(eq(M.id, id));
  try {
    // running complaints on these parcels: the answer reaches their tickets (support-agent/digest.ts, handleDigestReply)
    const open = await db.select().from(E).where(and(eq(E.provider, q.provider), inArray(E.awb, rows.map((x) => x.awb)), inArray(E.status, ["draft", "awaiting_reply", "replied"])));
    for (const e of open) await db.insert(M).values({ id: newId("sam"), kind: "partner_followup", escalationId: e.id, ticketId: e.ticketId, subject: e.subject, language: "English", issueType: e.issueType, status: "sent", sentAt: new Date(),
      body: shareLine(rows.find((x) => x.awb === e.awb)!), toEmails: to, ccEmails: cc, mailboxId: mailbox.id, fromEmail: mailbox.email, dedupeKey: `vsd:${id}:${e.id}`, createdBy: a.userId, approvedBy: a.userId }).onConflictDoNothing();
    await audit({ actorUserId: a.userId, actorKind: "staff", action: "support.partner_mail_sent", targetType: "support_agent_message", targetId: id, details: { partner: q.provider, box: q.box, awbs: rows.map((x) => x.awb), to, cc, copies } });
  } catch (e) { console.error("[support share] record", (e as Error).message); } // the mail has left: never "not sent"
  return { ok: true, count: rows.length };
}
