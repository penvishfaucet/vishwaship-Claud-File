import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { activeService } from "@/server/integrations/services";
import { safeFetch } from "@/server/security/safe-fetch";
import { getSetting } from "@/server/quotes/service";
import { newId } from "@/server/util/ids";
import { normMobile } from "@/lib/crm";
import { SITE } from "@/lib/site";
import { addActivity, createLead, getLead, showAsLead } from "./leads";

/**
 * CRM WhatsApp: the business number (99974 04427) on Meta's WhatsApp Cloud API (Admin → API Keys & Services →
 * "WhatsApp for CRM Leads"). Staff send an approved template (intro with photo / video) from a lead, free text inside
 * the 24-hour window after the lead replies, and every reply / delivery tick lands on the lead's timeline.
 */

const GRAPH = "https://graph.facebook.com/v21.0";
const HOSTS = ["graph.facebook.com"];
export const WA_WINDOW_MS = 24 * 3600_000;

export type CrmWaTemplate = {
  name: string; language: string; category: string;
  header: "NONE" | "TEXT" | "IMAGE" | "VIDEO" | "DOCUMENT";
  headerText?: string; body: string; footer?: string; buttons: string[];
  /** Variables in the body, in order: named ("name") or positional ("1"). */
  vars: string[];
};
/** Admin-set photo / video link per template (header media). */
export type CrmWaMedia = Record<string, { url: string }>;
export const MEDIA_SETTING = "crm_wa_media";

/**
 * The business number's Cloud API keys: "WhatsApp for CRM Leads", or — when that is not set up — the "Meta WhatsApp Cloud API"
 * account (owner 2026-11-30: 99974 04427 is connected there; one number for CRM + COD + onboarding messages).
 */
export const crmWaConfig = async () => (await activeService("crm_whatsapp")) ?? (await activeService("meta_whatsapp"));
export const e164 = (mobile: string) => { const m = normMobile(mobile); return /^[6-9]\d{9}$/.test(m) ? `91${m}` : m; };
export const windowOpen = (lastIn: Date | null | undefined, now = Date.now()) => !!lastIn && now - lastIn.getTime() < WA_WINDOW_MS;

type Cfg = Record<string, string>;
export async function graph<T>(cfg: Cfg, path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<{ ok: boolean; status: number; j: T & { error?: { message?: string; error_user_msg?: string; code?: number } } }> {
  const r = await safeFetch(`${GRAPH}/${path}`, {
    method: init.method ?? "GET", allowedHosts: HOSTS, timeoutMs: init.timeoutMs ?? 20_000,
    headers: { authorization: `Bearer ${cfg.accessToken}`, ...(init.body ? { "content-type": "application/json" } : {}) },
    ...(init.body ? { body: JSON.stringify(init.body) } : {}),
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string; error_user_msg?: string; code?: number } };
  return { ok: r.ok && !j.error, status: r.status, j };
}
export const metaError = (j: { error?: { message?: string; error_user_msg?: string } }, status: number) =>
  `WhatsApp: ${j.error?.error_user_msg ?? j.error?.message ?? `HTTP ${status}`}`.slice(0, 300);

type RawTemplate = { name: string; status: string; language: string; category: string; components?: Array<{ type: string; format?: string; text?: string; buttons?: Array<{ text?: string }> }> };

/** Variables of a template body: {{name}} or {{1}}, in order of first use. */
export const bodyVars = (body: string) => [...new Set([...body.matchAll(/\{\{\s*([a-z_][a-z0-9_]*|\d+)\s*\}\}/gi)].map((m) => m[1]))];

export function parseTemplate(t: RawTemplate): CrmWaTemplate {
  const c = (type: string) => t.components?.find((x) => x.type === type);
  const h = c("HEADER");
  const body = c("BODY")?.text ?? "";
  return {
    name: t.name, language: t.language, category: t.category,
    header: (h?.format as CrmWaTemplate["header"]) ?? "NONE", headerText: h?.format === "TEXT" ? h.text : undefined,
    body, footer: c("FOOTER")?.text, buttons: (c("BUTTONS")?.buttons ?? []).map((b) => b.text ?? "").filter(Boolean), vars: bodyVars(body),
  };
}

/** Approved templates of the WhatsApp Business Account (newest first). */
export async function approvedTemplates(cfg?: Cfg | null): Promise<{ ok: true; templates: CrmWaTemplate[] } | { ok: false; message: string }> {
  const c = cfg ?? (await crmWaConfig());
  if (!c) return { ok: false, message: "Connect WhatsApp for CRM in Admin → API Keys & Services first" };
  const r = await graph<{ data?: RawTemplate[] }>(c, `${encodeURIComponent(c.wabaId)}/message_templates?fields=name,status,language,category,components&limit=250`);
  if (!r.ok) return { ok: false, message: metaError(r.j, r.status) };
  return { ok: true, templates: (r.j.data ?? []).filter((t) => t.status === "APPROVED").map(parseTemplate) };
}

/** The value for each body variable: name / first_name / {{1}} → the lead's first name; city / company when asked for. */
export function fillVars(t: Pick<CrmWaTemplate, "vars">, lead: { name: string; city?: string | null; company?: string | null }) {
  const first = (lead.name || "").trim().split(/\s+/)[0] || "there";
  return t.vars.map((v) => {
    const k = v.toLowerCase();
    if (k === "1" || /name/.test(k)) return first;
    if (/city/.test(k)) return lead.city || "your city";
    if (/company|business|brand/.test(k)) return lead.company || "your business";
    return first;
  });
}
export const renderBody = (body: string, vars: string[], values: string[]) => vars.reduce((s, v, i) => s.replace(new RegExp(`\\{\\{\\s*${v}\\s*\\}\\}`, "g"), values[i] ?? ""), body);

/** The Cloud API message for a template: header photo / video link + body variables. */
export function templatePayload(to: string, t: CrmWaTemplate, values: string[], mediaUrl?: string) {
  const components: Array<Record<string, unknown>> = [];
  if (t.header === "IMAGE" || t.header === "VIDEO" || t.header === "DOCUMENT") {
    const kind = t.header.toLowerCase();
    components.push({ type: "header", parameters: [{ type: kind, [kind]: { link: mediaUrl } }] });
  }
  if (t.vars.length) {
    const named = t.vars.some((v) => !/^\d+$/.test(v));
    components.push({ type: "body", parameters: t.vars.map((v, i) => ({ type: "text", text: values[i] ?? "", ...(named ? { parameter_name: v } : {}) })) });
  }
  return { messaging_product: "whatsapp", to, type: "template", template: { name: t.name, language: { code: t.language }, components } };
}

const MEDIA_RE = /^https:\/\/[^\s]+$/i;

async function recordOut(leadId: string, by: string, body: string, meta: Record<string, unknown>) {
  const db = await getDb();
  const lead = await getLead(leadId);
  await addActivity(leadId, "wa_out", body, by, meta);
  await db.update(schema.crmLeads).set({ lastWaOutAt: new Date(), firstMessagedAt: lead?.firstMessagedAt ?? new Date(), waUnread: 0, ...(lead?.status === "new" ? { status: "contacted" } : {}), updatedAt: new Date() })
    .where(eq(schema.crmLeads.id, leadId));
}

// ---------- "typing…" on the customer's WhatsApp (owner 2026-12-17) ----------
/**
 * WhatsApp shows "typing…" until our message arrives, at most 25 seconds, and marks their message read. Meta and the owner
 * want the same: only when a reply is really coming. So: just before a reply goes out, and while staff type in the chat —
 * never for an AI suggestion that waits for a person.
 */
const TYPING_MS = 25_000;
/** How long "typing…" shows before a ready-made reply leaves. */
const TYPING_PAUSE_MS = process.env.VITEST ? 0 : 2_000;
const typingShown = new Map<string, number>();

async function showTyping(cfg: Cfg, leadId: string, inboundMsgId: string): Promise<boolean> {
  try {
    const r = await graph<{ success?: boolean }>(cfg, `${encodeURIComponent(cfg.phoneNumberId)}/messages`, { method: "POST", timeoutMs: 5_000,
      body: { messaging_product: "whatsapp", status: "read", message_id: inboundMsgId, typing_indicator: { type: "text" } } });
    if (!r.ok) return false;
    const now = Date.now();
    for (const [k, at] of typingShown) if (now - at > TYPING_MS) typingShown.delete(k);
    typingShown.set(leadId, now);
    return true;
  } catch { return false; } // only a courtesy: the reply itself goes out anyway
}

/** "typing…" for a lead's open chat. `fresh`: it was not showing already. */
export async function typingForLead(lead: { id: string; lastWaInAt: Date | null }): Promise<{ shown: boolean; fresh: boolean }> {
  const at = typingShown.get(lead.id);
  if (at && Date.now() - at < TYPING_MS - 5_000) return { shown: true, fresh: false };
  if (!windowOpen(lead.lastWaInAt)) return { shown: false, fresh: false };
  const cfg = await crmWaConfig();
  if (!cfg) return { shown: false, fresh: false };
  const A = schema.crmActivities;
  const [m] = await (await getDb()).select({ meta: A.meta }).from(A).where(and(eq(A.leadId, lead.id), eq(A.kind, "wa_in"), sql`${A.meta}->>'waMsgId' is not null`)).orderBy(desc(A.createdAt)).limit(1);
  const id = (m?.meta as { waMsgId?: string } | undefined)?.waMsgId;
  const shown = !!id && (await showTyping(cfg, lead.id, id));
  return { shown, fresh: shown };
}
const typingPause = () => new Promise<void>((r) => setTimeout(r, TYPING_PAUSE_MS));

export type SendResult = { ok: true; message: string } | { ok: false; message: string };

/** Send an approved template (first message / outside the 24-hour window). Photo / video header uses the saved link. */
export async function sendTemplate(leadId: string, templateName: string, by: string, mediaOverride?: string, extraMeta: Record<string, unknown> = {},
  /** values the lead does not hold (e.g. an amount), by variable name */ given: Record<string, string> = {}): Promise<SendResult> {
  const cfg = await crmWaConfig();
  if (!cfg) return { ok: false, message: "WhatsApp for CRM is not connected (Admin → API Keys & Services)" };
  const lead = await getLead(leadId);
  if (!lead?.mobile) return { ok: false, message: "This lead has no mobile number" };
  if (lead.waOptOutAt) return { ok: false, message: "This lead replied STOP on WhatsApp — no template messages to them (they can still write to you)" };
  const list = await approvedTemplates(cfg);
  if (!list.ok) return list;
  // our built-in messages: the formal English version once Meta approves it, else the newest older one still approved
  const chain = (await import("./onboarding-wa")).templateChain(templateName);
  const t = chain.map((n) => list.templates.find((x) => x.name === n)).find((x) => !!x);
  if (!t) return { ok: false, message: "That template is not approved on WhatsApp (yet)" };
  let mediaUrl: string | undefined;
  if (t.header === "IMAGE" || t.header === "VIDEO" || t.header === "DOCUMENT") {
    mediaUrl = mediaOverride?.trim() || (await getSetting<CrmWaMedia>(MEDIA_SETTING, {})).value[t.name]?.url || (await import("./onboarding-wa")).builtinTemplatePhoto(t.name);
    if (!mediaUrl || !MEDIA_RE.test(mediaUrl)) return { ok: false, message: `Add the ${t.header === "VIDEO" ? "video" : "photo"} link for “${t.name}” in CRM Leads → WhatsApp settings` };
  }
  const values = fillVars(t, lead).map((v, i) => given[t.vars[i]] ?? v);
  const r = await graph<{ messages?: Array<{ id: string }> }>(cfg, `${encodeURIComponent(cfg.phoneNumberId)}/messages`, { method: "POST", body: templatePayload(e164(lead.mobile), t, values, mediaUrl) });
  const id = r.j.messages?.[0]?.id;
  if (!r.ok || !id) return { ok: false, message: metaError(r.j, r.status) };
  const text = `${t.header === "IMAGE" ? "🖼️ " : t.header === "VIDEO" ? "🎬 " : ""}${renderBody(t.body, t.vars, values)}`;
  await recordOut(leadId, by, text, { ...extraMeta, waMsgId: id, status: "sent", template: t.name, mediaType: t.header === "NONE" || t.header === "TEXT" ? null : t.header.toLowerCase(), mediaUrl: mediaUrl ?? null });
  return { ok: true, message: `Sent “${t.name}” on WhatsApp` };
}

/** Free text (with an optional photo / video link) — only within 24 hours of the lead's last WhatsApp message. */
export async function sendSession(leadId: string, text: string, by: string, media?: { type: "image" | "video"; url: string }, extraMeta: Record<string, unknown> = {}): Promise<SendResult> {
  const cfg = await crmWaConfig();
  if (!cfg) return { ok: false, message: "WhatsApp for CRM is not connected (Admin → API Keys & Services)" };
  const lead = await getLead(leadId);
  if (!lead?.mobile) return { ok: false, message: "This lead has no mobile number" };
  if (!windowOpen(lead.lastWaInAt)) return { ok: false, message: "WhatsApp allows free messages only within 24 hours of their last reply — send an approved template instead" };
  const body = text.trim();
  if (!body && !media) return { ok: false, message: "Type a message" };
  if (media && !MEDIA_RE.test(media.url)) return { ok: false, message: "The photo / video link must start with https://" };
  // the customer first sees "typing…", then the message (no wait when staff were already typing)
  if ((await typingForLead(lead)).fresh) await typingPause();
  const payload = media
    ? { messaging_product: "whatsapp", to: e164(lead.mobile), type: media.type, [media.type]: { link: media.url, ...(body ? { caption: body.slice(0, 1024) } : {}) } }
    : { messaging_product: "whatsapp", to: e164(lead.mobile), type: "text", text: { body: body.slice(0, 4096), preview_url: true } };
  const r = await graph<{ messages?: Array<{ id: string }> }>(cfg, `${encodeURIComponent(cfg.phoneNumberId)}/messages`, { method: "POST", body: payload });
  const id = r.j.messages?.[0]?.id;
  if (!r.ok || !id) return { ok: false, message: metaError(r.j, r.status) };
  typingShown.delete(lead.id);
  await recordOut(leadId, by, `${media ? (media.type === "image" ? "🖼️ " : "🎬 ") : ""}${body}`, { ...extraMeta, waMsgId: id, status: "sent", mediaType: media?.type ?? null, mediaUrl: media?.url ?? null });
  return { ok: true, message: "Sent on WhatsApp" };
}

// ---------- webhook (messages to / statuses from the CRM number) ----------
export type WaMsg = { from?: string; id?: string; type?: string; context?: { id?: string }; text?: { body?: string }; image?: { caption?: string }; video?: { caption?: string };
  document?: { caption?: string; filename?: string }; audio?: unknown; sticker?: unknown; location?: { name?: string; address?: string };
  button?: { text?: string }; interactive?: { button_reply?: { title?: string }; list_reply?: { title?: string } }; reaction?: { emoji?: string };
  /** Set when the chat was opened from a Click-to-WhatsApp ad (or a Page post): which ad it came from. */
  referral?: { source_type?: string; source_id?: string; source_url?: string; headline?: string; body?: string; ctwa_clid?: string } };

/** "Meta ad (WhatsApp): <headline>" for a message that came from a Click-to-WhatsApp ad, else null. */
export function adReferral(m: WaMsg): { campaign: string; adName: string | null; note: string; fromAd: boolean } | null {
  const r = m.referral;
  if (!r || (!r.source_id && !r.headline && !r.ctwa_clid)) return null;
  const what = r.source_type === "post" ? "Facebook / Instagram post" : "Meta ad";
  const title = (r.headline || r.body || "").trim().slice(0, 120);
  return {
    campaign: `${what} (WhatsApp)${title ? `: ${title}` : ""}`.slice(0, 200),
    adName: r.source_id ? `ad ${r.source_id}` : null, fromAd: r.source_type !== "post",
    note: `📣 Came from ${what.toLowerCase()} → WhatsApp${title ? ` — “${title}”` : ""}${r.source_url ? ` (${r.source_url})` : ""}`.slice(0, 500),
  };
}
type WaStatus = { id?: string; status?: string; errors?: Array<{ title?: string; message?: string }> };
export type WaValue = { metadata?: { phone_number_id?: string }; contacts?: Array<{ wa_id?: string; profile?: { name?: string } }>; messages?: WaMsg[]; statuses?: WaStatus[] };

/** What a message says, as text for the timeline. */
export function messageText(m: WaMsg): string {
  switch (m.type) {
    case "text": return m.text?.body ?? "";
    case "image": return `🖼️ Photo${m.image?.caption ? `: ${m.image.caption}` : ""}`;
    case "video": return `🎬 Video${m.video?.caption ? `: ${m.video.caption}` : ""}`;
    case "document": return `📄 ${m.document?.filename ?? "Document"}${m.document?.caption ? `: ${m.document.caption}` : ""}`;
    case "audio": return "🎤 Voice note";
    case "sticker": return "Sticker";
    case "location": return `📍 Location${m.location?.name ? `: ${m.location.name}` : ""}`;
    case "button": return m.button?.text ?? "";
    case "interactive": return m.interactive?.button_reply?.title ?? m.interactive?.list_reply?.title ?? "";
    case "reaction": return `Reacted ${m.reaction?.emoji ?? ""}`.trim();
    default: return `(${m.type ?? "message"})`;
  }
}

const findActivity = async (waMsgId: string) => {
  const db = await getDb();
  const [a] = await db.select({ id: schema.crmActivities.id, meta: schema.crmActivities.meta }).from(schema.crmActivities).where(sql`${schema.crmActivities.meta}->>'waMsgId' = ${waMsgId}`).limit(1);
  return a ?? null;
};

/** The lead for a WhatsApp number: the most recently active one with that mobile, or a new WhatsApp lead. */
async function leadFor(mobile: string, profileName: string, ad: ReturnType<typeof adReferral> = null) {
  const db = await getDb();
  const m = normMobile(mobile);
  const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.mobile, m)).orderBy(desc(schema.crmLeads.updatedAt)).limit(1);
  if (l) {
    if (ad) await addActivity(l.id, "note", ad.note, null, { adReferral: true });
    if (ad?.fromAd) await showAsLead(l.id);
    return l.id;
  }
  const r = await createLead({ name: profileName || m, mobile: m, source: "whatsapp", campaign: ad?.campaign ?? "WhatsApp message", adName: ad?.adName ?? null, fromAd: ad?.fromAd }, null);
  if (ad) await addActivity(r.id, "note", ad.note, null, { adReferral: true });
  return r.id;
}

const STATUS_RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };

/**
 * The same number also sends buyers' COD / NDR / order updates (one business number for everything): a buyer's reply
 * to one of those messages (a button tap, STOP, or a reply quoting it) is for the COD flow, not a sales lead.
 */
export async function isBuyerReply(m: WaMsg): Promise<boolean> {
  if (m.type === "button" || m.type === "interactive") return true;
  if (m.type === "text" && /^\s*(stop|unsubscribe|बंद|बंद करें)\s*[.!]?\s*$/i.test(m.text?.body ?? "")) return true;
  if (m.context?.id) {
    const db = await getDb();
    const [w] = await db.select({ id: schema.whatsappMessages.id }).from(schema.whatsappMessages).where(eq(schema.whatsappMessages.providerMessageId, m.context.id)).limit(1);
    if (w) return true;
  }
  return false;
}

// ---------- automatic reply (owner 2026-12-07: "working hour and auto reply") ----------
/**
 * Meta gives Cloud API numbers no away / greeting message, so the portal answers: anyone who writes to the business
 * number gets one reply — office-hours text or after-hours text — at most once every 12 hours, and not while staff
 * are already chatting with them. A reply to someone who wrote first is a free service message on Meta.
 */
export type AutoReply = { enabled: boolean; openText: string; closedText: string };
export const AUTO_REPLY_SETTING = "wa_auto_reply";
export const AUTO_REPLY_GAP_MS = 12 * 3600_000;
/** Staff wrote to them this recently: a live chat, no automatic reply. */
export const AUTO_REPLY_STAFF_QUIET_MS = 2 * 3600_000;
const LINKS = "📦 Track a parcel: https://vishwaship.com/track\n💰 Check courier rates: https://vishwaship.com/shipping-rate-calculator\n📝 Create a free account: https://vishwaship.com/signup";
/** Formal English (owner 2026-12-14: every default WhatsApp message in formal English with emojis). */
export const DEFAULT_AUTO_REPLY: AutoReply = {
  enabled: true,
  openText: `Hello {name} 👋\nThank you for contacting *Vishwaship*! 🚚\n\n✅ We have received your message, and our team will reply to you shortly.\n\nIn the meantime:\n${LINKS}\n\n🕙 Office hours: ${SITE.hours}\n📞 Call us: ${SITE.phone}`,
  closedText: `Hello {name} 👋\nThank you for contacting *Vishwaship*! 🚚\n\n🌙 Our office is closed right now. Our hours are *${SITE.hours}*.\n✅ We have received your message, and our team will reply to you first thing when the office opens.\n\nIn the meantime:\n${LINKS}\n\n📧 ${SITE.email}`,
};
/** A saved text that is still the old Hinglish default ("Namaste {name} 🙏 … dhanyavaad"): the English default replaces it. */
const OLD_DEFAULT_REPLY = /^Namaste \{name\} 🙏\n\*Vishwaship\* ko message karne ke liye dhanyavaad/;
const savedText = (v: string | undefined) => (v?.trim() && !OLD_DEFAULT_REPLY.test(v.trim()) ? v.trim() : "");
export async function autoReplySettings(): Promise<AutoReply> {
  const v = (await getSetting<Partial<AutoReply>>(AUTO_REPLY_SETTING, {})).value;
  return { enabled: v.enabled ?? DEFAULT_AUTO_REPLY.enabled, openText: savedText(v.openText) || DEFAULT_AUTO_REPLY.openText, closedText: savedText(v.closedText) || DEFAULT_AUTO_REPLY.closedText };
}
/** Office hours in India: Monday–Saturday, 10 AM – 7 PM IST. */
export function officeOpen(now = new Date()): boolean {
  const ist = new Date(now.getTime() + 330 * 60_000);
  const day = ist.getUTCDay(), h = ist.getUTCHours();
  return day !== 0 && h >= 10 && h < 19;
}
/** The reply text for this moment, with {name} → the sender's first name (or nothing). */
export function autoReplyText(s: AutoReply, profileName: string, now = new Date()): string {
  const first = profileName.trim().split(/\s+/)[0]?.replace(/[^\p{L}\p{N}.'-]/gu, "").slice(0, 30) ?? "";
  return (officeOpen(now) ? s.openText : s.closedText).replace(/\{name\}/g, first).replace(/ {2,}/g, " ").replace(/ ([,!])/g, "$1").slice(0, 4096);
}
/** Should this inbound message get the automatic reply? (no for reactions / stickers, recent auto reply, live staff chat) */
export function wantsAutoReply(a: { type?: string; lastAutoAt: Date | null; lastStaffAt: Date | null; now?: number }): boolean {
  const now = a.now ?? Date.now();
  if (a.type === "reaction" || a.type === "sticker" || a.type === "unsupported") return false;
  if (a.lastAutoAt && now - a.lastAutoAt.getTime() < AUTO_REPLY_GAP_MS) return false;
  if (a.lastStaffAt && now - a.lastStaffAt.getTime() < AUTO_REPLY_STAFF_QUIET_MS) return false;
  return true;
}
/** Leads whose automatic reply is on its way: a second message meanwhile never gets a second one. */
const autoReplying = new Set<string>();
async function maybeAutoReply(cfg: Cfg | null, s: AutoReply, leadId: string, m: WaMsg, profileName: string) {
  if (!cfg?.accessToken || !cfg.phoneNumberId || !m.from || autoReplying.has(leadId)) return;
  autoReplying.add(leadId);
  try { await autoReply(cfg, s, leadId, m, profileName); } finally { autoReplying.delete(leadId); }
}
async function autoReplyDue(leadId: string, type: string | undefined) {
  const db = await getDb();
  const [last] = await db.select({ at: schema.crmActivities.createdAt }).from(schema.crmActivities)
    .where(and(eq(schema.crmActivities.leadId, leadId), eq(schema.crmActivities.kind, "wa_out"), sql`${schema.crmActivities.meta}->>'autoReply' = 'true'`))
    .orderBy(desc(schema.crmActivities.createdAt)).limit(1);
  const [staff] = await db.select({ at: schema.crmActivities.createdAt }).from(schema.crmActivities)
    .where(and(eq(schema.crmActivities.leadId, leadId), eq(schema.crmActivities.kind, "wa_out"), sql`coalesce(${schema.crmActivities.meta}->>'autoReply', '') <> 'true'`, sql`${schema.crmActivities.byUserId} is not null`))
    .orderBy(desc(schema.crmActivities.createdAt)).limit(1);
  return wantsAutoReply({ type, lastAutoAt: last?.at ?? null, lastStaffAt: staff?.at ?? null });
}
async function autoReply(cfg: Cfg, s: AutoReply, leadId: string, m: WaMsg, profileName: string) {
  if (!(await autoReplyDue(leadId, m.type))) return;
  if (m.id && (await showTyping(cfg, leadId, m.id))) {
    await typingPause();
    if (!(await autoReplyDue(leadId, m.type))) return; // answered meanwhile
  }
  const text = autoReplyText(s, profileName);
  const r = await graph<{ messages?: Array<{ id: string }> }>(cfg, `${encodeURIComponent(cfg.phoneNumberId)}/messages`, { method: "POST",
    body: { messaging_product: "whatsapp", to: m.from, type: "text", text: { body: text, preview_url: false } } });
  const id = r.j.messages?.[0]?.id;
  typingShown.delete(leadId);
  // on the lead's timeline, but the chat stays unread for staff (they still have to answer)
  await addActivity(leadId, "wa_out", `🤖 ${text}`, null, id ? { waMsgId: id, status: "sent", autoReply: true } : { status: "failed", autoReply: true, error: metaError(r.j, r.status) });
}

/** Entries of a Meta webhook for the CRM number. Returns how many messages / statuses were stored. */
export async function handleCrmWebhook(body: Record<string, unknown>, phoneNumberId: string, opts: { sharedNumber?: boolean } = {}): Promise<{ messages: number; statuses: number }> {
  const db = await getDb();
  let messages = 0, statuses = 0;
  let auto: { s: AutoReply; cfg: Cfg | null } | null = null;
  const entries = Array.isArray(body.entry) ? (body.entry as Array<{ changes?: Array<{ field?: string; value?: WaValue }> }>) : [];
  for (const e of entries) for (const ch of e.changes ?? []) {
    const v = ch.value ?? {};
    if (v.metadata?.phone_number_id !== phoneNumberId) continue;
    for (const m of v.messages ?? []) {
      if (!m.id || !m.from || (await findActivity(m.id))) continue;
      if (opts.sharedNumber && !m.referral && (await isBuyerReply(m))) continue; // handled by the COD / order flow
      const profile = v.contacts?.find((c) => c.wa_id === m.from)?.profile?.name ?? "";
      const leadId = await leadFor(m.from, profile, adReferral(m));
      const text = messageText(m).slice(0, 2000);
      await db.insert(schema.crmActivities).values({ id: newId("cra"), leadId, kind: "wa_in", body: text, meta: { waMsgId: m.id, type: m.type ?? null }, byUserId: null });
      await db.update(schema.crmLeads).set({ lastWaInAt: new Date(), waUnread: sql`${schema.crmLeads.waUnread} + 1`, lastActivityAt: new Date(), lastNote: `💬 ${text}`.slice(0, 300), updatedAt: new Date() })
        .where(eq(schema.crmLeads.id, leadId));
      messages++;
      // Sales360: STOP ends every template / automated message to this lead; START undoes it
      const { isStopReply } = await import("@/lib/cart-template");
      if (isStopReply(text)) {
        await db.update(schema.crmLeads).set({ waOptOutAt: new Date() }).where(eq(schema.crmLeads.id, leadId));
        await addActivity(leadId, "status", "Replied STOP on WhatsApp — no more template or automatic messages", null, { optOut: true });
        continue;
      }
      if (/^\s*start\s*$/i.test(text)) {
        const done = await db.update(schema.crmLeads).set({ waOptOutAt: null }).where(and(eq(schema.crmLeads.id, leadId), sql`${schema.crmLeads.waOptOutAt} is not null`)).returning({ id: schema.crmLeads.id });
        if (done.length) await addActivity(leadId, "status", "Replied START on WhatsApp — messages allowed again", null, { optOut: false });
      }
      try {
        auto ??= { s: await autoReplySettings(), cfg: (await crmWaConfig()) as Cfg | null };
        // not when the AI salesman answers this lead itself in half a minute
        if (auto.s.enabled && !(m.type !== "reaction" && (await (await import("@/server/sales-ai/auto")).aiWillAnswer(leadId)))) await maybeAutoReply(auto.cfg, auto.s, leadId, m, profile);
      } catch { /* the reply is a courtesy: never fail the webhook over it */ }
      // AI salesman: draft the next reply ~30 s later (automatic mode: sent by itself to new leads)
      if (m.type !== "reaction") {
        try { await (await import("@/server/sales-ai/agent")).queueDraft(leadId); }
        catch (e) { console.error("[sales ai queue]", (e as Error).message); }
      }
    }
    for (const st of v.statuses ?? []) {
      if (!st.id || !st.status) continue;
      const a = await findActivity(st.id);
      if (!a) continue;
      const meta = (a.meta as Record<string, unknown>) ?? {};
      if ((STATUS_RANK[st.status] ?? 0) <= (STATUS_RANK[String(meta.status ?? "")] ?? 0)) continue;
      const err = st.errors?.[0];
      await db.update(schema.crmActivities).set({ meta: { ...meta, status: st.status, ...(err ? { error: err.message ?? err.title ?? "failed" } : {}) } })
        .where(and(eq(schema.crmActivities.id, a.id)));
      statuses++;
    }
  }
  return { messages, statuses };
}

/** Staff opened the lead: its WhatsApp replies are seen. */
export async function markSeen(leadId: string) {
  const db = await getDb();
  await db.update(schema.crmLeads).set({ waUnread: 0 }).where(and(eq(schema.crmLeads.id, leadId), sql`${schema.crmLeads.waUnread} > 0`));
}

/**
 * Automatic first WhatsApp (owner 2026-11-29): a new ad lead gets the approved intro template within a minute, so it
 * hears from Vishwaship before it forgets the ad — staff still call. B2B / cargo campaigns get the B2B template.
 * Off until the owner switches it on in CRM → Messages (needs WhatsApp for CRM connected and approved templates).
 */
export type AutoIntro = { enabled: boolean; template: string; b2bTemplate: string };
export const AUTO_INTRO_SETTING = "crm_auto_intro";
export async function autoIntroSettings(): Promise<AutoIntro> {
  const v = (await getSetting<Partial<AutoIntro>>(AUTO_INTRO_SETTING, {})).value;
  return { enabled: !!v.enabled, template: v.template ?? "", b2bTemplate: v.b2bTemplate ?? "" };
}
export async function sendAutoIntro(leadId: string): Promise<SendResult | null> {
  const cfg = await autoIntroSettings();
  if (!cfg.enabled) return null;
  const lead = await getLead(leadId);
  if (!lead?.mobile || lead.lastWaOutAt) return null; // someone already wrote to them
  const b2b = /b2b|cargo/i.test(`${lead.campaign ?? ""} ${lead.interest ?? ""}`);
  const name = (b2b && cfg.b2bTemplate) || cfg.template;
  if (!name) return null;
  return sendTemplate(leadId, name, "");
}
