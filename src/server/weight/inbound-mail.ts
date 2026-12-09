import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { activeService } from "@/server/integrations/services";
import { safeFetch } from "@/server/security/safe-fetch";
import { newId } from "@/server/util/ids";
import { codRowsFromMail, importCodReceipts } from "@/server/cod/receipts";
import { importWeightReport, parseCourierMails } from "./service";

/**
 * Courier weight-discrepancy e-mails, read automatically.
 *
 * Setup (once): the owner's mailbox forwards the courier's discrepancy mails (Gmail filter → forward) to the Resend
 * receiving address; Resend posts an "email.received" webhook here (signed, Svix scheme); we fetch the mail body from
 * the Resend Receiving API and raise the discrepancies exactly like Admin → Weight Disputes → paste e-mail.
 *
 * Safety: only mails whose original sender is the courier (delhivery.com) are acted on, and only when they match the
 * courier's discrepancy wording and an existing Vishwaship LR. Every inbound mail is logged (inbound_events,
 * provider "courier_mail") so Admin can see what came in — including the Gmail forwarding confirmation mail.
 */

/** The only address read: the owner's Gmail forwards courier mails here. Mail to other addresses (support@ …) is left alone. */
export const COURIER_INBOX = /^noreply@vishwaship\.(com|in)$/i;
export const TRUSTED_SENDER = /@([a-z0-9-]+\.)*delhivery\.com$/i;
const MAX_TEXT = 20_000;

/**
 * Mail people write to us (support@ …). Resend receives all mail for vishwaship.com, so nothing reaches a mailbox the
 * owner reads: each such mail is sent on to the owner's own inbox, with Reply-To set to the writer so "Reply" answers them.
 */
export const SUPPORT_INBOX = /^(support|contact|info|help|care|hello|privacy|legal|billing|security)@vishwaship\.(com|in)$/i;
export const supportForwardTo = () => (process.env.SUPPORT_FORWARD_TO || "vishwashiplogistic@gmail.com").trim().toLowerCase();
/** At most this many forwards a day, so a spam run cannot use up the sending quota that OTP mails need. */
const FORWARD_DAILY_CAP = 60;
const esc = (x: string) => x.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

async function forwardSupportMail(emailId: string, evt: { from?: string; subject?: string }, inbox: string): Promise<{ ok: boolean; message: string }> {
  const db = await getDb();
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.inboundEvents)
    .where(and(eq(schema.inboundEvents.provider, "support_mail"), gte(schema.inboundEvents.createdAt, new Date(Date.now() - 86_400_000))));
  if (n >= FORWARD_DAILY_CAP) return { ok: true, message: "Forward limit for today reached" };
  const id = newId("ie");
  const brief = { from: String(evt.from ?? "").slice(0, 200), subject: String(evt.subject ?? "").slice(0, 300), inbox };
  const ins = await db.insert(schema.inboundEvents).values({ id, provider: "support_mail", dedupeKey: `support_mail:${emailId}`, verified: true, payloadRedacted: brief }).onConflictDoNothing().returning({ id: schema.inboundEvents.id });
  if (!ins.length) return { ok: true, message: "Duplicate" };
  let error: string | null = null;
  try {
    const mail = await fetchReceived(emailId);
    const from = mail.from ?? brief.from;
    const writer = originalSender(from);
    const subject = (mail.subject ?? brief.subject ?? "").slice(0, 300) || "(no subject)";
    const text = (mail.text?.trim() ? mail.text : htmlToText(mail.html ?? "")).slice(0, 100_000);
    const files = Array.isArray(mail.attachments) ? mail.attachments.length : 0;
    const head = `Mail received at ${inbox}\nFrom: ${from}\nSubject: ${subject}${files ? `\nAttachments: ${files} (open resend.com → Emails → Receiving to download)` : ""}\nPress Reply to answer the sender.`;
    const { senders } = await import("@/server/email/service");
    const { deliver } = await import("@/server/email/transport");
    const list = await senders();
    const sender = list.find((x) => x.isDefault && x.status !== "disabled") ?? list[0];
    const r = await deliver({
      from: `${(writer || "Mail").replace(/[<>"]/g, "")} via Vishwaship <${sender.email}>`, replyTo: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(writer) ? writer : null,
      to: supportForwardTo(), subject: `[${inbox}] ${subject}`,
      text: `${head}\n\n----------\n\n${text}`,
      html: `<div style="font:13px Arial,sans-serif;color:#555;border-left:3px solid #f97316;padding:6px 10px;margin-bottom:14px;white-space:pre-line">${esc(head)}</div>${mail.html?.trim() ? mail.html : `<pre style="font:14px Arial,sans-serif;white-space:pre-wrap">${esc(text)}</pre>`}`,
    });
    if (!r.ok) error = r.error;
  } catch (e) { error = (e as Error).message.slice(0, 300); }
  // a failed forward is forgotten (not marked done) so the provider's retry of this webhook tries again
  if (error) {
    await db.delete(schema.inboundEvents).where(eq(schema.inboundEvents.id, id));
    await db.insert(schema.inboundEvents).values({ id: newId("ie"), provider: "support_mail_error", dedupeKey: `support_mail_error:${emailId}:${Date.now()}`, verified: true, payloadRedacted: brief, error }).onConflictDoNothing();
    return { ok: false, message: error };
  }
  await db.update(schema.inboundEvents).set({ processedAt: new Date(), payloadRedacted: { ...brief, status: "forwarded" } }).where(eq(schema.inboundEvents.id, id));
  return { ok: true, message: "Forwarded" };
}

/** Svix / Resend webhook signature: HMAC-SHA256(base64-decoded secret after "whsec_", `${id}.${timestamp}.${body}`), header "v1,<base64> …". */
export function verifyWebhookSignature(raw: string, h: { id: string | null; timestamp: string | null; signature: string | null }, secret: string, now = Date.now()): boolean {
  if (!h.id || !h.timestamp || !h.signature || !secret) return false;
  const ts = Number(h.timestamp);
  if (!Number.isFinite(ts) || Math.abs(now / 1000 - ts) > 300) return false;
  let key: Buffer;
  try { key = Buffer.from(secret.replace(/^whsec_/, ""), "base64"); } catch { return false; }
  if (!key.length) return false;
  const expected = createHmac("sha256", key).update(`${h.id}.${h.timestamp}.${raw}`).digest();
  return h.signature.split(/\s+/).some((part) => {
    const [ver, sig] = part.split(",");
    if (ver !== "v1" || !sig) return false;
    const got = Buffer.from(sig, "base64");
    return got.length === expected.length && timingSafeEqual(got, expected);
  });
}

/** HTML mail → plain text good enough for the courier's tables (cells separated by spaces, rows by new lines). */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>|<\/(p|div|tr|li|h\d|table)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ").replace(/&amp;/gi, "&").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&#8377;|&#x20b9;/gi, "₹").replace(/&#39;|&apos;/gi, "'").replace(/&quot;/gi, '"')
    .replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();
}

/** The mail's own From address. Text inside the body ("Forwarded message … From: …") is never trusted — anyone can type it. */
export function originalSender(from: string): string {
  return ((from.match(/<([^>]+)>/)?.[1] ?? from).trim()).toLowerCase();
}

export type InboundOutcome = { status: "raised" | "cod_recorded" | "no_match" | "ignored" | "error"; message: string; created?: number };

/** Act on one received mail (already authenticated as coming from Resend). */
export async function processCourierMail(m: { from: string; subject: string; text: string; dkimFailed?: boolean }): Promise<InboundOutcome> {
  const sender = originalSender(m.from);
  if (!TRUSTED_SENDER.test(sender)) return { status: "ignored", message: `Not from the courier (${sender || "unknown sender"})` };
  if (m.dkimFailed) return { status: "ignored", message: "Courier signature (DKIM) failed — not acted on; paste it manually if genuine" };
  if (!parseCourierMails(m.text).length) {
    // the courier's COD remittance mail: record what it paid per AWB (clients are paid from it in Admin → COD Remittance)
    const cod = codRowsFromMail(m.subject, m.text);
    if (cod.length) {
      const r = await importCodReceipts(cod, { source: "delhivery_mail", fileName: m.subject.slice(0, 200) || null, actorUserId: null, commit: true });
      return { status: "cod_recorded", message: `COD remittance: ${cod.length} AWB, ${r.matched} matched, ${r.flagged} to check, ₹${(r.totalPaise / 100).toFixed(2)}`, created: r.matched };
    }
    return { status: "ignored", message: "Not a weight-discrepancy or COD remittance mail" };
  }
  const r = await importWeightReport(m.text, { commit: true, actorUserId: null });
  if (r.error) return { status: "error", message: r.error };
  const notes = r.rows.map((x) => `LR ${x.ref}: ${x.status === "ok" ? "raised" : x.message ?? x.status}`).join("; ");
  return { status: r.created || r.revised ? "raised" : "no_match", message: notes.slice(0, 900), created: r.created + r.revised };
}

type Received = { to?: unknown; from?: string; subject?: string; text?: string | null; html?: string | null; attachments?: unknown; authentication?: Record<string, unknown> };

/** Resend "email.received" webhook body (raw, signature already checked). Dedupe on the email id. */
export async function handleReceivedWebhook(raw: string): Promise<{ ok: boolean; message: string }> {
  let evt: { type?: string; data?: { email_id?: string; from?: string; subject?: string; to?: unknown; received_for?: unknown } };
  try { evt = JSON.parse(raw); } catch { return { ok: false, message: "Body is not JSON" }; }
  if (evt.type !== "email.received" || !evt.data?.email_id) return { ok: true, message: "Ignored event" };
  const rcpts = [evt.data.to, evt.data.received_for].flat().filter((x): x is string => typeof x === "string").map((x) => originalSender(x));
  const emailId = String(evt.data.email_id);
  if (!rcpts.some((x) => COURIER_INBOX.test(x))) {
    const inbox = rcpts.find((x) => SUPPORT_INBOX.test(x));
    // our own forwards and system mails never go round again
    if (inbox && originalSender(String(evt.data.from ?? "")) !== supportForwardTo()) return forwardSupportMail(emailId, evt.data, inbox);
    return { ok: true, message: "Not for the courier inbox" };
  }
  const db = await getDb();
  const id = newId("ie");
  const ins = await db.insert(schema.inboundEvents).values({ id, provider: "courier_mail", dedupeKey: `courier_mail:${emailId}`, verified: true,
    payloadRedacted: { from: String(evt.data.from ?? "").slice(0, 200), subject: String(evt.data.subject ?? "").slice(0, 300) } }).onConflictDoNothing().returning({ id: schema.inboundEvents.id });
  if (!ins.length) return { ok: true, message: "Duplicate" };
  let outcome: InboundOutcome; let text = "";
  try {
    const mail = await fetchReceived(emailId);
    text = (mail.text?.trim() ? mail.text : htmlToText(mail.html ?? "")).slice(0, MAX_TEXT);
    const dkim = JSON.stringify(mail.authentication?.dkim ?? "");
    outcome = await processCourierMail({ from: mail.from ?? String(evt.data.from ?? ""), subject: mail.subject ?? "", text, dkimFailed: !!mail.authentication?.dkim && /fail/i.test(dkim) && !/pass/i.test(dkim) });
  } catch (e) { outcome = { status: "error", message: (e as Error).message.slice(0, 300) }; }
  await db.update(schema.inboundEvents).set({
    processedAt: new Date(), error: outcome.status === "error" ? outcome.message : null,
    payloadRedacted: { from: String(evt.data.from ?? "").slice(0, 200), subject: String(evt.data.subject ?? "").slice(0, 300), status: outcome.status, result: outcome.message, preview: text.slice(0, 1500) },
  }).where(eq(schema.inboundEvents.id, id));
  return { ok: true, message: outcome.message };
}

async function fetchReceived(emailId: string): Promise<Received> {
  const v = await activeService("resend");
  const key = (v?.inboundApiKey || v?.apiKey || process.env.RESEND_API_KEY || "").trim();
  if (!key) throw new Error("Resend is not set up (Admin → API Keys & Services)");
  const r = await safeFetch(`https://api.resend.com/emails/receiving/${encodeURIComponent(emailId)}`, { allowedHosts: ["api.resend.com"], timeoutMs: 15_000, headers: { authorization: `Bearer ${key}` } });
  if (!r.ok) throw new Error(`Could not read the mail from Resend (HTTP ${r.status})${r.status === 401 || r.status === 403 ? " — the Resend key needs Full access" : ""}`);
  return (await r.json()) as Received;
}

export async function inboundSecret() {
  return ((await activeService("resend"))?.inboundSecret || process.env.RESEND_INBOUND_SECRET || "").trim();
}

/** Latest inbound courier mails for Admin (what came in and what was done). */
export async function recentCourierMails(limit = 15) {
  const db = await getDb();
  return db.select().from(schema.inboundEvents).where(eq(schema.inboundEvents.provider, "courier_mail")).orderBy(desc(schema.inboundEvents.createdAt)).limit(limit);
}

async function resendGet(path: string): Promise<{ status: number; body: unknown }> {
  const v = await activeService("resend");
  const key = (v?.inboundApiKey || v?.apiKey || process.env.RESEND_API_KEY || "").trim();
  if (!key) return { status: 0, body: "No Resend key" };
  try {
    const r = await safeFetch(`https://api.resend.com${path}`, { allowedHosts: ["api.resend.com"], timeoutMs: 15_000, headers: { authorization: `Bearer ${key}` } });
    return { status: r.status, body: await r.json().catch(() => null) };
  } catch (e) { return { status: 0, body: (e as Error).message.slice(0, 200) }; }
}

/** Admin check: what Resend received lately, what we forwarded, and what failed (senders and subjects only, no mail text). */
export async function supportMailStatus() {
  const db = await getDb();
  const events = await db.select().from(schema.inboundEvents).where(sql`${schema.inboundEvents.provider} in ('support_mail','support_mail_error')`).orderBy(desc(schema.inboundEvents.createdAt)).limit(20);
  const [rec, dom] = await Promise.all([resendGet("/emails/receiving?limit=20"), resendGet("/domains")]);
  const list = (rec.body as { data?: Array<Record<string, unknown>> } | null)?.data;
  const doms = (dom.body as { data?: Array<Record<string, unknown>> } | null)?.data;
  return {
    forwardTo: supportForwardTo(), webhookSecretSet: !!(await inboundSecret()),
    received: { http: rec.status, error: Array.isArray(list) ? null : JSON.stringify(rec.body).slice(0, 200),
      mails: (list ?? []).map((m) => ({ id: m.id, at: m.created_at, from: m.from, to: m.to, subject: String(m.subject ?? "").slice(0, 120) })) },
    domains: { http: dom.status, list: (doms ?? []).map((d) => ({ name: d.name, status: d.status, capabilities: d.capabilities ?? d.capability ?? null, region: d.region })) },
    events: events.map((e) => ({ at: e.createdAt, kind: e.provider, done: !!e.processedAt, error: e.error, ...(e.payloadRedacted as object) })),
  };
}

/** Admin: send one received mail on now (a mail that came before forwarding existed, or whose forward failed). */
export async function forwardReceivedNow(emailId: string) {
  const mail = await fetchReceived(emailId);
  const rcpts = [mail.to].flat().filter((x): x is string => typeof x === "string").map((x) => originalSender(x));
  const inbox = rcpts.find((x) => SUPPORT_INBOX.test(x));
  if (!inbox) return { ok: false, message: "That mail was not written to a support address" };
  return forwardSupportMail(emailId, { from: mail.from, subject: mail.subject }, inbox);
}
