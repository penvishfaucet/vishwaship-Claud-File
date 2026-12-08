"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { and, desc, eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { requireStaff } from "@/server/auth/session";
import { CONTENT_KEYS, type ContentKey } from "@/server/content";
import { getDb, schema } from "@/server/db/client";
import { enqueue } from "@/server/jobs/runner";
import { MODULES, NOTIFICATION_EVENTS } from "@/lib/modules";
import { newId } from "@/server/util/ids";

/**
 * Admin server actions for module control. Every action re-checks the staff permission on the
 * server and writes an audit entry. Forms post one action each (hidden inputs, no submitter values).
 */
const str = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();
const MODULE_KEYS = MODULES.map((m) => m.key) as string[];
const EVENT_KEYS = NOTIFICATION_EVENTS.map((e) => e.key) as string[];
const LOCALES = ["en", "hi"];

// ---------- plans ----------
export async function savePlan(fd: FormData) {
  const s = await requireStaff("modules.manage");
  const id = str(fd, "id") || newId("plan");
  const name = str(fd, "name").slice(0, 60);
  if (!name) redirect("/admin/plans/?err=Plan+name+is+required");
  const v = {
    name, description: str(fd, "description").slice(0, 300) || null,
    pricePaise: Math.max(0, Math.round(Number(str(fd, "price")) * 100) || 0),
    billingPeriodDays: Math.max(1, Math.min(3650, Number(str(fd, "period")) || 30)),
    modules: fd.getAll("modules").map(String).filter((m) => MODULE_KEYS.includes(m)),
    events: fd.getAll("events").map(String).filter((e) => EVENT_KEYS.includes(e)),
    active: fd.get("active") === "on",
  };
  const db = await getDb();
  await db.insert(schema.plans).values({ id, ...v }).onConflictDoUpdate({ target: schema.plans.id, set: { ...v, updatedAt: new Date() } });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "plan.save", targetType: "plan", targetId: id, details: v });
  revalidatePath("/admin/plans/");
  redirect("/admin/plans/?ok=Plan+saved");
}

// Feature overrides and plan activation live in /api/admin/modules (client buttons; no server actions).

// ---------- content ----------
export async function saveContent(fd: FormData) {
  const s = await requireStaff("content.write");
  const key = str(fd, "key") as ContentKey;
  const locale = LOCALES.includes(str(fd, "locale")) ? str(fd, "locale") : "en";
  if (!(key in CONTENT_KEYS)) redirect("/admin/content/?err=Unknown+key");
  const draft = String(fd.get("draft") ?? "").slice(0, key.startsWith("public.policy.") ? 40_000 : 2000);
  const publish = str(fd, "publish") === "1";
  const db = await getDb();
  const now = new Date();
  const set = publish ? { draft, published: draft, updatedBy: s.userId, updatedAt: now, publishedBy: s.userId, publishedAt: now } : { draft, updatedBy: s.userId, updatedAt: now };
  await db.insert(schema.contentBlocks).values({ key, locale, ...set }).onConflictDoUpdate({ target: [schema.contentBlocks.key, schema.contentBlocks.locale], set });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: publish ? "content.publish" : "content.draft", targetType: "content", targetId: `${key}:${locale}` });
  revalidatePath("/", "layout");
  redirect(`/admin/content/?locale=${locale}&group=${key.startsWith("nav.") ? "nav" : key.startsWith("public.policy.") ? "policies" : "pages"}&ok=${publish ? "Published" : "Draft+saved"}#${key}`);
}

export async function revertContent(fd: FormData) {
  const s = await requireStaff("content.write");
  const key = str(fd, "key");
  const locale = LOCALES.includes(str(fd, "locale")) ? str(fd, "locale") : "en";
  const db = await getDb();
  await db.delete(schema.contentBlocks).where(and(eq(schema.contentBlocks.key, key), eq(schema.contentBlocks.locale, locale)));
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "content.revert", targetType: "content", targetId: `${key}:${locale}` });
  revalidatePath("/", "layout");
  redirect(`/admin/content/?locale=${locale}&group=${key.startsWith("nav.") ? "nav" : key.startsWith("public.policy.") ? "policies" : "pages"}&ok=Reverted+to+default`);
}

// ---------- branded tracking pages ----------
export async function setTrackingPageDisabled(fd: FormData) {
  const s = await requireStaff("modules.manage");
  const orgId = str(fd, "orgId");
  const disabled = str(fd, "disabled") === "1";
  const db = await getDb();
  await db.update(schema.trackingPages).set({ disabledByAdmin: disabled, updatedAt: new Date() }).where(eq(schema.trackingPages.orgId, orgId));
  await audit({ actorUserId: s.userId, actorKind: "staff", orgId, action: disabled ? "tracking_page.disable" : "tracking_page.enable" });
  redirect("/admin/tracking-pages/?ok=Updated");
}

// ---------- WhatsApp ----------
export async function saveTemplateMapping(fd: FormData) {
  const s = await requireStaff("notifications.write");
  const event = str(fd, "event");
  const { JOURNEY_EVENTS } = await import("@/lib/journey-templates");
  if (![...["out_for_delivery", "cod_confirmation", "ndr_confirmation", "store_order_accepted", "store_order_cancelled", "store_order_dispatched", "cart_recovery", "store_promo"], ...JOURNEY_EVENTS].includes(event)) redirect("/admin/whatsapp/?err=Unknown+event");
  const providerTemplateName = str(fd, "templateName").replace(/[^a-z0-9_]/gi, "").slice(0, 80) || null;
  const approvalState = ["draft", "submitted", "approved", "rejected"].includes(str(fd, "approval")) ? str(fd, "approval") : "draft";
  const language = ["en", "hi"].includes(str(fd, "language")) ? str(fd, "language") : "en";
  const body = String(fd.get("body") ?? "").slice(0, 1024);
  const db = await getDb();
  const [row] = await db.select().from(schema.notificationTemplates).where(and(eq(schema.notificationTemplates.channel, "whatsapp"), eq(schema.notificationTemplates.event, event))).orderBy(desc(schema.notificationTemplates.updatedAt)).limit(1);
  if (row) await db.update(schema.notificationTemplates).set({ providerTemplateName, approvalState, language, body, updatedAt: new Date() }).where(eq(schema.notificationTemplates.id, row.id));
  else await db.insert(schema.notificationTemplates).values({ id: newId("tpl"), channel: "whatsapp", event, providerTemplateName, approvalState, language, body });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "whatsapp.template_mapping", targetType: "template", targetId: event, details: { providerTemplateName, approvalState, language } });
  redirect("/admin/whatsapp/?ok=Template+saved");
}

/** Ready-made templates: COD confirmation and failed delivery (NDR) with quick-reply buttons; buyer-journey updates without. */
async function readyMade(event: string) {
  const { JOURNEY_EVENTS, JOURNEY_TEMPLATE, JOURNEY_LABEL, JOURNEY_SAMPLE, OFD_TEMPLATE } = await import("@/lib/journey-templates");
  if (event === "out_for_delivery") return { label: "Out for Delivery", prefix: "vs_out_for_delivery", text: OFD_TEMPLATE, buttons: [] as string[], sample: JOURNEY_SAMPLE };
  if (event === "cart_recovery") {
    const { CART_TEMPLATE, CART_SAMPLE } = await import("@/lib/cart-template");
    return { label: "Abandoned cart", prefix: "vs_cart_recovery", text: CART_TEMPLATE, buttons: [] as string[], sample: CART_SAMPLE, category: "MARKETING" as const };
  }
  if (event === "store_promo") {
    const { PROMO_TEMPLATE, PROMO_SAMPLE } = await import("@/lib/promo-template");
    return { label: "Weekly offer", prefix: "vs_store_promo", text: PROMO_TEMPLATE, buttons: [] as string[], sample: PROMO_SAMPLE, category: "MARKETING" as const };
  }
  const { STORE_WA_EVENTS, STORE_WA_TEMPLATE, STORE_WA_LABEL, STORE_WA_SAMPLE } = await import("@/lib/store-wa-templates");
  if ((STORE_WA_EVENTS as readonly string[]).includes(event)) {
    const e = event as (typeof STORE_WA_EVENTS)[number];
    return { label: STORE_WA_LABEL[e], prefix: `vs_${e}`, text: STORE_WA_TEMPLATE[e], buttons: [] as string[], sample: STORE_WA_SAMPLE };
  }
  if ((JOURNEY_EVENTS as readonly string[]).includes(event)) {
    const e = event as (typeof JOURNEY_EVENTS)[number];
    return { label: JOURNEY_LABEL[e], prefix: `vs_${e}`, text: JOURNEY_TEMPLATE[e], buttons: [] as string[], sample: JOURNEY_SAMPLE };
  }
  if (event === "ndr_confirmation") {
    const { NDR_TEMPLATE, NDR_BUTTONS, NDR_SAMPLE } = await import("@/lib/ndr-template");
    return { label: "NDR", prefix: "vs_ndr_confirm", text: NDR_TEMPLATE, buttons: [NDR_BUTTONS.reattempt, NDR_BUTTONS.rto], sample: NDR_SAMPLE as Record<string, string> };
  }
  const { COD_TEMPLATE, COD_BUTTONS, COD_SAMPLE } = await import("@/lib/cod-template");
  return { label: "COD", prefix: "vs_cod_confirm", text: COD_TEMPLATE, buttons: [COD_BUTTONS.confirm, COD_BUTTONS.cancel], sample: COD_SAMPLE as Record<string, string> };
}
const READY_EVENTS = ["cod_confirmation", "ndr_confirmation", "cart_recovery", "store_promo", "out_for_delivery", "order_placed", "pickup_pending", "picked_up", "in_transit", "delivered", "cancelled", "review_request", "store_order_accepted", "store_order_dispatched", "store_order_cancelled"];
const readyEvent = (fd: FormData) => (READY_EVENTS.includes(str(fd, "event")) ? str(fd, "event") : "cod_confirmation");

/** COD confirmation / NDR: put the ready-made template text (English or Hindi) into the mapping, as a draft. */
export async function fillDefaultCodTemplate(fd: FormData) {
  const s = await requireStaff("notifications.write");
  const event = readyEvent(fd);
  const rm = await readyMade(event);
  const language = str(fd, "language") === "hi" ? "hi" : "en";
  const { waTemplateName } = await import("@/lib/wa-images");
  const { WA_TEMPLATE_VERSION } = await import("@/lib/journey-templates");
  const name = (str(fd, "templateName").replace(/[^a-z0-9_]/gi, "").toLowerCase() || waTemplateName(rm.prefix, language, WA_TEMPLATE_VERSION[event] ?? 2)).slice(0, 60);
  const db = await getDb();
  const [row] = await db.select().from(schema.notificationTemplates).where(and(eq(schema.notificationTemplates.channel, "whatsapp"), eq(schema.notificationTemplates.event, event))).orderBy(desc(schema.notificationTemplates.updatedAt)).limit(1);
  const v = { providerTemplateName: name, language, body: rm.text[language], approvalState: "draft", headerImage: null, updatedAt: new Date() };
  // a new version next to an approved one: keep the approved one sending until Meta approves the new one
  const keepOld = row && row.approvalState === "approved" && row.providerTemplateName !== name;
  if (row && !keepOld) await db.update(schema.notificationTemplates).set(v).where(eq(schema.notificationTemplates.id, row.id));
  else await db.insert(schema.notificationTemplates).values({ id: newId("tpl"), channel: "whatsapp", event, ...v });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "whatsapp.template_default", targetType: "template", targetId: event, details: { language, name } });
  redirect(`/admin/whatsapp/?ok=${encodeURIComponent(`Ready-made ${rm.label} template filled in (draft)`)}`);
}

/** A file from /public (template photos): from disk, else from the live site. */
const readPublicFile = async (path: string) => (await import("@/server/whatsapp/media")).readPublicFile(path);

/** Meta Cloud API: create the COD / NDR template on Meta, or read its approval status (APPROVED → mapping becomes Approved). */
export async function metaCodTemplate(fd: FormData) {
  const s = await requireStaff("notifications.write");
  const { metaCreateTemplate, metaSubscribeApp, metaTemplateStatus } = await import("@/server/whatsapp/meta");
  const { whatsappAccount } = await import("@/server/whatsapp/service");
  const { providerContext } = await import("@/server/providers/registry");
  const event = readyEvent(fd);
  const rm = await readyMade(event);
  const acct = await whatsappAccount();
  if (!acct || acct.adapter !== "meta_whatsapp") redirect("/admin/whatsapp/?err=Turn+on+Meta+WhatsApp+Cloud+API+first");
  const db = await getDb();
  const [row] = await db.select().from(schema.notificationTemplates).where(and(eq(schema.notificationTemplates.channel, "whatsapp"), eq(schema.notificationTemplates.event, event))).orderBy(desc(schema.notificationTemplates.updatedAt)).limit(1);
  if (!row?.providerTemplateName || !row.body) redirect(`/admin/whatsapp/?err=${encodeURIComponent(`Fill in the ${rm.label} template first`)}`);
  const ctx = await providerContext(acct!);
  const check = str(fd, "op") === "check";
  // make sure this WhatsApp account sends its webhooks (buyer replies, template results) to our app
  const sub = check ? { ok: true, message: "" } : await metaSubscribeApp(ctx);
  // the emoji + photo versions (owner 2026-12-06): every ready-made buyer message goes to Meta with its header photo
  const { WA_IMAGES } = await import("@/lib/wa-images");
  const imagePath = check ? undefined : WA_IMAGES[event];
  const headerImage = imagePath ? await readPublicFile(imagePath) : undefined;
  if (imagePath && !headerImage) redirect(`/admin/whatsapp/?err=${encodeURIComponent(`Could not read the ${rm.label} photo (${imagePath})`)}`);
  const r = check ? await metaTemplateStatus(ctx, row!.providerTemplateName!) : await metaCreateTemplate(ctx, { name: row!.providerTemplateName!, language: row!.language, body: row!.body, examples: rm.sample, buttons: rm.buttons, category: "category" in rm ? rm.category : "UTILITY", headerImage: headerImage ? { bytes: headerImage, fileName: imagePath!.split("/").pop()! } : undefined });
  const st = (r as { status?: string }).status?.toUpperCase();
  const { stateFromMeta } = await import("@/server/whatsapp/template-sync");
  const approvalState = (st && stateFromMeta(st)) || (r.ok ? "submitted" : row!.approvalState);
  await db.update(schema.notificationTemplates).set({ approvalState, ...(!check && r.ok ? { headerImage: imagePath ?? null } : {}), updatedAt: new Date() }).where(eq(schema.notificationTemplates.id, row!.id));
  if (approvalState === "approved") await (await import("@/server/whatsapp/template-sync")).retireSuperseded(row!);
  await audit({ actorUserId: s.userId, actorKind: "staff", action: check ? "whatsapp.template_status" : "whatsapp.template_submit", targetType: "template", targetId: event, details: { ok: r.ok, status: st ?? null } });
  redirect(`/admin/whatsapp/?${r.ok ? "ok" : "err"}=${encodeURIComponent(sub.ok ? r.message : `${r.message} · ${sub.message}`)}`);
}

/** Meta Cloud API: check the WhatsApp number's status, or register it with a 6-digit PIN (fixes "#133010 Account not registered"). */
export async function metaWhatsappNumber(fd: FormData) {
  const s = await requireStaff("notifications.write");
  const { metaPhoneStatus, metaRegisterNumber } = await import("@/server/whatsapp/meta");
  const { whatsappAccount } = await import("@/server/whatsapp/service");
  const { providerContext } = await import("@/server/providers/registry");
  const acct = await whatsappAccount();
  if (!acct || acct.adapter !== "meta_whatsapp") redirect("/admin/whatsapp/?err=Turn+on+Meta+WhatsApp+Cloud+API+first");
  const ctx = await providerContext(acct!);
  const register = str(fd, "op") === "register";
  const r = register ? await metaRegisterNumber(ctx, str(fd, "pin")) : await metaPhoneStatus(ctx);
  // the PIN is never written to the audit log
  await audit({ actorUserId: s.userId, actorKind: "staff", action: register ? "whatsapp.number_register" : "whatsapp.number_status", targetType: "integration", targetId: acct!.id, details: { ok: r.ok, message: r.message } });
  redirect(`/admin/whatsapp/?${r.ok ? "ok" : "err"}=${encodeURIComponent(register ? r.message : `Number status — ${r.message}`)}`);
}

export async function saveCodSettings(fd: FormData) {
  const s = await requireStaff("notifications.write");
  const value = {
    reminderMinutes: Math.max(15, Math.min(1440, Number(fd.get("reminder")) || 120)),
    expiryMinutes: Math.max(30, Math.min(4320, Number(fd.get("expiry")) || 1440)),
    noReply: ["release", "hold_for_review", "cancel"].includes(str(fd, "noReply")) ? str(fd, "noReply") : "hold_for_review",
    credits: Math.max(0, Math.min(10, Number(fd.get("credits")) || 0)),
  };
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: "cod_confirmation", value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  await audit({ actorUserId: s.userId, actorKind: "staff", action: "notifications.cod_settings", details: value });
  redirect("/admin/whatsapp/?ok=COD+settings+saved");
}

/** Retry a failed WhatsApp message: re-arm a fresh message row via the original job type. */
export async function retryWhatsapp(fd: FormData) {
  const s = await requireStaff("notifications.write");
  const id = str(fd, "id");
  const db = await getDb();
  const [m] = await db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.id, id));
  if (!m || m.status !== "failed") redirect("/admin/whatsapp/?err=Only+failed+messages+can+be+retried");
  // a new dedupe key (suffix) so the retry is a distinct, single send; the original row stays as history
  const n = Date.now().toString(36);
  if (m.event === "cod_confirmation" && m.orderId) {
    const [c] = await db.update(schema.codConfirmations).set({ status: "pending", sentAt: null }).where(and(eq(schema.codConfirmations.orderId, m.orderId), eq(schema.codConfirmations.status, "send_failed"))).returning();
    if (!c) redirect("/admin/whatsapp/?err=That+confirmation+is+no+longer+waiting+to+be+sent");
    await db.update(schema.whatsappMessages).set({ dedupeKey: `${m.dedupeKey}:retired:${n}`, updatedAt: new Date() }).where(eq(schema.whatsappMessages.id, m.id));
    await enqueue("cod.send", { orderId: m.orderId }, { dedupeKey: `cod.send:${m.orderId}:retry:${n}` });
  } else if (m.event === "out_for_delivery" && m.shipmentId) {
    await db.update(schema.whatsappMessages).set({ dedupeKey: `${m.dedupeKey}:retired:${n}`, updatedAt: new Date() }).where(eq(schema.whatsappMessages.id, m.id));
    const day = m.dedupeKey.split(":")[3] ?? new Date().toISOString().slice(0, 10);
    await enqueue("whatsapp.send", { event: "out_for_delivery", shipmentId: m.shipmentId, orderId: m.orderId, orgId: m.orgId, day }, { dedupeKey: `wa:ofd:${m.shipmentId}:${day}:retry:${n}` });
  }
  await audit({ actorUserId: s.userId, actorKind: "staff", orgId: m.orgId, action: "whatsapp.retry", targetType: "whatsapp_message", targetId: m.id });
  redirect("/admin/whatsapp/?ok=Retry+queued");
}
