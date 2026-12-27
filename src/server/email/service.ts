import "server-only";
import { asc, desc, eq, ne } from "drizzle-orm";
import { ownerCopies } from "@/lib/support-agent";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { AUTH_DEFAULTS, type AuthSettings, DEFAULT_SENDER, EMAIL_EVENTS, type EmailEventKey, eventDef, fillPlaceholders } from "@/lib/email-events";
import { deliver, senderVerification } from "./transport";

const appUrl = () => (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");

// ------------------------------------------------------------------ settings

export async function getAuthSettings(): Promise<AuthSettings> {
  const db = await getDb();
  const [r] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, "auth_settings"));
  return { ...AUTH_DEFAULTS, ...((r?.value as Partial<AuthSettings>) ?? {}) };
}
export async function saveAuthSettings(v: AuthSettings) {
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: "auth_settings", value: v }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: v, updatedAt: new Date() } });
}

/** The default sender always exists (contact@vishwaship.in at first). */
export async function senders() {
  const db = await getDb();
  let rows = await db.select().from(schema.emailSenders).orderBy(desc(schema.emailSenders.isDefault), asc(schema.emailSenders.email));
  if (!rows.length) {
    await db.insert(schema.emailSenders).values({ id: newId("snd"), email: DEFAULT_SENDER.email, displayName: DEFAULT_SENDER.displayName, isDefault: true, status: "pending" }).onConflictDoNothing();
    rows = await db.select().from(schema.emailSenders).orderBy(desc(schema.emailSenders.isDefault), asc(schema.emailSenders.email));
  }
  return rows;
}
export async function refreshSenderStatus(id: string) {
  const db = await getDb();
  const [s] = await db.select().from(schema.emailSenders).where(eq(schema.emailSenders.id, id));
  if (!s) return null;
  const v = await senderVerification(s.email);
  const status = s.status === "disabled" ? "disabled" : v.status;
  await db.update(schema.emailSenders).set({ status, statusDetail: v.detail, checkedAt: new Date() }).where(eq(schema.emailSenders.id, id));
  return { ...s, status, statusDetail: v.detail };
}

export async function template(event: EmailEventKey) {
  const db = await getDb();
  const [t] = await db.select().from(schema.emailTemplates).where(eq(schema.emailTemplates.event, event));
  const d = eventDef(event)!;
  return { subject: t?.subject ?? d.subject, body: t?.body ?? d.body, custom: !!t };
}
export async function rule(event: EmailEventKey) {
  const db = await getDb();
  const [r] = await db.select().from(schema.emailRules).where(eq(schema.emailRules.event, event));
  const d = eventDef(event)!;
  return { enabled: r?.enabled ?? d.defaults.enabled, senderId: r?.senderId ?? null, toClient: r?.toClient ?? d.defaults.toClient, toRecipient: r?.toRecipient ?? d.defaults.toRecipient };
}
export async function allRules() {
  return Promise.all(EMAIL_EVENTS.map(async (e) => ({ event: e.key, ...(await rule(e.key)) })));
}

/** Sender for an event: the rule's sender if usable, else the default sender. */
async function senderFor(event: EmailEventKey, override?: string | null) {
  const list = await senders();
  const want = override ?? (await rule(event)).senderId;
  const chosen = (want && list.find((s) => s.id === want && s.status !== "disabled")) || list.find((s) => s.isDefault) || list[0];
  return chosen;
}

// ------------------------------------------------------------------ render

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** Branded email: dark-blue header with the white-lettered Vishwaship logo (readable in light and dark mail apps), the message, an optional button. Placeholder values are HTML-escaped. */
export function renderEmail(event: EmailEventKey, tpl: { subject: string; body: string }, vars: Record<string, string>) {
  const d = eventDef(event)!;
  // shipment emails: "· Buyer (City, State)" on the subject and a details table under the message (shipment-details.ts)
  const subj0 = fillPlaceholders(tpl.subject, vars);
  const suffix = vars.subject_suffix && !subj0.includes(vars.subject_suffix.trim()) ? vars.subject_suffix : "";
  const subject = (subj0 + suffix).replace(/[\r\n]+/g, " ").slice(0, 200);
  const details = (vars.details_block ?? "").split("\n").map((l) => { const i = l.indexOf(": "); return i > 0 ? [l.slice(0, i), l.slice(i + 2)] : null; }).filter((x): x is string[] => !!x && !!x[1]);
  const text = fillPlaceholders(tpl.body, vars) + (details.length ? `\n\n${vars.details_title || "Shipment details"}\n${details.map(([k, v]) => `${k}: ${v}`).join("\n")}` : "");
  const safe: Record<string, string> = Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, esc(v)]));
  const paragraphs = fillPlaceholders(esc(tpl.body).replace(/\{\{\s*([a-z_]+)\s*\}\}/g, "{{$1}}"), safe)
    .split(/\n{2,}/).filter((p) => !d.buttons || p.trim()).map((p) => {
      const isCode = !!d.secret?.includes("otp") && !!vars.otp && p.trim() === esc(vars.otp);
      return isCode ? `<p style="margin:18px 0;font-size:30px;letter-spacing:8px;font-weight:700;color:#051C46">${p.trim()}</p>` : `<p style="margin:0 0 14px">${(d.buttons ? p.replace(/^([^\n:]{2,40}:)\n/, "<b>$1</b>\n") : p).replace(/\n/g, "<br>")}</p>`;
    });
  const actions = (d.buttons ?? []).filter((b) => vars[b.var]).map((b) => `<a href="${esc(vars[b.var])}" style="background:${b.color};color:#ffffff;text-decoration:none;font-weight:700;padding:13px 22px;border-radius:999px;display:inline-block;line-height:1.3;margin:6px 8px 6px 0">${esc(b.label)}</a>`).join("");
  const htmlBody = actions ? [paragraphs[0], `<p style="margin:6px 0 18px;line-height:2.8">${actions}</p>`, ...paragraphs.slice(1)].join("") : paragraphs.join("");
  const b2 = d.button2 && vars[d.button2.var] ? `<a href="${esc(vars[d.button2.var])}" style="background:#ffffff;color:#051C46;text-decoration:none;font-weight:700;padding:10px 20px;border-radius:999px;display:inline-block;border:2px solid #051C46;margin:6px 0">${esc(d.button2.label)}</a>` : "";
  const button = (d.button && vars.tracking_link) || b2 ? `<p style="margin:22px 0;line-height:2.6">${d.button && vars.tracking_link ? `<a href="${esc(vars.tracking_link)}" style="background:#E5540C;color:#ffffff;text-decoration:none;font-weight:700;padding:12px 22px;border-radius:999px;display:inline-block;margin:6px 10px 6px 0">${esc(d.button)}</a>` : ""}${b2}</p>` : "";
  const detailsHtml = details.length ? `<table role="presentation" cellspacing="0" cellpadding="0" style="width:100%;margin:6px 0 4px;border:1px solid #dbe3ee;border-radius:10px;border-collapse:separate;font-size:14px"><tr><td colspan="2" style="padding:10px 14px;background:#051C46;color:#ffffff;border-radius:10px 10px 0 0;font-weight:700">${esc(vars.details_title || "Shipment details")}</td></tr>${details.map(([k, v]) => `<tr><td style="padding:7px 14px;color:#4a5a78;width:110px;border-top:1px solid #e9eef5">${esc(k)}</td><td style="padding:7px 14px;font-weight:600;border-top:1px solid #e9eef5">${esc(v)}</td></tr>`).join("")}</table>` : "";
  const html = `<!doctype html><html><body style="margin:0;background:#f4f6fa;font-family:Roboto,Arial,sans-serif;color:#051C46">
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f4f6fa;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="560" cellspacing="0" cellpadding="0" style="max-width:560px;width:100%;background:#ffffff;border-radius:16px;border:1px solid #dbe3ee">
<tr><td bgcolor="#051C46" style="padding:18px 26px;background:#051C46;border-radius:16px 16px 0 0"><img src="${appUrl()}/brand/vishwaship-logo-on-dark.png" alt="vishwaship.com" height="52" style="height:52px;width:auto;display:block;color:#ffffff;font-size:20px;font-weight:700"></td></tr>
<tr><td style="padding:24px 26px 24px;font-size:15px;line-height:1.55">${htmlBody}${detailsHtml}${button}</td></tr>
<tr><td style="padding:14px 26px;border-top:1px solid #e9eef5;font-size:12px;color:#4a5a78">Vishwaship · <a href="${appUrl()}" style="color:#0057B8">${appUrl().replace(/^https?:\/\//, "")}</a></td></tr>
</table></td></tr></table></body></html>`;
  return { subject, html, text };
}

const mask = (event: EmailEventKey, vars: Record<string, string>) => {
  const secret = new Set(eventDef(event)?.secret ?? []);
  return Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, secret.has(k) ? "••••••" : v]));
};

// ------------------------------------------------------------------ send

export type SendArgs = { event: EmailEventKey; to: string; toKind: "client" | "recipient" | "signup" | "test" | "courier"; vars: Record<string, string>;
  orgId?: string | null; shipmentId?: string | null; dedupeKey?: string; senderId?: string | null; template?: { subject: string; body: string }; ignoreRule?: boolean;
  /** Files attached (base64). Not stored: a retry rebuilds them (see attachmentsFor). */
  attachments?: Array<{ filename: string; content: string }> };

/** Attachments an event rebuilds on Retry (they are not kept in Email Logs). */
async function attachmentsFor(event: string, vars: Record<string, string>) {
  if (event === "cod_remittance_paid" && vars.payout_id) {
    const { remittanceAttachments } = await import("@/server/cod/remit-email");
    return remittanceAttachments(vars.payout_id);
  }
  if (event === "gst_invoice_issued" && vars.document_id) {
    const { invoiceAttachments } = await import("@/server/gst/monthly");
    return invoiceAttachments(vars.document_id);
  }
  if (event === "staff_agreement_signed" && vars.document_id) {
    const { signedAgreementAttachment } = await import("@/server/staff-joining");
    return signedAgreementAttachment(vars.document_id);
  }
  if (event === "courier_ticket" && vars.ticket_id) {
    const { courierTicketAttachments } = await import("@/server/support/courier-tickets");
    return courierTicketAttachments(vars.ticket_id);
  }
  return undefined;
}

/**
 * Send one email and record it in Email Logs. A dedupeKey already logged returns "duplicate" without sending.
 * Secrets (the OTP) are never stored: the log keeps masked values, so such emails are not retryable.
 */
export async function sendEmail(a: SendArgs): Promise<{ status: "sent" | "failed" | "skipped" | "duplicate"; logId?: string; error?: string }> {
  const db = await getDb();
  const to = a.to.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) return { status: "skipped", error: "No valid email address" };
  if (!a.ignoreRule && !(await rule(a.event)).enabled) return { status: "skipped", error: "Rule is off" };
  const sender = await senderFor(a.event, a.senderId);
  const tpl = a.template ?? (await template(a.event));
  const m = renderEmail(a.event, tpl, a.vars);
  const id = newId("eml");
  const secretEvent = !!eventDef(a.event)?.secret?.length;
  try {
    await db.insert(schema.emailLogs).values({ id, event: a.event, dedupeKey: a.dedupeKey ?? null, orgId: a.orgId ?? null, shipmentId: a.shipmentId ?? null, toEmail: to, toKind: a.toKind,
      senderEmail: sender.email, subject: secretEvent ? fillPlaceholders(tpl.subject, mask(a.event, a.vars)) : m.subject, vars: mask(a.event, a.vars), status: "queued", retryable: !secretEvent });
  } catch (e) {
    if (/unique|duplicate/i.test((e as Error).message) || (e as { code?: string; cause?: { code?: string } }).code === "23505" || (e as { cause?: { code?: string } }).cause?.code === "23505") return { status: "duplicate" };
    throw e;
  }
  return attempt(id, { from: `${sender.displayName} <${sender.email}>`, replyTo: sender.replyTo, to, subject: m.subject, html: m.html, text: m.text, ...(a.attachments?.length ? { attachments: a.attachments } : {}) }, a.toKind, a.event);
}

/**
 * Mails to a courier partner (Courier Tickets, weight disputes) leave from the one Gmail the owner chose for partners, so the
 * whole conversation is in one inbox. Null while that mailbox is not connected: the normal sender is used.
 */
async function deliverToPartner(id: string, mail: Parameters<typeof deliver>[0]): Promise<Awaited<ReturnType<typeof deliver>> | null> {
  const { getAgentSettings, partnerMailbox } = await import("@/server/support-agent/agent");
  const { newMessageId, sendFromMailbox } = await import("@/server/support-agent/mailbox");
  const settings = await getAgentSettings();
  const box = settings.senderEmail ? await partnerMailbox(settings) : null;
  if (!box || box.email.toLowerCase() !== settings.senderEmail) return null;
  const messageId = newMessageId(box.email, id);
  const r = await sendFromMailbox(box, { to: [mail.to], cc: (mail.cc ?? []).filter((e) => e !== box.email.toLowerCase()), subject: mail.subject, text: mail.text, messageId, attachments: mail.attachments?.map((f) => ({ filename: f.filename, content: Buffer.from(f.content, "base64") })) });
  if (r.ok) await (await getDb()).update(schema.emailLogs).set({ senderEmail: box.email }).where(eq(schema.emailLogs.id, id));
  return r.ok ? { ok: true, providerId: messageId } : { ok: false, error: r.error, retryable: true };
}

/**
 * The owner's CC (Support Agent → Settings, owner 2026-12-22): every mail to a courier partner and the customer's ticket
 * received / solved and failed delivery (NDR) mails. Replies to customers only when switched on: each copy uses the daily limit that OTP mails need.
 * Never on codes, invoices or tracking mails.
 */
async function copiesFor(event: string, toKind: string, to: string): Promise<string[]> {
  if (toKind !== "courier" && !["ticket_received", "ticket_resolved", "ticket_reply", "shipment_ndr"].includes(event)) return [];
  const { getAgentSettings } = await import("@/server/support-agent/agent");
  const s = await getAgentSettings();
  return event === "ticket_reply" && !s.copyReplies ? [] : ownerCopies(s, [to]);
}

async function attempt(id: string, bare: Parameters<typeof deliver>[0], toKind: string, event: string) {
  const db = await getDb();
  const cc = await copiesFor(event, toKind, bare.to);
  const mail = cc.length ? { ...bare, cc } : bare;
  const r = (toKind === "courier" ? await deliverToPartner(id, mail) : null) ?? (await deliver(mail));
  const [cur] = await db.select({ attempts: schema.emailLogs.attempts }).from(schema.emailLogs).where(eq(schema.emailLogs.id, id));
  if (r.ok) {
    await db.update(schema.emailLogs).set({ status: "sent", providerId: r.providerId, error: null, sentAt: new Date(), attempts: (cur?.attempts ?? 0) + 1 }).where(eq(schema.emailLogs.id, id));
    return { status: "sent" as const, logId: id };
  }
  await db.update(schema.emailLogs).set({ status: "failed", error: r.error, attempts: (cur?.attempts ?? 0) + 1 }).where(eq(schema.emailLogs.id, id));
  return { status: "failed" as const, logId: id, error: r.error };
}

/** Admin "Retry" on a failed email: same recipient, current sender + template, stored (non-secret) values. */
export async function retryEmail(logId: string) {
  const db = await getDb();
  const [l] = await db.select().from(schema.emailLogs).where(eq(schema.emailLogs.id, logId));
  if (!l) return { ok: false as const, message: "Email not found" };
  if (l.status === "sent") return { ok: false as const, message: "Already sent" };
  if (l.event === "staff_joining") return { ok: false as const, message: "This mail held a one-time password link. Send a new one from Admin → Staff & Roles → Joining & pay → Send again." };
  if (!l.retryable) return { ok: false as const, message: "This email contained a one-time code and cannot be re-sent — the customer can tap Resend OTP" };
  const event = l.event as EmailEventKey;
  const sender = await senderFor(event);
  const m = renderEmail(event, await template(event), l.vars as Record<string, string>);
  await db.update(schema.emailLogs).set({ senderEmail: sender.email, subject: m.subject }).where(eq(schema.emailLogs.id, logId));
  const att = await attachmentsFor(l.event, l.vars as Record<string, string>);
  const r = await attempt(logId, { from: `${sender.displayName} <${sender.email}>`, replyTo: sender.replyTo, to: l.toEmail, subject: m.subject, html: m.html, text: m.text, ...(att?.length ? { attachments: att } : {}) }, l.toKind, l.event);
  return r.status === "sent" ? { ok: true as const } : { ok: false as const, message: r.error ?? "Failed again" };
}

export async function emailLogs(limit = 200) {
  const db = await getDb();
  return db.select().from(schema.emailLogs).orderBy(desc(schema.emailLogs.createdAt)).limit(limit);
}

/** Which rules use each sender (rule senderId, or the default sender when a rule has none). */
export async function senderUsage() {
  const list = await senders();
  const rules = await allRules();
  const def = list.find((s) => s.isDefault)?.id;
  return Object.fromEntries(list.map((s) => [s.id, rules.filter((r) => (r.senderId ?? def) === s.id).map((r) => r.event)]));
}

/** Point every rule using `fromId` to `toId` (used before disabling / removing a sender). */
export async function moveRules(fromId: string, toId: string, by: string) {
  const db = await getDb();
  const list = await senders();
  const def = list.find((s) => s.isDefault)?.id;
  for (const r of await allRules()) if ((r.senderId ?? def) === fromId) {
    await db.insert(schema.emailRules).values({ event: r.event, enabled: r.enabled, senderId: toId, toClient: r.toClient, toRecipient: r.toRecipient, updatedBy: by })
      .onConflictDoUpdate({ target: schema.emailRules.event, set: { senderId: toId, updatedBy: by, updatedAt: new Date() } });
  }
  if (def === fromId) {
    await db.update(schema.emailSenders).set({ isDefault: false }).where(ne(schema.emailSenders.id, toId));
    await db.update(schema.emailSenders).set({ isDefault: true }).where(eq(schema.emailSenders.id, toId));
  }
}

