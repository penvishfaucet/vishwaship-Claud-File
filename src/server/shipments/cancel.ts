import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { adapterFor, providerContext } from "@/server/providers/registry";
import { newId } from "@/server/util/ids";
import { refundCancelledShipment } from "./refund";

const PRE_PICKUP = ["booked", "pickup_pending"];
/** Our software finishes every cancellation (owner 2026-12-25: no work for the team); only what it cannot do reaches the owner. */
const OWNER_ONLY = "staff.manage";
/** `requested`: the courier partner did not answer (504, timeout); we keep asking by ourselves. Nothing is refunded yet. */
export type CancelResult = { ok: true; state: "cancelled"; refundedPaise: number; message: string } | { ok: false; state: "requested"; message: string } | { ok: false; state: "not_found" | "not_allowed" | "failed"; message: string };

/**
 * Customer-requested cancellation of an order (and its shipment, if booked).
 * Not booked → cancelled immediately. Booked & before pickup → courier cancellation; on acknowledgement
 * the shipping charge is refunded once (idempotent ledger key). After pickup → not allowed (use RTO).
 */
export async function cancelOrder(a: { orgId: string; orderId: string; actorUserId: string | null; actorKind: "customer" | "staff" | "system"; reason?: string;
  /** false = no "cancelled" WhatsApp to the buyer (e.g. the automatic negative-wallet cancel: the order is booked again later) */
  notifyBuyer?: boolean;
  /** true = when the courier partner does not answer, keep asking in the background until it does (job shipment.cancel) */
  keepTrying?: boolean }): Promise<CancelResult> {
  const db = await getDb();
  const [order] = await db.select().from(schema.orders).where(and(eq(schema.orders.id, a.orderId), eq(schema.orders.orgId, a.orgId)));
  if (!order) return { ok: false, state: "not_found", message: "Order not found" };
  if (order.status === "cancelled") return { ok: false, state: "not_allowed", message: "Order is already cancelled" };
  if (["booking", "needs_reconcile"].includes(order.status)) return { ok: false, state: "not_allowed", message: "A booking is being confirmed with the courier. Try again in a few minutes." };
  const [ship] = await db.select().from(schema.shipments).where(and(eq(schema.shipments.orderId, order.id), inArray(schema.shipments.bookingStatus, ["confirmed", "pending", "ambiguous"])));
  if (!ship) {
    const upd = await db.update(schema.orders).set({ status: "cancelled" }).where(and(eq(schema.orders.id, order.id), inArray(schema.orders.status, ["draft", "ready", "cod_hold", "booking_failed"]))).returning({ id: schema.orders.id });
    if (!upd.length) return { ok: false, state: "not_allowed", message: "This order cannot be cancelled in its current state" };
    await db.update(schema.codConfirmations).set({ cancellationStatus: "cancelled", cancellationReason: "Cancelled by seller", cancellationAt: new Date() }).where(and(eq(schema.codConfirmations.orderId, order.id), inArray(schema.codConfirmations.status, ["pending", "no_response", "needs_review", "send_failed"])));
    await audit({ actorUserId: a.actorUserId, actorKind: a.actorKind, orgId: a.orgId, action: "order.cancel", targetType: "order", targetId: order.id, details: { reason: a.reason } });
    return { ok: true, state: "cancelled", refundedPaise: 0, message: "Order cancelled" };
  }
  if (ship.bookingStatus !== "confirmed" || ![...PRE_PICKUP, "cancelled"].includes(ship.status)) {
    return { ok: false, state: "not_allowed", message: `Shipment is ${ship.status.replace(/_/g, " ")} — the courier no longer accepts cancellation. Raise an RTO from NDR or contact support.` };
  }
  const [acct] = await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, ship.providerAccountId));
  const ad = acct ? adapterFor(acct) : null;
  const waitMessage = `Not cancelled yet: ${ship.carrierName} has not confirmed the cancellation. We keep asking automatically. As soon as the courier cancels it, your refund comes to your wallet by itself. Please do not hand over the parcel.`;
  if ((!acct || !ad || !ad.implemented.includes("cancel")) && a.keepTrying) {
    await queueCancel(order, ship.id, a, "No cancellation in the partner's API");
    return { ok: false, state: "requested", message: waitMessage };
  }
  if (!acct || !ad || !ad.implemented.includes("cancel")) return { ok: false, state: "failed", message: "This courier does not support cancellation through Vishwaship. Contact support." };
  const r = await askCourier(ad, acct, ship, !!cancelRequestOf(order.meta));
  await audit({ actorUserId: a.actorUserId, actorKind: a.actorKind, orgId: a.orgId, action: r.ok && r.value.acknowledged ? "shipment.cancel" : "shipment.cancel_failed", targetType: "order", targetId: order.id, details: { awb: ship.awb, reason: a.reason, error: r.ok ? undefined : r.error.message } });
  // a refusal is not the end either (owner 2026-12-24): asked again, then the partner's team is mailed; the refund waits for proof
  if (a.keepTrying && (!r.ok || !r.value.acknowledged)) {
    await queueCancel(order, ship.id, a, r.ok ? "Courier did not acknowledge the cancellation" : r.error.message);
    return { ok: false, state: "requested", message: waitMessage };
  }
  if (!r.ok) return { ok: false, state: "failed", message: `Courier did not cancel: ${r.error.message}` };
  if (!r.value.acknowledged) return { ok: false, state: "failed", message: "Courier did not acknowledge the cancellation. Contact support." };
  const { refundedPaise } = await closeCancelledShipment(order, ship, a);
  return { ok: true, state: "cancelled", refundedPaise, message: `Cancelled with ${ship.carrierName}; ${refundedPaise > 0 ? "shipping charge refunded to wallet" : ship.sellPaise > 0 ? "the charge was already refunded" : "no charge to refund"}` };
}

/** Waiting for the courier partner to confirm a cancellation (orders.meta.cancelRequest). */
/** `raised`: the partner's team was asked by mail to cancel it. */
export type CancelRequest = { at: string; error: string; raised?: string };
export const cancelRequestOf = (meta: unknown) => ((meta ?? {}) as { cancelRequest?: CancelRequest }).cancelRequest ?? null;

type CourierError = { category: string; message: string; retryable: boolean };
/** No yes and no no: the courier partner's server was busy, down or too slow. The cancellation may even have gone through. */
const noAnswer = (e: CourierError) => e.retryable || ["timeout", "upstream", "rate_limited", "ambiguous"].includes(e.category);
/** Refusals that say it is cancelled already, e.g. by our earlier request whose answer never came. */
const ALREADY = /\balready\s+(been\s+|is\s+|was\s+)?cancel|\b(is|was|has been)\s+cancell?ed\b/i;

async function askCourier(ad: NonNullable<ReturnType<typeof adapterFor>>, acct: typeof schema.providerAccounts.$inferSelect, ship: ShipmentRow, askedBefore: boolean) {
  let r;
  try { r = await ad.cancel(await providerContext(acct), { providerOrderRef: ship.providerOrderRef ?? ship.orderId, awb: ship.awb }); }
  catch (e) { return { ok: false as const, error: { category: "timeout" as const, message: `Courier partner did not respond: ${(e as Error).message}`, retryable: true } }; }
  // "Pick-up Request Canceled" is only the pickup: AWB D90305314199 was collected and delivered after it (21 Dec 2026)
  return !r.ok && askedBefore && ALREADY.test(r.error.message) && !/pick\W?up/i.test(r.error.message) ? { ok: true as const, value: { acknowledged: true } } : r;
}

type By = { actorUserId: string | null; actorKind: "customer" | "staff" | "system"; reason?: string; notifyBuyer?: boolean };
/** Minutes until the next try: about 11 hours in all, then every 2 hours. */
const WAIT_MIN = [1, 3, 10, 30, 60, 180, 360];
/** Refused this many times (about 5 minutes) → mail to the partner. */
const RAISE_AT = 3;
/** Raised ones are asked again this often, for this long. */
const WATCH_HOURS = 2, WATCH_DAYS = 30;

async function queueCancel(order: OrderRow, shipmentId: string, by: By, error: string) {
  const db = await getDb(), orderId = order.id, raised = cancelRequestOf(order.meta)?.raised;
  const req: CancelRequest = { at: new Date().toISOString(), error: error.slice(0, 200), ...(raised ? { raised } : {}) };
  await db.update(schema.orders).set({ meta: sql`coalesce(${schema.orders.meta}, '{}'::jsonb) || ${JSON.stringify({ cancelRequest: req })}::jsonb` }).where(eq(schema.orders.id, orderId));
  const payload = { orderId, shipmentId, by: { actorUserId: by.actorUserId, actorKind: by.actorKind, reason: by.reason, notifyBuyer: by.notifyBuyer } };
  // one job per shipment; pressing Cancel again starts the tries afresh
  const again = { status: "queued", attempts: 0, payload, runAt: new Date(Date.now() + 60_000), lastError: null };
  await db.insert(schema.jobs).values({ id: newId("job"), queue: "shipment.cancel", dedupeKey: `shipment.cancel:${shipmentId}`, ...again })
    .onConflictDoUpdate({ target: schema.jobs.dedupeKey, set: again });
}
const clearRequest = async (orderId: string) => { await (await getDb()).update(schema.orders).set({ meta: sql`${schema.orders.meta} - 'cancelRequest'` }).where(eq(schema.orders.id, orderId)); };

/**
 * Job shipment.cancel (owner 2026-12-23): the courier partner did not answer a cancellation, so ask again. Its latest
 * status is read first: cancelled there → closed and refunded here; collected meanwhile → the customer is told.
 */
export async function retryCancel(p: { orderId: string; shipmentId: string; by: By; watch?: number }, attempt: number): Promise<{ done: true } | { retryInSec: number; error?: string }> {
  const db = await getDb();
  const load = async () => (await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(eq(schema.shipments.id, p.shipmentId)))[0];
  let x = await load();
  const waiting = () => !!x && x.s.bookingStatus === "confirmed" && x.o.status !== "cancelled" && !!cancelRequestOf(x.o.meta);
  if (!waiting()) return { done: true };
  const refresh = async () => { if (x.s.provider !== "demo") await (await import("@/server/tracking/service")).refreshFromCarrier(x.s.id).catch(() => null); x = await load(); };
  const say = (title: string) => db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: x.o.orgId, kind: "tracking", title, href: `/portal/orders/${x.o.id}/` });
  const log = (action: string, details: Record<string, unknown>) => audit({ actorUserId: p.by.actorUserId, actorKind: p.by.actorKind, orgId: x.o.orgId, action, targetType: "order", targetId: x.o.id, details: { awb: x.s.awb, reason: p.by.reason, attempt, ...details } });
  const close = async (proof: string) => {
    await closeCancelledShipment(x.o, x.s, { orgId: x.o.orgId, actorUserId: p.by.actorUserId, notifyBuyer: p.by.notifyBuyer });
    await log("shipment.cancel", { proof });
    await say(`${x.o.orderNumber}: cancelled with ${x.s.carrierName}${x.s.awb ? ` (AWB ${x.s.awb})` : ""}${x.s.sellPaise > 0 ? " — shipping charge refunded to your wallet" : ""}`);
    return { done: true as const };
  };
  const collected = async () => {
    await clearRequest(x.o.id);
    await db.update(schema.codConfirmations).set({ cancellationStatus: "action_required", cancellationReason: "The courier collected it before the cancellation went through", cancellationAt: new Date() })
      .where(and(eq(schema.codConfirmations.orderId, x.o.id), eq(schema.codConfirmations.cancellationStatus, "requested")));
    await log("shipment.cancel_failed", { error: `Courier status: ${x.s.status}` });
    await say(`${x.o.orderNumber}: could not be cancelled, the courier has already collected it. Raise an RTO or contact support.`);
    return { done: true as const };
  };
  const alertTeam = (title: string) => db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "cancel_failed", title: title.slice(0, 200), href: `/admin/shipments/?q=${encodeURIComponent(x.o.orderNumber)}`, perm: OWNER_ONLY });
  /** Once per cancellation: the partner's team gets a mail (cancel + refund). The order stays "Cancelling". No address to mail → the owner is told. */
  const raise = async (error: string) => {
    const req = cancelRequestOf(x.o.meta)!;
    if (req.raised) return;
    const meta = { ...(x.o.meta as Record<string, unknown>), cancelRequest: { ...req, raised: new Date().toISOString() } };
    await db.update(schema.orders).set({ meta: sql`coalesce(${schema.orders.meta}, '{}'::jsonb) || ${JSON.stringify({ cancelRequest: meta.cancelRequest })}::jsonb` }).where(eq(schema.orders.id, x.o.id));
    x.o.meta = meta;
    const mailed = await (await import("@/server/support-agent/cancel-mail")).mailCancel(x.s.id).catch((e) => { console.error("[cancel mail]", (e as Error).message); return false; });
    await log("shipment.cancel_failed", { error, mailed });
    const { hideProviders } = await import("@/server/customer-safe");
    await say(`${x.o.orderNumber}: ${hideProviders(`${x.s.carrierName} has not cancelled it yet. We asked them again and keep asking. Your refund comes automatically once it is cancelled.`)}`);
    if (!mailed) await alertTeam(`The courier partner refuses a cancellation and was not mailed (no address, or partner mails are paused), please cancel it in their panel: ${x.o.orderNumber}, AWB ${x.s.awb ?? "-"} (${x.s.provider}). ${error}`);
  };
  /** The job queue ends a job after 8 tries: a raised cancellation goes on in a slow follow-up job until there is proof. */
  const keepWatching = async (error: string) => {
    const n = (p.watch ?? 0) + 1;
    if (n * 8 * WATCH_HOURS > WATCH_DAYS * 24) {
      await clearRequest(x.o.id);
      await alertTeam(`Still not cancelled after ${WATCH_DAYS} days: ${x.o.orderNumber}, AWB ${x.s.awb ?? "-"} (${x.s.provider}). ${error}`);
      return { done: true as const };
    }
    const next = { status: "queued", attempts: 0, payload: { ...p, watch: n }, runAt: new Date(Date.now() + WATCH_HOURS * 3600_000), lastError: null };
    await db.insert(schema.jobs).values({ id: newId("job"), queue: "shipment.cancel", dedupeKey: `shipment.cancel:${p.shipmentId}:watch:${n}`, ...next })
      .onConflictDoUpdate({ target: schema.jobs.dedupeKey, set: next });
    return { done: true as const };
  };

  await refresh();
  if (!waiting()) return { done: true };
  if (x.s.status === "cancelled") return close("courier status: cancelled");
  if (!PRE_PICKUP.includes(x.s.status)) return collected();
  const [acct] = await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, x.s.providerAccountId));
  const ad = acct ? adapterFor(acct) : null;
  if (!acct || !ad) { await raise("Courier account unavailable"); return keepWatching("Courier account unavailable"); }
  const r = await askCourier(ad, acct, x.s, true);
  if (r.ok && r.value.acknowledged) return close("courier confirmed");
  const error = r.ok ? "Courier did not acknowledge the cancellation" : r.error.message;
  const last = attempt > WAIT_MIN.length;
  if (last || (attempt >= RAISE_AT && (r.ok || !noAnswer(r.error)))) await raise(error);
  if (last) return keepWatching(error);
  return { retryInSec: p.watch ? WATCH_HOURS * 3600 : WAIT_MIN[attempt - 1] * 60, error };
}

/** Staff saw it cancelled at the partner (panel or mail): close and refund like any confirmed cancellation. */
export async function confirmPartnerCancel(shipmentId: string, staffId: string, proof: string): Promise<{ ok: boolean; message: string }> {
  const db = await getDb();
  const load = async () => (await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(eq(schema.shipments.id, shipmentId)))[0];
  let x = await load();
  if (!x) return { ok: false, message: "Shipment not found" };
  if (x.s.provider !== "demo") { await (await import("@/server/tracking/service")).refreshFromCarrier(shipmentId).catch(() => null); x = await load(); }
  if (x.s.bookingStatus !== "confirmed" || x.o.status === "cancelled") return { ok: false, message: "This shipment is not open any more" };
  if (![...PRE_PICKUP, "cancelled"].includes(x.s.status)) return { ok: false, message: `The courier shows it as ${x.s.status.replace(/_/g, " ")}: no cancellation refund` };
  const { refundedPaise } = await closeCancelledShipment(x.o, x.s, { orgId: x.o.orgId, actorUserId: staffId });
  await audit({ actorUserId: staffId, actorKind: "staff", orgId: x.o.orgId, action: "shipment.cancel", targetType: "order", targetId: x.o.id, details: { awb: x.s.awb, proof, refundedPaise } });
  if (!refundedPaise) return { ok: true, message: x.s.sellPaise > 0 ? "Closed. The customer was already refunded, so nothing was paid again" : "Closed. There was no charge to refund" };
  await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: x.o.orgId, kind: "tracking", title: `${x.o.orderNumber}: cancelled${x.s.sellPaise > 0 ? " — shipping charge refunded to your wallet" : ""}`, href: `/portal/orders/${x.o.id}/` });
  return { ok: true, message: "Cancelled, and the shipping charge is refunded to the customer" };
}

type OrderRow = typeof schema.orders.$inferSelect;
type ShipmentRow = typeof schema.shipments.$inferSelect;

/**
 * Our side of a cancellation the courier has already accepted (by our request, or one the courier partner made
 * itself): shipment and order cancelled, pickup request emptied, shipping charge refunded once (ledger key
 * refund:cancel:<shipment> — the same key whoever cancels, so it is never refunded twice; a refund
 * staff already posted by hand is counted, see refund.ts), credit note if invoiced.
 */
export async function closeCancelledShipment(order: OrderRow, ship: ShipmentRow, a: { orgId: string; actorUserId: string | null; notifyBuyer?: boolean }) {
  const db = await getDb();
  await db.update(schema.shipments).set({ bookingStatus: "cancelled", status: "cancelled", pickupStatus: "cancelled" }).where(eq(schema.shipments.id, ship.id));
  if (a.notifyBuyer !== false) await (await import("@/server/whatsapp/service")).queueShipmentEvent("cancelled", ship.id, a.orgId).catch(() => null);
  // Take it out of its pickup request; a request with nothing left is closed so no pickup is expected for it.
  if (ship.pickupRequestId) {
    const [pr] = await db.select().from(schema.pickupRequests).where(eq(schema.pickupRequests.id, ship.pickupRequestId));
    if (pr) {
      const left = (pr.shipmentIds as string[]).filter((x) => x !== ship.id);
      await db.update(schema.pickupRequests).set({ shipmentIds: left, ...(left.length ? {} : { status: "cancelled" }) }).where(eq(schema.pickupRequests.id, pr.id));
    }
  }
  await db.update(schema.jobs).set({ status: "done", lastError: "shipment cancelled" }).where(and(eq(schema.jobs.dedupeKey, `pickup.auto:${ship.id}`), inArray(schema.jobs.status, ["queued", "failed"])));
  await db.update(schema.codConfirmations).set({ cancellationStatus: "cancelled", cancellationReason: "Cancelled with courier; shipping charge refunded to wallet", cancellationAt: new Date() })
    .where(and(eq(schema.codConfirmations.orderId, order.id), eq(schema.codConfirmations.cancellationStatus, "requested")));
  await db.update(schema.orders).set({ status: "cancelled", meta: sql`coalesce(${schema.orders.meta}, '{}'::jsonb) - 'cancelRequest'` }).where(eq(schema.orders.id, order.id));
  const refunded = await refundCancelledShipment(a.orgId, ship, order.orderNumber);
  // already on a tax invoice (e.g. booked on the 31st, cancelled after the monthly invoice): the refund gets a credit note,
  // so the customer's GST matches what they finally paid
  if (ship.sellPaise > 0) {
    try {
      const { invoiceForShipment } = await import("@/server/gst/invoicing");
      if (await invoiceForShipment(a.orgId, ship.id, ship.awb)) {
        const { issueAutoNote } = await import("@/server/billing");
        await issueAutoNote({ orgId: a.orgId, kind: "credit_note", totalPaise: ship.sellPaise, reason: `Shipment cancelled after invoicing — charge refunded${ship.awb ? ` (AWB ${ship.awb})` : ""}`, refType: "shipment", refId: ship.id, actor: a.actorUserId ?? undefined });
      }
    } catch (e) { console.error("[cancel credit note]", (e as Error).message); }
  }
  return { refundedPaise: refunded };
}
