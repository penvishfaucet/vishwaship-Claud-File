import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { withLedger } from "@/server/ledger/db-store";
import { credit } from "@/server/ledger/wallet";
import { adapterFor, providerContext } from "@/server/providers/registry";
import { newId } from "@/server/util/ids";

const PRE_PICKUP = ["booked", "pickup_pending"];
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
  if (ship.bookingStatus !== "confirmed" || !PRE_PICKUP.includes(ship.status)) {
    return { ok: false, state: "not_allowed", message: `Shipment is ${ship.status.replace(/_/g, " ")} — the courier no longer accepts cancellation. Raise an RTO from NDR or contact support.` };
  }
  const [acct] = await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, ship.providerAccountId));
  const ad = acct ? adapterFor(acct) : null;
  if (!acct || !ad || !ad.implemented.includes("cancel")) return { ok: false, state: "failed", message: "This courier does not support cancellation through Vishwaship. Contact support." };
  const r = await askCourier(ad, acct, ship, !!cancelRequestOf(order.meta));
  await audit({ actorUserId: a.actorUserId, actorKind: a.actorKind, orgId: a.orgId, action: r.ok && r.value.acknowledged ? "shipment.cancel" : "shipment.cancel_failed", targetType: "order", targetId: order.id, details: { awb: ship.awb, reason: a.reason, error: r.ok ? undefined : r.error.message } });
  if (!r.ok && noAnswer(r.error) && a.keepTrying) {
    await queueCancel(order.id, ship.id, a, r.error.message);
    return { ok: false, state: "requested", message: `${ship.carrierName} is not answering right now. Your cancellation is saved and we keep asking until it goes through. The shipping charge comes back to your wallet as soon as the courier confirms.` };
  }
  if (!r.ok) return { ok: false, state: "failed", message: `Courier did not cancel: ${r.error.message}` };
  if (!r.value.acknowledged) return { ok: false, state: "failed", message: "Courier did not acknowledge the cancellation. Contact support." };
  await closeCancelledShipment(order, ship, a);
  return { ok: true, state: "cancelled", refundedPaise: ship.sellPaise, message: `Cancelled with ${ship.carrierName}; ${ship.sellPaise > 0 ? "shipping charge refunded to wallet" : "no charge to refund"}` };
}

/** Waiting for the courier partner to confirm a cancellation (orders.meta.cancelRequest). */
export type CancelRequest = { at: string; error: string };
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
  return !r.ok && askedBefore && ALREADY.test(r.error.message) ? { ok: true as const, value: { acknowledged: true } } : r;
}

type By = { actorUserId: string | null; actorKind: "customer" | "staff" | "system"; reason?: string; notifyBuyer?: boolean };
/** Minutes until the next try: about 11 hours in all, then our team is told. */
const WAIT_MIN = [1, 3, 10, 30, 60, 180, 360];

async function queueCancel(orderId: string, shipmentId: string, by: By, error: string) {
  const db = await getDb();
  const req: CancelRequest = { at: new Date().toISOString(), error: error.slice(0, 200) };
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
export async function retryCancel(p: { orderId: string; shipmentId: string; by: By }, attempt: number): Promise<{ done: true } | { retryInSec: number; error?: string }> {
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
    await log("shipment.cancel_failed", { error: `Courier status: ${x.s.status}` });
    await say(`${x.o.orderNumber}: could not be cancelled, the courier has already collected it. Raise an RTO or contact support.`);
    return { done: true as const };
  };
  const team = async (error: string) => {
    const { hideProviders } = await import("@/server/customer-safe");
    await clearRequest(x.o.id);
    await log("shipment.cancel_failed", { error });
    await say(`${x.o.orderNumber}: ${hideProviders(`${x.s.carrierName} has not cancelled it yet. Our team is taking it up.`)}`);
    await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "cancel_failed", title: `Cancel by hand in the partner panel: ${x.o.orderNumber}, AWB ${x.s.awb ?? "-"} (${x.s.provider}). ${error}`.slice(0, 200), href: `/admin/shipments/?q=${encodeURIComponent(x.o.orderNumber)}`, perm: "shipments.read" });
    return { done: true as const };
  };

  await refresh();
  if (!waiting()) return { done: true };
  if (x.s.status === "cancelled") return close("courier status: cancelled");
  if (!PRE_PICKUP.includes(x.s.status)) return collected();
  const [acct] = await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, x.s.providerAccountId));
  const ad = acct ? adapterFor(acct) : null;
  if (!acct || !ad) return team("Courier account unavailable");
  const r = await askCourier(ad, acct, x.s, true);
  if (r.ok && r.value.acknowledged) return close("courier confirmed");
  const error = r.ok ? "Courier did not acknowledge the cancellation" : r.error.message;
  if (!r.ok && noAnswer(r.error) && attempt <= WAIT_MIN.length) return { retryInSec: WAIT_MIN[attempt - 1] * 60, error };
  return team(error);
}

type OrderRow = typeof schema.orders.$inferSelect;
type ShipmentRow = typeof schema.shipments.$inferSelect;

/**
 * Our side of a cancellation the courier has already accepted (by our request, or one the courier partner made
 * itself): shipment and order cancelled, pickup request emptied, shipping charge refunded once (ledger key
 * refund:cancel:<shipment> — the same key whoever cancels, so it is never refunded twice), credit note if invoiced.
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
  await db.update(schema.orders).set({ status: "cancelled", meta: sql`coalesce(${schema.orders.meta}, '{}'::jsonb) - 'cancelRequest'` }).where(eq(schema.orders.id, order.id));
  const [wallet] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, a.orgId));
  if (wallet && ship.sellPaise > 0) {
    await withLedger((s) => credit(s, { walletId: wallet.id, amount: ship.sellPaise, kind: "refund_credit", idempotencyKey: `refund:cancel:${ship.id}`, refType: "shipment", refId: ship.id, memo: `Refund: shipment cancelled${ship.awb ? ` · ${ship.awb}` : ""}` }));
  }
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
}
