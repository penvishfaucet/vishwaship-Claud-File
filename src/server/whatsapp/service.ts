import "server-only";
import { createHmac } from "node:crypto";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { eventIncluded } from "@/server/features";
import { adapterFor, providerContext } from "@/server/providers/registry";
import { getSetting } from "@/server/quotes/service";
import { ensurePublicRef, refreshFromCarrier } from "@/server/tracking/service";
import { newId } from "@/server/util/ids";
import { enqueue } from "@/server/jobs/runner";
import { decisionFromReply, parseWatiWebhook, watiSendTemplate } from "./wati";
import { type InboundWa, metaSendTemplate, parseMetaWebhook, templateVars } from "./meta";
import { aisensySendTemplate, parseAisensyWebhook } from "./aisensy";
import { ORG_SETTING_SCHEMAS } from "@/lib/org-settings";
import { roughDelivery } from "@/lib/cod-template";
import { ndrDecisionFromReply } from "@/lib/ndr-template";
import { isStopReply } from "@/lib/cart-template";
import { DEFAULT_ON_WA, JOURNEY_EVENTS, JOURNEY_LABEL, type JourneyEvent, ORDER_PLACED_AFTER_COD_MS, paymentLine, STORE_SKIPS } from "@/lib/journey-templates";
import { orgSetting } from "@/server/couriers";
import { orgInFreeTrial } from "@/server/free-trial";

export type WaEvent = "out_for_delivery" | "cod_confirmation" | "ndr_confirmation" | "store_order_accepted" | "store_order_cancelled" | "store_order_dispatched" | JourneyEvent | "cart_recovery" | "store_promo";
export const WA_EVENT_LABEL: Record<WaEvent, string> = {
  out_for_delivery: "Out for Delivery", cod_confirmation: "COD Confirmation", ndr_confirmation: "Failed delivery (NDR)", ...JOURNEY_LABEL, cart_recovery: "Abandoned cart recovery", store_promo: "Weekly offers",
  store_order_accepted: "Online Store: order confirmed", store_order_cancelled: "Online Store: order cancelled", store_order_dispatched: "Online Store: order dispatched",
};
/** Online Store buyer updates: on unless the merchant switched the event off (no toggle row = on). */
export const STORE_WA_EVENTS: WaEvent[] = ["store_order_accepted", "store_order_cancelled", "store_order_dispatched"];

export interface CodSettings { reminderMinutes: number; expiryMinutes: number; noReply: "release" | "hold_for_review" | "cancel"; credits: number }
// no reply → the order waits for the client's decision (owner 2026-11-28), never ships on its own
export const COD_DEFAULTS: CodSettings = { reminderMinutes: 120, expiryMinutes: 1440, noReply: "hold_for_review", credits: 1 };
export const codSettings = async () => ({ ...COD_DEFAULTS, ...(await getSetting<Partial<CodSettings>>("cod_confirmation", COD_DEFAULTS)).value }) as CodSettings;

/** Shipment states where a carrier will still accept a cancellation (before pickup). */
export const PRE_PICKUP = ["booked", "pickup_pending"];

const maskPhone = (e164: string) => `${e164.slice(0, 3)}••••••${e164.slice(-4)}`;
const appUrl = () => (process.env.APP_URL ?? (process.env.NODE_ENV === "production" ? "https://vishwaship.in" : "http://localhost:3000")).replace(/\/$/, "");

/** The enabled WATI account, or null. */
export async function watiAccount() {
  const db = await getDb();
  const [a] = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.adapter, "wati"), eq(schema.providerAccounts.status, "enabled")));
  return a ?? null;
}

/** The WhatsApp provider switched ON in Admin → API Keys & Services (WATI, AiSensy or Meta Cloud API; only one at a time). */
export async function whatsappAccount() {
  const db = await getDb();
  const [a] = await db.select().from(schema.providerAccounts).where(and(inArray(schema.providerAccounts.adapter, ["wati", "aisensy", "meta_whatsapp"]), eq(schema.providerAccounts.status, "enabled"))).limit(1);
  return a ?? null;
}

/** The enabled AiSensy account, or null. */
export async function aisensyAccount() {
  const db = await getDb();
  const [a] = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.adapter, "aisensy"), eq(schema.providerAccounts.status, "enabled")));
  return a ?? null;
}

/** Demo mode = no WhatsApp provider and not production. Never active in production. */
export async function whatsappMode(): Promise<"live" | "demo" | "unconfigured"> {
  if (await whatsappAccount()) return "live";
  return process.env.NODE_ENV === "production" ? "unconfigured" : "demo";
}

/**
 * COD confirmation is ON by default for every client (owner 2026-11-26) — but only when a sender is really there
 * (the client's own WhatsApp, or Vishwaship's live number). Otherwise COD orders would wait on a message that
 * can never go out. A client who switches it off keeps it off.
 */
export async function codConfirmationOn(orgId: string): Promise<boolean> {
  const db = await getDb();
  const [row] = await db.select().from(schema.notificationSettings).where(and(eq(schema.notificationSettings.orgId, orgId), eq(schema.notificationSettings.channel, "whatsapp"), eq(schema.notificationSettings.event, "cod_confirmation")));
  if (row) return row.enabled;
  const own = await (await import("@/server/own-providers")).ownWhatsapp(orgId, "cod_confirmation");
  if (own) return true;
  return !!(await whatsappAccount());
}

/** NDR WhatsApp ("Deliver again / Return the order"): ON by default once a sender exists; a client who switches it off keeps it off. */
export async function ndrWhatsappOn(orgId: string): Promise<boolean> {
  const db = await getDb();
  const [row] = await db.select().from(schema.notificationSettings).where(and(eq(schema.notificationSettings.orgId, orgId), eq(schema.notificationSettings.channel, "whatsapp"), eq(schema.notificationSettings.event, "ndr_confirmation")));
  if (row) return row.enabled;
  if (await (await import("@/server/own-providers")).ownWhatsapp(orgId, "ndr_confirmation")) return true;
  return !!(await whatsappAccount());
}

/** Default credits per WhatsApp marketing message (₹1 at 25 paise a credit; Meta charges about ₹0.80). */
export const MARKETING_CREDITS = 4;
/** Credits one message of this event costs (before free-trial / own-account exemptions). */
export async function creditCost(event: WaEvent) {
  if (event === "cod_confirmation") return (await codSettings()).credits;
  const c = await getSetting("notification_credit_cost", { sms: 1, whatsapp: 1, email: 0, webhook: 0, cod_confirmation: 1 });
  // Marketing messages (abandoned cart, offers) cost Meta about 7× a utility message: 4 credits by default (Admin can change it)
  if (event === "cart_recovery" || event === "store_promo") return Number((c.value as { whatsapp_marketing?: number }).whatsapp_marketing ?? MARKETING_CREDITS);
  return c.value.whatsapp ?? 1;
}

/** Deduct notification credits once per message (idempotent on the message id). */
async function chargeCredits(orgId: string, msgId: string, n: number): Promise<boolean> {
  if (n <= 0) return true;
  const db = await getDb();
  return db.transaction(async (tx) => {
    const [done] = await tx.select({ id: schema.creditEntries.id }).from(schema.creditEntries).where(eq(schema.creditEntries.idempotencyKey, `wa:charge:${msgId}`));
    if (done) return true;
    const upd = await tx.update(schema.creditBalances).set({ credits: sql`${schema.creditBalances.credits} - ${n}` })
      .where(and(eq(schema.creditBalances.orgId, orgId), sql`${schema.creditBalances.credits} >= ${n}`)).returning({ c: schema.creditBalances.credits });
    if (!upd.length) return false;
    await tx.insert(schema.creditEntries).values({ id: newId("ce"), orgId, kind: "settle", credits: -n, idempotencyKey: `wa:charge:${msgId}`, refType: "whatsapp_message", refId: msgId });
    return true;
  });
}

async function refundCredits(orgId: string, msgId: string, n: number) {
  if (n <= 0) return;
  const db = await getDb();
  await db.transaction(async (tx) => {
    const ins = await tx.insert(schema.creditEntries).values({ id: newId("ce"), orgId, kind: "release", credits: n, idempotencyKey: `wa:refund:${msgId}`, refType: "whatsapp_message", refId: msgId }).onConflictDoNothing().returning({ id: schema.creditEntries.id });
    if (ins.length) await tx.update(schema.creditBalances).set({ credits: sql`${schema.creditBalances.credits} + ${n}` }).where(eq(schema.creditBalances.orgId, orgId));
  });
}

/** The approved template for a message: the client's language first, else any approved one (newest first). */
export async function chooseTemplate(event: string, language: string) {
  const db = await getDb();
  const approved = await db.select().from(schema.notificationTemplates).where(and(eq(schema.notificationTemplates.channel, "whatsapp"), eq(schema.notificationTemplates.event, event), eq(schema.notificationTemplates.approvalState, "approved"))).orderBy(desc(schema.notificationTemplates.updatedAt));
  return approved.find((t) => t.language === language) ?? approved[0];
}

/** Signed link to an order's tracking page (/o/…): works before the courier booking and follows the shipment after. */
export function orderTrackingLink(orderId: string) {
  return `${appUrl()}/o/${orderId}.${orderLinkSig(orderId)}/`;
}
export function orderLinkSig(orderId: string) {
  return createHmac("sha256", process.env.APP_ENCRYPTION_KEY || "vishwaship-dev").update(`order-link:${orderId}`).digest("base64url").slice(0, 16);
}

export type SendOutcome = { status: "sent" | "skipped" | "failed" | "duplicate"; reason?: string; retryable?: boolean; messageId?: string };

/**
 * Send one WhatsApp template message. Every gate is checked on the server, every time:
 * plan/event access → customer toggle → recipient → provider → approved template → credits.
 * `dedupeKey` makes retries and duplicate triggers safe (one row, at most one charge, at most one send).
 */
export async function sendEvent(a: {
  event: WaEvent; orgId: string; orderId: string | null; shipmentId?: string | null; dedupeKey: string;
  /** Online Store orders: the buyer (an order may be cancelled before any shipping order exists). */
  recipient?: { name: string; mobile: string; orderNumber: string };
  /** Extra template values (store updates). */
  params?: Record<string, string>;
  /** Payment for the "payment_line" / "order_total" values when there is no shipping order yet (Online Store). */
  payment?: { cod: boolean; amountPaise: number };
}): Promise<SendOutcome> {
  const db = await getDb();
  const [order] = a.orderId ? await db.select().from(schema.orders).where(and(eq(schema.orders.id, a.orderId), eq(schema.orders.orgId, a.orgId))) : [];
  if (!order && !a.recipient) return { status: "skipped", reason: "Order not found" };
  const consignee = (a.recipient ? { name: a.recipient.name, mobile: a.recipient.mobile } : order!.consignee) as { name?: string; mobile?: string; line1?: string; line2?: string; city?: string; state?: string; pincode?: string };
  const orderNumber = a.recipient?.orderNumber ?? order!.orderNumber;
  const storeEvent = STORE_WA_EVENTS.includes(a.event);
  const digits = String(consignee.mobile ?? "").replace(/\D/g, "").slice(-10);
  const toE164 = /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : "";

  await db.insert(schema.whatsappMessages).values({ id: newId("wam"), orgId: a.orgId, orderId: a.orderId ?? null, shipmentId: a.shipmentId ?? null, event: a.event, recipientMasked: toE164 ? maskPhone(toE164) : "—", dedupeKey: a.dedupeKey, status: "queued" }).onConflictDoNothing();
  const [msg] = await db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.dedupeKey, a.dedupeKey));
  if (msg.status !== "queued") return { status: "duplicate", messageId: msg.id };

  const finish = async (status: "sent" | "skipped" | "failed", patch: Partial<typeof schema.whatsappMessages.$inferInsert> = {}) => {
    await db.update(schema.whatsappMessages).set({ status, updatedAt: new Date(), ...patch }).where(eq(schema.whatsappMessages.id, msg.id));
    return { status, reason: patch.error ?? undefined, messageId: msg.id } as SendOutcome;
  };

  // Free first month: every WhatsApp update is included and costs no credits.
  const freeTrial = await orgInFreeTrial(a.orgId);
  if (!freeTrial && !(await eventIncluded(a.orgId, `whatsapp:${a.event}`))) return finish("skipped", { error: "Not included in the customer's plan" });
  const [toggle] = await db.select().from(schema.notificationSettings).where(and(eq(schema.notificationSettings.orgId, a.orgId), eq(schema.notificationSettings.channel, "whatsapp"), eq(schema.notificationSettings.event, a.event)));
  // buyer-journey messages are opt-in per event (Notifications → WhatsApp), like Out for Delivery
  const journey = (JOURNEY_EVENTS as readonly string[]).includes(a.event) || a.event === "cart_recovery" || a.event === "store_promo";
  const onByDefault = storeEvent || a.event === "cod_confirmation" || a.event === "ndr_confirmation" || (DEFAULT_ON_WA as readonly string[]).includes(a.event);
  if (onByDefault ? toggle && !toggle.enabled : !toggle?.enabled) return finish("skipped", { error: "Turned off by the customer" });
  if (a.event === "out_for_delivery" || storeEvent || journey) {
    const [master] = await db.select().from(schema.notificationSettings).where(and(eq(schema.notificationSettings.orgId, a.orgId), eq(schema.notificationSettings.channel, "whatsapp"), eq(schema.notificationSettings.event, "*")));
    if (master && !master.enabled) return finish("skipped", { error: "WhatsApp notifications switched off by the customer" });
  }
  if (!toE164) return finish("failed", { error: "Buyer mobile number is missing or invalid" });
  if (storeEvent && !a.recipient) return finish("skipped", { error: "Store update without a buyer" });

  // the client's own WhatsApp account (no Vishwaship credits), when switched on with a template for this event
  const own = await (await import("@/server/own-providers")).ownWhatsapp(a.orgId, a.event);
  const mode = own ? "live" : await whatsappMode();
  if (mode === "unconfigured") return finish("failed", { error: "WhatsApp provider not configured" });
  // English (every buyer message is in English since 2026-12-14), else any approved one
  const msgCfg = ORG_SETTING_SCHEMAS.cod_message.parse((await orgSetting(a.orgId, "cod_message")) ?? {});
  const tpl = await chooseTemplate(a.event, msgCfg.language);
  if (!own && mode === "live" && !tpl?.providerTemplateName) return finish("failed", { error: "No approved WhatsApp template mapped for this event" });
  const templateName = own ? own.templateName : tpl?.providerTemplateName ?? `demo_${a.event}`;

  const cost = mode === "demo" || own || freeTrial ? 0 : await creditCost(a.event);
  if (!(await chargeCredits(a.orgId, msg.id, cost))) return finish("failed", { error: "Insufficient notification credits", templateName });

  const [org] = await db.select().from(schema.orgs).where(eq(schema.orgs.id, a.orgId));
  const [ship] = a.shipmentId ? await db.select().from(schema.shipments).where(eq(schema.shipments.id, a.shipmentId)) : [];
  const params: Record<string, string> = {
    buyer_name: String(consignee.name ?? "Customer").split(" ")[0],
    order_id: orderNumber,
    merchant_name: org?.businessName ?? "your seller",
    cod_amount: `₹${((order?.codAmountPaise ?? 0) / 100).toLocaleString("en-IN")}`,
    ...(a.params ?? {}),
  };
  // COD and NDR messages share the store details (NDR adds ndr_reason through a.params)
  if ((a.event === "cod_confirmation" || a.event === "ndr_confirmation") && order) {
    const snap = (order.pickupSnapshot ?? null) as { state?: string; mobile?: string } | null;
    const [wh] = order.warehouseId ? await db.select({ state: schema.warehouses.state, mobile: schema.warehouses.mobile }).from(schema.warehouses).where(eq(schema.warehouses.id, order.warehouseId)) : [];
    const [sh] = await db.select({ eta: schema.shipments.etaDate }).from(schema.shipments).where(eq(schema.shipments.orderId, order.id)).orderBy(desc(schema.shipments.createdAt)).limit(1);
    const eta = sh?.eta ?? roughDelivery(snap?.state ?? wh?.state, consignee.state);
    // WhatsApp rejects empty variables, so every value has a fallback
    params.store_name = (msgCfg.storeName || org?.businessName || "our store").slice(0, 60);
    params.delivery_address = [consignee.line1, consignee.line2, consignee.city, consignee.state, consignee.pincode].filter((x) => x && String(x).trim()).join(", ").slice(0, 250) || "as given in your order";
    params.expected_delivery = eta.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "2-digit", month: "short" });
    params.store_note = msgCfg.note || "We will keep you updated on your order.";
    params.support_phone = msgCfg.supportPhone || snap?.mobile || wh?.mobile || "reply to this message";
  }
  if (ship && !storeEvent) {
    params.carrier = ship.carrierName;
    params.awb = ship.awb ?? "";
    params.tracking_link = `${appUrl()}/t/${await ensurePublicRef(ship.id)}`;
  }
  // order placed / out for delivery: the amount and how it is paid (COD: keep ₹X ready, cash or UPI)
  const pay = a.payment ?? (order ? { cod: order.codAmountPaise > 0, amountPaise: order.codAmountPaise > 0 ? order.codAmountPaise : order.declaredValuePaise } : null);
  if (pay) {
    const amount = `₹${(pay.amountPaise / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
    params.order_total ??= amount;
    params.payment_line ??= paymentLine({ cod: pay.cod, amount, language: tpl?.language ?? msgCfg.language, when: a.event === "out_for_delivery" ? "ofd" : "placed" });
  }
  // no courier yet: the order's own tracking page (it moves to the courier tracking once booked)
  if (!params.tracking_link && order) params.tracking_link = orderTrackingLink(order.id);

  if (mode === "demo") return finish("sent", { templateName, providerMessageId: `demo_${msg.id}`, isDemo: true });

  const acct = own ? null : (await whatsappAccount())!;
  const ctx = own ? own.ctx : await providerContext(acct!);
  const adapter = own ? own.adapter : acct!.adapter;
  // photo header: sent by Meta media ID (uploaded once); the link only if the upload is not possible
  const photo = adapter === "meta_whatsapp" && !own && tpl?.headerImage ? tpl.headerImage : null;
  const photoId = photo ? await (await import("./media")).headerMediaId(ctx, photo).catch(() => null) : null;
  const r = adapter === "meta_whatsapp"
    ? await metaSendTemplate(ctx, { toE164, templateName, language: tpl?.language ?? "en", body: tpl?.body ?? "", params, headerImageId: photoId ?? undefined, headerImageUrl: photo && !photoId ? `${appUrl()}${photo}` : undefined })
    : adapter === "aisensy"
      ? await aisensySendTemplate(ctx, { toE164, campaignName: templateName, event: a.event, body: own ? "" : tpl?.body ?? "", params })
      : await watiSendTemplate(ctx, { toE164, templateName, broadcastName: `${a.event}_${orderNumber}`.slice(0, 60), params });
  if (r.ok) {
    if (acct) await db.update(schema.providerAccounts).set({ lastSuccessAt: new Date() }).where(eq(schema.providerAccounts.id, acct.id));
    return finish("sent", { templateName, providerMessageId: r.providerMessageId ?? null, creditsCharged: cost });
  }
  if (r.retryable) {
    // keep the row queued (and the credits charged) so the job retry re-uses them
    await db.update(schema.whatsappMessages).set({ error: r.error, templateName, creditsCharged: cost, updatedAt: new Date() }).where(eq(schema.whatsappMessages.id, msg.id));
    return { status: "failed", reason: r.error, retryable: true, messageId: msg.id };
  }
  await refundCredits(a.orgId, msg.id, cost);
  return finish("failed", { templateName, error: r.error ?? "Send failed" });
}

/** After the job gives up on a retryable failure: mark failed and give the credits back. */
export async function giveUp(dedupeKey: string, reason: string) {
  const db = await getDb();
  const [m] = await db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.dedupeKey, dedupeKey));
  if (!m || m.status !== "queued") return;
  await refundCredits(m.orgId, m.id, m.creditsCharged);
  await db.update(schema.whatsappMessages).set({ status: "failed", error: reason, creditsCharged: 0, updatedAt: new Date() }).where(eq(schema.whatsappMessages.id, m.id));
}

/** COD confirmation send (job cod.send). Order stays on hold; failures are surfaced to the customer. */
export async function sendCodConfirmation(orderId: string): Promise<SendOutcome> {
  const db = await getDb();
  const [c] = await db.select().from(schema.codConfirmations).where(eq(schema.codConfirmations.orderId, orderId));
  if (!c || c.status !== "pending" || c.sentAt) return { status: "duplicate" };
  const r = await sendEvent({ event: "cod_confirmation", orgId: c.orgId, orderId, dedupeKey: `wa:cod:${orderId}` });
  if (r.status === "sent" || r.status === "duplicate") {
    if (r.status === "sent") await db.update(schema.codConfirmations).set({ sentAt: new Date() }).where(eq(schema.codConfirmations.id, c.id));
    return r;
  }
  if (r.retryable) return r;
  await codSendFailed(orderId, r.reason ?? "Send failed");
  return r;
}

/** At most this many COD confirmation messages per order (the first send + resends). */
export const COD_MAX_SENDS = 3;
/** Statuses where the customer has to act (ship / cancel / resend) — shown on the dashboard. */
export const COD_ACTION_STATUSES = ["no_response", "needs_review", "send_failed"] as const;

/**
 * Customer resends the COD confirmation to a buyer who has not answered (or whose send failed).
 * The order must still be on hold. The previous message row is kept as history under a retired key
 * (a reply to it still matches the order), the reply window restarts, and one new message is queued
 * (charged like the first one).
 */
export async function resendCodConfirmation(confirmationId: string, orgId: string, actorUserId?: string): Promise<DecisionResult> {
  const db = await getDb();
  const [c] = await db.select().from(schema.codConfirmations).where(and(eq(schema.codConfirmations.id, confirmationId), eq(schema.codConfirmations.orgId, orgId)));
  if (!c) return { ok: false, message: "Not found" };
  if (!(COD_ACTION_STATUSES as readonly string[]).includes(c.status) || c.cancellationStatus) return { ok: false, message: "This confirmation is waiting for the buyer or already decided" };
  const [order] = await db.select({ status: schema.orders.status }).from(schema.orders).where(eq(schema.orders.id, c.orderId));
  if (order?.status !== "cod_hold") return { ok: false, message: "The order is no longer on hold, so the message cannot be resent" };
  const sent = await db.select({ id: schema.whatsappMessages.id, status: schema.whatsappMessages.status }).from(schema.whatsappMessages)
    .where(and(eq(schema.whatsappMessages.orderId, c.orderId), eq(schema.whatsappMessages.event, "cod_confirmation")));
  if (sent.some((m) => m.status === "queued")) return { ok: false, message: "A message to this buyer is already being sent" };
  if (sent.filter((m) => ["sent", "delivered", "read"].includes(m.status)).length >= COD_MAX_SENDS) return { ok: false, message: `Already sent ${COD_MAX_SENDS} times — chat with the buyer on WhatsApp, or ship / cancel the order` };

  const cfg = await codSettings();
  const now = Date.now(), n = now.toString(36);
  const [armed] = await db.update(schema.codConfirmations)
    .set({ status: "pending", sentAt: null, reminderAt: new Date(now + cfg.reminderMinutes * 60_000), expiresAt: new Date(now + cfg.expiryMinutes * 60_000) })
    .where(and(eq(schema.codConfirmations.id, c.id), eq(schema.codConfirmations.status, c.status))).returning();
  if (!armed) return { ok: false, message: "This confirmation changed just now — refresh the page" };
  // sendCodConfirmation always uses the key wa:cod:<orderId>; free it so the resend is one new message
  const live = `wa:cod:${c.orderId}`;
  await db.update(schema.whatsappMessages).set({ dedupeKey: `${live}:retired:${n}`, updatedAt: new Date() }).where(eq(schema.whatsappMessages.dedupeKey, live));
  await enqueue("cod.send", { orderId: c.orderId }, { dedupeKey: `cod.send:${c.orderId}:resend:${n}` });
  await audit({ actorUserId, actorKind: "customer", orgId, action: "cod.resent", targetType: "order", targetId: c.orderId, details: { previousStatus: c.status } });
  return { ok: true, status: "pending", message: "Message queued — the buyer gets a fresh reply window" };
}

/** Order stays on hold; customer is told so they can release or cancel it manually. */
export async function codSendFailed(orderId: string, reason: string) {
  const db = await getDb();
  const [c] = await db.update(schema.codConfirmations).set({ status: "send_failed" }).where(and(eq(schema.codConfirmations.orderId, orderId), eq(schema.codConfirmations.status, "pending"))).returning();
  if (!c) return;
  const noCredits = /insufficient notification credits/i.test(reason);
  await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: c.orgId, kind: "cod",
    title: noCredits ? "COD confirmation not sent: no notification credits. Buy credits (Billing → Notification Credits) and it goes out automatically — or release / cancel the order."
      : `COD confirmation not sent: ${reason}. Order is on hold — release or cancel it.`,
    href: noCredits ? "/portal/billing/notification-credits/" : "/portal/notifications/cod/?status=send_failed" });
  await audit({ actorKind: "system", orgId: c.orgId, action: "cod.send_failed", targetType: "order", targetId: orderId, details: { reason } });
}

export type DecisionResult = { ok: boolean; status?: string; cancellation?: string | null; message: string };

/**
 * Apply a buyer (or customer/admin) decision exactly once.
 * confirm → Confirmed, hold released (order ready to ship).
 * cancel  → Rejected, then: not booked → order cancelled; booked & before pickup → carrier cancellation job;
 *           already picked up / in transit → Action Required (customer must handle, e.g. RTO).
 */
export async function applyDecision(a: { confirmationId: string; decision: "confirm" | "cancel"; source: "buyer" | "customer" | "admin" | "simulator"; actorUserId?: string; replyMessageId?: string }): Promise<DecisionResult> {
  const db = await getDb();
  const status = a.decision === "confirm" ? "confirmed" : "rejected";
  const [c] = await db.update(schema.codConfirmations)
    .set({ status, buyerResponse: a.source === "buyer" || a.source === "simulator" ? a.decision : null, decidedAt: new Date(), replyMessageId: a.replyMessageId ?? null })
    .where(and(eq(schema.codConfirmations.id, a.confirmationId), inArray(schema.codConfirmations.status, ["pending", "no_response", "needs_review", "send_failed", "expired"])))
    .returning();
  if (!c) return { ok: false, message: "Already decided — duplicate or late response ignored" };
  // Only a real (or simulated) buyer reply marks the WhatsApp message as answered; a seller/staff decision does not.
  const byBuyer = a.source === "buyer" || a.source === "simulator";
  if (byBuyer) await db.update(schema.whatsappMessages).set({ buyerResponse: a.decision, respondedAt: new Date(), updatedAt: new Date() })
    .where(and(eq(schema.whatsappMessages.orderId, c.orderId), eq(schema.whatsappMessages.event, "cod_confirmation")));
  await audit({ actorUserId: a.actorUserId, actorKind: a.source === "admin" ? "staff" : a.source === "customer" ? "customer" : "system", orgId: c.orgId, action: `cod.${status}`, targetType: "order", targetId: c.orderId, details: { source: a.source } });

  if (a.decision === "confirm") {
    await db.update(schema.orders).set({ status: "ready" }).where(and(eq(schema.orders.id, c.orderId), eq(schema.orders.status, "cod_hold")));
    if (byBuyer) await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: c.orgId, kind: "cod", title: "Buyer confirmed a COD order — it is ready to ship.", href: `/portal/orders/${c.orderId}/` });
    // the buyer's "order placed" message, 10 minutes after the COD order is confirmed (owner 2026-12-08)
    await queueOrderPlaced(c.orderId, "cod_confirmed", ORDER_PLACED_AFTER_COD_MS);
    return { ok: true, status, message: byBuyer ? "Confirmed — order released for shipping" : "Confirmed by you — order released for shipping" };
  }
  const cancellation = await startCancellation(c.id, "Buyer cancelled via WhatsApp COD confirmation");
  return { ok: true, status, cancellation, message: `Rejected — cancellation ${cancellation}` };
}

/**
 * Already-confirmed COD order that is still on hold (an older save on the courier step put it back on hold):
 * release it so it can be booked. Nothing to do when the order is not held.
 */
export async function releaseConfirmedHold(confirmationId: string, orgId: string, actorUserId?: string): Promise<DecisionResult> {
  const db = await getDb();
  const [c] = await db.select().from(schema.codConfirmations).where(and(eq(schema.codConfirmations.id, confirmationId), eq(schema.codConfirmations.orgId, orgId)));
  if (!c || c.status !== "confirmed") return { ok: false, message: "This COD order is not confirmed" };
  const [o] = await db.update(schema.orders).set({ status: "ready" }).where(and(eq(schema.orders.id, c.orderId), eq(schema.orders.status, "cod_hold"))).returning({ id: schema.orders.id });
  if (!o) return { ok: false, message: "This order is not on COD hold" };
  await queueOrderPlaced(c.orderId, "released");
  await audit({ actorUserId, actorKind: "customer", orgId, action: "cod.hold_released", targetType: "order", targetId: c.orderId, details: { reason: "already confirmed" } });
  return { ok: true, status: "confirmed", message: "Already confirmed — order released for shipping" };
}

async function setCancellation(confirmationId: string, s: "requested" | "cancelled" | "failed" | "action_required", reason: string | null) {
  const db = await getDb();
  await db.update(schema.codConfirmations).set({ cancellationStatus: s, cancellationReason: reason, cancellationAt: new Date() }).where(eq(schema.codConfirmations.id, confirmationId));
}

async function startCancellation(confirmationId: string, reason: string) {
  const db = await getDb();
  const [c] = await db.select().from(schema.codConfirmations).where(eq(schema.codConfirmations.id, confirmationId));
  const [order] = await db.select().from(schema.orders).where(eq(schema.orders.id, c.orderId));
  const [ship] = await db.select().from(schema.shipments).where(and(eq(schema.shipments.orderId, c.orderId), inArray(schema.shipments.bookingStatus, ["confirmed", "pending", "ambiguous"])));
  if (!ship) {
    if (order.status === "booking" || order.status === "needs_reconcile") {
      await setCancellation(c.id, "action_required", "A booking is in progress — cancel it from the order once the AWB is assigned");
      await alert(c.orgId, c.orderId, "Buyer cancelled a COD order while it was being booked — action required.");
      return "action_required";
    }
    await db.update(schema.orders).set({ status: "cancelled" }).where(eq(schema.orders.id, c.orderId));
    await setCancellation(c.id, "cancelled", reason);
    return "cancelled";
  }
  if (!PRE_PICKUP.includes(ship.status) || ship.bookingStatus !== "confirmed") {
    await setCancellation(c.id, "action_required", `Shipment is ${ship.status.replaceAll("_", " ")} — the courier no longer accepts cancellation. Arrange RTO.`);
    await alert(c.orgId, c.orderId, `Buyer cancelled COD order but shipment ${ship.awb ?? ""} is already ${ship.status.replaceAll("_", " ")} — action required.`);
    return "action_required";
  }
  await setCancellation(c.id, "requested", reason);
  await enqueue("cod.cancel", { confirmationId: c.id, shipmentId: ship.id }, { dedupeKey: `cod.cancel:${ship.id}` });
  return "requested";
}

async function alert(orgId: string, orderId: string, title: string) {
  const db = await getDb();
  await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId, kind: "cod", title, href: `/portal/orders/${orderId}/` });
}

/**
 * Pickup release gate for COD confirmation. A shipment whose buyer has not confirmed (pending /
 * needs review / send failed / no response held for review) or who rejected the order must not be
 * handed to the courier. Returns the reason, or null when pickup may be requested.
 */
export async function pickupBlockedByCod(orderId: string): Promise<string | null> {
  const db = await getDb();
  const [c] = await db.select().from(schema.codConfirmations).where(eq(schema.codConfirmations.orderId, orderId));
  if (!c) return null;
  if (c.cancellationStatus === "requested") return "Buyer cancelled this COD order on WhatsApp — cancellation with the courier is in progress";
  if (c.cancellationStatus === "cancelled") return "This order was cancelled after the buyer's WhatsApp reply";
  if (c.status === "rejected") return "Buyer selected Cancel Order on WhatsApp — cancel the shipment instead of scheduling pickup";
  if (["pending", "needs_review", "send_failed"].includes(c.status)) return "Waiting for the buyer's WhatsApp COD confirmation — pickup is held until the buyer confirms";
  if (c.status === "no_response" && (await codSettings()).noReply !== "release") return "Buyer did not reply to the COD confirmation — review the order before pickup";
  return null;
}

/** The courier refused the buyer's cancellation: the same automatic path as any cancel (asks again, mails the partner, refunds on proof). */
async function keepAsking(c: { id: string; orgId: string; orderId: string }, shipmentId: string): Promise<boolean> {
  const r = await (await import("@/server/shipments/cancel")).cancelOrder({ orgId: c.orgId, orderId: c.orderId, actorUserId: null, actorKind: "system", reason: "Buyer cancelled the COD order on WhatsApp", keepTrying: true });
  if (!r.ok && r.state === "requested") await setCancellation(c.id, "requested", "The courier has not cancelled it yet. We keep asking automatically");
  if (!r.ok && r.state !== "requested") console.error("[cod cancel]", shipmentId, r.message);
  return r.ok || r.state === "requested";
}

/** Job cod.cancel — ask the carrier to cancel; refund the shipping charge once on acknowledgement. */
export async function runCarrierCancellation(confirmationId: string, shipmentId: string, attempt: number): Promise<{ done: true } | { retryInSec: number; error?: string }> {
  const db = await getDb();
  const [c0] = await db.select().from(schema.codConfirmations).where(eq(schema.codConfirmations.id, confirmationId));
  if (!c0 || c0.cancellationStatus !== "requested") return { done: true };
  // Pickup/cancellation race: ask the carrier for its latest status before cancelling (best effort —
  // a failed lookup falls back to the stored status; the carrier's cancel answer is final either way).
  // (Demo courier scans are simulated on request only, so they are not pulled here.)
  const [pre] = await db.select({ provider: schema.shipments.provider }).from(schema.shipments).where(eq(schema.shipments.id, shipmentId));
  if (pre && pre.provider !== "demo") await refreshFromCarrier(shipmentId).catch(() => null);
  const c = c0;
  const [ship] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, shipmentId));
  if (!ship) return { done: true };
  if (!PRE_PICKUP.includes(ship.status)) {
    await setCancellation(c.id, "action_required", `Shipment moved to ${ship.status.replaceAll("_", " ")} before the courier cancelled it.`);
    await alert(c.orgId, c.orderId, "COD cancellation could not be completed — the shipment was already picked up. Action required.");
    return { done: true };
  }
  const [acct] = await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, ship.providerAccountId));
  const adapter = acct ? adapterFor(acct) : null;
  if (!acct || !adapter) { await setCancellation(c.id, "failed", "Courier account unavailable"); return { done: true }; }
  const r = await adapter.cancel(await providerContext(acct), { providerOrderRef: ship.providerOrderRef ?? ship.orderId, awb: ship.awb });
  if (!r.ok) {
    if (r.error.retryable && attempt < 5) return { retryInSec: 60 * attempt, error: r.error.message };
    if (await keepAsking(c, ship.id)) return { done: true };
    await setCancellation(c.id, "failed", `Courier refused: ${r.error.message}`.slice(0, 300));
    await alert(c.orgId, c.orderId, `Courier did not cancel shipment ${ship.awb ?? ""}: ${r.error.message}. Cancel it manually or contact support.`);
    await audit({ actorKind: "system", orgId: c.orgId, action: "cod.cancellation_failed", targetType: "shipment", targetId: ship.id, details: { error: r.error.message } });
    return { done: true };
  }
  if (!r.value.acknowledged) {
    if (await keepAsking(c, ship.id)) return { done: true };
    await setCancellation(c.id, "failed", "Courier did not acknowledge the cancellation");
    await alert(c.orgId, c.orderId, `Courier did not acknowledge cancellation of ${ship.awb ?? ""}. Action required.`);
    return { done: true };
  }
  await db.update(schema.shipments).set({ bookingStatus: "cancelled", status: "cancelled" }).where(eq(schema.shipments.id, ship.id));
  await db.update(schema.orders).set({ status: "cancelled" }).where(eq(schema.orders.id, c.orderId));
  const [ord] = await db.select({ n: schema.orders.orderNumber }).from(schema.orders).where(eq(schema.orders.id, c.orderId));
  await (await import("@/server/shipments/refund")).refundCancelledShipment(c.orgId, ship, ord?.n ?? "", "Refund: COD order cancelled by buyer");
  await setCancellation(c.id, "cancelled", "Cancelled with courier; shipping charge refunded to wallet");
  await audit({ actorKind: "system", orgId: c.orgId, action: "cod.cancelled_with_carrier", targetType: "shipment", targetId: ship.id, details: { refundPaise: ship.sellPaise } });
  return { done: true };
}

/** Sweep: pending confirmations past the admin timeout → No Response, then the admin-chosen action. */
export async function sweepNoResponse() {
  const db = await getDb();
  const cfg = await codSettings();
  const due = await db.update(schema.codConfirmations).set({ status: "no_response" })
    .where(and(eq(schema.codConfirmations.status, "pending"), sql`${schema.codConfirmations.expiresAt} <= now()`)).returning();
  for (const c of due) {
    await audit({ actorKind: "system", orgId: c.orgId, action: "cod.no_response", targetType: "order", targetId: c.orderId, details: { action: cfg.noReply } });
    if (cfg.noReply === "release") {
      await db.update(schema.orders).set({ status: "ready" }).where(and(eq(schema.orders.id, c.orderId), eq(schema.orders.status, "cod_hold")));
      await alert(c.orgId, c.orderId, "Buyer did not reply to the COD confirmation — the order stays active and is ready to ship.");
      await queueOrderPlaced(c.orderId, "released");
    } else if (cfg.noReply === "cancel") {
      await startCancellation(c.id, "No buyer response before the timeout");
    } else {
      await alert(c.orgId, c.orderId, "Buyer did not reply to the COD confirmation — review the order (ship or cancel).");
    }
  }
  return due.length;
}

/**
 * Inbound WATI webhook. Caller has already verified the secret token.
 * Dedupes on the provider message id; matches a reply to the right account/order via the replied-to
 * message id, else the buyer's phone when exactly one confirmation is open for it.
 */
export async function handleWatiWebhook(body: Record<string, unknown>): Promise<{ result: string }> {
  const p = parseWatiWebhook(body);
  return handleInbound("wati", p, `wati:${p.eventType}:${p.msgId || JSON.stringify(body).length}`);
}

/** AiSensy webhook. Caller has already verified the secret token. */
export async function handleAisensyWebhook(body: Record<string, unknown>): Promise<{ result: string }> {
  const p = parseAisensyWebhook(body);
  return handleInbound("aisensy", p, `aisensy:${p.eventType}:${p.msgId || p.waId + ":" + p.replyText + ":" + JSON.stringify(body).length}`);
}

/** A client's own WATI / AiSensy webhook (/api/webhooks/own/<key>): same reply handling as Vishwaship's. */
export async function handleOwnWhatsappWebhook(adapter: "wati" | "aisensy", body: Record<string, unknown>): Promise<{ result: string }> {
  if (adapter === "aisensy") return handleAisensyWebhook(body);
  return handleWatiWebhook(body);
}

/** Meta Cloud API webhook: one payload can carry several messages / statuses. */
export async function handleMetaWebhook(body: Record<string, unknown>): Promise<{ result: string }> {
  const results: string[] = [];
  for (const p of parseMetaWebhook(body)) results.push((await handleInbound("meta_whatsapp", p, `meta:${p.eventType}:${p.msgId}`)).result);
  return { result: results.join(",") || "ignored:empty" };
}

async function handleInbound(provider: string, p: InboundWa, key: string): Promise<{ result: string }> {
  const db = await getDb();
  const ins = await db.insert(schema.inboundEvents).values({ id: newId("ie"), provider, dedupeKey: key, verified: true, payloadRedacted: { eventType: p.eventType, waId: p.waId ? `••••${p.waId.slice(-4)}` : null, msgId: p.msgId, reply: p.replyText.slice(0, 40) } }).onConflictDoNothing().returning({ id: schema.inboundEvents.id });
  if (!ins.length) return { result: "duplicate" };
  const done = async (result: string) => { await db.update(schema.inboundEvents).set({ processedAt: new Date(), error: result.startsWith("ok") ? null : result }).where(eq(schema.inboundEvents.id, ins[0].id)); return { result }; };

  if (p.deliveryStatus && p.msgId) {
    const failed = p.deliveryStatus === "failed";
    const upd = await db.update(schema.whatsappMessages)
      .set({ status: p.deliveryStatus, updatedAt: new Date(), ...(failed ? { error: p.deliveryError ?? "Delivery failed (no reason given by the provider)" } : {}) })
      .where(and(eq(schema.whatsappMessages.providerMessageId, p.msgId), inArray(schema.whatsappMessages.status, ["sent", "delivered"]))).returning();
    if (failed && upd[0]) await afterDeliveryFailed(upd[0]);
    return done(failed ? `ok:status:failed` : "ok:status");
  }
  if (!p.isReply) return done("ignored:event");
  // STOP / unsubscribe: no marketing WhatsApp (cart reminders, offers) to this number from any store again
  if (isStopReply(p.replyText)) {
    const n = await (await import("@/server/store/carts")).optOutMobile(p.waId);
    return done(`ok:opt_out:${n}`);
  }
  // a reply to an NDR message: the replied-to message names the case (wa:ndr:<caseId>)
  const ndrCaseId = await matchNdrCase(p.replyContextId);
  if (ndrCaseId) {
    const kind = ndrDecisionFromReply(p.replyText);
    if (!kind) return done("ignored:not_a_button");
    const { requestNdrAction } = await import("@/server/ndr/service");
    const r = await requestNdrAction({ caseId: ndrCaseId, kind, source: "whatsapp", payload: { buyerSaid: kind === "reattempt" ? "No call received / wants the parcel — deliver again" : "Does not want the parcel — return it" } });
    if (r.ok) {
      const [c] = await db.select({ orgId: schema.ndrCases.orgId }).from(schema.ndrCases).where(eq(schema.ndrCases.id, ndrCaseId));
      if (c) await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: c.orgId, kind: "ndr", href: "/portal/ndr/",
        title: kind === "reattempt" ? `Buyer tapped “Deliver again” on WhatsApp — ${r.message.toLowerCase()}.` : `Buyer tapped “Return the order” on WhatsApp — ${r.message.toLowerCase()}.` });
    }
    return done(r.ok ? `ok:ndr:${kind}:${r.status}` : "ignored:ndr_already_decided");
  }
  const decision = decisionFromReply(p.replyText);
  if (!decision) return done("ignored:not_a_button");
  const c = await matchConfirmation(p.replyContextId, p.waId);
  if (!c) return done("unmatched");
  const r = await applyDecision({ confirmationId: c.id, decision, source: "buyer", replyMessageId: p.msgId });
  return done(r.ok ? `ok:${r.status}` : "ignored:already_decided");
}

/**
 * The provider accepted a message but reported later that it could not be delivered. Meta does not bill
 * undelivered messages, so the credits go back. A COD confirmation that never reached the buyer moves to
 * "Send failed" at once (alert to the client: resend, ship or cancel) instead of waiting out the reply window;
 * an NDR message notes the failure on the case.
 */
async function afterDeliveryFailed(m: typeof schema.whatsappMessages.$inferSelect) {
  const reason = m.error ?? "Delivery failed";
  if (m.creditsCharged > 0) {
    await refundCredits(m.orgId, m.id, m.creditsCharged);
    const db = await getDb();
    await db.update(schema.whatsappMessages).set({ creditsCharged: 0 }).where(eq(schema.whatsappMessages.id, m.id));
  }
  const code = Number(reason.match(/\(#(\d+)\)/)?.[1] ?? 0);
  const db = await getDb();
  // the photo Meta could not use: upload it again on the next send
  if (code === 131053) await db.delete(schema.pricingSettings).where(like(schema.pricingSettings.key, "wa_media:%"));
  const transient = AUTO_RETRY_CODES.includes(code);
  // how many times this order's / case's message already failed (the first send + automatic retries)
  const failedSoFar = async (event: string, keyPrefix: string) => (await db.select({ id: schema.whatsappMessages.id }).from(schema.whatsappMessages)
    .where(and(eq(schema.whatsappMessages.event, event), eq(schema.whatsappMessages.status, "failed"), like(schema.whatsappMessages.dedupeKey, `${keyPrefix}%`)))).length;

  // only the live message of an order / case (a resend retires the older key and has its own message)
  if (m.event === "cod_confirmation" && m.orderId && m.dedupeKey === `wa:cod:${m.orderId}`) {
    await codSendFailed(m.orderId, reason);
    if (transient && (await failedSoFar("cod_confirmation", `wa:cod:${m.orderId}`)) <= AUTO_RETRIES) {
      const [c] = await db.select().from(schema.codConfirmations).where(eq(schema.codConfirmations.orderId, m.orderId));
      if (c?.status === "send_failed") await resendCodConfirmation(c.id, c.orgId);
    }
  }
  const ndr = m.event === "ndr_confirmation" ? m.dedupeKey.match(/^wa:ndr:([^:]+)$/)?.[1] : undefined;
  if (ndr) {
    await noteNdrWhatsapp(ndr, "failed", reason);
    if (transient && (await failedSoFar("ndr_confirmation", `wa:ndr:${ndr}`)) <= AUTO_RETRIES) {
      const n = Date.now().toString(36);
      await db.update(schema.whatsappMessages).set({ dedupeKey: `${m.dedupeKey}:retired:${n}`, updatedAt: new Date() }).where(eq(schema.whatsappMessages.id, m.id));
      await enqueue("ndr.whatsapp", { caseId: ndr }, { dedupeKey: `ndr.whatsapp:${ndr}:retry:${n}` });
    }
  }
}

/** Meta failures that a second try can fix (photo fetch, temporary Meta errors): sent again automatically. */
const AUTO_RETRY_CODES = [131053, 131000, 131016, 130472, 1, 2];
/** At most this many automatic resends per COD order / NDR case. */
const AUTO_RETRIES = 2;

/** NDR case a reply belongs to, from the replied-to message (only exact context matches — never by phone). */
async function matchNdrCase(contextId: string): Promise<string | null> {
  if (!contextId) return null;
  const db = await getDb();
  const [m] = await db.select({ key: schema.whatsappMessages.dedupeKey }).from(schema.whatsappMessages)
    .where(and(eq(schema.whatsappMessages.providerMessageId, contextId), eq(schema.whatsappMessages.event, "ndr_confirmation")));
  const id = m?.key.match(/^wa:ndr:([^:]+)/)?.[1];
  return id ?? null;
}

/**
 * NDR WhatsApp (job ndr.whatsapp): ask the buyer of a failed delivery "Deliver again" or "Return the order".
 * One message per NDR case. The outcome is kept on the case so the client sees it on the NDR page.
 */
export async function sendNdrWhatsapp(caseId: string): Promise<SendOutcome> {
  const db = await getDb();
  const [row] = await db.select({ c: schema.ndrCases, sh: schema.shipments }).from(schema.ndrCases)
    .innerJoin(schema.shipments, eq(schema.shipments.id, schema.ndrCases.shipmentId)).where(eq(schema.ndrCases.id, caseId));
  if (!row || row.c.status !== "open" || row.c.kind !== "ndr") return { status: "skipped", reason: "NDR case already decided" };
  const r = await sendEvent({
    event: "ndr_confirmation", orgId: row.c.orgId, orderId: row.sh.orderId, shipmentId: row.sh.id, dedupeKey: `wa:ndr:${caseId}`,
    params: { ndr_reason: (row.c.reason || "Delivery attempt failed").slice(0, 120) },
  });
  if (r.status === "sent" || r.status === "failed" || r.status === "skipped") {
    if (!r.retryable) await noteNdrWhatsapp(caseId, r.status, r.reason);
  }
  return r;
}

/** Record what happened to the NDR WhatsApp on the case (shown to the client). */
export async function noteNdrWhatsapp(caseId: string, state: "sent" | "failed" | "skipped", note?: string) {
  const db = await getDb();
  const [c] = await db.select({ p: schema.ndrCases.requestPayload }).from(schema.ndrCases).where(eq(schema.ndrCases.id, caseId));
  if (!c) return;
  const whatsapp = { state, ...(note ? { note: note.slice(0, 160) } : {}), updatedAt: new Date().toISOString() };
  await db.update(schema.ndrCases).set({ requestPayload: { ...((c.p as object) ?? {}), whatsapp } }).where(eq(schema.ndrCases.id, caseId));
}

async function matchConfirmation(contextId: string, waId: string) {
  const db = await getDb();
  if (contextId) {
    const [m] = await db.select().from(schema.whatsappMessages).where(and(eq(schema.whatsappMessages.providerMessageId, contextId), eq(schema.whatsappMessages.event, "cod_confirmation")));
    if (m?.orderId) {
      const [c] = await db.select().from(schema.codConfirmations).where(eq(schema.codConfirmations.orderId, m.orderId));
      if (c) return c;
    }
  }
  const last10 = waId.slice(-10);
  if (!/^[6-9]\d{9}$/.test(last10)) return null;
  const open = await db.select({ c: schema.codConfirmations }).from(schema.codConfirmations)
    .innerJoin(schema.orders, eq(schema.orders.id, schema.codConfirmations.orderId))
    .where(and(inArray(schema.codConfirmations.status, ["pending", "no_response"]), sql`right(regexp_replace(${schema.orders.consignee}->>'mobile', '\\D', '', 'g'), 10) = ${last10}`));
  if (open.length === 1) return open[0].c;
  if (open.length > 1) {
    // ambiguous: same buyer has several open COD orders and WATI gave no reply context → manual review
    for (const o of open) await db.update(schema.codConfirmations).set({ status: "needs_review" }).where(eq(schema.codConfirmations.id, o.c.id));
  }
  return null;
}

/** Out-for-delivery trigger (job whatsapp.send). Only for active (non-terminal) shipments. */
export async function sendOutForDelivery(shipmentId: string, dedupeKey: string): Promise<SendOutcome> {
  const db = await getDb();
  const [ship] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, shipmentId));
  if (!ship || ship.status !== "out_for_delivery") return { status: "skipped", reason: "Shipment no longer out for delivery" };
  return sendEvent({ event: "out_for_delivery", orgId: ship.orgId, orderId: ship.orderId, shipmentId, dedupeKey });
}

/** Review settings (Notifications → WhatsApp): where buyers rate the order, and how many days after delivery to ask. */
export interface ReviewSettings { googleReviewUrl?: string; delayDays?: number }
export const REVIEW_DELAY_DAYS = 2;

/**
 * Where a buyer reviews this order: the product page of the client's Online Store (the review shows there at once, marked
 * "Verified buyer" when the mobile matches), else the client's Google review link. Null = nowhere to send them.
 */
export async function reviewLinkFor(orgId: string, orderId: string): Promise<string | null> {
  const db = await getDb();
  const [so] = await db.select({ storeId: schema.storeOrders.storeId, lines: schema.storeOrders.lines }).from(schema.storeOrders)
    .where(and(eq(schema.storeOrders.orgId, orgId), eq(schema.storeOrders.shippingOrderId, orderId))).limit(1);
  if (so) {
    const productId = ((so.lines ?? []) as Array<{ productId?: string }>).find((l) => l.productId)?.productId;
    const [st] = await db.select({ slug: schema.stores.slug }).from(schema.stores).where(eq(schema.stores.id, so.storeId));
    const [p] = productId ? await db.select({ slug: schema.storeProducts.slug }).from(schema.storeProducts).where(eq(schema.storeProducts.id, productId)) : [];
    if (st && p) return `${appUrl()}/s/${st.slug}/products/${p.slug}/#reviews`;
  }
  const g = (await orgSetting<ReviewSettings>(orgId, "review_settings"))?.googleReviewUrl?.trim();
  return g && /^https:\/\/\S+$/.test(g) ? g : null;
}

/**
 * Buyer-journey message for a shipment (job whatsapp.event): order placed, pickup scheduled, picked up, in transit,
 * delivered, cancelled, and the review request a few days after delivery. Each goes once per shipment (dedupe key);
 * the shipment must still be in that state, so a late job never sends an out-of-date message.
 */
export async function sendShipmentEvent(event: JourneyEvent, shipmentId: string): Promise<SendOutcome> {
  const db = await getDb();
  const [ship] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, shipmentId));
  if (!ship) return { status: "skipped", reason: "Shipment not found" };
  const [order] = await db.select({ source: schema.orders.source }).from(schema.orders).where(eq(schema.orders.id, ship.orderId));
  if (order?.source === "online_store" && STORE_SKIPS.includes(event)) return { status: "skipped", reason: "The Online Store already sends this update" };
  // one "order placed" per order (not per shipment): see sendOrderPlaced
  if (event === "order_placed") return sendOrderPlaced(ship.orderId);
  const stillTrue: Record<JourneyEvent, boolean> = {
    order_placed: ship.bookingStatus === "confirmed" && ship.status !== "cancelled",
    pickup_pending: ["booked", "pickup_pending"].includes(ship.status) && ship.bookingStatus === "confirmed",
    picked_up: ["picked_up", "in_transit"].includes(ship.status),
    in_transit: ["in_transit", "at_delivery_center"].includes(ship.status),
    delivered: ship.status === "delivered",
    cancelled: ship.status === "cancelled",
    review_request: ship.status === "delivered",
  };
  if (!stillTrue[event]) return { status: "skipped", reason: "Shipment moved on" };
  const params: Record<string, string> = {};
  if (event === "review_request") {
    const link = await reviewLinkFor(ship.orgId, ship.orderId);
    if (!link) return { status: "skipped", reason: "No review link: add a Google review link or an Online Store" };
    params.review_link = link;
  }
  return sendEvent({ event, orgId: ship.orgId, orderId: ship.orderId, shipmentId, dedupeKey: `wa:${event}:${shipmentId}`, params });
}

/**
 * "Order placed" (owner 2026-12-08): once per order, with the order ID, amount, payment line and tracking link.
 * Prepaid orders get it as soon as they are placed; COD orders 10 minutes after the buyer confirms the COD order.
 * Manual bookings and the Online Store share it. While the approved template still needs the courier and AWB (the older
 * version), it waits for the courier booking and goes then.
 */
export const orderPlacedKey = (orgId: string, orderNumber: string) => `wa:order_placed:${orgId}:${orderNumber.replace(/-S$/, "")}`;

export async function sendOrderPlaced(orderId: string): Promise<SendOutcome> {
  const db = await getDb();
  const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, orderId));
  if (!o || o.direction !== "forward" || ["draft", "cod_hold", "cancelled"].includes(o.status)) return { status: "skipped", reason: "Order not placed yet" };
  const [ship] = await db.select().from(schema.shipments).where(and(eq(schema.shipments.orderId, o.id), eq(schema.shipments.bookingStatus, "confirmed"), sql`${schema.shipments.status} <> 'cancelled'`))
    .orderBy(desc(schema.shipments.createdAt)).limit(1);
  if (!ship && (await needsCourier(o.orgId))) return { status: "skipped", reason: "Waits for the courier booking (the approved template shows the AWB)" };
  return sendEvent({ event: "order_placed", orgId: o.orgId, orderId: o.id, shipmentId: ship?.id ?? null, dedupeKey: orderPlacedKey(o.orgId, o.orderNumber) });
}

/** Online Store order paid online: "order placed" at once, before any shipping order exists (link: the store's order page). */
export async function sendStoreOrderPlaced(storeOrderId: string): Promise<SendOutcome> {
  const db = await getDb();
  const [so] = await db.select().from(schema.storeOrders).where(eq(schema.storeOrders.id, storeOrderId));
  if (!so || so.status !== "placed") return { status: "skipped", reason: "Store order not placed" };
  if (await needsCourier(so.orgId)) return { status: "skipped", reason: "Waits for the courier booking (the approved template shows the AWB)" };
  const [st] = await db.select({ slug: schema.stores.slug, name: schema.stores.name }).from(schema.stores).where(eq(schema.stores.id, so.storeId));
  const b = so.buyer as { name: string; mobile?: string };
  return sendEvent({
    event: "order_placed", orgId: so.orgId, orderId: so.shippingOrderId ?? null, dedupeKey: orderPlacedKey(so.orgId, so.number),
    recipient: { name: b.name, mobile: b.mobile ?? "", orderNumber: so.number },
    payment: { cod: so.paymentMethod === "cod", amountPaise: so.totalPaise },
    params: { merchant_name: st?.name ?? "our store", tracking_link: `${appUrl()}/s/${st?.slug ?? ""}/order/${encodeURIComponent(so.number)}/?t=${encodeURIComponent(so.buyerToken)}` },
  });
}

/** The approved "order placed" template still asks for the courier / AWB (the older version): send only after booking. */
async function needsCourier(orgId: string) {
  const msgCfg = ORG_SETTING_SCHEMAS.cod_message.parse((await orgSetting(orgId, "cod_message")) ?? {});
  const t = await chooseTemplate("order_placed", msgCfg.language);
  return !!t && templateVars(t.body).some((v) => v === "carrier" || v === "awb");
}

/**
 * After the courier booking: "order placed" goes now if it has not gone yet — but a COD order confirmed less than
 * 10 minutes ago still waits out the 10 minutes.
 */
export async function queueOrderPlacedAfterBooking(orderId: string) {
  const db = await getDb();
  const [c] = await db.select({ status: schema.codConfirmations.status, decidedAt: schema.codConfirmations.decidedAt }).from(schema.codConfirmations).where(eq(schema.codConfirmations.orderId, orderId));
  const wait = c?.status === "confirmed" && c.decidedAt ? Math.max(0, c.decidedAt.getTime() + ORDER_PLACED_AFTER_COD_MS - Date.now()) : 0;
  await queueOrderPlaced(orderId, "booked", wait);
}

/** Queue "order placed" for a shipping order (trigger: created | booked | cod_confirmed | released). */
export async function queueOrderPlaced(orderId: string, trigger: string, delayMs = 0) {
  await enqueue("wa.order_placed", { orderId }, { dedupeKey: `wa.order_placed:${orderId}:${trigger}`, runAt: new Date(Date.now() + delayMs) });
}

/** Queue a journey message (the review request waits the client's chosen number of days after delivery). */
export async function queueShipmentEvent(event: JourneyEvent, shipmentId: string, orgId: string) {
  if (event === "review_request") {
    const days = Math.min(10, Math.max(1, Math.round((await orgSetting<ReviewSettings>(orgId, "review_settings"))?.delayDays ?? REVIEW_DELAY_DAYS)));
    // a friendly hour: 11:00 IST on that day
    const at = new Date(Date.now() + days * 86400_000);
    const ist = new Date(at.getTime() + 5.5 * 3600_000); ist.setUTCHours(11, 0, 0, 0);
    return enqueue("whatsapp.event", { event, shipmentId }, { dedupeKey: `wa.event:${event}:${shipmentId}`, runAt: new Date(ist.getTime() - 5.5 * 3600_000) });
  }
  return enqueue("whatsapp.event", { event, shipmentId }, { dedupeKey: `wa.event:${event}:${shipmentId}` });
}

/** Abandoned cart reminder n (job cart.recover): the buyer's own cart, the store's link to put it back, the client's offer. */
export async function sendCartRecovery(cartId: string, n: number): Promise<SendOutcome> {
  const db = await getDb();
  const [c] = await db.select().from(schema.storeCarts).where(eq(schema.storeCarts.id, cartId));
  if (!c || c.status !== "open" || !c.waOptIn || c.waOptOutAt) return { status: "skipped", reason: "Cart ordered, emptied or opted out" };
  const [st] = await db.select({ slug: schema.stores.slug, name: schema.stores.name }).from(schema.stores).where(eq(schema.stores.id, c.storeId));
  if (!st) return { status: "skipped", reason: "Store not found" };
  const { cartRecoverySettings, itemSummary } = await import("@/server/store/carts");
  const { offerLine } = await import("@/lib/cart-template");
  const cfg = await cartRecoverySettings(c.orgId);
  const lines = (c.lines ?? []) as Array<{ productId: string }>;
  const prods = lines.length ? await db.select({ id: schema.storeProducts.id, title: schema.storeProducts.title }).from(schema.storeProducts).where(inArray(schema.storeProducts.id, lines.map((l) => l.productId))) : [];
  const titles = lines.map((l) => prods.find((p) => p.id === l.productId)?.title).filter((x): x is string => !!x);
  const msgCfg = ORG_SETTING_SCHEMAS.cod_message.parse((await orgSetting(c.orgId, "cod_message")) ?? {});
  return sendEvent({
    event: "cart_recovery", orgId: c.orgId, orderId: null, dedupeKey: `wa:cart:${c.id}:${n}:${c.updatedAt.getTime()}`,
    recipient: { name: c.name || "there", mobile: c.mobile, orderNumber: "" },
    params: { item_name: itemSummary(titles), merchant_name: st.name.slice(0, 60), offer_line: offerLine(cfg, msgCfg.language), cart_link: `${appUrl()}/s/${st.slug}/cart/?r=${c.token}` },
  });
}

/** Weekly WhatsApp offer (job store.promo): the buyer's cart or the store's best sellers, the client's offer, a shop link. */
export async function sendStorePromo(cartId: string, at: number): Promise<SendOutcome> {
  const db = await getDb();
  const [c] = await db.select().from(schema.storeCarts).where(eq(schema.storeCarts.id, cartId));
  if (!c || !c.waOptIn || c.waOptOutAt) return { status: "skipped", reason: "Opted out" };
  const [st] = await db.select({ slug: schema.stores.slug, name: schema.stores.name, status: schema.stores.status }).from(schema.stores).where(eq(schema.stores.id, c.storeId));
  if (!st || st.status !== "live") return { status: "skipped", reason: "Store not live" };
  const { promoProducts, promoSettings } = await import("@/server/store/promos");
  const { productList, promoOfferLine } = await import("@/lib/promo-template");
  const { titles, fromCart } = await promoProducts(c.storeId, c);
  if (!titles.length) return { status: "skipped", reason: "No products to show" };
  const msgCfg = ORG_SETTING_SCHEMAS.cod_message.parse((await orgSetting(c.orgId, "cod_message")) ?? {});
  const base = `${appUrl()}/s/${st.slug}/`;
  return sendEvent({
    event: "store_promo", orgId: c.orgId, orderId: null, dedupeKey: `wa:promo:${c.id}:${at}`,
    recipient: { name: c.name || "there", mobile: c.mobile, orderNumber: "" },
    params: { merchant_name: st.name.slice(0, 60), product_list: productList(titles, msgCfg.language), offer_line: promoOfferLine(await promoSettings(c.orgId), msgCfg.language), shop_link: fromCart ? `${base}cart/?r=${c.token}` : base },
  });
}
