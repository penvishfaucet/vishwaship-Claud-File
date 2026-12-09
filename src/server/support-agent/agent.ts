import "server-only";
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, lte, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { hideProviders } from "@/server/customer-safe";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { categoryLabel } from "@/lib/support";
import { AGENT_DEFAULTS, type AgentSettings, ISSUE_KEYS, type IssueType, issueEnglish, parseEmails, partnerLabel } from "@/lib/support-agent";
import { AgentAiError, aiReady, analyzeTicket, draftComplaint, readPartnerReply } from "./ai";
import { factSheet, findShipmentByAwb, guessIssue, type ShipmentFacts, shipmentFacts } from "./context";
import { getMailbox, listMailboxes, newMessageId, readNewMail, sendFromMailbox, stripQuoted } from "./mailbox";

/**
 * AI support agent (Admin → Support Agent).
 *  - Customer ticket → Claude reads the ticket + the shipment's tracking → a reply in the customer's language and, when
 *    the courier must act, an English complaint mail to the courier partner's escalation team.
 *  - Owner's AWB complaint screen → Claude drafts the English mail; the owner edits and sends.
 *  - Partner mails go out from the owner's own mailbox (Gmail / SMTP). No courier partner (Shipmozo, Shiprocket,
 *    Velocity, Shipora X, Delhivery) documents a ticket API, so email is the channel; the [VSE-…] reference in the
 *    subject threads their replies, which are read from the same inbox. Follow-ups go out when they do not answer.
 *  - Mode "approve" (default): every outbound message waits as a draft for the owner. Mode "auto": sent at once.
 *  - support_agent_messages keeps every draft, sent message and partner reply: the audit log.
 */

const AGENT_USER = "system:support-agent";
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
    followUpHours: Math.min(168, Math.max(4, Math.round(Number(v.followUpHours ?? cur.followUpHours) || 24))),
    maxFollowUps: Math.min(5, Math.max(0, Math.round(Number(v.maxFollowUps ?? cur.maxFollowUps)))),
    signature: String(v.signature ?? cur.signature).slice(0, 600),
    customerAutoReply: v.customerAutoReply ?? cur.customerAutoReply,
    instantAck: v.instantAck ?? cur.instantAck,
    knowledge: String(v.knowledge ?? cur.knowledge).slice(0, 8000),
    teamEmails: v.teamEmails !== undefined ? parseEmails(v.teamEmails).slice(0, 10) : cur.teamEmails,
    dailyDigest: v.dailyDigest ?? cur.dailyDigest,
  };
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: KEY, value: next }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: next, updatedAt: new Date() } });
  await audit({ actorUserId: by, actorKind: "staff", action: "support_agent.settings", details: { enabled: next.enabled, mode: next.mode, mailbox: next.mailboxId, followUpHours: next.followUpHours, maxFollowUps: next.maxFollowUps } });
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
  const cc = parseEmails([...((exact?.ccEmails as string[] | undefined) ?? []), ...((all?.ccEmails as string[] | undefined) ?? [])]).filter((e) => !to.includes(e));
  return { to, cc };
}

// ------------------------------------------------------------------ helpers

const OPEN = ["draft", "awaiting_reply", "replied"];
const REF_RE = /\[?\bVSE-([A-Z0-9]{6})\b\]?/i;
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export const newRef = () => `VSE-${[...randomBytes(6)].map((b) => ALPHA[b % ALPHA.length]).join("")}`;
const withRef = (subject: string, ref: string) => (subject.includes(ref) ? subject : `${subject.trim()} [${ref}]`).replace(/[\r\n]+/g, " ").slice(0, 200);
const isUnique = (e: unknown) => {
  const x = e as { code?: string; cause?: { code?: string }; message?: string };
  return x?.code === "23505" || x?.cause?.code === "23505" || /duplicate key|unique constraint/i.test(x?.message ?? "");
};
const withSignature = (body: string, sig: string) => (sig.trim() && !body.includes(sig.trim()) ? `${body.trim()}\n\n${sig.trim()}` : body.trim());

/** Without Claude: a plain English complaint from the record. */
export function templateMail(issue: IssueType, f: ShipmentFacts, note: string) {
  const ask: Record<IssueType, string> = {
    pickup_delayed: "Please arrange the pickup today and share the pickup status.",
    in_transit_delayed: "Please check with the hub, move the shipment and share the current status and a delivery date.",
    delivery_delayed: "Please deliver the shipment within 24 hours or share the reason for the delay and a firm delivery date.",
    fake_attempt: "The consignee says no delivery attempt was made. Please re-attempt delivery within 24 hours and share proof of the earlier attempt (call log / GPS).",
    reattempt: "Please re-attempt the delivery within 24 hours.",
    delivered_not_received: "The consignee has not received this shipment. Please share the proof of delivery (signature / photo / OTP) and investigate.",
    rto_delayed: "Please return the shipment to the seller and share the RTO status and expected date.",
    damaged: "Please investigate and share your report on the damage.",
    lost: "Please trace the shipment urgently and confirm its status within 48 hours, or process the lost-shipment claim.",
    weight_dispute: "We dispute the charged weight. Please share the weight and dimension images and revise the charge.",
    cod_remittance: "Please confirm the COD remittance date and UTR for this shipment.",
    other: "Please check and reply with the current status.",
  };
  const subject = `${issueEnglish(issue)} — AWB ${f.awb}`;
  const body = [`Dear Team,`, `This is regarding AWB ${f.awb} (${f.courier}). ${issueEnglish(issue)}.`, note.trim() ? `Details: ${note.trim()}` : null,
    `Shipment record:\n${factSheet(f)}`, ask[issue], "Please reply on this mail."].filter(Boolean).join("\n\n");
  return { subject, body };
}

/** Admin bell: a draft is waiting, or a partner replied. */
async function staffAlert(title: string, href = "/admin/support-agent/") {
  try { const db = await getDb(); await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "support_agent", title: title.slice(0, 200), href, perm: "tickets.write" }); }
  catch (e) { console.error("[support-agent] alert", (e as Error).message); }
}

// ------------------------------------------------------------------ complaints (escalations)

export type ComplaintInput = { awb?: string; shipmentId?: string; issueType: string; note?: string; by: string; ticketId?: string | null; draft?: { subject: string; body: string } | null; useAi?: boolean };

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
  const { to, cc } = await recipientsFor(f.provider, f.carrierCode);
  const mailbox = await getMailbox(settings.mailboxId);
  const db = await getDb();
  const escId = newId("pes");
  const subject = withRef(mail.subject || `${issueEnglish(issue)} — AWB ${f.awb}`, ref);
  await db.insert(schema.partnerEscalations).values({ id: escId, ref, shipmentId: f.shipmentId, awb: f.awb, provider: f.provider, carrierCode: f.carrierCode, ticketId: a.ticketId ?? null,
    issueType: issue, status: "draft", mailboxId: mailbox?.id ?? null, subject, createdBy: a.by });
  const msgId = newId("sam");
  await db.insert(schema.supportAgentMessages).values({ id: msgId, kind: "partner_email", escalationId: escId, ticketId: a.ticketId ?? null, mailboxId: mailbox?.id ?? null, fromEmail: mailbox?.email ?? null,
    toEmails: to, ccEmails: cc, subject, body: withSignature(mail.body, settings.signature), language: "English", status: "draft", aiGenerated: ai,
    aiNote: [aiNote, !to.length ? `No escalation email set for ${partnerLabel(f.provider)} — add it in Settings → Escalation contacts, or type the address.` : null].filter(Boolean).join(" ") || null, createdBy: a.by });
  await audit({ actorUserId: a.by.startsWith("system:") ? null : a.by, actorKind: a.by.startsWith("system:") ? "system" : "staff", orgId: f.orgId, action: "support_agent.complaint_drafted", targetType: "partner_escalation", targetId: escId, details: { awb: f.awb, issue, ai, ticket: a.ticketId ?? null } });
  return { ok: true as const, escalationId: escId, messageId: msgId, ref };
}

// ------------------------------------------------------------------ approve / send / discard

export type Edits = { to?: string | string[]; cc?: string | string[]; subject?: string; body?: string };

/**
 * Send a draft (owner's "Approve & send", or the agent in auto mode). A draft is claimed once (draft/failed → sending),
 * so two clicks never send twice. Partner mails go from the mailbox; customer replies are posted on the ticket.
 */
export async function sendDraft(id: string, edits: Edits, by: string): Promise<{ ok: true } | { ok: false; message: string }> {
  const db = await getDb();
  const [m] = await db.select().from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.id, id));
  if (!m || m.direction !== "out") return { ok: false, message: "Message not found" };
  if (m.status === "sent") return { ok: false, message: "Already sent" };
  if (m.status !== "draft" && m.status !== "failed") return { ok: false, message: `This message is ${m.status}` };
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
  const mailbox = await getMailbox(m.mailboxId ?? esc.mailboxId ?? settings.mailboxId);
  if (!mailbox) return { ok: false, message: "Add your mailbox first: Support Agent → Settings → Mailboxes" };
  const subject = withRef((edits.subject ?? m.subject ?? esc.subject).trim() || esc.subject, esc.ref);
  const claimed = await db.update(schema.supportAgentMessages).set({ status: "sending", toEmails: to, ccEmails: cc, subject, body, mailboxId: mailbox.id, fromEmail: mailbox.email, approvedBy: by })
    .where(and(eq(schema.supportAgentMessages.id, id), inArray(schema.supportAgentMessages.status, ["draft", "failed"]))).returning({ id: schema.supportAgentMessages.id });
  if (!claimed.length) return { ok: false, message: "Already being sent" };
  // thread follow-ups under the earlier mails of this complaint
  const earlier = await db.select({ mid: schema.supportAgentMessages.messageId }).from(schema.supportAgentMessages)
    .where(and(eq(schema.supportAgentMessages.escalationId, esc.id), isNotNull(schema.supportAgentMessages.messageId))).orderBy(asc(schema.supportAgentMessages.createdAt));
  const refs = earlier.map((x) => x.mid!).filter(Boolean);
  const messageId = newMessageId(mailbox.email, esc.ref);
  const r = await sendFromMailbox(mailbox, { to, cc, subject, text: body, messageId, inReplyTo: refs.at(-1) ?? null, references: refs });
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
  await audit({ actorUserId: by.startsWith("system:") ? null : by, actorKind: by.startsWith("system:") ? "system" : "staff", action: m.kind === "partner_followup" ? "support_agent.followup_sent" : "support_agent.partner_mail_sent", targetType: "partner_escalation", targetId: esc.id, details: { message: id, from: mailbox.email, to, cc, awb: esc.awb } });
  return { ok: true };
}

export async function discardDraft(id: string, by: string) {
  const db = await getDb();
  const r = await db.update(schema.supportAgentMessages).set({ status: "discarded", approvedBy: by }).where(and(eq(schema.supportAgentMessages.id, id), inArray(schema.supportAgentMessages.status, ["draft", "failed"]))).returning({ esc: schema.supportAgentMessages.escalationId, kind: schema.supportAgentMessages.kind });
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
async function customerName(t: { orgId: string }, authorUserId: string | null) {
  const db = await getDb();
  const [u] = authorUserId ? await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, authorUserId)) : [];
  const first = (u?.name ?? "").trim().split(/\s+/)[0];
  if (first && first.length > 1) return first;
  const [o] = await db.select({ b: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, t.orgId));
  return o?.b ?? null;
}

/** What the AI may know about the customer's account: KYC and wallet. */
async function accountFacts(orgId: string) {
  const db = await getDb();
  const [o] = await db.select({ b: schema.orgs.businessName, kyc: schema.orgs.kycStatus }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
  const [w] = await db.select({ p: schema.wallets.postedPaise }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  if (!o) return null;
  return [`Business: ${o.b}`, `KYC status: ${String(o.kyc).replace(/_/g, " ")}`, w ? `Wallet balance: Rs ${(Number(w.p) / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}` : null].filter(Boolean).join("\n");
}

const DEVANAGARI = /[\u0900-\u097F]/;
/** The formal "we received your ticket" reply (no AI needed): Hindi when the customer wrote in Devanagari, else English. */
export function ackText(name: string | null, number: string, customerText: string) {
  if (DEVANAGARI.test(customerText)) {
    return `${name ? `नमस्ते ${name} जी,` : "नमस्ते,"}\n\nVishwaship Support से संपर्क करने के लिए धन्यवाद। आपका टिकट ${number} हमें मिल गया है और हमारी टीम इस पर काम कर रही है। हम जल्द ही इसी टिकट पर आपको जवाब देंगे — जवाब आपके ईमेल पर भी आएगा।\n\nसादर,\nVishwaship Support Team`;
  }
  return `${name ? `Dear ${name},` : "Dear Customer,"}\n\nThank you for contacting Vishwaship Support. We have received your ticket ${number} and our team is already looking into it. We will reply on this ticket shortly, and you will also receive our reply by email.\n\nWarm regards,\nVishwaship Support Team`;
}

/** Post the acknowledgement once per ticket, and only while nobody from Vishwaship has answered yet. */
async function postAck(t: { id: string; orgId: string; number: string }, msgs: Array<{ authorKind: string; authorUserId: string; body: string }>) {
  if (msgs.some((m) => m.authorKind === "staff")) return false;
  const first = msgs.find((m) => m.authorKind === "customer");
  const { addMessage } = await import("@/server/support/tickets");
  const r = await addMessage({ ticketId: t.id, userId: AGENT_USER, authorKind: "staff", body: ackText(await customerName(t, first?.authorUserId ?? null), t.number, msgs.filter((m) => m.authorKind === "customer").map((m) => m.body).join(" ")), clientId: `ack_${t.id}`.slice(0, 64) });
  if (!r.replay && r.orgId) {
    const db = await getDb();
    await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: r.orgId, kind: "ticket", title: `Ticket ${t.number}: we have received your request`, href: `/portal/support/${t.id}/` });
  }
  return !r.replay;
}

/**
 * A customer wrote on a ticket. With Claude: the formal answer goes on the ticket at once (customerAutoReply; or a draft
 * to approve) and, when the courier must act, the complaint mail (sent in auto mode, else a draft). Without Claude
 * (agent off, no key, Claude busy): a formal "we received your ticket" reply, so nobody waits in silence.
 * Runs once per customer message (dedupe on the message id).
 */
export async function handleTicket(ticketId: string): Promise<{ status: string }> {
  const settings = await getAgentSettings();
  const db = await getDb();
  const [t] = await db.select().from(schema.tickets).where(eq(schema.tickets.id, ticketId));
  if (!t || t.status === "closed") return { status: "closed" };
  const msgs = await db.select().from(schema.ticketMessages).where(eq(schema.ticketMessages.ticketId, ticketId)).orderBy(asc(schema.ticketMessages.createdAt));
  // the acknowledgement is not an answer: a retry after it still writes the real reply
  const last = msgs.filter((m) => m.clientId !== `ack_${t.id}`).at(-1);
  if (!last || last.authorKind !== "customer") return { status: "answered" };
  const ack = async (why: string) => (settings.instantAck && (await postAck(t, msgs)) ? { status: "ack" } : { status: why });
  if (!settings.enabled) return ack("off");
  if (!(await aiReady())) return ack("no_ai");
  const dedupeKey = `ticket:${ticketId}:${last.id}`;
  const [done] = await db.select({ id: schema.supportAgentMessages.id }).from(schema.supportAgentMessages).where(eq(schema.supportAgentMessages.dedupeKey, dedupeKey));
  if (done) return { status: "duplicate" };

  const f = t.shipmentId ? await shipmentFacts(t.shipmentId, { refresh: true }) : null;
  let analysis;
  try {
    analysis = await analyzeTicket({
      category: categoryLabel(t.category), facts: f ? factSheet(f) : null, partner: f ? partnerLabel(f.provider) : null, hint: f ? guessIssue(f) : null,
      customerName: await customerName(t, msgs.find((m) => m.authorKind === "customer")?.authorUserId ?? null), account: await accountFacts(t.orgId), knowledge: settings.knowledge,
      messages: msgs.filter((m) => m.body.trim() && m.clientId !== `ack_${t.id}`).map((m) => ({ who: m.authorKind === "customer" ? "customer" as const : "support" as const, text: m.body })),
    });
  } catch (e) {
    // Claude busy / key problem: the customer is not left waiting; the job tries the AI answer again later
    if (settings.instantAck) await postAck(t, msgs);
    throw e;
  }
  // an earlier unsent draft for this ticket is replaced by this newer one
  await db.update(schema.supportAgentMessages).set({ status: "discarded", error: "Replaced by a newer draft" }).where(and(eq(schema.supportAgentMessages.ticketId, ticketId), eq(schema.supportAgentMessages.kind, "customer_reply"), eq(schema.supportAgentMessages.status, "draft")));
  const replyId = newId("sam");
  try {
    await db.insert(schema.supportAgentMessages).values({ id: replyId, kind: "customer_reply", ticketId, body: hideProviders(analysis.customerReply), language: analysis.language, status: "draft", aiGenerated: true, aiNote: analysis.understood, dedupeKey, createdBy: AGENT_USER });
  } catch (e) { if (isUnique(e)) return { status: "duplicate" }; throw e; }

  let partnerMsg: string | null = null;
  if (analysis.escalate && f) {
    const [open] = await db.select().from(schema.partnerEscalations).where(and(eq(schema.partnerEscalations.shipmentId, f.shipmentId), inArray(schema.partnerEscalations.status, OPEN))).orderBy(desc(schema.partnerEscalations.createdAt)).limit(1);
    if (open) {
      if (!open.ticketId) await db.update(schema.partnerEscalations).set({ ticketId, updatedAt: new Date() }).where(eq(schema.partnerEscalations.id, open.id));
    } else {
      const c = await createComplaint({ shipmentId: f.shipmentId, issueType: analysis.issueType, by: AGENT_USER, ticketId, draft: analysis.partnerBody ? { subject: analysis.partnerSubject, body: analysis.partnerBody } : null });
      if (c.ok) partnerMsg = c.messageId;
    }
  }
  await audit({ actorKind: "system", orgId: t.orgId, action: "support_agent.ticket_analyzed", targetType: "ticket", targetId: ticketId, details: { issue: analysis.issueType, escalate: analysis.escalate, language: analysis.language } });

  // the courier complaint: sent in auto mode, else waits for the owner
  let partnerNote = "";
  if (partnerMsg && settings.mode === "auto") {
    const s = await sendDraft(partnerMsg, {}, AGENT_USER);
    if (!s.ok) { partnerNote = " — the courier complaint could not be sent automatically"; await db.update(schema.supportAgentMessages).set({ aiNote: sql`coalesce(${schema.supportAgentMessages.aiNote}, '') || ${` Auto-send stopped: ${s.message}`}` }).where(eq(schema.supportAgentMessages.id, partnerMsg)); }
  } else if (partnerMsg) partnerNote = " — courier complaint waiting for your approval";
  // the customer's answer: at once (customerAutoReply or auto mode), else a draft
  if (!settings.customerAutoReply && settings.mode !== "auto") {
    await staffAlert(`AI drafted a reply for ticket ${t.number}${partnerMsg ? " and a courier complaint" : ""} — approve in Support Agent`);
    return { status: "drafted" };
  }
  const s = await sendDraft(replyId, {}, AGENT_USER);
  if (partnerNote) await staffAlert(`Ticket ${t.number}: AI answered the customer${partnerNote}`);
  return { status: s.ok ? "sent" : "failed" };
}

// ------------------------------------------------------------------ 2. follow-ups

export function followUpText(esc: { awb: string; ref: string; followUps: number; lastSentAt: Date | null }, signature: string) {
  const n = esc.followUps + 1;
  const since = esc.lastSentAt ? esc.lastSentAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "our earlier mail";
  const body = [`Dear Team,`, `Reminder ${n}: we have not received a reply to our mail of ${since} about AWB ${esc.awb} (reference ${esc.ref}).`,
    n >= 2 ? "This is now urgent: our customer is waiting. Please escalate internally and reply today with the action taken." : "Please check and reply on this mail with the current status and the action taken.",
  ].join("\n\n");
  return withSignature(body, signature);
}

/** Complaints whose partner has not replied in time: a follow-up (draft, or sent in auto mode). After the last one the owner is asked to call. */
export async function sweepFollowUps(now = new Date()) {
  const settings = await getAgentSettings();
  if (!settings.enabled) return { drafted: 0 };
  const db = await getDb();
  const due = await db.select().from(schema.partnerEscalations).where(and(eq(schema.partnerEscalations.status, "awaiting_reply"), lte(schema.partnerEscalations.nextFollowUpAt, now))).limit(50);
  let drafted = 0;
  for (const esc of due) {
    if (esc.followUps >= settings.maxFollowUps) {
      await db.update(schema.partnerEscalations).set({ nextFollowUpAt: null, replySummary: esc.replySummary ?? `No reply after ${esc.followUps} follow-up(s) — please call the partner.`, updatedAt: now }).where(eq(schema.partnerEscalations.id, esc.id));
      continue;
    }
    const [first] = await db.select().from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.escalationId, esc.id), eq(schema.supportAgentMessages.kind, "partner_email"), eq(schema.supportAgentMessages.status, "sent"))).limit(1);
    if (!first) continue;
    const id = newId("sam");
    try {
      await db.insert(schema.supportAgentMessages).values({ id, kind: "partner_followup", escalationId: esc.id, ticketId: esc.ticketId, mailboxId: esc.mailboxId, fromEmail: first.fromEmail, toEmails: first.toEmails, ccEmails: first.ccEmails,
        subject: /^re:/i.test(esc.subject) ? esc.subject : `Re: ${esc.subject}`, body: followUpText(esc, settings.signature), language: "English", status: "draft", dedupeKey: `followup:${esc.id}:${esc.followUps + 1}`, createdBy: AGENT_USER });
    } catch (e) { if (isUnique(e)) continue; throw e; }
    // no second draft while this one waits; sending it sets the next time
    await db.update(schema.partnerEscalations).set({ nextFollowUpAt: null, updatedAt: now }).where(eq(schema.partnerEscalations.id, esc.id));
    drafted++;
    if (settings.mode === "auto") await sendDraft(id, {}, AGENT_USER);
  }
  return { drafted };
}

// ------------------------------------------------------------------ 3. partner replies

/** Read every mailbox for partner replies (subject [VSE-…] or In-Reply-To one of our mails) and update the complaints. */
export async function pollInboxes() {
  const settings = await getAgentSettings();
  if (!settings.enabled) return { read: 0 };
  let read = 0;
  for (const m of await listMailboxes()) {
    if (!m.active || !m.secretsEnc) continue;
    for (const mail of await readNewMail(m)) {
      if (mail.from && mail.from === m.email.toLowerCase()) continue;
      if (await handlePartnerMail(m.id, mail)) read++;
    }
  }
  return { read };
}

export async function handlePartnerMail(mailboxId: string, mail: { uid: number; messageId: string | null; inReplyTo: string | null; references: string[]; from: string; subject: string; text: string }) {
  const db = await getDb();
  let esc: typeof schema.partnerEscalations.$inferSelect | undefined;
  const ref = REF_RE.exec(mail.subject)?.[1];
  if (ref) [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.ref, `VSE-${ref.toUpperCase()}`));
  if (!esc) {
    const ids = [mail.inReplyTo, ...mail.references].filter((x): x is string => !!x);
    if (ids.length) {
      const [hit] = await db.select({ e: schema.supportAgentMessages.escalationId }).from(schema.supportAgentMessages).where(and(inArray(schema.supportAgentMessages.messageId, ids), isNotNull(schema.supportAgentMessages.escalationId))).limit(1);
      if (hit?.e) [esc] = await db.select().from(schema.partnerEscalations).where(eq(schema.partnerEscalations.id, hit.e));
    }
  }
  if (!esc) return false;
  const text = (stripQuoted(mail.text) || mail.text).slice(0, 20000);
  const inId = newId("sam");
  try {
    await db.insert(schema.supportAgentMessages).values({ id: inId, kind: "partner_reply", direction: "in", escalationId: esc.id, ticketId: esc.ticketId, mailboxId, fromEmail: mail.from || null, subject: mail.subject.slice(0, 300),
      body: text || "(empty mail)", status: "received", messageId: mail.messageId, inReplyTo: mail.inReplyTo, dedupeKey: `in:${mailboxId}:${mail.messageId ?? mail.uid}` });
  } catch (e) { if (isUnique(e)) return false; throw e; }

  const settings = await getAgentSettings();
  const now = new Date();
  let summary = text.replace(/\s+/g, " ").slice(0, 280), outcome: "resolved" | "action_taken" | "needs_info" | "no_update" = "no_update", customerUpdate = "";
  if (await aiReady()) {
    try {
      const [ours] = await db.select({ body: schema.supportAgentMessages.body }).from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.escalationId, esc.id), eq(schema.supportAgentMessages.kind, "partner_email"))).limit(1);
      const [lang] = esc.ticketId ? await db.select({ l: schema.supportAgentMessages.language }).from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.ticketId, esc.ticketId), eq(schema.supportAgentMessages.kind, "customer_reply"))).orderBy(desc(schema.supportAgentMessages.createdAt)).limit(1) : [];
      const f = esc.shipmentId ? await shipmentFacts(esc.shipmentId) : null;
      const r = await readPartnerReply({ awb: esc.awb, courier: f?.courier ?? esc.carrierCode ?? "courier", ourMail: ours?.body ?? esc.subject, reply: text, customerLanguage: esc.ticketId ? (lang?.l ?? "English") : null });
      summary = r.summary + (r.partnerTicketId ? ` (partner ticket ${r.partnerTicketId})` : "");
      outcome = r.outcome; customerUpdate = esc.ticketId ? r.customerUpdate : "";
      await db.update(schema.supportAgentMessages).set({ aiNote: `${r.outcome.replace("_", " ")}: ${summary}`.slice(0, 600) }).where(eq(schema.supportAgentMessages.id, inId));
    } catch (e) { console.error("[support-agent] reply read", (e as Error).message); }
  }
  await db.update(schema.partnerEscalations).set({
    status: outcome === "resolved" ? "resolved" : esc.status === "closed" ? "closed" : "replied", lastReplyAt: now, replySummary: summary.slice(0, 600),
    // a promise gets a check-back later; a question for us or a fix needs no reminder
    nextFollowUpAt: outcome === "action_taken" || outcome === "no_update" ? new Date(now.getTime() + settings.followUpHours * 3600_000) : null,
    followUps: outcome === "action_taken" ? 0 : esc.followUps, updatedAt: now,
  }).where(eq(schema.partnerEscalations.id, esc.id));
  // keep chasing after an auto-reply / promise: back to waiting so the follow-up sweep sees it
  if (outcome === "action_taken" || outcome === "no_update") await db.update(schema.partnerEscalations).set({ status: "awaiting_reply" }).where(eq(schema.partnerEscalations.id, esc.id));
  await staffAlert(`Courier partner replied on AWB ${esc.awb}: ${summary}`, `/admin/support-agent/?esc=${esc.id}`);
  await audit({ actorKind: "system", action: "support_agent.partner_reply", targetType: "partner_escalation", targetId: esc.id, details: { outcome, from: mail.from } });

  if (customerUpdate.trim() && esc.ticketId) {
    const id = newId("sam");
    try {
      await db.insert(schema.supportAgentMessages).values({ id, kind: "customer_reply", ticketId: esc.ticketId, escalationId: esc.id, body: hideProviders(customerUpdate), status: "draft", aiGenerated: true, aiNote: `Update from the courier: ${summary}`.slice(0, 600), dedupeKey: `update:${inId}`, createdBy: AGENT_USER });
      if (settings.mode === "auto" || settings.customerAutoReply) await sendDraft(id, {}, AGENT_USER);
    } catch (e) { if (!isUnique(e)) throw e; }
  }
  return true;
}

// ------------------------------------------------------------------ Admin lists

export async function pendingDrafts(limit = 100) {
  const db = await getDb();
  return db.select().from(schema.supportAgentMessages).where(and(eq(schema.supportAgentMessages.direction, "out"), inArray(schema.supportAgentMessages.status, ["draft", "failed"]))).orderBy(desc(schema.supportAgentMessages.createdAt)).limit(limit);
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
