import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { enqueue, type JobResult } from "@/server/jobs/runner";
import { newId } from "@/server/util/ids";
import { DEFAULT_TEMPLATES, renderTemplateBody, templateDef, type TemplateVar } from "@/lib/team/templates";
import { deliveryMode } from "./settings";

/**
 * Portal notification service.
 * - Call it AFTER the triggering transaction has committed.
 * - One row per event + template + recipient + channel (unique dedupe key), so a retried action never sends twice.
 * - Delivery goes through a provider interface. "mock" mode (the default everywhere) stores the message with status
 *   "simulated" and never contacts a provider. "live" mode uses the existing email transport.
 * - Transient failures are retried by the job queue with backoff; the row keeps attempts and the last error.
 */
export type Channel = "email" | "whatsapp" | "in_app";
export interface Recipient { userId?: string | null; name?: string | null; email?: string | null; mobile?: string | null }
export interface NotifyInput {
  /** Stable id of the thing that happened, e.g. "application.received:app_123". */
  eventKey: string;
  templateKey: string;
  channels: Channel[];
  to: Recipient;
  vars: Partial<Record<TemplateVar, string>>;
  record?: { type: string; id: string };
  /**
   * A message a named person sends on purpose to one named person (the staff joining emails). On the live site it is
   * really sent even while the portal is in practice mode; everywhere else it follows the mode like any other message.
   */
  direct?: boolean;
}

export type ProviderResult = { ok: true; providerId: string; simulated: boolean } | { ok: false; error: string; retryable: boolean };
export interface TeamProvider { send(m: { to: string; subject: string | null; body: string }): Promise<ProviderResult> }

const mask = (v: string) => (v.includes("@") ? v.replace(/^(.).*(@.*)$/, "$1***$2") : v.replace(/.(?=.{4})/g, "•"));
const failedOnce = new Set<string>();

/** Mock provider. An address containing "+fail" fails on its first attempt, so failure and retry can be demonstrated. */
export const mockProvider: TeamProvider = {
  async send(m) {
    const k = `${m.to}|${m.subject}|${m.body.length}`;
    if (/\+fail/i.test(m.to) && !failedOnce.has(k)) { failedOnce.add(k); return { ok: false, error: "Simulated provider failure (mock): temporary error", retryable: true }; }
    return { ok: true, providerId: `mock-${Date.now().toString(36)}`, simulated: true };
  },
};

const liveEmail: TeamProvider = {
  async send(m) {
    const { deliver } = await import("@/server/email/transport");
    const { senders } = await import("@/server/email/service");
    const list = await senders();
    const from = list.find((s) => s.isDefault) ?? list[0];
    const r = await deliver({ from: `${from.displayName} <${from.email}>`, to: m.to, subject: m.subject ?? "Vishwaship", text: m.body, html: `<div style="font-family:sans-serif;white-space:pre-wrap">${m.body.replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[c]!)}</div>` });
    return r.ok ? { ok: true, providerId: r.providerId, simulated: false } : r;
  },
};
/** Portal WhatsApp templates are not registered with any provider yet (see the production checklist), so live sends fail clearly. */
const liveWhatsapp: TeamProvider = {
  async send() { return { ok: false, error: "WhatsApp templates for the internal portal are not approved at the provider yet", retryable: false }; },
};

let overrideProviders: Partial<Record<Channel, TeamProvider>> | null = null;
/** Tests only. */
export function setTeamProviders(p: Partial<Record<Channel, TeamProvider>> | null) { overrideProviders = p; }

async function providerFor(channel: Channel, mode: "mock" | "live"): Promise<TeamProvider> {
  if (overrideProviders?.[channel]) return overrideProviders[channel]!;
  if (mode === "mock") return mockProvider;
  return channel === "email" ? liveEmail : liveWhatsapp;
}

/** Newest approved version saved in the database, else the code default. */
export async function resolveTemplate(key: string, channel: "email" | "whatsapp" | "document"): Promise<{ subject: string | null; body: string; version: number } | null> {
  const db = await getDb();
  const [row] = await db.select().from(schema.teamTemplates)
    .where(and(eq(schema.teamTemplates.key, key), eq(schema.teamTemplates.channel, channel), eq(schema.teamTemplates.status, "approved")))
    .orderBy(desc(schema.teamTemplates.version)).limit(1);
  if (row) return { subject: row.subject, body: row.body, version: row.version };
  const d = templateDef(key);
  const body = d?.[channel];
  return d && body ? { subject: channel === "email" ? d.subject ?? null : null, body, version: 0 } : null;
}

export const COMPANY_NAME = "Vishwaship Technology Solutions";

/** Queue the notifications for one event. Returns the ids created now (an empty list when all were duplicates). */
export async function notify(input: NotifyInput): Promise<string[]> {
  const db = await getDb();
  const mode = input.direct && process.env.NODE_ENV === "production" ? "live" : await deliveryMode();
  const vars = { company_name: COMPANY_NAME, candidate_name: input.to.name ?? "", recipient_name: input.to.name ?? "", ...input.vars };
  const created: string[] = [];
  for (const channel of input.channels) {
    const address = channel === "email" ? input.to.email : channel === "whatsapp" ? input.to.mobile : input.to.userId;
    if (!address) continue;
    const tpl = await resolveTemplate(input.templateKey, channel === "in_app" ? "email" : channel);
    if (!tpl) continue;
    const id = newId("tn");
    const ins = await db.insert(schema.teamNotifications).values({
      id, eventKey: input.eventKey, templateKey: input.templateKey, channel, recipientUserId: input.to.userId ?? null,
      recipientAddress: channel === "in_app" ? null : address, recipientMasked: channel === "in_app" ? input.to.name ?? "Team member" : mask(address),
      dedupeKey: `${input.eventKey}|${input.templateKey}|${address.toLowerCase()}|${channel}`, mode,
      subject: tpl.subject ? renderTemplateBody(tpl.subject, vars) : null, body: renderTemplateBody(tpl.body, vars),
      recordType: input.record?.type ?? null, recordId: input.record?.id ?? null,
    }).onConflictDoNothing().returning({ id: schema.teamNotifications.id });
    if (!ins.length) continue; // already queued for this event, template, recipient and channel
    created.push(id);
    const first = await deliverNotification(id);
    if ("retryInSec" in first) await enqueue("team.notify", { id }, { dedupeKey: `team.notify:${id}`, runAt: new Date(Date.now() + first.retryInSec * 1000) });
  }
  return created;
}

export const MAX_NOTIFY_ATTEMPTS = 6;
/** One delivery attempt. Used directly after queueing and by the "team.notify" job for retries. */
export async function deliverNotification(id: string): Promise<JobResult> {
  const db = await getDb();
  const [n] = await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.id, id));
  if (!n || !["queued", "failed"].includes(n.status)) return { done: true };
  if (n.channel === "in_app") {
    await db.update(schema.teamNotifications).set({ status: "sent", sentAt: new Date(), attempts: n.attempts + 1 }).where(eq(schema.teamNotifications.id, id));
    return { done: true };
  }
  const provider = await providerFor(n.channel as Channel, n.mode === "live" ? "live" : "mock");
  let res: ProviderResult;
  try { res = await provider.send({ to: n.recipientAddress ?? "", subject: n.subject, body: n.body }); }
  catch (e) { res = { ok: false, error: (e as Error).message.slice(0, 300), retryable: true }; }
  const attempts = n.attempts + 1;
  if (res.ok) {
    await db.update(schema.teamNotifications).set({ status: res.simulated ? "simulated" : "sent", providerMessageId: res.providerId, sentAt: new Date(), attempts, lastError: null }).where(eq(schema.teamNotifications.id, id));
    return { done: true };
  }
  const giveUp = !res.retryable || attempts >= MAX_NOTIFY_ATTEMPTS;
  await db.update(schema.teamNotifications).set({ status: giveUp ? "failed" : "queued", attempts, lastError: res.error }).where(eq(schema.teamNotifications.id, id));
  return giveUp ? { done: true } : { retryInSec: Math.min(3600, 30 * 2 ** attempts), error: res.error };
}

/** Admin "Retry" on a failed notification. */
export async function retryNotification(id: string): Promise<JobResult> {
  const db = await getDb();
  await db.update(schema.teamNotifications).set({ status: "queued" }).where(and(eq(schema.teamNotifications.id, id), eq(schema.teamNotifications.status, "failed")));
  const r = await deliverNotification(id);
  if ("retryInSec" in r) await enqueue("team.notify", { id, n: Date.now() }, { runAt: new Date(Date.now() + r.retryInSec * 1000) });
  return r;
}

export async function notificationsFor(recordType: string, recordId: string) {
  const db = await getDb();
  return db.select().from(schema.teamNotifications).where(and(eq(schema.teamNotifications.recordType, recordType), eq(schema.teamNotifications.recordId, recordId))).orderBy(desc(schema.teamNotifications.createdAt)).limit(100);
}
export async function notificationHealth() {
  const db = await getDb();
  const rows = await db.select({ status: schema.teamNotifications.status, n: sql<number>`count(*)::int` }).from(schema.teamNotifications).groupBy(schema.teamNotifications.status);
  const failed = await db.select().from(schema.teamNotifications).where(eq(schema.teamNotifications.status, "failed")).orderBy(desc(schema.teamNotifications.createdAt)).limit(50);
  return { counts: Object.fromEntries(rows.map((r) => [r.status, r.n])) as Record<string, number>, failed, templates: DEFAULT_TEMPLATES.length };
}
