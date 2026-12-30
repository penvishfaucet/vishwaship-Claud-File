import { SHIPMOZO_ADAPTERS } from "@/lib/shipmozo-accounts";
import { and, eq, gte, inArray, isNotNull, isNull, lte, lt, ne, notInArray, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { audit } from "@/server/audit";
import { hasFeature } from "@/server/features";
import { decrypt, hmacSha256Hex } from "@/server/security/crypto";
import { safeFetch } from "@/server/security/safe-fetch";
import { newId } from "@/server/util/ids";
import { codSendFailed, giveUp, noteNdrWhatsapp, runCarrierCancellation, sendCodConfirmation, sendNdrWhatsapp, sendOutForDelivery, sendCartRecovery, sendShipmentEvent, sendStorePromo, sweepNoResponse } from "@/server/whatsapp/service";
import type { JourneyEvent } from "@/lib/journey-templates";
import type { ReconcilePayload } from "@/server/booking/reconcile";
import { type JobResult, enqueue, registerHandler } from "./runner";

/** booking.reconcile — a timed-out booking, or one without its AWB / LR yet: ask the courier (server/booking/reconcile.ts). */
registerHandler("booking.reconcile", async (p, attempt): Promise<JobResult> => (await import("@/server/booking/reconcile")).reconcileBooking(p as unknown as ReconcilePayload, attempt));

/**
 * cod.send — WhatsApp COD confirmation (order stays on hold until the buyer answers or the admin timeout runs).
 * whatsapp.send — Out for Delivery message. cod.cancel — carrier cancellation after a buyer "Cancel Order".
 * All three are idempotent: message rows dedupe on their key, credits charge once per message,
 * decisions apply once, refunds use a fixed ledger idempotency key.
 */
/** store.conversion — one server-side purchase event (Meta Conversions API / GA4) for a store order. */
// Monthly GST tax invoices (1st of the month, India time) and their emails
registerHandler("billing.monthly", async (): Promise<JobResult> => {
  await (await import("@/server/gst/monthly")).runMonthlyInvoices();
  return { done: true };
});
registerHandler("billing.monthly_org", async (p): Promise<JobResult> => {
  const x = p as { orgId?: string; month?: string };
  await (await import("@/server/gst/monthly")).monthlyInvoiceFor(String(x.orgId ?? ""), String(x.month ?? ""));
  return { done: true };
});
/** billing.export — a large GST download prepared in the background. fin.daily — books posted, GST reminders. */
registerHandler("billing.export", async (p): Promise<JobResult> => {
  await (await import("@/server/fin/exports")).runExport(String((p as { id?: string }).id ?? ""));
  return { done: true };
});
registerHandler("fin.daily", async (): Promise<JobResult> => {
  // recurring bills first, so the books and the alerts of the day include them
  try { await (await import("@/server/finance/center/recurring")).runSchedules(); } catch (e) { console.error("[recurring expenses]", (e as Error).message); }
  await (await import("@/server/fin/dashboard")).dailyFinance();
  await (await import("@/server/finance/center/alerts")).financeAlerts();
  return { done: true };
});
/** same_day.poll — Same Day (Porter): status of running deliveries; final fare → wallet. */
registerHandler("same_day.poll", async (): Promise<JobResult> => {
  await (await import("@/server/same-day/service")).pollSameDay();
  return { done: true };
});
registerHandler("billing.invoice_email", async (p): Promise<JobResult> => {
  const r = await (await import("@/server/gst/monthly")).sendInvoiceEmail(String((p as { docId?: string }).docId ?? ""));
  return r.status === "failed" ? { retryInSec: 1800, error: r.error ?? "Email failed" } : { done: true };
});
registerHandler("store.conversion", async (p, attempt): Promise<JobResult> => {
  const { sendConversion } = await import("@/server/store/marketing");
  const r = await sendConversion((p as { conversionId: string }).conversionId);
  if (r.retry && attempt < 6) return { retryInSec: 60 * 2 ** attempt, error: r.message };
  return { done: true };
});

/** store.catalog.sync — push a store's products / variants to its Meta catalogue (incremental, full or manual). */
registerHandler("store.catalog.sync", async (p, attempt): Promise<JobResult> => {
  const { syncCatalog } = await import("@/server/store/meta-catalog");
  const x = p as { storeId: string; kind?: "full" | "incremental" | "manual" };
  const r = await syncCatalog(String(x.storeId), x.kind ?? "incremental");
  if (r.retry && attempt < 6) return { retryInSec: 60 * 2 ** attempt, error: r.message };
  return { done: true };
});
/** store.meta.event — one storefront browser event mirrored to the Meta Conversions API (same event id as the pixel). */
registerHandler("store.meta.event", async (p, attempt): Promise<JobResult> => {
  const { sendMetaEvent } = await import("@/server/store/meta-events");
  const r = await sendMetaEvent(String((p as { id: string }).id));
  if (r.retry && attempt < 5) return { retryInSec: 60 * 2 ** attempt, error: r.message };
  return { done: true };
});

/** store.meta.sync — daily pull of Meta ad results for one merchant. */
registerHandler("store.meta.sync", async (p): Promise<JobResult> => {
  const { syncMetaInsights } = await import("@/server/store/meta-connect");
  await syncMetaInsights((p as { orgId: string }).orgId, 30);
  return { done: true };
});

/** metaleads.poll — every 5 minutes: new Meta Lead Ads leads of the Page (safety net behind the webhook). */
registerHandler("metaleads.poll", async (): Promise<JobResult> => {
  const { pollLeads } = await import("@/server/marketing/meta-leads");
  await pollLeads();
  return { done: true };
});

/** clientcrm.* — Meta lead forms of the customer accounts that have their own CRM (server/client-crm/meta.ts). */
registerHandler("clientcrm.poll", async (p): Promise<JobResult> => {
  const { pollConnection } = await import("@/server/client-crm/meta");
  await pollConnection(String((p as { connectionId: string }).connectionId)); // the reason of a failure is shown in the CRM; the next poll is in 5 minutes
  return { done: true };
});
registerHandler("clientcrm.lead", async (p, attempt): Promise<JobResult> => {
  const { deliverClientLead } = await import("@/server/client-crm/meta");
  const x = p as { connectionId: string; leadId: string };
  try { await deliverClientLead(x.connectionId, x.leadId); return { done: true }; }
  catch (e) { return attempt >= 6 ? { dead: (e as Error).message } : { retryInSec: Math.min(3600, 30 * 2 ** attempt), error: (e as Error).message }; }
});

/** metaleads.lead — one Meta lead added to Admin → CRM Leads (once per lead). */
/** crm.auto_intro — the automatic first WhatsApp to a new ad lead (when switched on in CRM → Messages). */
registerHandler("crm.auto_intro", async (p, attempt): Promise<JobResult> => {
  const { sendAutoIntro } = await import("@/server/crm/whatsapp");
  const r = await sendAutoIntro((p as { leadId: string }).leadId);
  if (r && !r.ok && attempt < 3 && /reach|timeout|HTTP 5|rate|80008/i.test(r.message)) return { retryInSec: 120 * (attempt + 1), error: r.message };
  return { done: true };
});
/** sales.ai_draft — the AI salesman writes the next WhatsApp reply for a lead that just wrote; automatic mode also sends it. */
registerHandler("sales.ai_draft", async (p, attempt): Promise<JobResult> => {
  const { SalesAiError } = await import("@/server/sales-ai/agent");
  try {
    const r = await (await import("@/server/sales-ai/auto")).workLead((p as { leadId: string }).leadId);
    if (r.result === "failed") console.error("[sales ai] not sent", r.why);
    return { done: true };
  } catch (e) {
    const msg = (e as Error).message;
    if (attempt < 3 && /busy|rate|timeout|reach|5\d\d/i.test(msg)) return { retryInSec: 60 * attempt, error: msg };
    if (e instanceof SalesAiError) return { dead: msg };
    throw e;
  }
});
registerHandler("metaleads.lead", async (p, attempt): Promise<JobResult> => {
  const { deliverLead } = await import("@/server/marketing/meta-leads");
  try {
    await deliverLead(p as { leadId: string });
    return { done: true };
  } catch (e) {
    if (attempt >= 8) { await (await import("@/server/marketing/meta-leads")).markLeadDead((p as { leadId: string }).leadId, (e as Error).message).catch(() => null); return { dead: (e as Error).message }; }
    return { retryInSec: Math.min(3600, 30 * 2 ** attempt), error: (e as Error).message };
  }
});

registerHandler("cod.send", async (p, attempt): Promise<JobResult> => {
  const { orderId } = p as { orderId: string };
  const r = await sendCodConfirmation(orderId);
  if (r.retryable) {
    if (attempt < 5) return { retryInSec: 30 * 2 ** attempt, error: r.reason };
    await giveUp(`wa:cod:${orderId}`, r.reason ?? "Gave up after retries");
    await codSendFailed(orderId, r.reason ?? "Gave up after retries");
  }
  return { done: true };
});

registerHandler("whatsapp.send", async (p, attempt): Promise<JobResult> => {
  const { shipmentId, day } = p as { shipmentId: string; day?: string };
  const key = `wa:ofd:${shipmentId}:${day ?? new Date().toISOString().slice(0, 10)}`;
  const r = await sendOutForDelivery(shipmentId, key);
  if (r.retryable) {
    if (attempt < 5) return { retryInSec: 30 * 2 ** attempt, error: r.reason };
    await giveUp(key, r.reason ?? "Gave up after retries");
  }
  return { done: true };
});

/** ndr.whatsapp — failed delivery: ask the buyer "Deliver again" or "Return the order" on WhatsApp. */
registerHandler("ndr.whatsapp", async (p, attempt): Promise<JobResult> => {
  const { caseId } = p as { caseId: string };
  const r = await sendNdrWhatsapp(caseId);
  if (r.retryable) {
    if (attempt < 5) return { retryInSec: 30 * 2 ** attempt, error: r.reason };
    await giveUp(`wa:ndr:${caseId}`, r.reason ?? "Gave up after retries");
    await noteNdrWhatsapp(caseId, "failed", r.reason ?? "Gave up after retries");
  }
  return { done: true };
});


/** wa.order_placed — the buyer's "order placed" message (a shipping order, or an Online Store order paid online). */
registerHandler("wa.order_placed", async (p, attempt): Promise<JobResult> => {
  const { orderId, storeOrderId } = p as { orderId?: string; storeOrderId?: string };
  const wa = await import("@/server/whatsapp/service");
  const r = storeOrderId ? await wa.sendStoreOrderPlaced(storeOrderId) : await wa.sendOrderPlaced(orderId!);
  if (r.retryable) {
    if (attempt < 5) return { retryInSec: 30 * 2 ** attempt, error: r.reason };
    if (r.messageId) {
      const db = await getDb();
      const [m] = await db.select({ key: schema.whatsappMessages.dedupeKey }).from(schema.whatsappMessages).where(eq(schema.whatsappMessages.id, r.messageId));
      if (m) await giveUp(m.key, r.reason ?? "Gave up after retries");
    }
  }
  return { done: true };
});

/** whatsapp.event — buyer-journey message for one shipment (order placed … delivered, review request). */
registerHandler("whatsapp.event", async (p, attempt): Promise<JobResult> => {
  const { event, shipmentId } = p as { event: JourneyEvent; shipmentId: string };
  const r = await sendShipmentEvent(event, shipmentId);
  if (r.retryable) {
    if (attempt < 5) return { retryInSec: 30 * 2 ** attempt, error: r.reason };
    await giveUp(`wa:${event}:${shipmentId}`, r.reason ?? "Gave up after retries");
  }
  return { done: true };
});

/** cart.recover — abandoned cart WhatsApp reminder n for one buyer. */
registerHandler("cart.recover", async (p, attempt): Promise<JobResult> => {
  const { cartId, n } = p as { cartId: string; n: number };
  const r = await sendCartRecovery(cartId, n);
  if (r.retryable && attempt < 5) return { retryInSec: 30 * 2 ** attempt, error: r.reason };
  return { done: true };
});
/** store.promo — the weekly WhatsApp offer for one Online Store buyer. */
registerHandler("store.promo", async (p, attempt): Promise<JobResult> => {
  const { cartId, at } = p as { cartId: string; at: number };
  const r = await sendStorePromo(cartId, at);
  if (r.retryable && attempt < 5) return { retryInSec: 30 * 2 ** attempt, error: r.reason };
  return { done: true };
});
registerHandler("cod.cancel", async (p, attempt): Promise<JobResult> => {
  const { confirmationId, shipmentId } = p as { confirmationId: string; shipmentId: string };
  return runCarrierCancellation(confirmationId, shipmentId, attempt);
});

/** shipment.cancel — the courier partner did not answer a cancellation (504, timeout): ask again until it does. */
registerHandler("shipment.cancel", async (p, attempt): Promise<JobResult> => {
  const { retryCancel } = await import("@/server/shipments/cancel");
  return retryCancel(p as unknown as Parameters<typeof retryCancel>[0], attempt);
});

/** webhook.retry — retry failed customer webhook deliveries with backoff (max 6 attempts). */
registerHandler("webhook.retry", async (): Promise<JobResult> => {
  const db = await getDb();
  const due = await db.select({ d: schema.webhookDeliveries, e: schema.webhookEndpoints }).from(schema.webhookDeliveries)
    .innerJoin(schema.webhookEndpoints, eq(schema.webhookEndpoints.id, schema.webhookDeliveries.endpointId))
    .where(and(eq(schema.webhookDeliveries.status, "failed"), lte(schema.webhookDeliveries.nextAttemptAt, new Date()), lt(schema.webhookDeliveries.attempts, 6))).limit(50);
  for (const { d, e } of due) {
    const body = JSON.stringify(d.payload);
    const ts = Math.floor(Date.now() / 1000).toString();
    let code = 0;
    try {
      const r = await safeFetch(e.url, { method: "POST", timeoutMs: 10_000, headers: { "content-type": "application/json", "x-vishwaship-event-id": d.eventId, "x-vishwaship-timestamp": ts, "x-vishwaship-signature": hmacSha256Hex(decrypt(e.secretEnc), `${ts}.${body}`) }, body });
      code = r.status;
    } catch { code = 0; }
    const ok = code >= 200 && code < 300, attempts = d.attempts + 1;
    await db.update(schema.webhookDeliveries).set({ status: ok ? "delivered" : attempts >= 6 ? "dead" : "failed", attempts, lastStatusCode: code || null, nextAttemptAt: ok ? null : new Date(Date.now() + 60_000 * 2 ** attempts) }).where(eq(schema.webhookDeliveries.id, d.id));
  }
  return { done: true };
});

/** store.sync — scheduled pull for connections with auto-sync on. */
registerHandler("store.sync", async (p): Promise<JobResult> => {
  const { syncStore } = await import("@/server/stores/sync");
  const db = await getDb();
  const [conn] = await db.select({ orgId: schema.storeConnections.orgId }).from(schema.storeConnections).where(eq(schema.storeConnections.id, String(p.connectionId)));
  if (!conn || !(await hasFeature(conn.orgId, "store_channels"))) return { done: true }; // module switched off by Admin
  const r = await syncStore(String(p.connectionId), { kind: "system" });
  return r.ok ? { done: true } : { retryInSec: 900, error: r.message };
});

/** store.domains.check — re-check merchant custom domains that are not live yet (DNS, then SSL on the edge). */
/** admin.renewals — domain and SSL expiry dates for Admin → Plans & renewals (every 6 hours). */
registerHandler("admin.renewals", async (): Promise<JobResult> => {
  const { refreshRenewals } = await import("@/server/admin/renewals");
  await refreshRenewals();
  return { done: true };
});

registerHandler("store.domains.check", async (): Promise<JobResult> => {
  const { sweepPendingDomains } = await import("@/server/store/domains");
  await sweepPendingDomains();
  return { done: true };
});

/** store.push_tracking — after booking, send AWB + tracking link back to Shopify/WooCommerce. */
registerHandler("store.push_tracking", async (p, attempt): Promise<JobResult> => {
  const { pushTrackingForOrder } = await import("@/server/stores/sync");
  try { await pushTrackingForOrder(String(p.orderId)); return { done: true }; }
  catch (e) { return { retryInSec: Math.min(3600, 120 * 2 ** attempt), error: (e as Error).message }; }
});

/** Periodic sweeps: re-arm the webhook retry job, schedule store syncs, expire stale COD confirmations. */
export async function scheduleSweeps() {
  // tracking first: shipment statuses must keep moving even when another sweep below fails (bug 2026-11-23: statuses
  // only changed after a manual Refresh)
  try { await scheduleTrackingPolls(); } catch (e) { console.error("[tracking polls]", (e as Error).message); }
  // jobs left running by a restart / redeploy go back in the queue
  try { const { requeueStuckJobs } = await import("./runner"); await requeueStuckJobs(); } catch (e) { console.error("[jobs requeue]", (e as Error).message); }
  const minute = Math.floor(Date.now() / 60_000);
  // Booked but no AWB / LR yet: ask the courier every minute for the first 3 hours (owner 2026-12-21: AWB at once)
  try { await sweepPendingAwb(minute, 3); } catch (e) { console.error("[pending awb]", (e as Error).message); }
  // Monthly GST invoices: checked every hour (the run itself skips customers already invoiced and stops once done)
  if (minute % 60 === 13) { try { await enqueue("billing.monthly", {}, { dedupeKey: `billing.monthly:${Math.floor(minute / 60)}` }); } catch (e) { console.error("[billing.monthly]", (e as Error).message); } }
  // Internal portal: automation rules (committed events, deadlines, schedules) once a minute
  try { await enqueue("team.automation", {}, { dedupeKey: `team.automation:${minute}` }); } catch (e) { console.error("[team.automation]", (e as Error).message); }
  try { await enqueue("webhook.retry", {}, { dedupeKey: `webhook.retry:${minute}` }); } catch (e) { console.error("[webhook.retry]", (e as Error).message); }
  try { await enqueue("same_day.poll", {}, { dedupeKey: `same_day.poll:${minute}` }); } catch (e) { console.error("[same day]", (e as Error).message); }
  // Phase 3: client reminders inside the portal (low wallet, NDR deadline), every 30 minutes. Never charges anything.
  try { await enqueue("client.reminders", {}, { dedupeKey: `client.reminders:${Math.floor(minute / 30)}` }); } catch (e) { console.error("[client.reminders]", (e as Error).message); }
  const db = await getDb();
  const slot = Math.floor(minute / 15);
  try {
    const auto = await db.select({ id: schema.storeConnections.id }).from(schema.storeConnections).where(and(eq(schema.storeConnections.autoSync, true), eq(schema.storeConnections.status, "connected")));
    for (const c of auto) await enqueue("store.sync", { connectionId: c.id }, { dedupeKey: `store.sync:${c.id}:${slot}` });
  } catch (e) { console.error("[store.sync]", (e as Error).message); }
  // Meta Lead Ads → Google Sheet: poll every 5 minutes while the service is ON
  try {
    const { activeService } = await import("@/server/integrations/services");
    if (await activeService("meta_leads")) await enqueue("metaleads.poll", {}, { dedupeKey: `metaleads.poll:${Math.floor(minute / 5)}` });
  } catch (e) { console.error("[meta leads]", (e as Error).message); }
  if (minute % 5 === 2) { try { await (await import("@/server/client-crm/meta")).schedulePolls(Math.floor(minute / 5)); } catch (e) { console.error("[client crm]", (e as Error).message); } }
  // CRM Leads: a lead whose mobile has signed up as a customer becomes "Signed up"
  if (minute % 5 === 0) { try { const { sweepSignedUp } = await import("@/server/crm/leads"); await sweepSignedUp(); } catch (e) { console.error("[crm]", (e as Error).message); } }
  try { await sweepNoResponse(); } catch (e) { console.error("[cod no-response]", (e as Error).message); }
  // Admin → Plans & renewals: domain / SSL expiry dates every 6 hours (alerts on admin pages 7 and 2 days before)
  try { await enqueue("admin.renewals", {}, { dedupeKey: `admin.renewals:${Math.floor((minute + 90) / 360)}` }); }
  catch (e) { console.error("[renewals]", (e as Error).message); }
  // Online Store custom domains not live yet: re-check DNS / SSL every 10 minutes (merchants need not keep pressing Check)
  if (minute % 10 === 6) { try { await enqueue("store.domains.check", {}, { dedupeKey: `store.domains.check:${minute}` }); } catch (e) { console.error("[store domains]", (e as Error).message); } }
  // Online Store abandoned carts: first / second WhatsApp reminder when due (every 5 minutes)
  if (minute % 5 === 0) { try { await (await import("@/server/store/carts")).sweepAbandonedCarts(); } catch (e) { console.error("[cart recovery]", (e as Error).message); } }
  // WhatsApp templates still in Meta's review: refresh their status (every 30 minutes, one call for the whole list)
  if (minute % 30 === 7) { try { await (await import("@/server/whatsapp/template-sync")).syncSubmittedTemplates(); } catch (e) { console.error("[wa templates]", (e as Error).message); } }
  // Sales360: first response time missed → escalate once (timeline, optional reassignment; no email)
  if (minute % 5 === 2) { try { await (await import("@/server/sales360/core")).sweepSla(); } catch (e) { console.error("[sales360 sla]", (e as Error).message); } }
  // Sales360: WhatsApp follow-up sequence and stage messages (OFF until switched on in Sales360 → Automation)
  if (minute % 5 === 3) { try { await (await import("@/server/sales360/automation")).sweepAutomation(); } catch (e) { console.error("[sales360 automation]", (e as Error).message); } }
  // Sales360: calendar reminders 30 min ahead; expired quotations (their rate page stops working)
  if (minute % 5 === 4) { try { await (await import("@/server/sales360/calendar")).sweepReminders(); } catch (e) { console.error("[sales360 reminders]", (e as Error).message); } }
  // Sales360: Qualified / Converted Meta leads → Meta Conversions API (lead ID only; OFF until connected)
  // Sales360: account → Interested, KYC → Recharge Pending, first verified recharge → Converted (+ executive email)
  if (minute % 5 === 0) { try { await (await import("@/server/sales360/core")).reconcile(); } catch (e) { console.error("[sales360 reconcile]", (e as Error).message); } }
  // Sales360 guided work: lifecycle of every customer lead, its own health record (Sales control shows when it stops)
  if (minute % 5 === 2) { try { await (await import("@/server/crm2/sync")).runSync(); } catch (e) { console.error("[crm2 sync]", (e as Error).message); } }
  if (minute % 5 === 1) { try { await (await import("@/server/sales360/capi")).sweepCapi(); } catch (e) { console.error("[sales360 capi]", (e as Error).message); } }
  // Sales360: Meta spend per campaign (for cost per lead), with the account spend sync
  if (minute % 360 === 48) { try { await (await import("@/server/sales360/capi")).syncCampaignSpend(); } catch (e) { console.error("[sales360 campaign spend]", (e as Error).message); } }
  // Vishwaship CRM app: bell + push notifications, background bulk assignment, the automatic daily report
  if (minute % 2 === 1) { try { await (await import("@/server/crm-app/notify")).sweepNotifications(); } catch (e) { console.error("[crm app notify]", (e as Error).message); } }
  try { await (await import("@/server/crm-app/bulk")).sweepBulkJobs(); } catch (e) { console.error("[crm app bulk]", (e as Error).message); }
  if (minute % 5 === 1) { try { await (await import("@/server/crm-app/reports")).sweepDailyReport(); } catch (e) { console.error("[crm app daily]", (e as Error).message); } }
  if (minute % 60 === 41) { try { const h = new Date(Date.now() + 5.5 * 3600_000).toISOString(); if (h.slice(11, 13) >= "09") await enqueue("fin.daily", {}, { dedupeKey: `fin.daily:${h.slice(0, 10)}` }); } catch (e) { console.error("[fin.daily]", (e as Error).message); } }
  // staff attendance selfies older than 180 days are deleted (the times stay)
  if (minute % 360 === 77) { try { await (await import("@/server/staff-attendance")).sweepPhotos(); } catch (e) { console.error("[staff selfies]", (e as Error).message); } }
  // Owner 2026-12-29: parcel weight photos: reminder before pickup, and deleted 4 days after delivery
  if (minute % 20 === 9) { try { await (await import("@/server/weight/parcel-photos")).remindMissingPhotos(); } catch (e) { console.error("[parcel photo reminder]", (e as Error).message); } }
  if (minute % 60 === 23) { try { await (await import("@/server/weight/parcel-photos")).sweepParcelPhotos(); } catch (e) { console.error("[parcel photo clean-up]", (e as Error).message); } }
  if (minute % 60 === 17) { try { await (await import("@/server/sales360/quotes")).sweepQuotes(); } catch (e) { console.error("[sales360 quotes]", (e as Error).message); } }
  // franchise notifications (new customer, KYC, first shipment, NDR, weight, payout, follow-ups) and Meta Ads spend
  if (minute % 15 === 11) { try { await (await import("@/server/franchise/alerts")).sweepFranchiseAlerts(); } catch (e) { console.error("[franchise alerts]", (e as Error).message); } }
  if (minute % 360 === 41) { try { await (await import("@/server/franchise/marketing")).syncMetaAdSpend(); } catch (e) { console.error("[franchise ads]", (e as Error).message); } }
  // franchises' own Meta lead forms → their Marketing → Leads (every 10 minutes)
  if (minute % 10 === 3) { try { await (await import("@/server/franchise/marketing")).pollFranchiseMeta(); } catch (e) { console.error("[franchise meta]", (e as Error).message); } }
  // Online Store weekly WhatsApp offers (daytime only, every 30 minutes)
  if (minute % 30 === 0) { try { await (await import("@/server/store/promos")).sweepStorePromos(); } catch (e) { console.error("[store promo]", (e as Error).message); } }
  // online store: expire unpaid checkouts (after re-checking Razorpay) and mirror cancelled shipping orders
  try { const { sweepStoreOrders } = await import("@/server/store/checkout"); await sweepStoreOrders(); }
  catch (e) { console.error("[store]", (e as Error).message); }
  // Forward + RTO plan: each client's RTO % is reviewed every 30 days from their real returns (checked hourly)
  if (minute % 60 === 23) { try { await (await import("@/server/rate-studio")).reviewRtoCovers(); } catch (e) { console.error("[rto cover review]", (e as Error).message); } }
  // RTO charges: open a record (with an estimate) for every shipment that turned RTO
  try { const { sweepRtoCharges } = await import("@/server/rto/charges"); await sweepRtoCharges(); }
  catch (e) { console.error("[rto charges]", (e as Error).message); }
  // Online Store: 1.5% + GST fee on each delivered order (never on RTO / cancelled)
  try { const { sweepStoreFees } = await import("@/server/store/fee"); await sweepStoreFees(); }
  catch (e) { console.error("[store fee]", (e as Error).message); }
  // Online Store plan: reminders before / when the trial or plan ends
  try { const { sweepPlanReminders } = await import("@/server/store/plan-reminders"); await sweepPlanReminders(); }
  catch (e) { console.error("[store plan reminders]", (e as Error).message); }
  // store P&L: monthly copies of recurring expenses (rent, salaries …)
  try { const { sweepRecurringExpenses } = await import("@/server/store/expenses"); await sweepRecurringExpenses(); }
  catch (e) { console.error("[store expenses]", (e as Error).message); }
  // store marketing: purchases that reached their milestone, and one Meta ads sync per merchant per IST day (after 6 AM)
  try {
    const { sweepConversions } = await import("@/server/store/marketing");
    await sweepConversions();
    const ist = new Date(Date.now() + 5.5 * 3600_000);
    if (ist.getUTCHours() >= 6) {
      const { orgsWithMetaAds } = await import("@/server/store/meta-connect");
      for (const orgId of await orgsWithMetaAds()) await enqueue("store.meta.sync", { orgId }, { dedupeKey: `store.meta.sync:${orgId}:${ist.toISOString().slice(0, 10)}` });
    }
  } catch (e) { console.error("[store marketing]", (e as Error).message); }
  // Meta product catalogues: changed items every 30 minutes, everything once a day after 4 AM IST (sale prices, stock)
  if (minute % 30 === 13) {
    try {
      const { sweepCatalogs } = await import("@/server/store/meta-catalog");
      await sweepCatalogs(false);
      if (new Date(Date.now() + 5.5 * 3600_000).getUTCHours() >= 4) await sweepCatalogs(true);
    } catch (e) { console.error("[store catalog]", (e as Error).message); }
  }
  // Online Store: "your order is on its way" once the courier picks the parcel up
  try { const { sweepDispatchNotices } = await import("@/server/store/notify"); await sweepDispatchNotices(); }
  catch (e) { console.error("[store notify]", (e as Error).message); }
  // Proof of Delivery: open rows for newly delivered shipments and queue retries that are due
  try { const { sweepPods } = await import("@/server/tracking/pod"); await sweepPods(); }
  catch (e) { console.error("[pod]", (e as Error).message); }
  // sales team commission on delivered shipments of customers a salesman converted (idempotent), every 15 minutes
  if (minute % 360 === 47) { try { await (await import("@/server/finance/meta-ads")).syncMetaAds(); } catch (e) { console.error("[meta ads spend]", (e as Error).message); } }
  // the WhatsApp bill (cost per day + 18% GST) from Meta → Profit & Loss business expenses
  if (minute % 360 === 53) { try { await (await import("@/server/finance/meta-whatsapp-spend")).syncWhatsappSpend(); } catch (e) { console.error("[whatsapp spend]", (e as Error).message); } }
  if (minute % 15 === 2) { try { await (await import("@/server/crm/sales")).accrueSalesCommissions(); } catch (e) { console.error("[sales commission]", (e as Error).message); } }
  // franchise commission on newly delivered shipments of franchise customers (idempotent)
  try { const { accrueCommissions } = await import("@/server/franchise/commission"); await accrueCommissions(); }
  catch (e) { console.error("[franchise]", (e as Error).message); }
  // weight discrepancies not debited yet: debit the client wallet now (once per discrepancy)
  try { const { chargeDueDisputes } = await import("@/server/weight/service"); await chargeDueDisputes(); await (await import("@/server/weight/courier-dispute")).sweepUnsentDisputes(); }
  catch (e) { console.error("[weight]", (e as Error).message); }
  // Owner 2026-12-29: wallet below zero → the customer is warned (popup, bell, WhatsApp); no shipment is held or cancelled
  try { await enqueue("wallet.negative_notice", {}, { dedupeKey: `wallet.negative_notice:${Math.floor(minute / 5)}` }); }
  catch (e) { console.error("[wallet.negative_notice]", (e as Error).message); }
  // Owner 2026-12-29: every booked shipment must have its charge in the wallet, every 5 minutes
  try { await enqueue("booking.charge_check", {}, { dedupeKey: `booking.charge_check:${Math.floor((minute + 2) / 5)}` }); }
  catch (e) { console.error("[booking.charge_check]", (e as Error).message); }
  // Owner 2026-12-17: Pickup Guarantee question after a missed pickup, and "Call me" requests past their time, every 10 minutes
  try { await enqueue("pickup.guarantee", {}, { dedupeKey: `pickup.guarantee:${Math.floor(minute / 10)}` }); }
  catch (e) { console.error("[pickup.guarantee]", (e as Error).message); }
  // Owner 2026-12-18: orders Shipmozo cancelled itself (passbook "Order Cancel amount Received") → cancel + refund here, every 3 hours
  try { await enqueue("shipments.partner_cancel_sync", {}, { dedupeKey: `shipments.partner_cancel_sync:${Math.floor((minute + 20) / 180)}` }); }
  catch (e) { console.error("[partner cancel]", (e as Error).message); }
  // Owner 2026-12-25: cancelled + refunded parcels must not keep an open booking, every 10 minutes
  try { await enqueue("shipments.close_cancelled", {}, { dedupeKey: `shipments.close_cancelled:${Math.floor(minute / 10)}` }); }
  catch (e) { console.error("[close cancelled]", (e as Error).message); }
  // Shipmozo weight discrepancies from the Shipmozo panel, every 2 hours (only when the panel login is saved)
  try { await enqueue("weight.shipmozo_sync", {}, { dedupeKey: `weight.shipmozo_sync:${Math.floor(minute / 120)}` }); }
  catch (e) { console.error("[shipmozo weight]", (e as Error).message); }
  // QuickPost weight discrepancies from its panel list, every 30 minutes (QuickPost gives only 24 hours to dispute)
  try { await enqueue("weight.quickpost_sync", {}, { dedupeKey: `weight.quickpost_sync:${Math.floor((minute + 11) / 30)}` }); }
  catch (e) { console.error("[quickpost weight]", (e as Error).message); }
  // delivery history for the risk ratio: our Shiprocket accounts' orders (incl. panel bookings), once a day
  try { await enqueue("risk.partner_history_sync", {}, { dedupeKey: `risk.partner_history_sync:${Math.floor((minute + 200) / 1440)}` }); }
  catch (e) { console.error("[partner history]", (e as Error).message); }
  // Courier COD received is recorded ONLY from files staff upload in Admin → COD Remittance (owner 2026-12-05: an
  // automatic Shipmozo read once marked COD "received" that never reached the bank). The Shipmozo / Velocity COD
  // syncs are no longer scheduled; the Delhivery mail job below only lists remittance mails as a reminder.
  // Delhivery (B2B + B2C) COD remittance mails, read from the owner's mailbox over IMAP, every hour (list only)
  try { await enqueue("cod.delhivery_mail_sync", {}, { dedupeKey: `cod.delhivery_mail_sync:${Math.floor((minute + 15) / 60)}` }); }
  catch (e) { console.error("[delhivery cod mail]", (e as Error).message); }
  // Owner 2026-12-26: Shipmozo's daily NDR report mail → customers told with the reason, every 30 minutes
  try { await enqueue("ndr.shipmozo_report", {}, { dedupeKey: `ndr.shipmozo_report:${Math.floor((minute + 5) / 30)}` }); }
  catch (e) { console.error("[ndr report]", (e as Error).message); }
  // Delhivery B2B revised freight (re-weigh) from GET /lrn/freight-breakup, every 6 hours
  try { await enqueue("weight.delhivery_reconcile", {}, { dedupeKey: `weight.delhivery_reconcile:${Math.floor((minute + 180) / 360)}` }); }
  catch (e) { console.error("[delhivery reconcile]", (e as Error).message); }
  // Live balances of the courier wallets that can be read (Shipmozo, Shipmozo Plus, QuickPost), every 10 minutes
  try { await enqueue("finance.wallet_live", {}, { dedupeKey: `finance.wallet_live:${Math.floor((minute + 3) / 10)}` }); }
  catch (e) { console.error("[wallet live]", (e as Error).message); }
  // Courier partner wallets: Velocity per-AWB charges every 6 hours; once a day a reminder for wallets with no fresh balance
  try { await enqueue("finance.partner_wallets", {}, { dedupeKey: `finance.partner_wallets:${Math.floor((minute + 240) / 360)}` }); }
  catch (e) { console.error("[partner wallets]", (e as Error).message); }
  // Owner 2026-12-22: RTO charges, automatic — courier's real return charge → customer wallet. Velocity every 30 minutes, Shipmozo panel every 3 hours
  try { const slot = Math.floor((minute + 7) / 30); await enqueue("rto.auto_charge", { shipmozo: slot % 6 === 0 }, { dedupeKey: `rto.auto_charge:${slot}` }); }
  catch (e) { console.error("[rto auto]", (e as Error).message); }
  // COD payouts are created by staff from the payout calendar on their due day (owner 2026-12-05) — no daily auto run.
  // AI support agent: partner replies every 3 minutes (a partner asking for proof must reach the customer quickly), follow-ups every 30 minutes (only while the agent is on)
  if (minute % 3 === 1 || minute % 30 === 17 || minute % 10 === 5 || minute % 10 === 8) {
    try {
      const { getAgentSettings } = await import("@/server/support-agent/agent");
      const agent = await getAgentSettings();
      if (agent.enabled) {
        // Owner 2026-12-29: one mail a day to each courier partner, from the time in the settings; the day's key makes it once a day
        if (minute % 3 === 1 && agent.partnerMails === "digest" && (await import("@/server/support-agent/digest")).digestDue(agent, new Date())) await enqueue("support.digest", {}, { dedupeKey: `support.digest:${new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10)}` });
        if (minute % 3 === 1) await enqueue("support.inbox", {}, { dedupeKey: `support.inbox:3m:${Math.floor(minute / 3)}` });
        if (minute % 10 === 5) await enqueue("support.carry", {}, { dedupeKey: `support.carry:${Math.floor(minute / 10)}` });
        if (minute % 10 === 8) await enqueue("support.pickup_watch", {}, { dedupeKey: `support.pickup_watch:${Math.floor(minute / 10)}` });
        if (minute % 30 === 17) await enqueue("support.followups", {}, { dedupeKey: `support.followups:${Math.floor(minute / 30)}` });
      }
    } catch (e) { console.error("[support agent]", (e as Error).message); }
  }
  // Support boxes (owner 2026-12-31): every ticket in its box, every 5 minutes
  if (minute % 5 === 4) {
    try { await enqueue("support.boxes", {}, { dedupeKey: `support.boxes:${Math.floor(minute / 5)}` }); }
    catch (e) { console.error("[support boxes]", (e as Error).message); }
  }
  // Owner 2026-12-28: a customer waiting an hour for an answer → mail to the owner, every 5 minutes
  try { await enqueue("owner.call_sweep", {}, { dedupeKey: `owner.call_sweep:${Math.floor(minute / 5)}` }); }
  catch (e) { console.error("[owner call]", (e as Error).message); }
  // Support tickets: every morning from 9 AM IST, the list of pending tickets to the team (bell + email), once a day
  try {
    const ist = new Date(Date.now() + 5.5 * 3600_000);
    if (ist.getUTCHours() >= 9 && ist.getUTCHours() < 14) await enqueue("tickets.digest", {}, { dedupeKey: `tickets.digest:${ist.toISOString().slice(0, 10)}` });
  } catch (e) { console.error("[tickets digest]", (e as Error).message); }
  // Database backup: one encrypted copy a night (from 2 AM IST) to the private bucket; the day's key makes it once a day
  try {
    const { istDay } = await import("@/server/backup/db-backup");
    if (new Date(Date.now() + 5.5 * 3600_000).getUTCHours() >= 2) await enqueue("db.backup", {}, { dedupeKey: `db.backup:${istDay()}` });
  } catch (e) { console.error("[db backup]", (e as Error).message); }
  // Store photos: a checked copy of each in the private file storage, a few every 5 minutes
  if (minute % 5 === 2) {
    try { await enqueue("store.photo_copy", {}, { dedupeKey: `store.photo_copy:${Math.floor(minute / 5)}` }); }
    catch (e) { console.error("[store photos]", (e as Error).message); }
  }
  // Amazon orders: buyer name, mobile and address removed 25 days after delivery (Amazon's limit is 30), once a day from 1 AM IST
  try {
    const { istDay } = await import("@/server/backup/db-backup");
    if (new Date(Date.now() + 5.5 * 3600_000).getUTCHours() >= 1) await enqueue("amazon.purge", {}, { dedupeKey: `amazon.purge:${istDay()}` });
  } catch (e) { console.error("[amazon purge]", (e as Error).message); }
  // Android push for new in-app alerts (claims each alert once; no-op sends until FCM is configured)
  try { const { dispatchPush } = await import("@/server/mobile/push"); await dispatchPush(); }
  catch (e) { console.error("[push]", (e as Error).message); }
}

/**
 * db.backup — tonight's encrypted database copy. A backup longer than the job timeout keeps running in the background;
 * the retry then finds it "busy" and, later, already in storage.
 */
registerHandler("db.backup", async (): Promise<JobResult> => {
  const { runDailyBackup } = await import("@/server/backup/db-backup");
  const r = await runDailyBackup();
  if (r.status === "busy") return { retryInSec: 300, error: "Backup still running" };
  if (r.status === "made") await audit({ actorKind: "system", action: "db.backup", details: { day: r.day, ...r.info, ms: r.ms } });
  return { done: true };
});

/** store.photo_copy — copy the next store photos to the file storage. */
registerHandler("store.photo_copy", async (): Promise<JobResult> => {
  await (await import("@/server/store/media")).copyPhotosToStorage();
  return { done: true };
});

/** amazon.purge — remove buyer details from old Amazon API orders. */
registerHandler("amazon.purge", async (): Promise<JobResult> => {
  const { purgeAmazonBuyerData } = await import("@/server/stores/amazon-data");
  try {
    const orders = await purgeAmazonBuyerData();
    if (orders) await audit({ actorKind: "system", action: "amazon.buyer_data_removed", details: { orders } });
    return { done: true };
  } catch (e) { return { retryInSec: 3600, error: (e as Error).message }; }
});

/** ticket.notify — one ticket email (customer: received / reply / resolved; team: new ticket or message). */
registerHandler("ticket.notify", async (p): Promise<JobResult> => {
  const { sendTicketNotice } = await import("@/server/support/notify");
  try { await sendTicketNotice(p as never); return { done: true }; }
  catch (e) { return { retryInSec: 300, error: (e as Error).message }; }
});

/** owner.call — "talk to this customer yourself" mail to the owner; owner.call_sweep — customers without an answer for an hour. */
registerHandler("owner.call", async (p): Promise<JobResult> => {
  const { sendOwnerCall } = await import("@/server/owner-call");
  try { await sendOwnerCall(p as never); return { done: true }; }
  catch (e) { return { retryInSec: 300, error: (e as Error).message }; }
});
/** owner.alert — the ringing alert on the owner's phone. After half an hour it is no news any more: the mail is there. */
registerHandler("owner.alert", async (p, attempts): Promise<JobResult> => {
  const { sendOwnerAlert } = await import("@/server/owner-alert");
  try { await sendOwnerAlert(p as never); return { done: true }; }
  catch (e) { return attempts >= 5 ? { done: true } : { retryInSec: 60, error: (e as Error).message }; }
});
/** owner.promise — "our team will tell you" was said to a customer: mail to the owner, then reminders until it is answered. */
registerHandler("owner.promise", async (p): Promise<JobResult> => {
  const { promiseStep } = await import("@/server/owner-promise");
  try { await promiseStep(p as never); return { done: true }; }
  catch (e) { return { retryInSec: 120, error: (e as Error).message }; }
});
registerHandler("owner.call_sweep", async (): Promise<JobResult> => {
  await (await import("@/server/owner-call")).sweepWaitingCustomers();
  await (await import("@/server/owner-promise")).sweepPromises();
  return { done: true };
});

/** tickets.digest — 9 AM IST: pending tickets to the support team. */
registerHandler("tickets.digest", async (): Promise<JobResult> => {
  const { sendDailyDigest } = await import("@/server/support/notify");
  try { await sendDailyDigest(); return { done: true }; }
  catch (e) { return { retryInSec: 900, error: (e as Error).message }; }
});

/** support.ticket — AI support agent: reply draft (and courier complaint) for a new customer message on a ticket. */
registerHandler("support.ticket", async (p): Promise<JobResult> => {
  const { handleTicket } = await import("@/server/support-agent/agent");
  try { const j = p as { ticketId?: string; settle?: boolean }; await handleTicket(String(j.ticketId ?? ""), { settle: j.settle === true }); return { done: true }; }
  catch (e) {
    const { AgentAiError } = await import("@/server/support-agent/ai");
    // Claude busy / key problem: try again later, a few times; the owner can always answer the ticket by hand
    return e instanceof AgentAiError ? { retryInSec: 600, error: e.message } : { retryInSec: 300, error: (e as Error).message };
  }
});

/** support.inbox — partner replies in the owner's mailboxes; support.followups — reminders to partners who did not reply. */
registerHandler("support.inbox", async (): Promise<JobResult> => {
  const { pollInboxes } = await import("@/server/support-agent/agent");
  await pollInboxes();
  return { done: true };
});
/** support.carry — every open ticket one step further towards closed. */
registerHandler("support.carry", async (): Promise<JobResult> => {
  const { carryTickets } = await import("@/server/support-agent/carry");
  await carryTickets();
  return { done: true };
});
/** support.boxes — tickets without a box get one. */
registerHandler("support.boxes", async (): Promise<JobResult> => {
  await (await import("@/server/support/boxes")).sweepBoxes();
  return { done: true };
});

/** support.pickup_watch — bookings not picked up after 8 hours are raised with the courier; collected ones are closed. */
registerHandler("support.pickup_watch", async (): Promise<JobResult> => {
  await (await import("@/server/support-agent/pickup-watch")).sweepPickupWatch();
  return { done: true };
});
/** support.digest — once a day: one job per courier partner that has something open; support.digest_send — that partner's mail. */
registerHandler("support.digest", async (): Promise<JobResult> => {
  await (await import("@/server/support-agent/digest")).startDigests();
  return { done: true };
});
registerHandler("support.digest_send", async (p): Promise<JobResult> => {
  const j = p as { key?: string; day?: string };
  const r = await (await import("@/server/support-agent/digest")).sendDigest(String(j.key ?? ""), String(j.day ?? ""));
  return r === "retry" ? { retryInSec: 900, error: "The mailbox did not take the daily mail" } : { done: true };
});
/** support.raised_notice — the customer is told that the complaint left; support.digest_reply — the partner's answer on one AWB of the daily mail. */
registerHandler("support.raised_notice", async (p): Promise<JobResult> => {
  await (await import("@/server/support-agent/digest")).raisedNotice(String((p as { id?: string }).id ?? ""));
  return { done: true };
});
registerHandler("support.digest_reply", async (p): Promise<JobResult> => {
  const d = await import("@/server/support-agent/digest");
  await d.digestReplyPart(p as Parameters<typeof d.digestReplyPart>[0]);
  return { done: true };
});
/** ndr.courier_mail — the customer's re-attempt / new address / return goes to the courier partner by mail. */
registerHandler("ndr.courier_mail", async (p): Promise<JobResult> => {
  const j = p as { caseId?: string; asked?: string };
  await (await import("@/server/ndr/courier-mail")).mailNdrRequest(String(j.caseId ?? ""), String(j.asked ?? ""));
  return { done: true };
});
registerHandler("support.followups", async (): Promise<JobResult> => {
  const { retryFailedMails, sweepFollowUps } = await import("@/server/support-agent/agent");
  await retryFailedMails();
  await sweepFollowUps();
  return { done: true };
});

/** weight.shipmozo_sync — raise new Shipmozo weight discrepancies read from the Shipmozo panel. */
registerHandler("weight.shipmozo_sync", async (): Promise<JobResult> => {
  const { panelStatus, syncShipmozoPanel } = await import("@/server/weight/shipmozo-panel");
  // no retries: a wrong login must not be tried again and again (account lock); the outcome is shown in Admin
  for (const account of SHIPMOZO_ADAPTERS) if ((await panelStatus(account)).configured) await syncShipmozoPanel({ commit: true, account });
  return { done: true };
});

/** weight.send_dispute — a weight dispute the customer raised goes to the courier partner by mail. */
registerHandler("weight.send_dispute", async (p): Promise<JobResult> => {
  await (await import("@/server/weight/courier-dispute")).forwardDispute(String((p as { id?: string }).id ?? ""));
  return { done: true };
});

/** weight.photo_check — the customer's parcel photos are read when a courier charged more; a proven one is disputed for them. */
registerHandler("weight.photo_check", async (p, attempt): Promise<JobResult> => {
  await (await import("@/server/weight/parcel-photos")).checkPhotosFor(String((p as { id?: string }).id ?? ""), attempt);
  return { done: true };
});

/** weight.quickpost_sync — raise new QuickPost weight discrepancies. Outcome shown in Admin → Weight Disputes. */
registerHandler("weight.quickpost_sync", async (): Promise<JobResult> => {
  const { syncQuickpostWeights } = await import("@/server/weight/quickpost-sync");
  await syncQuickpostWeights({ scheduled: true });
  return { done: true };
});

/** risk.partner_history_sync — Shiprocket order list → partner_shipments (risk ratio at booking). Outcome shown in Admin. */
registerHandler("risk.partner_history_sync", async (): Promise<JobResult> => {
  const { syncShiprocketHistory } = await import("@/server/risk/partner-history");
  const r = await syncShiprocketHistory();
  if (!r.ok) console.error("[partner history]", r.message);
  return { done: true };
});

/** weight.delhivery_reconcile — raise / top up Delhivery B2B weight discrepancies from the actual freight. */
registerHandler("weight.delhivery_reconcile", async (): Promise<JobResult> => {
  const { reconcileDelhiveryB2b } = await import("@/server/weight/delhivery-reconcile");
  const r = await reconcileDelhiveryB2b();
  if (r.errors.length) console.error("[delhivery reconcile]", r.errors.slice(0, 5).join(" | "));
  return { done: true };
});

/** finance.wallet_live — the money really lying in the partners' wallets (server/finance/wallet-live.ts). */
registerHandler("finance.wallet_live", async (): Promise<JobResult> => {
  const { failed } = await (await import("@/server/finance/wallet-live")).refreshLive();
  if (failed.length) console.error("[wallet live]", failed.join(" | "));
  return { done: true };
});

/** finance.partner_wallets — courier partner wallet check (server/finance/partner-wallets.ts). */
registerHandler("finance.partner_wallets", async (): Promise<JobResult> => {
  const { syncPartnerWallets, staleReadingAlerts } = await import("@/server/finance/partner-wallets");
  const r = await syncPartnerWallets();
  const errs = r.filter((x) => x.error);
  if (errs.length) console.error("[partner wallets]", errs.map((x) => `${x.wallet}: ${x.error}`).join(" | "));
  const cb = await (await import("@/server/finance/cashback")).syncCashback();
  if (cb.failed.length) console.error("[cashback]", cb.failed.join(" | "));
  // IST 09:00–15:00 run only: one reminder a day
  const h = (new Date().getUTCHours() + 5.5) % 24;
  if (h >= 9 && h < 15) await staleReadingAlerts();
  return { done: true };
});

/** cod.autorun — the day's due COD payouts (see cod/payouts.ts codAutoRun). */
// retired 2026-12-05 (owner): staff create payouts from the payout calendar on the due day; a job queued earlier does nothing
registerHandler("cod.autorun", async (): Promise<JobResult> => ({ done: true }));

/** report.export — build a CSV/XLSX for Tools → Report Download (same filters and tenant scope as on screen). */
registerHandler("report.export", async (p): Promise<JobResult> => {
  const { exportId } = p as { exportId: string };
  const db = await getDb();
  const [x] = await db.select().from(schema.reportExports).where(eq(schema.reportExports.id, exportId));
  if (!x || x.status === "ready") return { done: true };
  await db.update(schema.reportExports).set({ status: "running" }).where(eq(schema.reportExports.id, x.id));
  try {
    const { REPORTS, parseFilters, runReport } = await import("@/server/reports");
    const { toCsv } = await import("@/lib/csv");
    const { toXlsx } = await import("@/server/xlsx");
    const key = x.reportKey as keyof typeof REPORTS;
    const r = await runReport(x.orgId, key, parseFilters(x.filters as Record<string, string>), 100_000);
    const headers = r.columns.map((c) => c.label);
    const buf = x.format === "xlsx" ? Buffer.from(await toXlsx(REPORTS[key].title, headers, r.rows)) : Buffer.from(toCsv(headers, r.rows), "utf8");
    if (buf.length > 12 * 1024 * 1024) throw new Error("Export is larger than 12 MB — narrow the date range");
    await db.update(schema.reportExports).set({ status: "ready", rowCount: r.total, fileB64: buf.toString("base64"), finishedAt: new Date(), expiresAt: new Date(Date.now() + 7 * 86400_000), error: null }).where(eq(schema.reportExports.id, x.id));
    await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: x.orgId, kind: "report", title: `Your ${REPORTS[key].title} export is ready (${r.total} rows)`, href: "/portal/tools/downloads/" });
  } catch (e) {
    await db.update(schema.reportExports).set({ status: "failed", error: (e as Error).message.slice(0, 300), finishedAt: new Date() }).where(eq(schema.reportExports.id, x.id));
  }
  return { done: true };
});

/** warehouse.sync — register a new / edited pickup address with every courier account the customer can book. */
registerHandler("warehouse.sync", async (p, attempt): Promise<JobResult> => {
  const { syncWarehouseEverywhere } = await import("@/server/carriers/automation");
  const r = await syncWarehouseEverywhere(String(p.warehouseId));
  if (r.failed.length && attempt < 5) return { retryInSec: 300 * 2 ** attempt, error: r.failed.join("; ").slice(0, 300) };
  return { done: true };
});

/** pickup.auto — raise the courier pickup request right after booking (next slot: today before 2 pm IST, else tomorrow). */
registerHandler("pickup.auto", async (p, attempt): Promise<JobResult> => {
  // the customer asked to cancel it and the courier partner has not answered yet: no pickup meanwhile
  const [c] = await (await getDb()).select({ meta: schema.orders.meta }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(eq(schema.shipments.id, String(p.shipmentId)));
  if ((c?.meta as { cancelRequest?: unknown } | null)?.cancelRequest) return { done: true };
  const { nextPickupDate, requestPickup } = await import("@/server/carriers/automation");
  const r = await requestPickup(String(p.shipmentId), nextPickupDate(), { kind: "system" });
  if (r.ok) return { done: true };
  if (r.retry && attempt < 8) return { retryInSec: Math.min(3600, 120 * 2 ** attempt), error: r.message };
  if (r.retry) {
    const db = await getDb();
    const [sh] = await db.select({ orgId: schema.shipments.orgId, orderId: schema.shipments.orderId }).from(schema.shipments).where(eq(schema.shipments.id, String(p.shipmentId)));
    if (sh) await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: sh.orgId, kind: "tracking", title: `Automatic pickup request failed — please schedule pickup: ${(await import("@/server/customer-safe")).hideProviders(r.message)}`.slice(0, 200), href: `/portal/orders/${sh.orderId}/` });
  }
  return { done: true };
});

/**
 * tracking.poll — refresh every live-courier shipment that is still moving, every POLL_MIN minutes (≤600 per slot keeps us
 * inside provider rate limits). Paused accounts keep syncing: pausing only stops new quotes and bookings.
 * Demo shipments are refreshed on demand only.
 */
/** email.shipment — status emails to the Vishwaship client / delivery recipient. A failed email never touches the shipment. */
registerHandler("email.shipment", async (p): Promise<JobResult> => {
  const { sendShipmentStatusEmails } = await import("@/server/email/shipment-emails");
  await sendShipmentStatusEmails(String(p.shipmentId), String(p.status)).catch(() => null);
  return { done: true };
});

/** ndr.client_mail — "delivery failed" mail to the customer with AWB and reason (ndr/client-mail.ts). */
registerHandler("ndr.client_mail", async (p): Promise<JobResult> => {
  const { sendNdrMail } = await import("@/server/ndr/client-mail");
  const r = await sendNdrMail(String(p.shipmentId));
  return r.status === "failed" ? { retryInSec: /quota/i.test(r.error ?? "") ? 3 * 3600 : 900, error: r.error } : { done: true };
});

/** ndr.shipmozo_report — Shipmozo's daily NDR report mail, read from the owner's mailbox (ndr/shipmozo-report.ts). */
registerHandler("ndr.shipmozo_report", async (): Promise<JobResult> => {
  const { syncShipmozoNdrReport } = await import("@/server/ndr/shipmozo-report");
  const r = await syncShipmozoNdrReport();
  if (!r.ok) console.error("[ndr report]", r.message);
  return { done: true };
});

/** ndr.ai_call — AI call to the buyer about a failed delivery (server/ndr/ai-call.ts). */
registerHandler("ndr.ai_call", async (p): Promise<JobResult> => {
  const { placeNdrCall } = await import("@/server/ndr/ai-call");
  return placeNdrCall(String(p.caseId));
});

/** store.notify — one buyer update (accepted / cancelled / dispatched); email and WhatsApp dedupe themselves. */
registerHandler("store.notify", async (p, attempt): Promise<JobResult> => {
  try {
    const { notifyBuyer } = await import("@/server/store/notify");
    await notifyBuyer(String(p.storeOrderId), p.kind as "accepted" | "cancelled" | "dispatched");
    return { done: true };
  } catch (e) { return { retryInSec: Math.min(3600, 60 * 2 ** attempt), error: (e as Error).message }; }
});

/** pod.fetch — one Proof-of-Delivery attempt; the shipment_pods row keeps its own back-off, so the job always ends. */
registerHandler("pod.fetch", async (p): Promise<JobResult> => {
  const { fetchPod } = await import("@/server/tracking/pod");
  await fetchPod(String(p.shipmentId));
  return { done: true };
});

registerHandler("tracking.poll", async (p, attempt): Promise<JobResult> => {
  const { refreshFromCarrier } = await import("@/server/tracking/service");
  // rate limit / no answer: ask again in about a minute (3 more times) instead of leaving the old status until the next slot
  const r = await refreshFromCarrier(String(p.shipmentId), { willRetry: attempt < 4 }).catch(() => null);
  if (r && !r.ok && "retry" in r && r.retry) return { retryInSec: 40 + Math.floor(Math.random() * 50), error: r.message };
  return { done: true };
});

let lastPollSlot = -1;
/** Active shipments are asked for new scans every POLL_MIN minutes; the least recently checked go first. */
export const POLL_MIN = 10;
export const ACTIVE_STATUSES = ["booked", "pickup_pending", "picked_up", "in_transit", "at_delivery_center", "out_for_delivery", "ndr", "rto_initiated", "rto_in_transit"];
export async function scheduleTrackingPolls(now = new Date()) {
  const slot = Math.floor(now.getTime() / (POLL_MIN * 60_000));
  if (slot === lastPollSlot) return; // once per slot per process (jobs are also deduped per slot)
  lastPollSlot = slot;
  const db = await getDb();
  const S = schema.shipments;
  // skip ones checked in the last 5 minutes (webhook, manual Refresh); bookings older than 45 days that never moved past
  // "booked" are asked only every 6 hours so they cannot crowd out live parcels
  const fresh = new Date(now.getTime() - 5 * 60_000), sixH = new Date(now.getTime() - 6 * 3600_000), old = new Date(now.getTime() - 45 * 86400_000);
  const live = await db.select({ id: S.id }).from(S)
    .where(and(eq(S.bookingStatus, "confirmed"), ne(S.provider, "demo"), isNotNull(S.awb), inArray(S.status, ACTIVE_STATUSES),
      or(isNull(S.lastSyncAt), lt(S.lastSyncAt, fresh)),
      or(gte(S.createdAt, old), notInArray(S.status, ["booked", "pickup_pending"]), isNull(S.lastSyncAt), lt(S.lastSyncAt, sixH))))
    .orderBy(sql`${S.lastSyncAt} asc nulls first`)
    .limit(600);
  // cancelled / lost on the courier's word while our booking still stands: looked at again every 6 hours, because such a
  // parcel can be alive (tracking/service.ts reopens it only when the courier really moved it). Bookings we cancelled are not asked.
  live.push(...await db.select({ id: S.id }).from(S)
    .where(and(eq(S.bookingStatus, "confirmed"), ne(S.provider, "demo"), isNotNull(S.awb), inArray(S.status, ["cancelled", "lost"]), gte(S.createdAt, old), or(isNull(S.lastSyncAt), lt(S.lastSyncAt, sixH))))
    .limit(50));
  // spread over up to 4 minutes: all at once made the courier partners answer "rate limit reached" (2026-12-22)
  const step = Math.min(1500, 240_000 / Math.max(1, live.length));
  for (const [i, s] of live.entries()) await enqueue("tracking.poll", { shipmentId: s.id }, { dedupeKey: `track:${s.id}:${slot}`, runAt: new Date(now.getTime() + Math.round(i * step)) });
  try { await (await import("@/server/tracking/eta")).fillMissingEta(); } catch (e) { console.error("[missing eta]", (e as Error).message); }
  try { await (await import("@/server/tracking/health")).alertBrokenTracking(now); } catch (e) { console.error("[tracking alert]", (e as Error).message); }
  const { jobsHeartbeat } = await import("./heartbeat");
  jobsHeartbeat.trackingSlotAt = now; jobsHeartbeat.trackingQueued = live.length;
  // Bookings the carrier accepted but has not numbered yet (LR/AWB pending), and timed-out attempts: keep asking the
  // carrier every slot for up to 14 days, even after the first reconcile job ran out of attempts. lookupBooking only
  // reads — it never creates a second booking.
  await sweepPendingAwb(Math.floor(now.getTime() / 60_000), 14 * 24);
}

let lastAwbMinute = -1;
/** One look per minute at bookings of the last `hours` hours that still have no AWB / LR. The try itself never repeats: this does. */
async function sweepPendingAwb(minute: number, hours: number) {
  if (hours <= 3 && minute === lastAwbMinute) return;
  lastAwbMinute = minute;
  const db = await getDb();
  const since = new Date(Date.now() - hours * 3600_000);
  const pending = await db.select({ id: schema.shipments.id, orderId: schema.shipments.orderId, quoteId: schema.shipments.quoteId, reservationId: schema.shipments.reservationId }).from(schema.shipments)
    .where(and(eq(schema.shipments.bookingStatus, "pending"), ne(schema.shipments.provider, "demo"), gte(schema.shipments.createdAt, since))).limit(200);
  for (const s of pending) await enqueue("booking.reconcile", { orderId: s.orderId, quoteId: s.quoteId, reservationId: s.reservationId, shipmentId: s.id, sweep: true }, { dedupeKey: `reconcile-sweep:${s.id}:${minute}` });
}

/** cod.remit_email — "COD remittance cleared" email with the Excel + PDF statement (cod/remit-email.ts). */
registerHandler("cod.remit_email", async (p): Promise<JobResult> => {
  const { id } = p as { id: string };
  try {
    const { sendRemittanceEmail } = await import("@/server/cod/remit-email");
    const r = await sendRemittanceEmail(id);
    if (r.status === "failed") { await codAlert("cod_email", `COD remittance email failed: ${r.error ?? ""}`); return { retryInSec: /quota/i.test(r.error ?? "") ? 3 * 3600 : 900, error: r.error }; } // daily quota: 8 tries over 21 h outlast it
    return { done: true };
  } catch (e) { return { retryInSec: 900, error: (e as Error).message }; }
});

/** Staff alert (once a day per kind) when a COD automation step fails, so nothing is silently skipped. */
async function codAlert(kind: string, title: string) {
  try {
    const { newId } = await import("@/server/util/ids");
    const db = await getDb();
    const day = new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 10);
    const [x] = await db.select({ id: schema.staffAlerts.id }).from(schema.staffAlerts).where(eq(schema.staffAlerts.title, `${title} (${day})`)).limit(1);
    if (!x) await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind, href: "/admin/cod-remittance/", perm: "finance.read", title: `${title} (${day})`.slice(0, 200) });
  } catch (e) { console.error("[cod alert]", (e as Error).message); }
}

/** cod.velocity_sync — Velocity COD remittances from its API (cod/velocity-cod.ts). */
// retired 2026-12-05 (owner): courier COD received is recorded only from files staff upload; a job queued earlier does nothing
registerHandler("cod.velocity_sync", async (): Promise<JobResult> => ({ done: true }));

/** cod.delhivery_mail_sync — Delhivery COD remittance mails read from the owner's mailbox (cod/delhivery-mail.ts). */
registerHandler("cod.delhivery_mail_sync", async (): Promise<JobResult> => {
  try {
    const { syncDelhiveryCodMail } = await import("@/server/cod/delhivery-mail");
    const r = await syncDelhiveryCodMail();
    if (!r.ok && r.mailboxes > 0) await codAlert("cod_sync", `Delhivery COD mail read failed: ${r.message}`);
    return { done: true };
  } catch (e) { await codAlert("cod_sync", `Delhivery COD mail read failed: ${(e as Error).message}`); return { done: true }; }
});

/** cod.shipmozo_sync — Shipmozo COD remittances read from the Shipmozo panel (cod/shipmozo-cod.ts). */
// retired 2026-12-05 (owner): courier COD received is recorded only from files staff upload; a job queued earlier does nothing
registerHandler("cod.shipmozo_sync", async (): Promise<JobResult> => ({ done: true }));

// ---------- Internal Management Portal ----------
/** team.automation — one round of the automation engine. team.notify — retry of one portal notification. */
registerHandler("booking.charge_check", async (): Promise<JobResult> => {
  const r = await (await import("@/server/booking/charge")).checkBookingCharges();
  if (r.charged.length || r.failed.length || r.stuck.length) console.log("[booking charge check]", JSON.stringify(r).slice(0, 1000));
  return { done: true };
});

registerHandler("wallet.negative_notice", async (): Promise<JobResult> => {
  await (await import("@/server/wallet-hold")).sweepNegativeWallets();
  return { done: true };
});

registerHandler("shipments.close_cancelled", async (): Promise<JobResult> => {
  const r = await (await import("@/server/shipments/refund")).closeRefundedCancels();
  if (r.closed.length) console.log("[close cancelled]", r.closed.join(", "));
  return { done: true };
});

registerHandler("shipments.partner_cancel_sync", async (): Promise<JobResult> => {
  // no retries: a failed panel login must not be tried again and again (account lock); next run is in 3 hours
  // closes what Shipmozo cancelled, and checks at every partner that our own money came back
  const r = await (await import("@/server/finance/partner-refunds")).checkPartnerRefunds();
  if (r.due.length || r.sources.some((x) => !x.ok)) console.log("[partner refund]", JSON.stringify(r).slice(0, 1500));
  return { done: true };
});

/** rto.auto_charge — server/rto/auto.ts. No job retries (Shipmozo login lock); the next round tries again. */
registerHandler("rto.auto_charge", async (p): Promise<JobResult> => {
  const r = await (await import("@/server/rto/auto")).runRtoAuto({ shipmozo: !!(p as { shipmozo?: boolean }).shipmozo });
  if (r.debited || r.errors.length) console.log("[rto auto]", JSON.stringify(r));
  return { done: true };
});

registerHandler("pickup.guarantee", async (): Promise<JobResult> => {
  await (await import("@/server/callbacks")).sweepLateCallbacks();
  await (await import("@/server/pickup-guarantee")).sweepPickups();
  return { done: true };
});

registerHandler("client.reminders", async (): Promise<JobResult> => {
  await (await import("@/server/portal/daily")).runClientReminders();
  return { done: true };
});

registerHandler("team.automation", async (): Promise<JobResult> => {
  // nothing runs in production until the owner switches the portal on
  if (!(await (await import("@/server/team/session")).portalSwitchOn())) return { done: true };
  const { automationTick } = await import("@/server/team/automation");
  await automationTick();
  return { done: true };
});
registerHandler("team.notify", async (p): Promise<JobResult> => {
  const { deliverNotification } = await import("@/server/team/notifications");
  return deliverNotification(String(p.id));
});
