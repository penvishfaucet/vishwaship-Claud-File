import "server-only";
import type { ProviderContext } from "@/server/providers/types";
import type { WatiSendResult } from "./wati";

/**
 * Meta WhatsApp Cloud API (graph.facebook.com). Keys come from Admin → API Keys & Services → Meta WhatsApp.
 * Templates must be approved in WhatsApp Manager; named variables ({{buyer_name}} …) are filled by name.
 */
const GRAPH = "https://graph.facebook.com/v21.0";

/** Variables used in an approved template body, in order (named: {{buyer_name}}; numbered {{1}} are not supported). */
export const templateVars = (body: string) => [...new Set([...body.matchAll(/\{\{\s*([a-z_][a-z0-9_]*)\s*\}\}/gi)].map((m) => m[1]))];

export async function metaSendTemplate(ctx: ProviderContext, a: { toE164: string; templateName: string; language: string; body: string; params: Record<string, string>; headerImageUrl?: string; headerImageId?: string }): Promise<WatiSendResult> {
  const phoneId = String(ctx.secrets.phoneNumberId ?? ""), token = String(ctx.secrets.accessToken ?? "");
  if (!phoneId || !token) return { ok: false, error: "Meta WhatsApp phone number ID / token not configured", retryable: false };
  const names = templateVars(a.body);
  const components: Array<Record<string, unknown>> = names.length ? [{ type: "body", parameters: names.map((n) => ({ type: "text", parameter_name: n, text: a.params[n] ?? "" })) }] : [];
  // templates created with a photo header need the photo again on every send
  // an uploaded media ID first: Meta then never has to fetch the photo from our host (#131053 when that is slow)
  if (a.headerImageId) components.unshift({ type: "header", parameters: [{ type: "image", image: { id: a.headerImageId } }] });
  else if (a.headerImageUrl) components.unshift({ type: "header", parameters: [{ type: "image", image: { link: a.headerImageUrl } }] });
  let r: Response;
  try {
    r = await ctx.fetch(`${GRAPH}/${encodeURIComponent(phoneId)}/messages`, {
      method: "POST", timeoutMs: 15_000, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", to: a.toE164.replace(/^\+/, ""), type: "template", template: { name: a.templateName, language: { code: a.language || "en" }, components } }),
    });
  } catch (e) {
    return { ok: false, error: `Network error: ${(e as Error).message}`, retryable: true };
  }
  const j = (await r.json().catch(() => ({}))) as { messages?: Array<{ id: string }>; error?: { message?: string; code?: number } };
  if (r.ok && j.messages?.[0]?.id) return { ok: true, providerMessageId: j.messages[0].id };
  const msg = `Meta: ${j.error?.message ?? `HTTP ${r.status}`}`.slice(0, 200);
  return { ok: false, error: msg, retryable: r.status === 429 || r.status >= 500 || j.error?.code === 131016 };
}

export type InboundWa = { eventType: string; waId: string; msgId: string; replyText: string; replyContextId: string; deliveryStatus: string | null; isReply: boolean;
  /** Why a sent message failed later (Meta status "failed" carries errors[]), e.g. "Meta: (#131026) Message undeliverable". */
  deliveryError?: string };

/** Plain-language hints for Meta's delivery failure codes (the raw code and title are always kept too). */
const FAIL_HINTS: Record<number, string> = {
  131026: "the number is not on WhatsApp, uses an old WhatsApp version, or has not accepted WhatsApp's latest terms",
  131047: "more than 24 hours since the buyer last messaged; only an approved template can be sent",
  131049: "Meta held this message back to protect the buyer's experience; try again later",
  131050: "the buyer stopped marketing messages from this business",
  131051: "unsupported message type",
  131052: "media download error",
  131053: "header photo could not be fetched by Meta (check the image link)",
  131056: "too many messages to this number in a short time; try again later",
  132000: "template variables do not match the approved template",
  132001: "template name / language not found on Meta (not approved in this language)",
  132012: "template parameters do not match the approved template (e.g. header photo)",
  130472: "Meta did not deliver this as part of an experiment; try again later",
};

/** "Meta: (#131026) Message undeliverable — details / hint" from one entry of a status' errors[]. */
export function metaFailureText(err: { code?: number; title?: string; message?: string; error_data?: { details?: string } } | undefined) {
  if (!err) return "Meta: delivery failed (no reason given)";
  const code = Number(err.code ?? 0);
  const title = err.title ?? err.message ?? "Delivery failed";
  const extra = [err.error_data?.details, FAIL_HINTS[code]].filter((x) => x && x !== title).join(" — ");
  return `Meta: ${code ? `(#${code}) ` : ""}${title}${extra ? ` — ${extra}` : ""}`.slice(0, 300);
}

/** Flatten a Meta webhook (entry → changes → value.messages / value.statuses) into the shape the COD flow uses. */
export function parseMetaWebhook(body: Record<string, unknown>): InboundWa[] {
  const out: InboundWa[] = [];
  const entries = Array.isArray(body.entry) ? (body.entry as Array<Record<string, unknown>>) : [];
  for (const e of entries) for (const ch of (Array.isArray(e.changes) ? e.changes : []) as Array<{ value?: Record<string, unknown> }>) {
    const v = ch.value ?? {};
    for (const m of (Array.isArray(v.messages) ? v.messages : []) as Array<Record<string, unknown>>) {
      const button = m.button as { text?: string; payload?: string } | undefined;
      const inter = m.interactive as { button_reply?: { title?: string; id?: string } } | undefined;
      const text = (m.text as { body?: string } | undefined)?.body;
      out.push({ eventType: `message_${m.type ?? "unknown"}`, waId: String(m.from ?? "").replace(/\D/g, ""), msgId: String(m.id ?? ""),
        replyText: String(button?.text ?? button?.payload ?? inter?.button_reply?.title ?? text ?? "").trim(),
        replyContextId: String((m.context as { id?: string } | undefined)?.id ?? ""), deliveryStatus: null, isReply: true });
    }
    for (const s of (Array.isArray(v.statuses) ? v.statuses : []) as Array<Record<string, unknown>>) {
      const st = String(s.status ?? "");
      out.push({ eventType: `status_${st}`, waId: String(s.recipient_id ?? ""), msgId: String(s.id ?? ""), replyText: "", replyContextId: "",
        deliveryStatus: ["sent", "delivered", "read", "failed"].includes(st) ? st : null, isReply: false,
        ...(st === "failed" ? { deliveryError: metaFailureText((s.errors as Parameters<typeof metaFailureText>[0][] | undefined)?.[0]) } : {}) });
    }
  }
  return out;
}

/** Submit a template to Meta for approval (WhatsApp Manager → message templates). Named variables, quick-reply buttons. */
export async function metaCreateTemplate(ctx: ProviderContext, a: { name: string; language: string; body: string; examples: Record<string, string>; buttons: string[]; category?: "UTILITY" | "MARKETING"; headerImage?: { bytes: Uint8Array; fileName: string } }): Promise<{ ok: boolean; message: string; status?: string }> {
  const waba = String(ctx.secrets.wabaId || (ctx.config.values as Record<string, string> | undefined)?.wabaId || ""), token = String(ctx.secrets.accessToken ?? "");
  if (!waba || !token) return { ok: false, message: "Add the WhatsApp Business Account ID in API Keys & Services → Meta WhatsApp" };
  const names = templateVars(a.body);
  const components: Array<Record<string, unknown>> = [{ type: "BODY", text: a.body, ...(names.length ? { example: { body_text_named_params: names.map((n) => ({ param_name: n, example: a.examples[n] ?? n })) } } : {}) }];
  if (a.buttons.length) components.push({ type: "BUTTONS", buttons: a.buttons.map((t) => ({ type: "QUICK_REPLY", text: t })) });
  if (metaPaused()) return { ok: false, message: PAUSED_MSG };
  if (a.headerImage) {
    const h = await metaUploadHandle(ctx, a.headerImage.bytes, a.headerImage.fileName);
    if (!h.ok) return { ok: false, message: h.message };
    components.unshift({ type: "HEADER", format: "IMAGE", example: { header_handle: [h.handle] } });
  }
  try {
    const r = await ctx.fetch(`${GRAPH}/${encodeURIComponent(waba)}/message_templates`, {
      method: "POST", timeoutMs: 20_000, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ name: a.name, language: a.language, category: a.category ?? "UTILITY", parameter_format: "NAMED", components }),
    });
    const j = (await r.json().catch(() => ({}))) as { id?: string; status?: string; error?: { message?: string; error_user_msg?: string; code?: number } };
    if (noteThrottle(j)) return { ok: false, message: PAUSED_MSG };
    if (r.ok && j.id) return { ok: true, message: `Submitted to Meta (${j.status ?? "PENDING"})`, status: j.status };
    return { ok: false, message: `Meta: ${j.error?.error_user_msg ?? j.error?.message ?? `HTTP ${r.status}`}`.slice(0, 250) };
  } catch (e) { return { ok: false, message: `Could not reach Meta: ${(e as Error).message}` }; }
}

/**
 * Subscribe our Meta app to the WhatsApp Business Account's webhooks (POST /<waba>/subscribed_apps). Needed once per
 * account so buyer replies (COD Confirm / Cancel, NDR, STOP) and template results reach us; Meta does it by itself only
 * for the test account. Safe to repeat.
 */
/** Meta's rate limit on the WhatsApp Business Account (error #80008 / #4 / #80004): back off for an hour. */
let pausedUntil = 0;
export const metaPaused = () => Date.now() < pausedUntil;
const PAUSED_MSG = "Meta is limiting calls to this WhatsApp account right now (#80008). Nothing is lost — wait about an hour, then click again.";
function noteThrottle(j: { error?: { code?: number } }) {
  if ([4, 80004, 80008].includes(Number(j.error?.code))) { pausedUntil = Date.now() + 3600_000; return true; }
  return false;
}
const subscribed = new Set<string>();

export async function metaSubscribeApp(ctx: ProviderContext): Promise<{ ok: boolean; message: string }> {
  const waba = String(ctx.secrets.wabaId || (ctx.config.values as Record<string, string> | undefined)?.wabaId || ""), token = String(ctx.secrets.accessToken ?? "");
  if (!waba || !token) return { ok: false, message: "WhatsApp Business Account ID missing" };
  if (subscribed.has(waba)) return { ok: true, message: "Webhooks connected" };
  if (metaPaused()) return { ok: false, message: "Webhooks will be connected on the next click" };
  try {
    const r = await ctx.fetch(`${GRAPH}/${encodeURIComponent(waba)}/subscribed_apps`, { method: "POST", timeoutMs: 15_000, headers: { authorization: `Bearer ${token}` } });
    const j = (await r.json().catch(() => ({}))) as { success?: boolean; error?: { message?: string; code?: number } };
    noteThrottle(j);
    if (r.ok && j.success !== false) subscribed.add(waba);
    return r.ok && j.success !== false ? { ok: true, message: "Webhooks connected" } : { ok: false, message: `Webhooks not connected: ${j.error?.message ?? `HTTP ${r.status}`}` };
  } catch (e) { return { ok: false, message: `Webhooks not connected: ${(e as Error).message}` }; }
}

/**
 * All templates of the WhatsApp account in ONE call (name → status). Meta limits calls per account hard (#80008),
 * so the background check reads the list once instead of asking template by template.
 */
export async function metaTemplateList(ctx: ProviderContext): Promise<{ ok: boolean; message: string; templates: Map<string, { status: string; reason?: string }> }> {
  const waba = String(ctx.secrets.wabaId || (ctx.config.values as Record<string, string> | undefined)?.wabaId || ""), token = String(ctx.secrets.accessToken ?? "");
  const templates = new Map<string, { status: string; reason?: string }>();
  if (!waba || !token) return { ok: false, message: "WhatsApp Business Account ID missing", templates };
  if (metaPaused()) return { ok: false, message: PAUSED_MSG, templates };
  try {
    const r = await ctx.fetch(`${GRAPH}/${encodeURIComponent(waba)}/message_templates?fields=name,status,rejected_reason&limit=250`, { headers: { authorization: `Bearer ${token}` }, timeoutMs: 20_000 });
    const j = (await r.json().catch(() => ({}))) as { data?: Array<{ name: string; status: string; rejected_reason?: string }>; error?: { message?: string; code?: number } };
    if (noteThrottle(j)) return { ok: false, message: PAUSED_MSG, templates };
    if (!r.ok) return { ok: false, message: `Meta: ${j.error?.message ?? `HTTP ${r.status}`}`, templates };
    for (const t of j.data ?? []) {
      // one name can have several languages: an approved one wins
      const cur = templates.get(t.name);
      if (!cur || t.status === "APPROVED") templates.set(t.name, { status: t.status, reason: t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : undefined });
    }
    return { ok: true, message: `${templates.size} templates`, templates };
  } catch (e) { return { ok: false, message: `Could not reach Meta: ${(e as Error).message}`, templates }; }
}

export async function metaTemplateStatus(ctx: ProviderContext, name: string): Promise<{ ok: boolean; status?: string; reason?: string; message: string }> {
  const waba = String(ctx.secrets.wabaId || (ctx.config.values as Record<string, string> | undefined)?.wabaId || ""), token = String(ctx.secrets.accessToken ?? "");
  if (!waba || !token) return { ok: false, message: "Add the WhatsApp Business Account ID in API Keys & Services → Meta WhatsApp" };
  try {
    if (metaPaused()) return { ok: false, message: PAUSED_MSG };
    const r = await ctx.fetch(`${GRAPH}/${encodeURIComponent(waba)}/message_templates?name=${encodeURIComponent(name)}&fields=name,status,language,category,rejected_reason`, { headers: { authorization: `Bearer ${token}` }, timeoutMs: 15_000 });
    const j = (await r.json().catch(() => ({}))) as { data?: Array<{ name: string; status: string; category?: string; rejected_reason?: string }>; error?: { message?: string; code?: number } };
    if (noteThrottle(j)) return { ok: false, message: PAUSED_MSG };
    const t = j.data?.find((x) => x.name === name);
    if (!r.ok) return { ok: false, message: `Meta: ${j.error?.message ?? `HTTP ${r.status}`}` };
    if (!t) return { ok: false, message: `Template ${name} not found on Meta. Click Create on Meta to send it for approval.` };
    const reason = t.rejected_reason && t.rejected_reason !== "NONE" ? t.rejected_reason : undefined;
    return { ok: true, status: t.status, reason, message: `Meta status: ${t.status}${t.category ? ` (${t.category})` : ""}${reason ? ` · reason: ${reason}` : ""}${t.status === "PENDING" ? " · still in Meta's review" : ""}` };
  } catch (e) { return { ok: false, message: `Could not reach Meta: ${(e as Error).message}` }; }
}

/** The WhatsApp number's state on Meta (CONNECTED / OFFLINE / …) with the token saved in Admin. */
export async function metaPhoneStatus(ctx: ProviderContext): Promise<{ ok: boolean; status?: string; message: string }> {
  const phoneId = String(ctx.secrets.phoneNumberId ?? ""), token = String(ctx.secrets.accessToken ?? "");
  if (!phoneId || !token) return { ok: false, message: "Meta WhatsApp phone number ID / token not configured" };
  try {
    const r = await ctx.fetch(`${GRAPH}/${encodeURIComponent(phoneId)}?fields=display_phone_number,status,name_status`, { headers: { authorization: `Bearer ${token}` }, timeoutMs: 15_000 });
    const j = (await r.json().catch(() => ({}))) as { status?: string; display_phone_number?: string; error?: { message?: string } };
    if (!r.ok) return { ok: false, message: `Meta: ${j.error?.message ?? `HTTP ${r.status}`}`.slice(0, 200) };
    return { ok: true, status: j.status, message: `${j.display_phone_number ?? phoneId}: ${j.status ?? "unknown"}` };
  } catch (e) { return { ok: false, message: `Network error: ${(e as Error).message}` }; }
}

/**
 * Register the number on the Cloud API (POST /<phone id>/register). Needed when Meta says "#133010 Account not
 * registered" / WhatsApp Manager shows the number Offline, e.g. after another provider (WATI) let go of it.
 * The 6-digit PIN becomes the number's two-step verification PIN; it is sent to Meta only, never stored or logged.
 */
export async function metaRegisterNumber(ctx: ProviderContext, pin: string): Promise<{ ok: boolean; message: string }> {
  const phoneId = String(ctx.secrets.phoneNumberId ?? ""), token = String(ctx.secrets.accessToken ?? "");
  if (!phoneId || !token) return { ok: false, message: "Meta WhatsApp phone number ID / token not configured" };
  if (!/^\d{6}$/.test(pin)) return { ok: false, message: "The PIN must be exactly 6 digits" };
  try {
    const r = await ctx.fetch(`${GRAPH}/${encodeURIComponent(phoneId)}/register`, {
      method: "POST", timeoutMs: 20_000, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ messaging_product: "whatsapp", pin }),
    });
    const j = (await r.json().catch(() => ({}))) as { success?: boolean; error?: { message?: string; code?: number; error_user_msg?: string } };
    if (r.ok && j.success !== false) return { ok: true, message: "WhatsApp number registered — messages can be sent again" };
    const pinWrong = j.error?.code === 133005 || /pin/i.test(j.error?.message ?? "");
    const why = j.error?.error_user_msg || j.error?.message || `HTTP ${r.status}`;
    return { ok: false, message: (pinWrong ? `Meta: two-step PIN mismatch (${why}). Reset the PIN in WhatsApp Manager → Phone numbers → ⚙ → Two-step verification, then try again.` : `Meta: ${why} (#${j.error?.code ?? r.status})`).slice(0, 300) };
  } catch (e) { return { ok: false, message: `Network error: ${(e as Error).message}` }; }
}

/**
 * Meta wants a sample of a template's header photo when the template is created: upload it with the Resumable Upload
 * API (POST /<app-id>/uploads, then the bytes) and pass back the handle. The app ID comes from the access token.
 */
export async function metaUploadHandle(ctx: ProviderContext, bytes: Uint8Array, fileName: string): Promise<{ ok: true; handle: string } | { ok: false; message: string }> {
  const token = String(ctx.secrets.accessToken ?? "");
  if (!token) return { ok: false, message: "Meta WhatsApp token not configured" };
  const auth = { authorization: `Bearer ${token}` };
  try {
    let appId = "";
    const a = await ctx.fetch(`${GRAPH}/app`, { headers: auth, timeoutMs: 15_000 });
    appId = String(((await a.json().catch(() => ({}))) as { id?: string }).id ?? "");
    if (!appId) {
      const d = await ctx.fetch(`${GRAPH}/debug_token?input_token=${encodeURIComponent(token)}`, { headers: auth, timeoutMs: 15_000 });
      appId = String(((await d.json().catch(() => ({}))) as { data?: { app_id?: string } }).data?.app_id ?? "");
    }
    if (!appId) return { ok: false, message: "Could not find the Meta app of the access token (needed to upload the photo)" };
    const up = await ctx.fetch(`${GRAPH}/${encodeURIComponent(appId)}/uploads?file_name=${encodeURIComponent(fileName)}&file_length=${bytes.length}&file_type=image/jpeg`, { method: "POST", headers: auth, timeoutMs: 20_000 });
    const uj = (await up.json().catch(() => ({}))) as { id?: string; error?: { message?: string } };
    if (!uj.id) return { ok: false, message: `Photo upload: ${uj.error?.message ?? `HTTP ${up.status}`}` };
    const r = await ctx.fetch(`${GRAPH}/${uj.id}`, { method: "POST", timeoutMs: 30_000, headers: { authorization: `OAuth ${token}`, file_offset: "0", "content-type": "application/octet-stream" }, body: bytes });
    const j = (await r.json().catch(() => ({}))) as { h?: string; error?: { message?: string } };
    return j.h ? { ok: true, handle: j.h } : { ok: false, message: `Photo upload: ${j.error?.message ?? `HTTP ${r.status}`}` };
  } catch (e) { return { ok: false, message: `Photo upload: ${(e as Error).message}` }; }
}

/** Upload a photo to the sending number (POST /<phone-number-id>/media); the ID can be used in sends for 30 days. */
export async function metaUploadMedia(ctx: ProviderContext, bytes: Uint8Array, fileName: string, mime = "image/jpeg"): Promise<{ ok: true; id: string } | { ok: false; message: string }> {
  const phoneId = String(ctx.secrets.phoneNumberId ?? ""), token = String(ctx.secrets.accessToken ?? "");
  if (!phoneId || !token) return { ok: false, message: "Meta WhatsApp phone number ID / token not configured" };
  const fd = new FormData();
  fd.append("messaging_product", "whatsapp");
  fd.append("type", mime);
  fd.append("file", new Blob([bytes as BlobPart], { type: mime }), fileName);
  try {
    const r = await ctx.fetch(`${GRAPH}/${encodeURIComponent(phoneId)}/media`, { method: "POST", timeoutMs: 30_000, headers: { authorization: `Bearer ${token}` }, body: fd });
    const j = (await r.json().catch(() => ({}))) as { id?: string; error?: { message?: string; code?: number } };
    return j.id ? { ok: true, id: String(j.id) } : { ok: false, message: `Meta media upload: ${j.error?.message ?? `HTTP ${r.status}`}` };
  } catch (e) { return { ok: false, message: `Meta media upload: ${(e as Error).message}` }; }
}
