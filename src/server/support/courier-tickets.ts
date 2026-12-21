import "server-only";
import { and, count, desc, eq, ilike, inArray, ne, or, type SQL } from "drizzle-orm";
import { audit } from "@/server/audit";
import { PARTNER_NAME, partnerName } from "@/server/admin/awb-lookup";
import { isEmail } from "@/server/client-email";
import { getDb, schema } from "@/server/db/client";
import { getPrivate, newKey, putPrivate } from "@/server/storage";
import { newId } from "@/server/util/ids";
import { FILE_LIMITS, type TicketAttachment } from "@/lib/support";
import {
  COURIER_FILES_MAX, COURIER_FILES_TOTAL, COURIER_ISSUE_KEYS, COURIER_NOTE_MAX, type CourierSend, courierIssueLabel,
} from "@/lib/courier-tickets";
import { TicketError, isUnique, sniffTicketFile } from "./tickets";

/**
 * Courier Tickets — Admin raises a ticket WITH the booking partner about one AWB.
 * None of the partners (Velocity, Shipmozo, Delhivery B2B/B2C, Shiprocket, Shipora X, Shypfy) offers a ticket
 * API, so the ticket is e-mailed to that partner's support address (saved once per partner) with the proof files
 * attached. Staff can send a reminder, note the partner's own ticket number and close it.
 */

// ------------------------------------------------------------------ partner e-mail addresses

const KEY = "courier_ticket_mail";
export type PartnerMail = { to: string[]; cc: string[] };
export type PartnerMailMap = Record<string, PartnerMail>;

const list = (v: unknown) => (Array.isArray(v) ? v : String(v ?? "").split(/[\s,;]+/)).map((x) => String(x).trim().toLowerCase()).filter(Boolean);

export async function partnerMailSettings(): Promise<PartnerMailMap> {
  const db = await getDb();
  const [r] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  const raw = (r?.value ?? {}) as Record<string, Partial<PartnerMail>>;
  const out: PartnerMailMap = {};
  for (const [p, v] of Object.entries(raw)) out[p] = { to: list(v?.to).filter(isEmail), cc: list(v?.cc).filter(isEmail) };
  return out;
}

/** Booking partners staff can raise tickets with: every shipping account in use, plus any with a saved address. */
export async function ticketPartners(): Promise<Array<{ provider: string; name: string }>> {
  const db = await getDb();
  const rows = await db.selectDistinct({ a: schema.providerAccounts.adapter }).from(schema.providerAccounts)
    .where(and(eq(schema.providerAccounts.category, "shipping"), ne(schema.providerAccounts.status, "archived")));
  const keys = new Set([...rows.map((r) => r.a), ...Object.keys(await partnerMailSettings())]);
  keys.delete("demo");
  return [...keys].map((provider) => ({ provider, name: PARTNER_NAME[provider] ?? provider })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function savePartnerMail(input: { provider: string; to: string; cc: string }, actorUserId: string): Promise<{ ok: boolean; message: string }> {
  const provider = input.provider.trim();
  if (!/^[a-z0-9_]{2,40}$/.test(provider)) return { ok: false, message: "Unknown partner" };
  const to = list(input.to), cc = list(input.cc);
  const bad = [...to, ...cc].filter((x) => !isEmail(x));
  if (bad.length) return { ok: false, message: `Not an email address: ${bad.join(", ")}` };
  if (to.length + cc.length > 10) return { ok: false, message: "At most 10 addresses" };
  const cur = await partnerMailSettings();
  if (to.length) cur[provider] = { to, cc }; else delete cur[provider];
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: KEY, value: cur }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: cur, updatedAt: new Date() } });
  await audit({ actorUserId, actorKind: "staff", action: "courier_ticket.mail_saved", targetType: "setting", targetId: `${KEY}:${provider}`, details: { to: to.length, cc: cc.length } });
  return { ok: true, message: to.length ? "Saved" : "Removed" };
}

// ------------------------------------------------------------------ e-mail text

type Place = { city?: unknown; state?: unknown } | null | undefined;
const place = (p: Place) => [p?.city, p?.state].filter((x) => typeof x === "string" && x.trim()).map((x) => String(x).trim()).join(", ") || "—";

/** The values filled into the "courier_ticket" e-mail. Pure, so it is tested without a database. */
export function courierTicketVars(a: {
  ticketId: string; number: string; partner: string; issue: string; awb: string | null; lrNumber?: string | null; courier: string;
  pickup: Place; delivery: Place; note: string; partnerRef?: string | null; reminder: boolean; account?: string | null;
}): Record<string, string> {
  const lines = [a.note.trim()];
  if (a.awb && a.lrNumber && a.lrNumber !== a.awb) lines.push(`LR number: ${a.lrNumber}`);
  if (a.reminder && a.partnerRef) lines.push(`Your ticket number: ${a.partnerRef}`);
  if (a.account) lines.push(a.account);
  return {
    ticket_id: a.ticketId, ticket_number: a.number, partner_name: a.partner, issue: courierIssueLabel(a.issue),
    awb_number: a.awb ?? a.lrNumber ?? "—", courier_name: a.courier, pickup_place: place(a.pickup), delivery_place: place(a.delivery),
    details: lines.filter(Boolean).join("\n"), prefix: a.reminder ? "Reminder: " : "",
  };
}

/** Proof files of a ticket as e-mail attachments (also used when Admin → Email Logs retries the e-mail). */
export async function courierTicketAttachments(ticketId: string) {
  const db = await getDb();
  const [t] = await db.select({ a: schema.courierTickets.attachments }).from(schema.courierTickets).where(eq(schema.courierTickets.id, ticketId));
  const files = (t?.a as TicketAttachment[] | undefined) ?? [];
  const out: Array<{ filename: string; content: string }> = [];
  for (const f of files) {
    try { out.push({ filename: f.name, content: (await getPrivate(f.key)).toString("base64") }); } catch (e) { console.error("[courier-ticket] attachment", f.key, (e as Error).message); }
  }
  return out;
}

// ------------------------------------------------------------------ create / send

async function storeProof(ticketId: string, files: File[]): Promise<TicketAttachment[]> {
  if (files.length > COURIER_FILES_MAX) throw new TicketError(400, `Attach at most ${COURIER_FILES_MAX} files.`);
  if (files.reduce((t, f) => t + f.size, 0) > COURIER_FILES_TOTAL) throw new TicketError(413, `All files together can be up to ${COURIER_FILES_TOTAL / 1024 / 1024} MB.`);
  const out: TicketAttachment[] = [];
  for (const file of files) {
    const buf = Buffer.from(await file.arrayBuffer());
    const t = sniffTicketFile(buf, file.name);
    if (!t) throw new TicketError(415, `“${file.name}” is not allowed. Use an image, audio, video, PDF, Word, Excel, CSV or text file.`);
    if (buf.length > FILE_LIMITS[t.kind]) throw new TicketError(413, `“${file.name}” is too big: ${t.kind} files can be up to ${FILE_LIMITS[t.kind] / 1024 / 1024} MB.`);
    const key = newKey(`courier-tickets/${ticketId.replace(/[^a-z0-9_-]/gi, "")}`.toLowerCase(), t.ext);
    await putPrivate(key, buf);
    out.push({ key, name: (file.name || `proof.${t.ext}`).replace(/[^\w.\- ()]/g, "_").slice(0, 120), mime: t.mime, size: buf.length, kind: t.kind });
  }
  return out;
}

/**
 * Raise a courier ticket for one shipment and e-mail it to the booking partner straight away.
 * The ticket is kept even when the e-mail fails (the error shows on the ticket and "Send again" retries).
 */
export async function createCourierTicket(a: { shipmentId: string; issue: string; note: string; files: File[]; userId: string }) {
  if (!(COURIER_ISSUE_KEYS as string[]).includes(a.issue)) throw new TicketError(400, "Pick the issue.");
  const note = a.note.trim();
  if (note.length > COURIER_NOTE_MAX) throw new TicketError(400, `Note can be up to ${COURIER_NOTE_MAX} characters.`);
  if (a.issue === "other" && !note) throw new TicketError(400, "Write a short note for “Other”.");
  const db = await getDb();
  const [row] = await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(eq(schema.shipments.id, a.shipmentId));
  if (!row) throw new TicketError(404, "Shipment not found.");
  const { s, o } = row;
  if (s.provider === "demo") throw new TicketError(400, "This is a demo shipment — there is no courier partner to write to.");
  const mail = (await partnerMailSettings())[s.provider];
  const partner = partnerName(s.provider, o.mode);
  if (!mail?.to.length) throw new TicketError(400, `Save ${PARTNER_NAME[s.provider] ?? s.provider}'s support e-mail first (Admin → Courier Tickets → Partner e-mails).`);

  const id = newId("ctk");
  const attachments = await storeProof(id, a.files);
  const [{ n }] = await db.select({ n: count() }).from(schema.courierTickets);
  let number = "";
  for (let i = 0; i < 5; i++) {
    number = `CT${1001 + Number(n) + i}`;
    try {
      await db.insert(schema.courierTickets).values({ id, number, shipmentId: s.id, orgId: s.orgId, provider: s.provider, partnerName: partner, awb: s.awb ?? s.lrNumber, issue: a.issue, note, attachments, createdBy: a.userId });
      break;
    } catch (e) {
      if (!isUnique(e) || i === 4) throw e;
    }
  }
  await audit({ actorUserId: a.userId, actorKind: "staff", orgId: s.orgId, action: "courier_ticket.create", targetType: "courier_ticket", targetId: id, details: { provider: s.provider, issue: a.issue, files: attachments.length } });
  const sent = await sendCourierTicket(id, "new", a.userId);
  return { id, number, partner, ...sent };
}

/** E-mail the ticket (first time, again after a failure, or as a reminder) to the partner's saved addresses. */
export async function sendCourierTicket(id: string, kind: "new" | "reminder", actorUserId: string): Promise<{ ok: boolean; message: string }> {
  const db = await getDb();
  const [row] = await db.select({ t: schema.courierTickets, s: schema.shipments, o: schema.orders }).from(schema.courierTickets)
    .innerJoin(schema.shipments, eq(schema.shipments.id, schema.courierTickets.shipmentId))
    .innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(eq(schema.courierTickets.id, id));
  if (!row) return { ok: false, message: "Ticket not found" };
  const { t, s, o } = row;
  if (t.status === "closed") return { ok: false, message: "This ticket is closed — reopen it first" };
  const mail = (await partnerMailSettings())[t.provider];
  if (!mail?.to.length) return { ok: false, message: `Save ${PARTNER_NAME[t.provider] ?? t.provider}'s support e-mail first` };
  const sends = (t.sends as CourierSend[]) ?? [];
  const reminder = kind === "reminder" && sends.length > 0;
  const { accountLines, getAgentSettings } = await import("@/server/support-agent/agent");
  const vars = courierTicketVars({
    ticketId: t.id, number: t.number, partner: t.partnerName, issue: t.issue, awb: s.awb, lrNumber: s.lrNumber, courier: s.carrierName,
    pickup: o.pickupSnapshot as Place, delivery: o.consignee as Place, note: t.note, partnerRef: t.partnerRef, reminder, account: accountLines(t.provider, await getAgentSettings()),
  });
  const attachments = await courierTicketAttachments(t.id);
  const { sendEmail } = await import("@/server/email/service");
  const sent: string[] = [], failed: string[] = [];
  const stamp = Date.now();
  for (const to of [...mail.to, ...mail.cc]) {
    const r = await sendEmail({ event: "courier_ticket", to, toKind: "courier", orgId: t.orgId, shipmentId: s.id, dedupeKey: `courier_ticket:${t.id}:${to}:${stamp}`, vars, ignoreRule: true, attachments });
    (r.status === "sent" ? sent : failed).push(r.status === "sent" ? to : `${to} (${r.error ?? r.status})`);
  }
  const now = new Date();
  const lastError = sent.length ? (failed.length ? `Failed: ${failed.join("; ")}` : null) : `Not sent: ${failed.join("; ")}`.slice(0, 500);
  await db.update(schema.courierTickets).set({
    sends: sent.length ? [...sends, { at: now.toISOString(), to: sent, kind: reminder ? "reminder" : "new", by: actorUserId }] : sends,
    lastError, updatedAt: now,
  }).where(eq(schema.courierTickets.id, id));
  await audit({ actorUserId, actorKind: "staff", orgId: t.orgId, action: `courier_ticket.${reminder ? "reminder" : "sent"}`, targetType: "courier_ticket", targetId: id, details: { to: sent.length, failed: failed.length } });
  if (!sent.length) return { ok: false, message: lastError ?? "Not sent" };
  return { ok: true, message: `${reminder ? "Reminder sent" : "Sent"} to ${t.partnerName} (${sent.join(", ")})${failed.length ? ` · failed: ${failed.join("; ")}` : ""}` };
}

/** Staff note the partner's own ticket number, or close / reopen the ticket. */
export async function updateCourierTicket(id: string, patch: { status?: "open" | "closed"; partnerRef?: string }, actorUserId: string) {
  const db = await getDb();
  const [t] = await db.select().from(schema.courierTickets).where(eq(schema.courierTickets.id, id));
  if (!t) throw new TicketError(404, "Ticket not found.");
  const set: Partial<typeof schema.courierTickets.$inferInsert> = { updatedAt: new Date() };
  if (patch.partnerRef !== undefined) set.partnerRef = patch.partnerRef.trim().slice(0, 60) || null;
  if (patch.status) { set.status = patch.status; set.closedAt = patch.status === "closed" ? new Date() : null; }
  await db.update(schema.courierTickets).set(set).where(eq(schema.courierTickets.id, id));
  await audit({ actorUserId, actorKind: "staff", orgId: t.orgId, action: "courier_ticket.update", targetType: "courier_ticket", targetId: id, details: { status: patch.status ?? null, partnerRef: patch.partnerRef !== undefined } });
}

// ------------------------------------------------------------------ lists

export type CourierTicketRow = typeof schema.courierTickets.$inferSelect & { clientName: string; carrierName: string; shipmentStatus: string };

export async function listCourierTickets(f: { status?: "open" | "closed" | "all"; provider?: string; q?: string; shipmentId?: string; limit?: number } = {}): Promise<CourierTicketRow[]> {
  const db = await getDb();
  const T = schema.courierTickets;
  const conds: SQL[] = [];
  if (f.status && f.status !== "all") conds.push(eq(T.status, f.status));
  if (f.provider) conds.push(eq(T.provider, f.provider));
  if (f.shipmentId) conds.push(eq(T.shipmentId, f.shipmentId));
  const q = (f.q ?? "").trim().replace(/^#/, "").replace(/[%_\\]/g, "").slice(0, 60);
  if (q) conds.push(or(ilike(T.awb, `%${q}%`), ilike(T.number, `%${q}%`), ilike(T.partnerRef, `%${q}%`), ilike(schema.orgs.businessName, `%${q}%`), eq(schema.orgs.merchantId, q))!);
  const rows = await db.select({ t: T, org: schema.orgs.businessName, orgName: schema.orgs.name, carrier: schema.shipments.carrierName, st: schema.shipments.status }).from(T)
    .innerJoin(schema.shipments, eq(schema.shipments.id, T.shipmentId)).innerJoin(schema.orgs, eq(schema.orgs.id, T.orgId))
    .where(conds.length ? and(...conds) : undefined).orderBy(desc(T.updatedAt)).limit(f.limit ?? 200);
  return rows.map((r) => ({ ...r.t, clientName: r.org ?? r.orgName, carrierName: r.carrier, shipmentStatus: r.st }));
}

/** Open tickets per partner (the page's summary chips and the sidebar badge). */
export async function openCourierTicketCounts(): Promise<Record<string, number>> {
  const db = await getDb();
  const rows = await db.select({ p: schema.courierTickets.provider, n: count() }).from(schema.courierTickets).where(eq(schema.courierTickets.status, "open")).groupBy(schema.courierTickets.provider);
  return Object.fromEntries(rows.map((r) => [r.p, Number(r.n)]));
}

/** Open courier tickets for these shipments (AWB search cards show "Courier ticket open"). */
export async function openTicketsFor(shipmentIds: string[]): Promise<Record<string, string>> {
  if (!shipmentIds.length) return {};
  const db = await getDb();
  const rows = await db.select({ s: schema.courierTickets.shipmentId, n: schema.courierTickets.number }).from(schema.courierTickets)
    .where(and(inArray(schema.courierTickets.shipmentId, shipmentIds), eq(schema.courierTickets.status, "open")));
  return Object.fromEntries(rows.map((r) => [r.s, r.n]));
}
