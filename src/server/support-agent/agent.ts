import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { and, asc, desc, eq, gt, gte, inArray, isNotNull, lte, ne, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { hideProviders } from "@/server/customer-safe";
import { queueOwnerCall } from "@/server/owner-call";
import { watchPromise } from "@/server/owner-promise";
import { boxOfIssue } from "@/lib/support-boxes";
import { setBox } from "@/server/support/boxes";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { categoryLabel, FILE_LIMITS, isVoiceNote, type TicketAttachment, type TicketCare } from "@/lib/support";
import { CHAT_CATEGORY } from "@/lib/support-chat";
import { AGENT_DEFAULTS, type AgentSettings, CATEGORY_ISSUE, EMAIL_RE, HELPDESK_SENDERS, PANEL_ONLY_RE, ISSUE_KEYS, CANCEL_BOT, NDR_BOT, PICKUP_BOT, HELD_NOTE, knownSender, mailWaits, type PartnerMails, type IssueType, issueEnglish, ownerCopies, parseEmails, partnerLabel, reminderLimit } from "@/lib/support-agent";
import { AgentAiError, type AiImage, aiReady, analyzeTicket, draftComplaint, readPartnerReply } from "./ai";
import { aiTyping } from "@/server/support/typing";
import { othersBrief, runningOthers } from "@/server/support/duplicates";
import { cancelNote, factSheet, findShipmentByAwb, guessIssue, recentShipments, type ShipmentFacts, shipmentFacts } from "./context";
import { pickupNotDue, pickupNote } from "./pickup-timing";
import { getMailbox, listMailboxes, type MailFile, newMessageId, readNewMail, sendFromMailbox, stripQuoted } from "./mailbox";

/**
 * AI support agent (Admin → Support Agent).
 *  - Customer ticket → Claude reads the ticket + the shipment's tracking → a reply in the customer's language and, when
 *    the courier must act, an English complaint mail to the courier partner's escalation team.
 *  - Owner's AWB complaint screen → Claude drafts the English mail; the owner edits and sends.
 *  - Partner mails go out from the owner's own mailbox (Gmail / SMTP). No courier partner (Shipmozo, Shiprocket,
 *    Velocity, Shipora X, Delhivery) documents a ticket API, so email is the channel; the [VSE-…] reference in the
 *    subject threads their replies, which are read from the same inbox. Follow-ups go out when they do not answer.
 *  - Mode "approve" (default): every outbound message waits as a draft for the owner. Mode "auto": sent at once.
 *  - A later customer message with news goes out on the same thread (partner_update), with the customer's files. What the
 *    partner asks for is asked from the customer on the ticket.
 *  - A partner without an e-mail address (tickets only in their own panel): the mail waits in "To approve"; staff raise it in
 *    the panel, press "Raised in partner's panel" and later paste the partner's answer, which reaches the customer the same way.
 *  - support_agent_messages keeps every draft, sent message and partner reply: the audit log.
 */

export const AGENT_USER = "system:support-agent";
const KEY = "support_agent";

// ------------------------------------------------------------------ settings

export async function getAgentSettings(): Promise<AgentSettings> {
  const db = await getDb();
  const [r] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  return { ...AGENT_DEFAULTS, ...((r?.value as Partial<AgentSettings>) ?? {}) };
}
export async function saveAgentSettings(v: Partial<AgentSettings>, by: string) {
  const cur = await getAgentSettings();
  const next: AgentSettings = {
    enabled: v.enabled ?? cur.enabled,
    mode: v.mode === "auto" || v.mode === "approve" ? v.mode : cur.mode,
    mailboxId: v.mailboxId === undefined ? cur.mailboxId : v.mailboxId || null,
    senderEmail: v.senderEmail === undefined ? cur.senderEmail : parseEmails(v.senderEmail)[0] ?? "",
    customerIds: Object.fromEntries(Object.entries(v.customerIds ?? cur.customerIds ?? {}).map(([k, c]) => [k.trim().toLowerCase(), c.replace(/\s+/g, " ").trim().slice(0, 80)]).filter(([k, c]) => /^[a-z0-9_]{2,40}$/.test(k) && c)),
    accountEmails: Object.fromEntries(Object.entries(v.accountEmails ?? cur.accountEmails ?? {}).map(([k, e]) => [k.trim().toLowerCase(), e.trim().toLowerCase()]).filter(([k, e]) => /^[a-z0-9_]{2,40}$/.test(k) && EMAIL_RE.test(e))),
    followUpHours: Math.min(168, Math.max(4, Math.round(Number(v.followUpHours ?? cur.followUpHours) || 24))),
    maxFollowUps: Math.min(5, Math.max(0, Math.round(Number(v.maxFollowUps ?? cur.maxFollowUps)))),
    signature: String(v.signature ?? cur.signature).slice(0, 600),
    customerAutoReply: v.customerAutoReply ?? cur.customerAutoReply,
    instantAck: v.instantAck ?? cur.instantAck,
    knowledge: String(v.knowledge ?? cur.knowledge).slice(0, 8000),
    teamEmails: v.teamEmails !== undefined ? parseEmails(v.teamEmails).slice(0, 10) : cur.teamEmails,
    copyEmails: v.copyEmails !== undefined ? parseEmails(v.copyEmails).slice(0, 5) : cur.copyEmails,
    copyReplies: v.copyReplies ?? cur.copyReplies,
    ownerCallEmails: v.ownerCallEmails !== undefined ? parseEmails(v.ownerCallEmails).slice(0, 3) : cur.ownerCallEmails,
    dailyDigest: v.dailyDigest ?? cur.dailyDigest,
    carry: v.carry ?? cur.carry,
    pickupWatch: v.pickupWatch ?? cur.pickupWatch,
    partnerMails: (["hold", "digest", "each"] as PartnerMails[]).find((x) => x === v.partnerMails) ?? cur.partnerMails,
    digestAt: /^([01]\d|2[0-3]):[0-5]\d$/.test(v.digestAt ?? "") ? v.digestAt! : cur.digestAt,
    urgentMails: v.urgentMails ?? cur.urgentMails,
    digestSince: cur.digestSince ?? null,
  };
  if (next.partnerMails === "digest" && cur.partnerMails !== "digest") next.digestSince = new Date().toISOString();
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: KEY, value: next }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: next, updatedAt: new Date() } });
  // back to one mail per issue: what waited does not leave in one burst, a person looks at it first
  if (next.partnerMails === "each" && cur.partnerMails !== "each") await db.update(schema.supportAgentMessages).set({ status: "draft" }).where(eq(schema.supportAgentMessages.status, "held"));
  await audit({ actorUserId: by, actorKind: "staff", action: "support_agent.settings", details: { partnerMails: next.partnerMails, digestAt: next.digestAt, urgentMails: next.urgentMails, enabled: next.enabled, mode: next.mode, mailbox: next.mailboxId, followUpHours: next.followUpHours, maxFollowUps: next.maxFollowUps } });
  return next;
}

// ------------------------------------------------------------------ escalation recipients

export async function listContacts() {
  const db = await getDb();
  return db.select().from(schema.escalationContacts).orderBy(asc(schema.escalationContacts.provider), asc(schema.escalationContacts.carrierCode));
}
export async function saveContact(a: { provider: string; carrierCode?: string; to: string | string[]; cc: string | string[]; note?: string }, by: string) {
  const provider = a.provider.trim().toLowerCase();
  if (!/^[a-z0-9_]{2,40}$/.test(provider)) return { ok: false as const, message: "Choose the courier partner" };
  const carrierCode = (a.carrierCode ?? "").trim().toLowerCase() || "*";
  if (carrierCode !== "*" && !/^[a-z0-9_-]{2,40}$/.test(carrierCode)) return { ok: false as const, message: "Courier code: letters, numbers, - and _ only (e.g. delhivery, bluedart)" };
  const to = parseEmails(a.to), cc = parseEmails(a.cc).filter((e) => !to.includes(e));
  if (!to.length) return { ok: false as const, message: "Add at least one valid “To” email address" };
  const db = await getDb();
  const values = { provider, carrierCode, toEmails: to, ccEmails: cc, note: (a.note ?? "").trim().slice(0, 300) || null, updatedBy: by, updatedAt: new Date() };
  await db.insert(schema.escalationContacts).values({ id: newId("esc"), ...values })
    .onConflictDoUpdate({ target: [schema.escalationContacts.provider, schema.escalationContacts.carrierCode], set: values });
  await audit({ actorUserId: by, actorKind: "staff", action: "support_agent.contact_saved", details: { provider, carrierCode, to, cc } });
  return { ok: true as const };
}
export async function deleteContact(id: string, by: string) {
  const db = await getDb();
  await db.delete(schema.escalationContacts).where(eq(schema.escalationContacts.id, id));
  await audit({ actorUserId: by, actorKind: "staff", action: "support_agent.contact_deleted", targetId: id });
}

/** To / CC for a shipment: the partner + courier row wins over the partner's "all couriers" row; CCs of both are kept. */
export async function recipientsFor(provider: string, carrierCode: string | null) {
  const db = await getDb();
  const rows = await db.select().from(schema.escalationContacts).where(eq(schema.escalationContacts.provider, provider));
  const exact = carrierCode ? rows.find((r) => r.carrierCode === carrierCode.toLowerCase()) : undefined;
  const all = rows.find((r) => r.carrierCode === "*");
  const to = parseEmails(((exact ?? all)?.toEmails as string[] | undefined) ?? []);
  if (!to.length) {
    // the address saved on Admin → Courier Tickets also counts, so it is entered only once
    const { partnerMailSettings } = await import("@/server/support/courier-tickets");
    const m = (await partnerMailSettings())[provider];
    if (m?.to.length) return { to: parseEmails(m.to), cc: parseEmails(m.cc).filter((e) => !m.to.includes(e)) };
  }
  const cc = parseEmails([...((exact?.ccEmails as string[] | undefined) ?? []), ...((all?.ccEmails as string[] | undefined) ?? [])]).filter((e) => !to.includes(e));
  return { to, cc };
}

/**
 * The mailbox every mail to a courier partner leaves from: the owner's chosen address once it is connected (and its test did not
 * fail); until then the fallback / default mailbox, so complaints never stop.
 */
export async function partnerMailbox(settings: AgentSettings) {
  const want = settings.senderEmail?.toLowerCase();
  const chosen = want ? (await listMailboxes()).find((m) => m.active && m.secretsEnc && m.lastTestOk !== false && m.email.toLowerCase() === want) : undefined;
  return chosen ?? (await getMailbox(settings.mailboxId));
}

/** "Our account with you": the account name / customer ID and registered email the partner finds our account by. Null when neither is saved. */
export function accountLines(provider: string, settings: AgentSettings): string | null {
  const email = settings.accountEmails?.[provider], id = settings.customerIds?.[provider];
  return [id ? `Our account name / customer ID: ${id}` : null, email ? `Our registered email ID: ${email}` : null].filter(Boolean).join("\n") || null;
}
const withAccount = (body: string, provider: string, settings: AgentSettings) => { const l = accountLines(provider, settings); return l && !body.includes(l) ? `${body.trim()}\n\n${l}` : body; };

/** Who the mail goes to and which of our mailboxes sends it. */
async function addressing(provider: string, carrierCode: string | null, settings: AgentSettings) {
  const { to, cc } = await recipientsFor(provider, carrierCode);
  return { to, cc, mailbox: await partnerMailbox(settings) };
}

// ------------------------------------------------------------------ helpers

const OPEN = ["draft", "awaiting_reply", "replied"];
const REF_RE = /\[?\bVSE-([A-Z0-9]{6})\b\]?/i;
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newRef = () => `VSE-${[...randomBytes(6)].map((b) => ALPHA[b % ALPHA.length]).join("")}`;
/** A helpdesk files a mail under the ticket named in the subject ("[#131922]"): our answer carries the number of their last mail. */
const withTheirTicket = (subject: string, theirs: string | null | undefined) => {
  const tag = /\[#\d{3,}\]/.exec(theirs ?? "")?.[0];
  return !tag || subject.includes(tag) ? subject : `Re: ${tag} ${subject.replace(/^(re:\s*)+/i, "").replace(/\[#\d{3,}\]\s*/g, "")}`;
};
const withRef = (subject: string, ref: string) => (subject.includes(ref) ? subject : `${subject.trim()} [${ref}]`).replace(/[\r\n]+/g, " ").slice(0, 200);
const isUnique = (e: unknown) => {
  const x = e as { code?: string; cause?: { code?: string }; message?: string };
  return x?.code === "23505" || x?.cause?.code === "23505" || /duplicate key|unique constraint/i.test(x?.message ?? "");
};
const withSignature = (body: string, sig: string) => (sig.trim() && !body.includes(sig.trim()) ? `${body.trim()}\n\n${sig.trim()}` : body.trim());

// ------------------------------------------------------------------ files

const MAIL_FILES_TOTAL = 10 * 1024 * 1024;
/**
 * The customer's files on this ticket that have not yet gone to the partner on this complaint (at most 10 MB in all).
 * `pictures`: the storage keys Claude cleared for the partner. A screenshot of our app shows our prices (and, when the owner
 * looks at a customer's account, cost and profit), so on the agent's own mails every other picture stays here.
 * null = a person raised it and checks the files before sending.
 */
async function customerFiles(ticketId: string | null | undefined, escalationId: string | null, pictures: string[] | null): Promise<TicketAttachment[]> {
  if (!ticketId) return [];
  const db = await getDb();
  const msgs = await db.select({ a: schema.ticketMessages.attachments }).from(schema.ticketMessages)
    .where(and(eq(schema.ticketMessages.ticketId, ticketId), eq(schema.ticketMessages.authorKind, "customer"))).orderBy(asc(schema.ticketMessages.createdAt));
  const gone = new Set<string>();
  if (escalationId) {
    const sent = await db.select({ a: schema.supportAgentMessages.attachments }).from(schema.supportAgentMessages)
      .where(and(eq(schema.supportAgentMessages.escalationId, escalationId), eq(schema.supportAgentMessages.direction, "out"), inArray(schema.supportAgentMessages.status, ["sent", "sending"])));
    for (const m of sent) for (const x of (m.a as TicketAttachment[]) ?? []) gone.add(x.key);
  }
  const out: TicketAttachment[] = [];
  let total = 0;
  for (const x of msgs.flatMap((m) => (m.a as TicketAttachment[]) ?? [])) {
    if (isVoiceNote(x)) continue; // spoken to us, not to the courier
    if (gone.has(x.key) || (pictures && x.kind === "image" && !pictures.includes(x.key)) || total + x.size > MAIL_FILES_TOTAL) continue;
    total += x.size; out.push(x);
  }
  return out;
}
export async function loadFiles(list: TicketAttachment[]): Promise<MailFile[]> {
  if (!list.length) return [];
  const { getPrivate } = await import("@/server/storage");
  return Promise.all(list.map(async (x) => ({ filename: x.name, content: await getPrivate(x.key) })));
}
/** The customer's newest pictures (screenshots, labels, damage), made small enough for Claude to read. One that cannot be read is skipped. */
async function customerPictures(msgs: Array<{ authorKind: string; attachments: unknown }>, max = 5): Promise<Array<AiImage & { key: string }>> {
  const list = msgs.filter((m) => m.authorKind === "customer").slice(-6).flatMap((m) => (m.attachments as TicketAttachment[]) ?? []).filter((x) => x.kind === "image").slice(-max);
  const out: Array<AiImage & { key: string }> = [];
  for (const x of list) {
    try {
      const { getPrivate } = await import("@/server/storage");
      const sharp = (await import("sharp")).default;
      const b = await sharp(await getPrivate(x.key)).rotate().resize({ width: 2000, height: 2000, fit: "inside", withoutEnlargement: true }).flatten({ background: "#fff" }).jpeg({ quality: 85 }).toBuffer();
      out.push({ key: x.key, mime: "image/jpeg", data: b.toString("base64") });
    } catch (e) { console.error("[support-agent] picture", (e as Error).message); }
  }
  return out;
}
/** Keep what the partner attached (POD, photos). The type is decided from the content; anything unknown is dropped. */
export async function storePartnerFiles(escId: string, files: MailFile[] | undefined): Promise<TicketAttachment[]> {
  if (!files?.length) return [];
  const { sniffTicketFile } = await import("@/server/support/tickets");
  const { newKey, putPrivate } = await import("@/server/storage");
  const out: TicketAttachment[] = [];
  for (const x of files.slice(0, 5)) {
    const t = sniffTicketFile(x.content, x.filename);
    if (!t || x.content.length > FILE_LIMITS.document) continue;
    const key = newKey(`partner-replies/${escId.replace(/[^a-z0-9_-]/gi, "")}`.toLowerCase(), t.ext);
    try { await putPrivate(key, x.content); } catch (e) { console.error("[support-agent] partner file", (e as Error).message); continue; }
    out.push({ key, name: x.filename.replace(/[^\w.\- ()]/g, "_").slice(0, 120), mime: t.mime, size: x.content.length, kind: t.kind });
  }
  return out;
}

/** Without Claude: a plain English complaint from the record. */
export function templateMail(issue: IssueType, f: ShipmentFacts, note: string) {
  const ask: Record<IssueType, string> = {
    cancel_request: "Please cancel this order before pickup and refund the shipping charge to our wallet.",
    pickup_delayed: "Please arrange the pickup today and share the pickup status.",
    in_transit_delayed: "Please check with the hub, move the shipment and share the current status and a delivery date.",
    delivery_delayed: "Please deliver the shipment within 24 hours or share the reason for the delay and a firm delivery date.",
    fake_attempt: "The consignee says no delivery attempt was made. Please re-attempt delivery within 24 hours and share proof of the earlier attempt (call log / GPS).",
    reattempt: "Please re-attempt the delivery within 24 hours.",
    delivered_not_received: "The consignee has not received this shipment. Please share the proof of delivery (signature / photo / OTP) with the GPS location, trace the parcel and deliver it to the consignee within 24 hours.",
    rto_delayed: "Please return the shipment to the seller and share the RTO status and expected date.",
    damaged: "Please investigate and share your report on the damage.",
    lost: "Please trace the shipment urgently, deliver it to the consignee and share its current location and a firm delivery date within 24 hours.",
    weight_dispute: "We dispute the charged weight. Please share the weight and dimension images and revise the charge.",
    cod_remittance: "Please confirm the COD remittance date and UTR for this shipment.",
    pod_request: "Please share the proof of delivery (signed copy / photo / OTP record) for this shipment.",
    rto_request: "The seller asks for this shipment to be returned. Please initiate the RTO and confirm.",
    other: "Please check and reply with the current status.",
  };
  const subject = `${issueEnglish(issue)} — AWB ${f.awb}`;
  const body = [`Dear Team,`, `This is regarding AWB ${f.awb} (${f.courier}). ${issueEnglish(issue)}.`, note.trim() ? `Details: ${note.trim()}` : null,
    `Shipment record:\n${factSheet(f)}`, ask[issue], "Please reply on this mail."].filter(Boolean).join("\n\n");
  return { subject, body };
}

/** Admin bell: a draft is waiting, or a partner replied. */
export async function staffAlert(title: string, href = "/admin/support-agent/") {
  try { const db = await getDb(); await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "support_agent", title: title.slice(0, 200), href, perm: "tickets.write" }); }
  catch (e) { console.error("[support-agent] alert", (e as Error).message); }
}

// ------------------------------------------------------------------ complaints (escalations)

export type ComplaintInput = { awb?: string; shipmentId?: string; issueType: string; note?: string; by: string; ticketId?: string | null; draft?: { subject: string; body: string } | null; useAi?: boolean; pictures?: string[] };

/** Create an escalation for one AWB with its first mail as a draft (AI-written when Claude is on, else the template). */
export async function createComplaint(a: ComplaintInput) {
  if (!(ISSUE_KEYS as string[]).includes(a.issueType)) return { ok: false as const, message: "Choose the issue type" };
  const shipmentId = a.shipmentId ?? (a.awb ? await findShipmentByAwb(a.awb) : null);
  if (!shipmentId) return { ok: false as const, message: `AWB “${a.awb ?? ""}” not found. Check the AWB / LR number.` };
  const f = await shipmentFacts(shipmentId, { refresh: !a.draft });
  if (!f) return { ok: false as const, message: "This shipment has no AWB yet" };
  const settings = await getAgentSettings();
  const note = (a.note ?? "").slice(0, 2000);
  const issue = a.issueType as IssueType;
  let mail = a.draft ?? null, aiNote: string | null = null, ai = !!a.draft;
  if (!mail && a.useAi !== false && (await aiReady())) {
    try { mail = await draftComplaint({ issue: issueEnglish(issue), facts: factSheet(f), partner: partnerLabel(f.provider), note }); ai = true; }
    catch (e) { aiNote = e instanceof AgentAiError ? `AI draft not available (${e.message}) — template used.` : "AI draft failed — template used."; console.error("[support-agent] draft", (e as Error).message); }
  }
  if (!mail) mail = templateMail(issue, f, note);
  const ref = newRef();
  const { to, cc, mailbox } = await addressing(f.provider, f.carrierCode, settings);
  const db = await getDb();
  // staff raised it from the AWB: the customer's open ticket about this shipment gets the updates too
  if (!a.ticketId) {
    const T = schema.tickets;
    const [t] = await db.select({ id: T.id }).from(T).where(and(eq(T.shipmentId, f.shipmentId), inArray(T.status, ["open", "pending", "in_progress"]))).orderBy(desc(T.createdAt)).limit(1);
    if (t) a = { ...a, ticketId: t.id };
  }
  const escId = newId("pes");
  const subject = withRef(mail.subject || `${issueEnglish(issue)} — AWB ${f.awb}`, ref);
  await db.insert(schema.partnerEscalations).values({ id: escId, ref, shipmentId: f.shipmentId, awb: f.awb, provider: f.provider, carrierCode: f.carrierCode, ticketId: a.ticketId ?? null,
    issueType: issue, status: "draft", mailboxId: mailbox?.id ?? null, subject, createdBy: a.by });
  const msgId = newId("sam");
  const files = await customerFiles(a.ticketId, null, a.by === AGENT_USER || a.by === NDR_BOT ? a.pictures ?? [] : null);
  await db.insert(schema.supportAgentMessages).values({ id: msgId, attachments: files, kind: "partner_email", escalationId: escId, ticketId: a.ticketId ?? null, mailboxId: mailbox?.id ?? null, fromEmail: mailbox?.email ?? null,
    toEmails: to, ccEmails: cc, subject, body: withSignature(withAccount(mail.body, f.provider, settings), settings.signature), language: "English", status: "draft", issueType: issue, aiGenerated: ai,
    aiNote: [aiNote, !to.length ? noAddressNote(f.provider) : null].filter(Boolean).join(" ") || null, createdBy: a.by });
  await audit({ actorUserId: a.by.startsWith("system:") ? null : a.by, actorKind: a.by.startsWith("system:") ? "system" : "staff", orgId: f.orgId, action: "support_agent.complaint_drafted", targetType: "partner_escalation", targetId: escId, details: { awb: f.awb, issue, ai, ticket: a.ticketId ?? null } });
  if (issue === "rto_request") await panelReturn(f.shipmentId);
  if (REATTEMPT_ISSUES.has(issue)) await panelReattempt(f.shipmentId);
  return { ok: true as const, escalationId: escId, messageId: msgId, ref };
}

/** A partner that takes returns only in its panel: the mail alone is not enough, staff are told at once. */
const panelReturn = async (shipmentId: string) => (await import("@/server/ndr/panel-return")).queuePanelReturn(shipmentId);

/** Same for a re-attempt: these mails are answered late, the button in the panel works at once. */
const REATTEMPT_ISSUES = new Set<string>(["reattempt", "fake_attempt"]);
const panelReattempt = async (shipmentId: string) => (await import("@/server/ndr/panel-return")).queuePanelReattempt(shipmentId);

const noAddressNote = (provider: string) => `No escalation email set for ${partnerLabel(provider)} — raise it in the partner's panel and press “Raised in partner's panel”, or add their email in Settings → Escalation contacts.`;

/**
 * Take a ticket's problem to the partner. One open complaint per shipment: while it is open, news goes out on its thread;
 * a mail that has not left yet is replaced by the newer text. Returns the message to send, or null when there is nothing to say.
 * A pickup that is not due yet is never raised (owner 2026-12-22): pickup-watch.ts does it when the pickup day is missed. Only
 * a partner who wrote to us about it gets its answer.
 */
export async function raiseWithPartner(a: { f: ShipmentFacts; ticketId: string; issueType: IssueType; mail: { subject: string; body: string } | null; note?: string; pictures?: string[]; answering?: boolean }): Promise<string | null> {
  const db = await getDb();
  const E = schema.partnerEscalations, M = schema.supportAgentMessages;
  const [open] = await db.select().from(E).where(and(eq(E.shipmentId, a.f.shipmentId), inArray(E.status, OPEN))).orderBy(desc(E.createdAt)).limit(1);
  if (a.issueType === "pickup_delayed" && !a.answering && open?.status !== "replied" && pickupNotDue(a.f)) return null;
  if (!open) {
    const c = await createComplaint({ shipmentId: a.f.shipmentId, issueType: a.issueType, by: AGENT_USER, ticketId: a.ticketId, note: a.note, draft: a.mail, useAi: false, pictures: a.pictures });
    return c.ok ? c.messageId : null;
  }
  if (a.issueType === "rto_request" && !open.partnerRef) await panelReturn(a.f.shipmentId);
  if (REATTEMPT_ISSUES.has(a.issueType)) await panelReattempt(a.f.shipmentId);
  // the partner's news goes to the ticket the customer wrote on last
  if (open.ticketId !== a.ticketId) await db.update(E).set({ ticketId: a.ticketId, updatedAt: new Date() }).where(eq(E.id, open.id));
  if (!a.mail?.body.trim()) return null;
  const settings = await getAgentSettings();
  const body = withSignature(withAccount(a.mail.body, a.f.provider, settings), settings.signature);
  const { to, cc, mailbox } = await addressing(a.f.provider, a.f.carrierCode, settings);
  const attachments = await customerFiles(a.ticketId, open.id, a.pictures ?? []);
  const aiNote = to.length ? null : noAddressNote(a.f.provider);
  // a mail held for the daily mail is replaced only by news on the same issue: a weight dispute never pushes out a re-attempt
  const [waiting] = await db.select({ id: M.id }).from(M).where(and(eq(M.escalationId, open.id), inArray(M.kind, ["partner_email", "partner_update"]),
    or(inArray(M.status, ["draft", "failed"]), and(eq(M.status, "held"), eq(M.issueType, a.issueType))))).orderBy(desc(M.createdAt)).limit(1);
  if (waiting) {
    const u = await db.update(M).set({ body, attachments, ticketId: a.ticketId, aiNote, aiGenerated: true, status: "draft", issueType: a.issueType, error: null, ...(to.length ? { toEmails: to, ccEmails: cc } : {}) })
      .where(and(eq(M.id, waiting.id), inArray(M.status, ["draft", "failed", "held"]))).returning({ id: M.id });
    if (u.length) return waiting.id;
  }
  const id = newId("sam");
  await db.insert(M).values({ id, kind: "partner_update", escalationId: open.id, ticketId: a.ticketId, mailboxId: mailbox?.id ?? null, fromEmail: mailbox?.email ?? null, toEmails: to, ccEmails: cc,
    subject: /^re:/i.test(open.subject) ? open.subject : `Re: ${open.subject}`, body, attachments, language: "English", status: "draft", issueType: a.issueType, aiGenerated: true, aiNote, createdBy: AGENT_USER });
  return id;
}

/**
 * One automatic mail about a shipment to its courier partner: on the thread of the complaint already running, else as a new
 * complaint. A draft that waits there is left alone. Sent at once in auto mode; otherwise it waits in "To approve".
 */
export async function mailPartner(a: { f: ShipmentFacts; issueType: IssueType; mail: { subject: string; body: string }; onlyIfAddress?: boolean; files?: TicketAttachment[]; /** Instead of the saved contacts. */ address?: { to: string[]; cc: string[] }; /** The staff member who pressed Send; empty = automatic. */ by?: string | null; /** Author of an automatic mail. */ bot?: string }): Promise<{ messageId: string | null; sent: boolean; held?: boolean; note: string }> {
  const settings = await getAgentSettings();
  if (!settings.enabled) return { messageId: null, sent: false, note: "The support agent is switched off" };
  const found = await addressing(a.f.provider, a.f.carrierCode, settings), { mailbox } = found, { to, cc } = a.address?.to.length ? a.address : found;
  if (!to.length && a.onlyIfAddress) return { messageId: null, sent: false, note: `No escalation email set for ${partnerLabel(a.f.provider)}` };
  const db = await getDb();
  const E = schema.partnerEscalations, Msg = schema.supportAgentMessages, bot = a.bot ?? NDR_BOT;
  // while mails wait, the complaint that waits is the running one: a second issue joins it instead of opening another
  const waits = !a.by && settings.mode === "auto" && !!to.length && mailWaits(settings, a.issueType, a.f.provider);
  const [open] = await db.select().from(E).where(and(eq(E.shipmentId, a.f.shipmentId), or(inArray(E.status, ["awaiting_reply", "replied"]),
    waits ? and(eq(E.status, "draft"), sql`exists (select 1 from support_agent_messages h where h.escalation_id = ${E.id} and h.status = 'held')`) : undefined))).orderBy(desc(E.createdAt)).limit(1);
  let messageId: string;
  if (open) {
    if (waits) await db.update(Msg).set({ status: "discarded", error: "Replaced by a newer request" }).where(and(eq(Msg.escalationId, open.id), eq(Msg.status, "held"), eq(Msg.kind, "partner_update"), eq(Msg.issueType, a.issueType)));
    messageId = newId("sam");
    await db.insert(schema.supportAgentMessages).values({ id: messageId, kind: "partner_update", escalationId: open.id, ticketId: open.ticketId, mailboxId: mailbox?.id ?? null, fromEmail: mailbox?.email ?? null, toEmails: to, ccEmails: cc,
      subject: /^re:/i.test(open.subject) ? open.subject : `Re: ${open.subject}`, body: withSignature(withAccount(a.mail.body, a.f.provider, settings), settings.signature), language: "English", status: "draft", issueType: a.issueType,
      aiNote: to.length ? null : noAddressNote(a.f.provider), createdBy: bot });
  } else {
    const c = await createComplaint({ shipmentId: a.f.shipmentId, issueType: a.issueType, by: bot, draft: a.mail, useAi: false });
    if (!c.ok) return { messageId: null, sent: false, note: c.message };
    messageId = c.messageId;
  }
  if (a.files?.length || a.address?.to.length) await db.update(schema.supportAgentMessages).set({ attachments: a.files ?? [], toEmails: to, ccEmails: cc, ...(to.length ? { aiNote: null } : {}) }).where(eq(schema.supportAgentMessages.id, messageId));
  if (!to.length) return { messageId, sent: false, note: noAddressNote(a.f.provider) };
  if (settings.mode !== "auto") return { messageId, sent: false, note: "Waiting for approval in Support Agent" };
  const r = await sendDraft(messageId, {}, a.by || bot);
  return { messageId, sent: r.ok, held: !r.ok && !!r.held, note: r.ok ? "" : r.message.slice(0, 200) };
}

const istStamp = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" });
/** What the AI should know about the complaint already open for this shipment (newest mails last). */
async function openComplaintBrief(shipmentId: string): Promise<string | null> {
  const db = await getDb();
  const E = schema.partnerEscalations;
  const [e] = await db.select().from(E).where(and(eq(E.shipmentId, shipmentId), inArray(E.status, ["awaiting_reply", "replied"]))).orderBy(desc(E.createdAt)).limit(1);
  return e ? complaintBrief(e) : null;
}
export async function complaintBrief(e: typeof schema.partnerEscalations.$inferSelect, last = 5): Promise<string> {
  const db = await getDb();
  const M = schema.supportAgentMessages;
  const msgs = await db.select().from(M).where(and(eq(M.escalationId, e.id), inArray(M.status, ["sent", "received"]), ne(M.kind, "customer_reply"))).orderBy(desc(M.createdAt)).limit(last);
  const [held] = await db.select({ id: M.id }).from(M).where(and(eq(M.escalationId, e.id), eq(M.status, "held"))).limit(1);
  return [`Issue: ${issueEnglish(e.issueType)} · ${e.lastReplyAt ? "partner has replied" : e.lastSentAt ? "waiting for the partner's reply" : "recorded, NOT sent to the partner yet"}${held && e.lastSentAt ? " · our newest mail is recorded but NOT sent yet" : ""}`,
    ...msgs.reverse().map((m) => `<${m.direction === "in" ? "partner_reply" : "our_mail"}>\n${istStamp(m.sentAt ?? m.createdAt)}${m.direction === "out" && (m.attachments as TicketAttachment[])?.length ? ` · ${(m.attachments as TicketAttachment[]).length} file(s) attached` : ""}\n${m.body.slice(0, 1500)}\n</${m.direction === "in" ? "partner_reply" : "our_mail"}>`)].join("\n");
}

// ------------------------------------------------------------------ approve / send / discard

export type Edits = { to?: string | string[]; cc?: string | string[]; subject?: string; body?: string };

/**
 * Send a draft (owner's "Approve & send", or the agent in auto mode). A draft is claimed once (draft/failed → sending),
 * so two clicks never send twice. Partner mails go from the mailbox; customer replies are posted on the ticket.
 */
export async function sendDraft(id: string, edits: Edits, by: string): Promise<{ ok: true } | { ok: false; message: string; held?: boolean }> {
  const db = await getDb();
  const [m] = await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.id, id));
  if (!m || m.direction !== "out") return { ok: false, message: "Message not found" };
  if (m.status === "sent") return { ok: false, message: "Already sent" };
  if (m.status !== "draft" && m.status !== "failed" && m.status !== "held") return { ok: false, message: `This message is ${m.status}` };
  const body = (edits.body ?? m.body).trim();
  if (!body) return { ok: false, message: "The message is empty" };
  const settings = await getAgentSettings();

  if (m.kind === "customer_reply") {
    if (!m.ticketId) return { ok: false, message: "No ticket linked" };
    const text = hideProviders(body).slice(0, 4000);
    const claimed = await db.update(schema.supportAgentMessages).set({ status: "sending", body: text, approvedBy: by }).where(and(eq(schema.supportAgentMessages.id, id), inArray(schema.supportAgentMessages.status, ["draft", "failed"]))).returning({ id: schema.supportAgentMessages.id });
    if (!claimed.length) return { ok: false, message: "Already being sent" };
    try {
      const { addMessage } = await import("@/server/support/tickets");
      const r = await addMessage({ ticketId: m.ticketId, userId: by, authorKind: "staff", body: text, clientId: `sam_${id}`.slice(0, 64) });
      if (!r.replay && r.orgId) await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: r.orgId, kind: "ticket", title: `Ticket ${r.number} has a new reply`, href: `/portal/support/${m.ticketId}/` });
      await db.update(schema.supportAgentMessages).set({ status: "sent", sentAt: new Date(), error: null }).where(eq(schema.supportAgentMessages.id, id));
      await audit({ actorUserId: by.startsWith("system:") ? null : by, actorKind: by.startsWith("system:") ? "system" : "staff", action: "support_agent.customer_reply_sent", targetType: "ticket", targetId: m.ticketId, details: { message: id, ai: m.aiGenerated } });
      return { ok: true };
    } catch (e) {
      await db.update(schema.supportAgentMessages).set({ status: "failed", error: (e as Error).message.slice(0, 300) }).where(eq(schema.supportAgentMessages.id, id));
      return { ok: false, message: (e as Error).message };
    }
  }

  // partner mail / follow-up
  const [esc] = m.escalationId ? await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, m.escalationId)) : [];
  if (!esc) return { ok: false, message: "Complaint not found" };
  const to = edits.to !== undefined ? parseEmails(edits.to) : parseEmails(m.toEmails as string[]);
  const cc = (edits.cc !== undefined ? parseEmails(edits.cc) : parseEmails(m.ccEmails as string[])).filter((e) => !to.includes(e));
  if (!to.length) return { ok: false, message: "Add the partner's escalation email in “To”" };
  // the one gate for every automatic mail to a partner (owner 2026-12-29): it is kept, never lost, and the customer is not told it went
  if (by.startsWith("system:") && mailWaits(settings, m.issueType ?? esc.issueType, esc.provider)) {
    await db.update(schema.supportAgentMessages).set({ status: "held", error: null, toEmails: to, ccEmails: cc }).where(and(eq(schema.supportAgentMessages.id, id), inArray(schema.supportAgentMessages.status, ["draft", "failed", "held"])));
    return { ok: false, held: true, message: HELD_NOTE[settings.partnerMails] };
  }
  const mailbox = await partnerMailbox(settings);
  if (!mailbox) return { ok: false, message: "Add your mailbox first: Support Agent → Settings → Mailboxes" };
  const earlier = await db.select({ mid: schema.supportAgentMessages.messageId, dir: schema.supportAgentMessages.direction, subject: schema.supportAgentMessages.subject }).from(schema.supportAgentMessages)
    .where(and(eq(schema.supportAgentMessages.escalationId, esc.id), isNotNull(schema.supportAgentMessages.messageId))).orderBy(asc(schema.supportAgentMessages.createdAt));
  const subject = withRef(withTheirTicket((edits.subject ?? m.subject ?? esc.subject).trim() || esc.subject, m.kind === "partner_email" ? null : earlier.filter((x) => x.dir === "in").at(-1)?.subject), esc.ref);
  const claimed = await db.update(schema.supportAgentMessages).set({ status: "sending", toEmails: to, ccEmails: cc, subject, body, mailboxId: mailbox.id, fromEmail: mailbox.email, approvedBy: by })
    .where(and(eq(schema.supportAgentMessages.id, id), inArray(schema.supportAgentMessages.status, ["draft", "failed", "held"]))).returning({ id: schema.supportAgentMessages.id });
  if (!claimed.length) return { ok: false, message: "Already being sent" };
  // thread follow-ups under the earlier mails of this complaint
  const refs = earlier.map((x) => x.mid!).filter(Boolean);
  const messageId = newMessageId(mailbox.email, esc.ref);
  let files: MailFile[] = [], fileError: string | null = null;
  try { files = await loadFiles((m.attachments as TicketAttachment[]) ?? []); } catch (e) { fileError = `Could not read the attached files: ${(e as Error).message}`.slice(0, 300); }
  // the owner's copies go on the mail only: ccEmails stays the partner's people, whose replies are trusted
  const copies = ownerCopies(settings, [mailbox.email, ...to, ...cc]);
  const r = fileError ? { ok: false as const, error: fileError } : await sendFromMailbox(mailbox, { to, cc: [...cc, ...copies], subject, text: body, messageId, inReplyTo: refs.at(-1) ?? null, references: refs, attachments: files });
  if (!r.ok) {
    await db.update(schema.supportAgentMessages).set({ status: "failed", error: r.error }).where(eq(schema.supportAgentMessages.id, id));
    await audit({ actorUserId: by.startsWith("system:") ? null : by, actorKind: by.startsWith("system:") ? "system" : "staff", action: "support_agent.partner_mail_failed", targetType: "partner_escalation", targetId: esc.id, details: { message: id, error: r.error } });
    return { ok: false, message: r.error };
  }
  const now = new Date();
  await db.update(schema.supportAgentMessages).set({ status: "sent", sentAt: now, messageId, inReplyTo: refs.at(-1) ?? null, error: null }).where(eq(schema.supportAgentMessages.id, id));
  await db.update(schema.partnerEscalations).set({
    status: esc.status === "resolved" || esc.status === "closed" ? esc.status : "awaiting_reply", mailboxId: mailbox.id, subject: m.kind === "partner_email" ? subject : esc.subject,
    lastSentAt: now, followUps: m.kind === "partner_followup" ? esc.followUps + 1 : esc.followUps,
    nextFollowUpAt: new Date(now.getTime() + settings.followUpHours * 3600_000), updatedAt: now,
  }).where(eq(schema.partnerEscalations.id, esc.id));
  await audit({ actorUserId: by.startsWith("system:") ? null : by, actorKind: by.startsWith("system:") ? "system" : "staff", action: m.kind === "partner_followup" ? "support_agent.followup_sent" : "support_agent.partner_mail_sent", targetType: "partner_escalation", targetId: esc.id, details: { message: id, from: mailbox.email, to, cc, copies, awb: esc.awb } });
  if (m.kind === "partner_email") await tellCustomerRaised(esc.id);
  return { ok: true };
}

/** "Your complaint is now with the courier team" (the booking partner's name is never shown), in the language the AI found: Hindi, Hinglish, else English. */
export function raisedText(awb: string, ref: string, customerText: string, language?: string | null, chat = false) {
  if (/hinglish/i.test(language ?? "") || (/^hindi/i.test(language ?? "") && !DEVANAGARI.test(customerText))) {
    if (chat) return `AWB ${awb} ki complaint courier team ko bhej di hai ✅ Complaint no. ${ref}\n\nUnka jawab aate hi yahin bata denge.`;
    return `✅ AWB ${awb} ki aapki complaint courier team ke paas darj kar di gayi hai.\n\nComplaint number: ${ref}\n\nUnka jawab aate hi hum aapko isi ticket par bata denge. Aapko dobara ticket daalne ki zaroorat nahi hai.`;
  }
  const hindi = DEVANAGARI.test(customerText) && (!language || /^hindi/i.test(language));
  if (chat) return hindi
    ? `AWB ${awb} की शिकायत कूरियर टीम को भेज दी है ✅ शिकायत नंबर ${ref}\n\nउनका जवाब आते ही यहीं बता देंगे।`
    : `Your complaint for AWB ${awb} is with the courier team now ✅ Complaint no. ${ref}\n\nWe will tell you here as soon as they reply.`;
  return hindi
    ? `✅ AWB ${awb} की आपकी शिकायत कूरियर टीम के पास दर्ज कर दी गई है।\n\nशिकायत नंबर: ${ref}\n\nउनका जवाब आते ही हम आपको इसी टिकट पर बता देंगे। आपको दोबारा टिकट डालने की ज़रूरत नहीं है।`
    : `✅ Your complaint for AWB ${awb} has been raised with the courier team.\n\nComplaint reference: ${ref}\n\nWe will update you on this ticket as soon as they reply. You do not need to raise another ticket.`;
}

/** Ticket category for a complaint our team raised (the customer sees it on Support). */
const ISSUE_CATEGORY: Partial<Record<IssueType, string>> = {
  pickup_delayed: "pickup", reattempt: "reattempt", fake_attempt: "reattempt", rto_request: "return", rto_delayed: "return",
  pod_request: "pod", damaged: "lost_damage", lost: "lost_damage", cod_remittance: "billing", weight_dispute: "billing",
};

const staffRaisedText = (awb: string, issue: string, ref: string) =>
  `Hello,\n\nOur team has raised this with the courier for your shipment AWB ${awb}: ${issueEnglish(issue)}.\n\nReference: ${ref}\n\nEvery update from the courier will be shared with you on this ticket. You do not need to raise another ticket.\n\nWarm regards,\nVishwaship Support Team`;

/**
 * A complaint our team raised from the AWB (phone / WhatsApp request, delay we noticed) has no customer ticket, so the
 * courier's answers reached nobody (owner 2026-12-18: every update must reach the customer, and the ticket is closed once done).
 * Links the customer's open ticket on the shipment, or opens one on their account with the "raised" notice. Returns its id.
 */
export async function ticketForComplaint(escId: string): Promise<string | null> {
  const db = await getDb();
  const E = schema.partnerEscalations, T = schema.tickets;
  const [e] = await db.select().from(E).where(eq(E.id, escId));
  if (!e) return null;
  if (e.ticketId) return e.ticketId;
  if (!e.shipmentId) return null;
  const f = await shipmentFacts(e.shipmentId);
  if (!f) return null;
  const idem = `esc_${e.id}`.slice(0, 64);
  let [t] = await db.select({ id: T.id }).from(T).where(and(eq(T.orgId, f.orgId), eq(T.idemKey, idem))).limit(1);
  if (!t) [t] = await db.select({ id: T.id }).from(T).where(and(eq(T.shipmentId, f.shipmentId), inArray(T.status, ["open", "pending", "in_progress"]))).orderBy(desc(T.createdAt)).limit(1);
  const { addMessage, nextNumber } = await import("@/server/support/tickets");
  let created = false;
  if (!t) {
    const { routeTicket } = await import("@/lib/client-daily");
    const category = ISSUE_CATEGORY[e.issueType as IssueType] ?? "shipment";
    const route = routeTicket(category, new Date());
    const id = newId("tkt"), base = await nextNumber();
    for (let i = 0; i < 5 && !t; i++) {
      try {
        await db.insert(T).values({ id, orgId: f.orgId, number: `VT${10001 + base + i}`, category, subject: `${issueEnglish(e.issueType)} · AWB ${f.awb}`.slice(0, 80), status: "open", idemKey: idem,
          team: route.team, priority: route.priority, slaDueAt: route.slaDueAt, shipmentId: f.shipmentId, awb: f.awb, orderId: f.orderId, orderNumber: f.orderNumber });
        t = { id }; created = true;
      } catch (err) {
        if (!isUnique(err)) throw err;
        [t] = await db.select({ id: T.id }).from(T).where(and(eq(T.orgId, f.orgId), eq(T.idemKey, idem))).limit(1);
      }
    }
    if (!t) return null;
  }
  await db.update(E).set({ ticketId: t.id, updatedAt: new Date() }).where(and(eq(E.id, e.id), sql`${E.ticketId} is null`));
  await db.update(schema.supportAgentMessages).set({ ticketId: t.id }).where(and(eq(schema.supportAgentMessages.escalationId, e.id), sql`${schema.supportAgentMessages.ticketId} is null`));
  if (created) {
    const r = await addMessage({ ticketId: t.id, userId: [PICKUP_BOT, NDR_BOT, CANCEL_BOT].includes(e.createdBy) ? e.createdBy : AGENT_USER, authorKind: "staff", body: staffRaisedText(f.awb, e.issueType, e.ref), clientId: `raised_${e.id}`.slice(0, 64) });
    if (!r.replay && r.orgId) await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: r.orgId, kind: "ticket", title: `Ticket ${r.number}: we raised AWB ${f.awb} with the courier`, href: `/portal/support/${t.id}/` });
    await audit({ actorKind: "system", orgId: f.orgId, action: "support_agent.ticket_for_complaint", targetType: "ticket", targetId: t.id, details: { escalation: e.id, awb: f.awb } });
  }
  return t.id;
}

/** Tells the customer on their ticket, once per complaint, after it has really gone out. Never throws: the complaint is already sent. */
export async function tellCustomerRaised(escalationId: string) {
  try {
    const db = await getDb();
    const [e] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, escalationId));
    if (!e) return;
    // raised by our team with no customer ticket: one is opened for the customer, with this notice as its first message
    if (!e.ticketId) { await ticketForComplaint(e.id); return; }
    const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, e.ticketId));
    if (!t || t.status === "closed" || t.status === "resolved") return;
    const said = await db.select({ body: schema.ticketMessages.body }).from(schema.ticketMessages).where(and(eq(schema.ticketMessages.ticketId, t.id), eq(schema.ticketMessages.authorKind, "customer")));
    const R = schema.supportAgentMessages;
    const [ai] = await db.select({ language: R.language }).from(R).where(and(eq(R.ticketId, t.id), eq(R.kind, "customer_reply"), isNotNull(R.language))).orderBy(desc(R.createdAt)).limit(1);
    const { addMessage } = await import("@/server/support/tickets");
    const r = await addMessage({ ticketId: t.id, userId: e.createdBy === NDR_BOT ? NDR_BOT : AGENT_USER, authorKind: "staff", body: raisedText(e.awb, e.ref, said.map((m) => m.body).join(" "), ai?.language, t.category === CHAT_CATEGORY), clientId: `raised_${e.id}`.slice(0, 64) });
    if (!r.replay && r.orgId) await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: r.orgId, kind: "ticket", title: `Ticket ${t.number}: your complaint has been raised with the courier team`, href: `/portal/support/${t.id}/` });
  } catch (e) { console.error("[support-agent] raised notice", (e as Error).message); }
}

/** Partners that take tickets only in their own panel: staff raised it there by hand (with the partner's ticket number if given). */
export async function markRaisedInPanel(id: string, partnerRef: string, by: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const db = await getDb();
  const M = schema.supportAgentMessages, E = schema.partnerEscalations;
  const [m] = await db.select().from(M).where(eq(M.id, id));
  if (!m?.escalationId || m.direction !== "out" || m.kind === "customer_reply") return { ok: false, message: "Complaint not found" };
  const ref = partnerRef.trim().slice(0, 60) || null, now = new Date();
  const done = await db.update(M).set({ status: "sent", sentAt: now, toEmails: [], ccEmails: [], error: null, approvedBy: by, aiNote: `Raised in the partner's panel${ref ? ` · their ticket ${ref}` : ""}` })
    .where(and(eq(M.id, id), inArray(M.status, ["draft", "failed", "held"]))).returning({ id: M.id });
  if (!done.length) return { ok: false, message: "Already sent" };
  const settings = await getAgentSettings();
  await db.update(E).set({ status: "awaiting_reply", lastSentAt: now, nextFollowUpAt: new Date(now.getTime() + settings.followUpHours * 3600_000), updatedAt: now, ...(ref ? { partnerRef: ref } : {}) }).where(eq(E.id, m.escalationId));
  await audit({ actorUserId: by, actorKind: "staff", action: "support_agent.raised_in_panel", targetType: "partner_escalation", targetId: m.escalationId, details: { message: id, partnerRef: ref } });
  if (m.kind === "partner_email") await tellCustomerRaised(m.escalationId);
  return { ok: true };
}

export async function discardDraft(id: string, by: string) {
  const db = await getDb();
  const r = await db.update(schema.supportAgentMessages).set({ status: "discarded", approvedBy: by }).where(and(eq(schema.supportAgentMessages.id, id), inArray(schema.supportAgentMessages.status, ["draft", "failed", "held"]))).returning({ esc: schema.supportAgentMessages.escalationId, kind: schema.supportAgentMessages.kind });
  // a complaint whose first mail is thrown away was never raised
  if (r[0]?.kind === "partner_email" && r[0].esc) await db.update(schema.partnerEscalations).set({ status: "closed", updatedAt: new Date() }).where(and(eq(schema.partnerEscalations.id, r[0].esc), eq(schema.partnerEscalations.status, "draft")));
  await audit({ actorUserId: by, actorKind: "staff", action: "support_agent.draft_discarded", targetId: id });
  return r.length > 0;
}

export async function setEscalationStatus(id: string, status: "resolved" | "closed" | "awaiting_reply", by: string) {
  const db = await getDb();
  await db.update(schema.partnerEscalations).set({ status, nextFollowUpAt: status === "awaiting_reply" ? new Date(Date.now() + (await getAgentSettings()).followUpHours * 3600_000) : null, updatedAt: new Date() }).where(eq(schema.partnerEscalations.id, id));
  await audit({ actorUserId: by, actorKind: "staff", action: "support_agent.escalation_status", targetType: "partner_escalation", targetId: id, details: { status } });
}

// ------------------------------------------------------------------ 1. customer tickets

/** Customer's first name (or business name) for the greeting. */
export async function customerName(t: { orgId: string }, authorUserId: string | null) {
  const db = await getDb();
  const [u] = authorUserId ? await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, authorUserId)) : [];
  const first = (u?.name ?? "").trim().split(/\s+/)[0];
  if (first && first.length > 1) return first;
  const [o] = await db.select({ b: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, t.orgId));
  return o?.b ?? null;
}

/** What the AI may know about the customer's account: KYC and wallet. */
export async function accountFacts(orgId: string) {
  const db = await getDb();
  const [o] = await db.select({ b: schema.orgs.businessName, kyc: schema.orgs.kycStatus }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  const [w] = await db.select({ p: schema.wallets.postedPaise }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  if (!o) return null;
  return [`Business: ${o.b}`, `KYC status: ${String(o.kyc).replace(/_/g, " ")}`, w ? `Wallet balance: Rs ${(Number(w.p) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : null].filter(Boolean).join("\n");
}

const DEVANAGARI = /[\u0900-\u097F]/;
/** Hindi typed in English letters, told by its commonest words (for the ready-made chat texts, when the AI is not there to say). */
const HINGLISH = /\b(hai|hain|nahi|nhi|kya|kab|kahan|kaha|mera|mere|meri|aap|hua|raha|rahi|karo|kar do|bhai|abhi|din se|bata)\b/i;
/** The "we received your ticket" reply (no AI needed): Hindi when the customer wrote in Devanagari, else English; in a chat one short line. */
export function ackText(name: string | null, number: string, customerText: string, chat = false) {
  if (chat) return DEVANAGARI.test(customerText) ? "आपका मैसेज मिल गया 👍 देखकर यहीं जवाब देते हैं।"
    : HINGLISH.test(customerText) ? "Aapka message mil gaya 👍 Dekh kar yahin reply karte hain."
    : "Got your message 👍 We will check and reply here.";
  if (DEVANAGARI.test(customerText)) {
    return `${name ? `नमस्ते ${name} जी,` : "नमस्ते,"}\n\nVishwaship Support से संपर्क करने के लिए धन्यवाद। आपका टिकट ${number} हमें मिल गया है और हमारी टीम इस पर काम कर रही है। हम जल्द ही इसी टिकट पर आपको जवाब देंगे — जवाब आपके ईमेल पर भी आएगा।\n\nसादर,\nVishwaship Support Team`;
  }
  return `${name ? `Dear ${name},` : "Dear Customer,"}\n\nThank you for contacting Vishwaship Support. We have received your ticket ${number} and our team is already looking into it. We will reply on this ticket shortly, and you will also receive our reply by email.\n\nWarm regards,\nVishwaship Support Team`;
}

/** Post the acknowledgement once per ticket, and only while nobody from Vishwaship has answered yet. */
async function postAck(t: { id: string; orgId: string; number: string; category: string }, msgs: Array<{ authorKind: string; authorUserId: string; body: string }>) {
  if (msgs.some((m) => m.authorKind === "staff")) return false;
  const first = msgs.find((m) => m.authorKind === "customer");
  const { addMessage } = await import("@/server/support/tickets");
  const r = await addMessage({ ticketId: t.id, userId: AGENT_USER, authorKind: "staff", body: ackText(await customerName(t, first?.authorUserId ?? null), t.number, msgs.filter((m) => m.authorKind === "customer").map((m) => m.body).join(" "), t.category === CHAT_CATEGORY), clientId: `ack_${t.id}`.slice(0, 64) });
  if (!r.replay && r.orgId) {
    const db = await getDb();
    await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: r.orgId, kind: "ticket", title: `Ticket ${t.number}: we have received your request`, href: `/portal/support/${t.id}/` });
  }
  return !r.replay;
}

/** Numbers in a customer's message that can be an AWB, LR or order ID (a PIN code or a short number alone is not one). */
export function refsInText(text: string) {
  const out: string[] = [];
  const add = (x: string) => { if (/\d/.test(x) && (/^\d+$/.test(x) ? x.length >= 8 : x.length >= 5) && x.length <= 40 && !out.includes(x)) out.push(x); };
  for (const m of text.matchAll(/[A-Za-z0-9][A-Za-z0-9_/-]*/g)) add(m[0].replace(/[_/-]+$/, ""));
  for (const m of text.matchAll(/\d(?:[ -]?\d){7,}/g)) add(m[0].replace(/[ -]/g, "")); // "3872 5475 9"
  return out.slice(0, 15);
}

type LinkRow = typeof schema.tickets.$inferSelect;
async function linkTicket(t: LinkRow, r: { shipmentId: string | null; awb: string | null; orderId: string | null; orderNumber: string | null }, via: "text" | "ai"): Promise<LinkRow> {
  const set = { shipmentId: r.shipmentId, awb: r.awb, orderId: r.orderId, orderNumber: r.orderNumber };
  const db = await getDb();
  await db.update(schema.tickets).set(set).where(eq(schema.tickets.id, t.id));
  await audit({ actorKind: "system", orgId: t.orgId, action: "support_agent.ticket_linked", targetType: "ticket", targetId: t.id, details: { awb: set.awb, before: t.awb, via } });
  return { ...t, ...set };
}
/**
 * The customer typed the AWB / LR / order ID in the message instead of picking the shipment: the ticket is linked to it, so
 * the AI sees the tracking and the complaint can go to the partner. Only the customer's own shipments are ever matched.
 * A chat already linked moves on when the newest message names another of their shipments (one chat, next parcel).
 */
async function linkFromText(t: LinkRow, said: string[]): Promise<{ t: LinkRow; unknown: string[]; others: string[] }> {
  const { resolveRef } = await import("@/server/support/tickets");
  const unknown: string[] = [];
  for (const body of t.shipmentId ? said.slice(-1) : [...said].reverse()) {
    const found: Array<NonNullable<Awaited<ReturnType<typeof resolveRef>>>> = [];
    for (const ref of refsInText(body)) {
      const r = await resolveRef(t.orgId, ref);
      if (!r?.shipmentId) unknown.push(ref);
      else if (!found.some((x) => x.shipmentId === r.shipmentId)) found.push(r);
    }
    if (!found.length) continue;
    const keep = t.shipmentId && (t.category !== "chat" || found.some((x) => x.shipmentId === t.shipmentId));
    const others = found.filter((x) => x.shipmentId !== (keep ? t.shipmentId : found[0].shipmentId)).map((x) => x.awb ?? x.orderNumber ?? "").filter(Boolean);
    if (keep) return { t, unknown: [], others };
    return { t: await linkTicket(t, found[0], "text"), unknown: [], others };
  }
  return { t, unknown: t.shipmentId ? [] : unknown.slice(0, 5), others: [] };
}

/** Auto mode: the complaint leaves now. Otherwise (or when it cannot leave) the returned note tells staff what is waiting. */
export async function autoSend(messageId: string, settings: AgentSettings): Promise<string> {
  if (settings.mode !== "auto") return " — courier complaint waiting for your approval";
  const s = await sendDraft(messageId, {}, AGENT_USER);
  if (s.ok || s.held) return ""; // held: nothing for a person to do, it leaves with the daily mail
  const db = await getDb();
  await db.update(schema.supportAgentMessages).set({ aiNote: sql`coalesce(${schema.supportAgentMessages.aiNote}, '') || ${` Auto-send stopped: ${s.message}`}` }).where(eq(schema.supportAgentMessages.id, messageId));
  return " — the courier complaint could not be sent automatically";
}

/** No AI: a shipment ticket still reaches the partner, as the ready-made mail with the tracking record and the customer's words. */
async function raiseWithoutAi(t: { id: string; number: string; category: string; shipmentId: string | null }, text: string) {
  if (!t.shipmentId || !(t.category in CATEGORY_ISSUE)) return;
  const f = await shipmentFacts(t.shipmentId, { refresh: true });
  if (!f) return;
  const id = await raiseWithPartner({ f, ticketId: t.id, issueType: (CATEGORY_ISSUE[t.category] ?? guessIssue(f)) as IssueType, mail: null, note: text });
  if (!id) return; // already open with the partner
  const note = await autoSend(id, await getAgentSettings());
  if (note) await staffAlert(`Ticket ${t.number}${note}`);
}

/**
 * A customer wrote on a ticket. With Claude: the formal answer goes on the ticket at once (customerAutoReply; or a draft
 * to approve) and, when the courier must act, the complaint mail (sent in auto mode, else a draft). Without Claude
 * (agent off, no key, Claude busy): a formal "we received your ticket" reply, so nobody waits in silence.
 * Runs once per customer message (dedupe on the message id).
 * A customer sending several photos and lines in a row gets one answer to all of them: every later message has its own
 * job 20 s after it (queueAgent), so a job that finds a message still newer than SETTLE_MS (opts.settle) leaves it to that job.
 */
const SETTLE_MS = 15_000;
const WANTS_PERSON = "The customer asked to talk to a person";
const VOICE_ONLY = "The customer sent a voice message without text";
/** A recorded message whose words did not come with it: the AI cannot hear it, a person has to listen. */
const unheard = (m: { authorKind: string; body: string; attachments: unknown }) => m.authorKind === "customer" && !m.body.trim() && ((m.attachments as TicketAttachment[]) ?? []).some(isVoiceNote);
export async function handleTicket(ticketId: string, opts: { settle?: boolean; draft?: boolean } = {}): Promise<{ status: string }> {
  const typing = aiTyping(ticketId);
  try { return await answerTicket(ticketId, opts, typing); } finally { await typing.stop(); }
}
async function answerTicket(ticketId: string, opts: { settle?: boolean; draft?: boolean }, typing: ReturnType<typeof aiTyping>): Promise<{ status: string }> {
  const settings = await getAgentSettings();
  const db = await getDb();
  const [row] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId));
  if (!row || row.status === "closed") return { status: "closed" };
  let t = row;
  const msgs = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, ticketId)).orderBy(asc(schema.ticketMessages.createdAt));
  // the acknowledgement and the "complaint raised" note are not answers: a retry after them still writes the real reply
  const last = msgs.filter((m) => m.clientId !== `ack_${t.id}` && !m.clientId?.startsWith("raised_")).at(-1);
  if (!last || last.authorKind !== "customer") return { status: "answered" };
  if (opts.settle && Date.now() - last.createdAt.getTime() < SETTLE_MS) return { status: "waiting" };
  const ack = async (why: string) => (settings.instantAck && (await postAck(t, msgs)) ? { status: "ack" } : { status: why });
  if (!settings.enabled) return ack("off");
  const linked = await linkFromText(t, msgs.filter((m) => m.authorKind === "customer").map((m) => m.body));
  t = linked.t;
  if (!(await aiReady())) { const a = await ack("no_ai"); await raiseWithoutAi(t, last.body); return a; }
  const dedupeKey = `ticket:${ticketId}:${last.id}`;
  // asked for by staff: an answer that was thrown away does not stand in the way of a new one
  if (opts.draft) await db.update(schema.supportAgentMessages).set({ dedupeKey: null }).where(and(eq(schema.supportAgentMessages.dedupeKey, dedupeKey), eq(schema.supportAgentMessages.status, "discarded")));
  const [done] = await db.select({ id: schema.supportAgentMessages.id }).from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.dedupeKey, dedupeKey));
  if (done) return { status: "duplicate" };
  // the customer sees "typing…" only when this answer goes out by itself, never for a draft that waits for approval
  if (!opts.draft && (settings.customerAutoReply || settings.mode === "auto")) await typing.start();

  if (linked.others.length) await staffAlert(`Ticket ${t.number} also names AWB ${linked.others.slice(0, 5).join(", ")} — raise these from Support Agent if needed`);
  let f = t.shipmentId ? await shipmentFacts(t.shipmentId, { refresh: true }) : null;
  const images = await customerPictures(msgs);
  // no shipment yet (or a chat, which can move to the next parcel): Claude may pick one of the customer's own from words or a screenshot
  const recent = !t.shipmentId || t.category === "chat" ? await recentShipments(t.orgId) : null;
  const waited = Math.floor((Date.now() - last.createdAt.getTime()) / 3600_000);
  const dayOf = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
  const late = waited >= 12 ? `the customer wrote this on ${dayOf(last.createdAt)} and has had no answer since; today is ${dayOf(new Date())}.` : null;
  // the customer's other running tickets on this parcel: the same complaint is worked on only once
  let others = await runningOthers(t, t.shipmentId !== row.shipmentId);
  const analyze = async (pick: boolean) => analyzeTicket({
      partnerMails: settings.mode === "auto" ? settings.partnerMails : "each",
      chat: t.category === CHAT_CATEGORY, running: await othersBrief(others),
      late, cancelled: f ? await cancelNote(f) : null, pickup: f ? pickupNote(f) : null,
      recent: pick ? recent : null, images,
      unknownRefs: linked.unknown, category: categoryLabel(t.category), facts: f ? factSheet(f) : null, partner: f ? partnerLabel(f.provider) : null, hint: f ? guessIssue(f) : null,
      openComplaint: f ? await openComplaintBrief(f.shipmentId) : null,
      files: msgs.filter((m) => m.authorKind === "customer").reduce((n, m) => n + ((m.attachments as TicketAttachment[]) ?? []).filter((x) => x.kind !== "image" && !isVoiceNote(x)).length, 0),
      customerName: await customerName(t, msgs.find((m) => m.authorKind === "customer")?.authorUserId ?? null), account: await accountFacts(t.orgId), knowledge: settings.knowledge,
      voice: unheard(last),
      messages: msgs.filter((m) => (m.body.trim() || unheard(m)) && m.clientId !== `ack_${t.id}`).map((m) => ({ who: m.authorKind === "customer" ? "customer" as const : "support" as const, text: m.body.trim() ? m.body : "(voice message, its words are not available)" })),
    });
  let analysis;
  try {
    analysis = await analyze(true);
    if ((recent || images.length) && analysis.shipmentAwb && (!t.shipmentId || t.category === "chat")) {
      const { resolveRef } = await import("@/server/support/tickets");
      const r = await resolveRef(t.orgId, analysis.shipmentAwb); // only the customer's own
      if (r?.shipmentId && r.shipmentId !== t.shipmentId) {
        t = await linkTicket(t, r, "ai");
        f = await shipmentFacts(r.shipmentId, { refresh: true });
        linked.unknown = [];
        others = await runningOthers(t, true);
        analysis = await analyze(false); // the answer again, now with this parcel's tracking
      }
    }
  } catch (e) {
    if (opts.draft) throw e;
    // Claude busy / key problem: the customer is not left waiting; the job tries the AI answer again later
    if (settings.instantAck) await postAck(t, msgs);
    // still no AI half an hour after the customer wrote: the courier partner gets the ready-made mail meanwhile
    if (Date.now() - last.createdAt.getTime() > 30 * 60_000) await raiseWithoutAi(t, last.body);
    throw e;
  }
  // the customer wrote again while Claude was thinking: that message's own job answers everything together
  const [newest] = await db.select({ at: schema.ticketMessages.createdAt }).from(schema.ticketMessages).where(and(eq(schema.ticketMessages.ticketId, ticketId), eq(schema.ticketMessages.authorKind, "customer"))).orderBy(desc(schema.ticketMessages.createdAt)).limit(1);
  if (newest && newest.at.getTime() > last.createdAt.getTime()) return { status: "superseded" };
  const box = analysis.box ?? boxOfIssue(analysis.issueType);
  if (box) await setBox(ticketId, box, "ai").catch((e) => console.error("[support boxes]", (e as Error).message));
  const same = others.find((x) => x.number === analysis.duplicateOf) ?? null;
  // the running ticket's number is always in the answer
  const answer = same && !analysis.customerReply.includes(same.number) ? `${analysis.customerReply}\n\nTicket ID: ${same.number}` : analysis.customerReply;
  const replyId = newId("sam");
  try {
    await db.insert(schema.supportAgentMessages).values({ id: replyId, kind: "customer_reply", ticketId, body: hideProviders(answer), language: analysis.language, status: "draft", aiGenerated: true, aiNote: analysis.understood, dedupeKey, createdBy: AGENT_USER });
  } catch (e) { if (isUnique(e)) return { status: "duplicate" }; throw e; }
  // only the run that saved its answer replaces earlier unsent drafts: a second run for the same message must never throw this one away
  await db.update(schema.supportAgentMessages).set({ status: "discarded", error: "Replaced by a newer draft" }).where(and(eq(schema.supportAgentMessages.ticketId, ticketId), eq(schema.supportAgentMessages.kind, "customer_reply"), eq(schema.supportAgentMessages.status, "draft"), ne(schema.supportAgentMessages.id, replyId)));

  if ((t.duplicateOf ?? null) !== (same?.id ?? null)) await db.update(schema.tickets).set({ duplicateOf: same?.id ?? null }).where(eq(schema.tickets.id, ticketId));
  // a repeated complaint never goes to the courier again
  const partnerMsg = analysis.escalate && f && !same
    ? await raiseWithPartner({ f, ticketId, issueType: analysis.issueType, mail: analysis.partnerBody ? { subject: analysis.partnerSubject, body: analysis.partnerBody } : null,
      pictures: analysis.courierPictures.map((n) => images[n - 1]?.key).filter((k): k is string => !!k) }) : null;
  if (f && !partnerMsg) await db.update(schema.partnerEscalations).set({ ticketId: same?.id ?? ticketId }).where(and(eq(schema.partnerEscalations.shipmentId, f.shipmentId), inArray(schema.partnerEscalations.status, OPEN)));
  await audit({ actorKind: "system", orgId: t.orgId, action: "support_agent.ticket_analyzed", targetType: "ticket", targetId: ticketId, details: { issue: analysis.issueType, escalate: analysis.escalate && !same, language: analysis.language, ...(same ? { duplicateOf: same.number } : {}) } });

  // staff asked for a draft: nothing leaves before a person has read it
  if (opts.draft) return { status: "drafted" };
  // the owner is told by mail when he should talk to this customer himself
  const call = analysis.ownerCall !== "no" ? analysis.ownerCall : analysis.wantsPerson ? "person" : unheard(last) ? "voice" : null;
  if (call) await queueOwnerCall({ reason: call, ticketId, why: analysis.ownerWhy, next: analysis.ownerNext });
  // "I want to talk to a person": the answer says the team was told, so the team really is told, before it goes out
  if (analysis.wantsPerson && (t.care as TicketCare | null)?.why !== WANTS_PERSON) {
    await db.update(schema.tickets).set({ care: { at: new Date().toISOString(), on: "team", why: WANTS_PERSON, next: "Reply to them yourself or call them", nudges: 0 } satisfies TicketCare }).where(eq(schema.tickets.id, ticketId));
    await staffAlert(`${t.category === CHAT_CATEGORY ? "Chat" : "Ticket"} ${t.number}: the customer wants to talk to a person`, `/admin/tickets/?open=${ticketId}`);
  }
  else if (unheard(last)) {
    await db.update(schema.tickets).set({ care: { at: new Date().toISOString(), on: "team", why: VOICE_ONLY, next: "Listen to it and reply" , nudges: 0 } satisfies TicketCare }).where(eq(schema.tickets.id, ticketId));
    await staffAlert(`${t.category === CHAT_CATEGORY ? "Chat" : "Ticket"} ${t.number}: voice message from the customer, please listen and reply`, `/admin/tickets/?open=${ticketId}`);
  }
  // the courier complaint: sent in auto mode, else waits for the owner
  const partnerNote = partnerMsg ? await autoSend(partnerMsg, settings) : "";
  // the customer's answer: at once (customerAutoReply or auto mode), else a draft
  if (!settings.customerAutoReply && settings.mode !== "auto") {
    await staffAlert(`AI drafted a reply for ticket ${t.number}${partnerMsg ? " and a courier complaint" : ""} — approve in Support Agent`);
    return { status: "drafted" };
  }
  await typing.stop();
  const s = await sendDraft(replyId, {}, AGENT_USER);
  // only a person can go on: the owner is reminded until somebody has answered, whatever words the answer used
  if (call) await watchPromise(ticketId, { force: true });
  // off the open list, unless this chat still holds another parcel's problem; a new message here opens it again
  if (s.ok && same && (!row.shipmentId || row.shipmentId === t.shipmentId)) {
    await db.update(schema.tickets).set({ status: "resolved" }).where(and(eq(schema.tickets.id, ticketId), eq(schema.tickets.status, "open"),
      sql`not exists (select 1 from ticket_messages nm where nm.ticket_id = ${ticketId} and nm.author_kind = 'customer' and nm.created_at > ${last.createdAt.toISOString()}::timestamptz + interval '1 millisecond')`));
  }
  if (partnerNote) await staffAlert(`Ticket ${t.number}: AI answered the customer${partnerNote}`);
  return { status: s.ok ? "sent" : "failed" };
}

// ------------------------------------------------------------------ 2. follow-ups

export function followUpText(esc: { awb: string; ref: string; followUps: number; lastSentAt: Date | null; partnerRef?: string | null; createdBy?: string }, signature: string, account?: string | null) {
  const n = esc.followUps + 1;
  const since = esc.lastSentAt ? esc.lastSentAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "our earlier mail";
  const body = [`Dear Team,`, `Reminder ${n}: we have not received a reply to our mail of ${since} about AWB ${esc.awb} (reference ${esc.ref}${esc.partnerRef ? `, your ticket ${esc.partnerRef}` : ""}).`,
    n >= 2 ? "This is now urgent: our customer is waiting. Please escalate internally and reply today with the action taken." : "Please check and reply on this mail with the current status and the action taken.",
    ...(esc.createdBy === PICKUP_BOT ? ["The parcel has still not been picked up. Please send the pickup executive today and share the pickup time."] : []),
    ...(esc.createdBy === CANCEL_BOT ? ["Please cancel this order, make sure the parcel is not collected, and refund the shipping charge to our wallet."] : []),
    ...(account ? [account] : []),
  ].join("\n\n");
  return withSignature(body, signature);
}

/** Complaints whose partner has not replied in time: a follow-up (draft, or sent in auto mode). After the last one the owner is asked to call. */
export async function sweepFollowUps(now = new Date()) {
  const settings = await getAgentSettings();
  if (!settings.enabled) return { drafted: 0 };
  const db = await getDb();
  // no reminder mails while mails wait or go once a day; what staff must look at in a partner's panel still rings
  const E = schema.partnerEscalations, noMails = settings.mode === "auto" && settings.partnerMails !== "each";
  const due = await db.select().from(E).where(and(eq(E.status, "awaiting_reply"), lte(E.nextFollowUpAt, now),
    noMails ? sql`exists (select 1 from support_agent_messages m where m.escalation_id = ${E.id} and m.kind = 'partner_email' and m.status = 'sent' and jsonb_array_length(m.to_emails) = 0)` : undefined)).limit(50);
  let drafted = 0;
  for (const esc of due) {
    if (esc.followUps >= reminderLimit(esc.issueType, settings.maxFollowUps)) {
      await db.update(schema.partnerEscalations).set({ nextFollowUpAt: null, replySummary: esc.replySummary ?? `No reply after ${esc.followUps} follow-up(s) — please call the partner.`, updatedAt: now }).where(eq(schema.partnerEscalations.id, esc.id));
      await staffAlert(`${partnerLabel(esc.provider)} has not answered ${esc.followUps} reminder(s) on AWB ${esc.awb}: please call them`, `/admin/support-agent/?esc=${esc.id}`);
      continue;
    }
    const [first] = await db.select().from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.escalationId, esc.id), eq(schema.supportAgentMessages.kind, "partner_email"), eq(schema.supportAgentMessages.status, "sent"))).limit(1);
    if (!first) continue;
    if (!(first.toEmails as string[]).length) {
      // raised in the partner's panel: only a person can look there
      await db.update(schema.partnerEscalations).set({ followUps: esc.followUps + 1, nextFollowUpAt: new Date(now.getTime() + settings.followUpHours * 3600_000), updatedAt: now }).where(eq(schema.partnerEscalations.id, esc.id));
      await staffAlert(`Check ${partnerLabel(esc.provider)}'s panel for AWB ${esc.awb}${esc.partnerRef ? ` (their ticket ${esc.partnerRef})` : ""} and paste their answer`, `/admin/support-agent/?esc=${esc.id}`);
      continue;
    }
    const id = newId("sam");
    try {
      await db.insert(schema.supportAgentMessages).values({ id, kind: "partner_followup", escalationId: esc.id, ticketId: esc.ticketId, mailboxId: esc.mailboxId, fromEmail: first.fromEmail, toEmails: first.toEmails, ccEmails: first.ccEmails,
        subject: /^re:/i.test(esc.subject) ? esc.subject : `Re: ${esc.subject}`, body: followUpText(esc, settings.signature, accountLines(esc.provider, settings)), language: "English", status: "draft", dedupeKey: `followup:${esc.id}:${esc.followUps + 1}`, createdBy: AGENT_USER });
    } catch (e) { if (isUnique(e)) continue; throw e; }
    // no second draft while this one waits; sending it sets the next time
    await db.update(schema.partnerEscalations).set({ nextFollowUpAt: null, updatedAt: now }).where(eq(schema.partnerEscalations.id, esc.id));
    drafted++;
    if (settings.mode === "auto") await sendDraft(id, {}, AGENT_USER);
  }
  return { drafted };
}

const TEMPORARY = /limit|quota|rate|timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|socket|temporar|try again|\b4\d\d[ -]/i;
/**
 * A mail to a partner that could not leave for a passing reason (Gmail's daily limit, no connection) goes again by itself
 * (owner 2026-12-19: partners were left without our answer). Every 30 minutes, for 3 days; one that was overtaken is dropped.
 */
export async function retryFailedMails(now = new Date()) {
  const settings = await getAgentSettings();
  if (!settings.enabled || settings.mode !== "auto") return { sent: 0, dropped: 0 };
  const db = await getDb();
  const M = schema.supportAgentMessages, E = schema.partnerEscalations;
  const rows = await db.select({ m: M, e: E }).from(M).innerJoin(E, eq(E.id, M.escalationId))
    .where(and(eq(M.status, "failed"), eq(M.direction, "out"), ne(M.kind, "customer_reply"), gte(M.createdAt, new Date(now.getTime() - 3 * 86_400_000)))).orderBy(asc(M.createdAt)).limit(40);
  let sent = 0, dropped = 0;
  for (const { m, e } of rows) {
    if (!TEMPORARY.test(m.error ?? "")) continue;
    const later = await db.select({ dir: M.direction }).from(M).where(and(eq(M.escalationId, e.id), ne(M.kind, "customer_reply"),
      or(and(eq(M.direction, "out"), eq(M.status, "sent"), gt(M.sentAt, m.createdAt)), and(eq(M.direction, "in"), gt(M.createdAt, m.createdAt)))));
    const [newer] = m.kind === "partner_email" && e.shipmentId ? await db.select({ id: E.id }).from(E).where(and(eq(E.shipmentId, e.shipmentId), ne(E.id, e.id), gt(E.lastSentAt, m.createdAt))).limit(1) : [];
    const overtaken = e.status === "resolved" || e.status === "closed" || !!newer || later.some((x) => x.dir === "out") || (m.kind === "partner_followup" && later.length > 0);
    if (overtaken) {
      await db.update(M).set({ status: "discarded" }).where(and(eq(M.id, m.id), eq(M.status, "failed")));
      if (newer && !e.lastSentAt) await db.update(E).set({ status: "closed", updatedAt: now }).where(eq(E.id, e.id));
      dropped++; continue;
    }
    const r = await sendDraft(m.id, {}, AGENT_USER);
    if (r.ok) { sent++; continue; }
    if (r.held) continue;
    const late = "still not sent after 6 hours";
    if (now.getTime() - m.createdAt.getTime() > 6 * 3600_000 && !m.aiNote?.includes(late)) {
      await db.update(M).set({ aiNote: `${m.aiNote ?? ""} ${late}`.trim().slice(0, 600) }).where(eq(M.id, m.id));
      await staffAlert(`Mail to ${partnerLabel(e.provider)} on AWB ${e.awb} ${late}: answer them in their panel`, `/admin/support-agent/?esc=${e.id}`);
    }
    if (/limit|quota/i.test(r.message)) break; // the mailbox is still blocked: the rest waits for the next run
  }
  return { sent, dropped };
}

// ------------------------------------------------------------------ 3. partner replies

/** Read every mailbox for partner replies (subject [VSE-…] or In-Reply-To one of our mails) and update the complaints. */
export async function pollInboxes() {
  const settings = await getAgentSettings();
  if (!settings.enabled) return { read: 0 };
  let read = 0;
  const boxes = await listMailboxes();
  // our own mails reach our other mailboxes too (CC): never read them as a partner's reply
  const ours = new Set([...boxes.map((m) => m.email.toLowerCase()), ...Object.values(settings.accountEmails ?? {}), ...(settings.senderEmail ? [settings.senderEmail] : []), ...parseEmails(settings.copyEmails)]);
  for (const m of boxes) {
    if (!m.active || !m.secretsEnc) continue;
    for (const mail of await readNewMail(m)) {
      if (mail.from && ours.has(mail.from.toLowerCase())) continue;
      if (await handlePartnerMail(m.id, mail)) read++;
    }
  }
  return { read };
}

export async function handlePartnerMail(mailboxId: string, mail: { uid: number; messageId: string | null; inReplyTo: string | null; references: string[]; from: string; subject: string; text: string; attachments?: MailFile[] }) {
  const db = await getDb();
  let esc: typeof schema.partnerEscalations.$inferSelect | undefined;
  const ref = REF_RE.exec(mail.subject)?.[1];
  if (ref) [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.ref, `VSE-${ref.toUpperCase()}`));
  // an answer to the daily mail names many parcels: it is taken apart AWB by AWB
  if (!esc) { const d = await (await import("./digest")).handleDigestReply(mailboxId, mail); if (d !== null) return d; }
  if (!esc) {
    const ids = [mail.inReplyTo, ...mail.references].filter((x): x is string => !!x);
    if (ids.length) {
      const [hit] = await db.select({ e: schema.supportAgentMessages.escalationId }).from(schema.supportAgentMessages).where(and(inArray(schema.supportAgentMessages.messageId, ids), isNotNull(schema.supportAgentMessages.escalationId))).limit(1);
      if (hit?.e) [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, hit.e));
    }
  }
  // a helpdesk that opens its own thread ("Ticket #4821 created – AWB …"): a known partner address naming the AWB or their ticket number
  if (!esc) {
    const subject = mail.subject.toUpperCase();
    // open complaints, and ones closed in the last 14 days: a courier often confirms after we marked it done, and the customer must still hear it
    const open = await db.select().from(schema.partnerEscalations).where(sql`(${schema.partnerEscalations.status} in ('awaiting_reply', 'replied') or (${schema.partnerEscalations.status} in ('resolved', 'closed') and ${schema.partnerEscalations.updatedAt} > now() - interval '14 days'))`).orderBy(desc(schema.partnerEscalations.createdAt)).limit(500);
    const named = (x: string | null, where: string) => !!x && x.length >= 5 && new RegExp(`(^|[^A-Z0-9])${x.toUpperCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Z0-9]|$)`).test(where);
    for (const e of open) {
      if ((named(e.awb, subject) || named(e.partnerRef, subject)) && knownSender(mail.from, await partnerAddresses(e))) { esc = e; break; }
    }
    // a ticket raised in the partner's panel is answered under its own subject, the AWB only in the text (quoted part included):
    // taken only when the text names exactly one open complaint, so their lists and daily reminders never match
    if (!esc && !/^(no-?reply|do-?not-?reply)/i.test(mail.from)) {
      const text = mail.text.toUpperCase();
      const hits = open.filter((e) => named(e.awb, text));
      if (new Set(hits.map((e) => e.awb)).size === 1 && knownSender(mail.from, await partnerAddresses(hits[0]))) esc = hits[0];
    }
  }
  if (!esc) return false;
  // the partner answered to two of our addresses: the same mail in the other mailbox is not a second reply
  if (mail.messageId) {
    const M = schema.supportAgentMessages;
    const [seen] = await db.select({ id: M.id }).from(M).where(and(eq(M.escalationId, esc.id), eq(M.direction, "in"), eq(M.messageId, mail.messageId))).limit(1);
    if (seen) return false;
  }
  const text = (stripQuoted(mail.text) || mail.text).slice(0, 20000);
  return ingestPartnerReply(esc, { text, from: mail.from || null, subject: mail.subject.slice(0, 300), mailboxId, messageId: mail.messageId, inReplyTo: mail.inReplyTo,
    dedupeKey: `in:${mailboxId}:${mail.messageId ?? mail.uid}`, files: mail.attachments, trusted: knownSender(mail.from, await partnerAddresses(esc)) });
}

/** Everybody we write to about this complaint: the saved contacts and the addresses its mails went to. */
async function partnerAddresses(esc: { id: string; provider: string; carrierCode: string | null }) {
  const db = await getDb();
  const { to, cc } = await recipientsFor(esc.provider, esc.carrierCode);
  const mails = await db.select({ to: schema.supportAgentMessages.toEmails, cc: schema.supportAgentMessages.ccEmails }).from(schema.supportAgentMessages)
    .where(and(eq(schema.supportAgentMessages.escalationId, esc.id), eq(schema.supportAgentMessages.direction, "out"), eq(schema.supportAgentMessages.status, "sent")));
  return [...to, ...cc, ...(HELPDESK_SENDERS[esc.provider] ?? []), ...mails.flatMap((m) => [...(m.to as string[]), ...(m.cc as string[])])];
}

/** Staff paste what the partner answered in their panel: it is read and passed on exactly like a mail. */
export async function pastePartnerReply(escId: string, text: string, by: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const db = await getDb();
  const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, escId));
  if (!esc) return { ok: false, message: "Complaint not found" };
  const body = text.trim().slice(0, 8000);
  if (body.length < 3) return { ok: false, message: "Paste the partner's answer" };
  const hash = createHash("sha256").update(body).digest("hex").slice(0, 24);
  const ok = await ingestPartnerReply(esc, { text: body, from: null, subject: "Reply in the partner's panel", mailboxId: null, messageId: null, inReplyTo: null, dedupeKey: `panel:${escId}:${hash}`, trusted: true, by });
  return ok ? { ok: true } : { ok: false, message: "This answer is already saved" };
}

type Incoming = { text: string; from: string | null; subject: string; mailboxId: string | null; messageId: string | null; inReplyTo: string | null; dedupeKey: string; files?: MailFile[]; /** Files saved already (an answer to the daily mail). */ stored?: TicketAttachment[]; trusted: boolean; by?: string };

export async function ingestPartnerReply(esc: typeof schema.partnerEscalations.$inferSelect, a: Incoming): Promise<boolean> {
  const db = await getDb();
  // every courier answer reaches the customer: a complaint our team raised gets a ticket on the customer's account first
  if (!esc.ticketId && esc.shipmentId) {
    const tid = await ticketForComplaint(esc.id).catch((e) => { console.error("[support-agent] ticket for complaint", (e as Error).message); return null; });
    if (tid) esc = { ...esc, ticketId: tid };
  }
  const text = a.text;
  const inId = newId("sam");
  try {
    await db.insert(schema.supportAgentMessages).values({ id: inId, kind: "partner_reply", direction: "in", escalationId: esc.id, ticketId: esc.ticketId, mailboxId: a.mailboxId, fromEmail: a.from, subject: a.subject,
      body: text || "(empty mail)", status: "received", messageId: a.messageId, inReplyTo: a.inReplyTo, dedupeKey: a.dedupeKey, createdBy: a.by ?? null });
  } catch (e) { if (isUnique(e)) return false; throw e; }
  const files = a.stored ?? (await storePartnerFiles(esc.id, a.files));
  if (files.length) await db.update(schema.supportAgentMessages).set({ attachments: files }).where(eq(schema.supportAgentMessages.id, inId));

  const settings = await getAgentSettings();
  const now = new Date();
  let summary = text.replace(/\s+/g, " ").slice(0, 280), outcome: "resolved" | "action_taken" | "needs_info" | "refused" | "no_update" = "no_update", customerUpdate = "", partnerRef = "", read = false, language = "English", partnerAnswer = "", facts: ShipmentFacts | null = null;
  if (await aiReady()) {
    try {
      const [ours] = await db.select({ body: schema.supportAgentMessages.body }).from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.escalationId, esc.id), eq(schema.supportAgentMessages.kind, "partner_email"))).limit(1);
      const [lang] = esc.ticketId ? await db.select({ l: schema.supportAgentMessages.language }).from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.ticketId, esc.ticketId), eq(schema.supportAgentMessages.kind, "customer_reply"))).orderBy(desc(schema.supportAgentMessages.createdAt)).limit(1) : [];
      language = lang?.l ?? language;
      const f = facts = esc.shipmentId ? await shipmentFacts(esc.shipmentId, { refresh: true }) : null;
      const [tk] = esc.ticketId ? await db.select({ category: schema.tickets.category }).from(schema.tickets).where(eq(schema.tickets.id, esc.ticketId)) : [];
      const said = esc.ticketId ? await db.select({ body: schema.ticketMessages.body }).from(schema.ticketMessages).where(and(eq(schema.ticketMessages.ticketId, esc.ticketId), eq(schema.ticketMessages.authorKind, "customer"))).orderBy(desc(schema.ticketMessages.createdAt)).limit(3) : [];
      const r = await readPartnerReply({ chat: tk?.category === CHAT_CATEGORY, customerSaid: said.map((m) => m.body).filter((b) => b.trim()).reverse(), awb: esc.awb, courier: f?.courier ?? esc.carrierCode ?? "courier", ourMail: ours?.body ?? esc.subject, reply: text, customerLanguage: esc.ticketId ? (lang?.l ?? "English") : null,
        facts: f ? factSheet(f) : null, thread: await complaintBrief(esc, 10) });
      summary = r.summary + (r.partnerTicketId ? ` (partner ticket ${r.partnerTicketId})` : "");
      read = true; partnerRef = r.partnerTicketId.trim();
      outcome = r.outcome; customerUpdate = esc.ticketId ? r.customerUpdate : ""; partnerAnswer = r.partnerAnswer?.trim() ?? "";
      await db.update(schema.supportAgentMessages).set({ aiNote: `${r.outcome.replace("_", " ")}: ${summary}`.slice(0, 600) }).where(eq(schema.supportAgentMessages.id, inId));
    } catch (e) { console.error("[support-agent] reply read", (e as Error).message); }
  }
  // the customer is never left without the courier's answer (owner 2026-12-19): no update from the AI, or the AI could not read it → a fixed text goes
  if (esc.ticketId && !customerUpdate.trim() && (!read || outcome === "refused" || outcome === "action_taken" || outcome === "resolved")) customerUpdate = answeredText(esc.awb, language, outcome === "refused");
  // a late answer on a complaint we already marked done is passed on to the customer, but does not start the chase again
  const wasDone = esc.status === "resolved" || esc.status === "closed";
  if (wasDone && outcome !== "needs_info") {
    await db.update(schema.partnerEscalations).set({ lastReplyAt: now, replySummary: summary.slice(0, 600), updatedAt: now }).where(eq(schema.partnerEscalations.id, esc.id));
  } else await db.update(schema.partnerEscalations).set({
    status: outcome === "resolved" ? "resolved" : esc.status === "closed" ? "closed" : "replied", lastReplyAt: now, replySummary: summary.slice(0, 600), ...(partnerRef && !esc.partnerRef ? { partnerRef } : {}),
    // a promise gets a check-back later; a question for us, a refusal (the owner decides) or a fix needs no reminder
    nextFollowUpAt: outcome === "action_taken" || outcome === "no_update" ? new Date(now.getTime() + settings.followUpHours * 3600_000) : null,
    followUps: outcome === "action_taken" ? 0 : esc.followUps, updatedAt: now,
  }).where(eq(schema.partnerEscalations.id, esc.id));
  // keep chasing after an auto-reply / promise: back to waiting so the follow-up sweep sees it
  if (!wasDone && (outcome === "action_taken" || outcome === "no_update")) await db.update(schema.partnerEscalations).set({ status: "awaiting_reply" }).where(eq(schema.partnerEscalations.id, esc.id));
  const todo = [outcome === "refused" ? "they refused, please decide the next step" : null, PANEL_ONLY_RE.test(text) ? `they did not take the email, raise it in ${partnerLabel(esc.provider)}'s panel` : null, !read && esc.ticketId ? "AI could not read it, please read it and tell the customer" : null, esc.ticketId && !customerUpdate.trim() && !partnerAnswer ? "nothing sent to the customer, please check" : null, files.length ? `${files.length} file(s) attached, please check` : null, !a.trusted && customerUpdate.trim() ? "new sender, approve the customer update" : null].filter(Boolean).join("; ");
  await staffAlert(`Courier partner replied on AWB ${esc.awb}${todo ? ` (${todo})` : ""}: ${summary}`, `/admin/support-agent/?esc=${esc.id}`);
  await audit({ actorKind: "system", action: "support_agent.partner_reply", targetType: "partner_escalation", targetId: esc.id, details: { outcome, from: a.from, pastedBy: a.by ?? null, files: files.length } });

  // the answer to a weight dispute settles the customer's wallet by itself
  if (a.trusted) {
    try {
      const [ours] = await db.select({ body: schema.supportAgentMessages.body }).from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.escalationId, esc.id), eq(schema.supportAgentMessages.direction, "out"), ne(schema.supportAgentMessages.kind, "customer_reply"))).orderBy(desc(schema.supportAgentMessages.createdAt)).limit(1);
      await (await import("@/server/weight/partner-answer")).settleWeightFromReply(esc, text, ours?.body ?? esc.subject);
    } catch (e) { console.error("[support-agent] weight answer", (e as Error).message); await staffAlert(`AWB ${esc.awb}: the weight dispute could not be settled by itself, please check`, "/admin/disputes/"); }
  }

  if (customerUpdate.trim() && esc.ticketId) {
    const id = newId("sam");
    try {
      await db.insert(schema.supportAgentMessages).values({ id, kind: "customer_reply", ticketId: esc.ticketId, escalationId: esc.id, body: hideProviders(customerUpdate), status: "draft", aiGenerated: true, aiNote: `${a.trusted ? "" : `Check first: the reply came from ${a.from ?? "an unknown address"}, which is not one of the partner's saved addresses. `}Update from the courier: ${summary}`.slice(0, 600), dedupeKey: `update:${inId}`, createdBy: AGENT_USER });
      // a sender we never wrote to could be anybody: that update waits for a person
      if (a.trusted && (settings.mode === "auto" || settings.customerAutoReply)) {
        const sent = await sendDraft(id, {}, AGENT_USER);
        // done as the customer wanted: the ticket is marked Solved (carry.ts closes it after three quiet days, a reply opens it again)
        if (!sent.ok) await staffAlert(`Customer did NOT get the courier's answer on AWB ${esc.awb} (${sent.message}): send it from To approve`);
        if (sent.ok && read && outcome === "resolved") await solveTicket(esc.ticketId, esc.id);
      }
    } catch (e) { if (!isUnique(e)) throw e; }
  }
  if (partnerAnswer && facts && a.trusted && settings.mode === "auto" && (outcome === "needs_info" || (outcome === "refused" && !wasDone))) {
    try { await answerPartner(esc, facts, partnerAnswer); }
    catch (e) { console.error("[support-agent] answer partner", (e as Error).message); await staffAlert(`AWB ${esc.awb}: the answer to the courier partner did not go, please answer them`, `/admin/support-agent/?esc=${esc.id}`); }
  }
  return true;
}

/**
 * The partner asks for what we already sent, or says we never answered (owner 2026-12-19): our answer goes back at once on
 * their thread, with the files of our earlier mails. At most one such answer in 12 hours, so two robots never talk in a loop.
 */
async function answerPartner(esc: typeof schema.partnerEscalations.$inferSelect, f: ShipmentFacts, body: string) {
  const db = await getDb();
  const M = schema.supportAgentMessages;
  if (!esc.ticketId) return;
  const sent = await db.select().from(M).where(and(eq(M.escalationId, esc.id), eq(M.direction, "out"), eq(M.status, "sent"), ne(M.kind, "customer_reply"))).orderBy(desc(M.createdAt));
  if (sent.some((m) => m.kind === "partner_update" && (m.sentAt ?? m.createdAt).getTime() > Date.now() - 12 * 3600_000)) {
    await staffAlert(`${partnerLabel(esc.provider)} asks again on AWB ${esc.awb} although we answered today: please call them`, `/admin/support-agent/?esc=${esc.id}`);
    return;
  }
  const id = await raiseWithPartner({ f, ticketId: esc.ticketId, issueType: esc.issueType as IssueType, mail: { subject: esc.subject, body }, answering: true });
  if (!id) return;
  const [m] = await db.select({ a: M.attachments }).from(M).where(eq(M.id, id));
  const files: TicketAttachment[] = [];
  let total = 0;
  for (const x of [...((m?.a as TicketAttachment[]) ?? []), ...sent.flatMap((s) => (s.attachments as TicketAttachment[]) ?? [])]) {
    if (files.some((y) => y.key === x.key) || total + x.size > MAIL_FILES_TOTAL) continue;
    total += x.size; files.push(x);
  }
  await db.update(M).set({ attachments: files }).where(eq(M.id, id));
  const note = await autoSend(id, await getAgentSettings());
  if (note) await staffAlert(`AWB ${esc.awb}${note}`);
}

/** The fixed text when the AI gave no customer update for a courier's answer: says only what is sure. */
function answeredText(awb: string, language: string, refused: boolean) {
  if (/hinglish/i.test(language)) return `AWB ${awb} par courier ka jawab aa gaya hai${refused ? ": unhone hamari request maanne se mana kar diya hai" : ""}.\n\nHamari team ise dekh rahi hai, aage ki jaankari yahin denge.`;
  if (/hindi/i.test(language)) return `AWB ${awb} पर courier का जवाब आ गया है${refused ? ": उन्होंने हमारी request मानने से मना कर दिया है" : ""}।\n\nहमारी टीम इसे देख रही है, आगे की जानकारी यहीं देंगे।`;
  return `The courier has answered about AWB ${awb}${refused ? ": they have declined our request" : ""}.\n\nOur team is looking at it and will update you here.`;
}

async function solveTicket(ticketId: string, escId: string) {
  try {
    const db = await getDb();
    const [t] = await db.select({ status: schema.tickets.status }).from(schema.tickets).where(eq(schema.tickets.id, ticketId));
    if (!t || t.status === "resolved" || t.status === "closed") return;
    const { addMessage } = await import("@/server/support/tickets");
    await addMessage({ ticketId, userId: AGENT_USER, authorKind: "staff", body: "", clientId: `solved_${escId}`.slice(0, 64), status: "resolved" });
    await audit({ actorKind: "system", action: "support_agent.ticket_solved", targetType: "ticket", targetId: ticketId, details: { escalation: escId } });
  } catch (e) { console.error("[support-agent] solve ticket", (e as Error).message); }
}

// ------------------------------------------------------------------ Admin lists

export async function pendingDrafts(limit = 100) {
  const db = await getDb();
  return db.select().from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.direction, "out"), ne(schema.supportAgentMessages.kind, "partner_digest"), inArray(schema.supportAgentMessages.status, ["draft", "failed"]))).orderBy(desc(schema.supportAgentMessages.createdAt)).limit(limit);
}
/** Mails that wait while partner mails are paused (or for the daily mail), per partner. */
export async function heldCounts(): Promise<Array<{ provider: string; n: number }>> {
  const db = await getDb(), M = schema.supportAgentMessages, E = schema.partnerEscalations;
  return db.select({ provider: E.provider, n: sql<number>`count(distinct ${E.id})::int` }).from(M).innerJoin(E, eq(E.id, M.escalationId)).where(eq(M.status, "held")).groupBy(E.provider).orderBy(E.provider);
}
export async function escalations(filter: "open" | "all" = "open", limit = 200) {
  const db = await getDb();
  return db.select().from(schema.partnerEscalations).where(filter === "open" ? inArray(schema.partnerEscalations.status, OPEN) : undefined).orderBy(desc(schema.partnerEscalations.updatedAt)).limit(limit);
}
export async function activity(limit = 200) {
  const db = await getDb();
  return db.select().from(schema.supportAgentMessages).orderBy(desc(schema.supportAgentMessages.createdAt)).limit(limit);
}
export async function escalationThread(id: string) {
  const db = await getDb();
  const [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, id));
  if (!esc) return null;
  const msgs = await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.escalationId, id)).orderBy(asc(schema.supportAgentMessages.createdAt));
  return { esc, msgs };
}
