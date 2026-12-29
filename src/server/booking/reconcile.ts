import "server-only";
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import type { JobResult } from "@/server/jobs/runner";
import { withLedger } from "@/server/ledger/db-store";
import { release } from "@/server/ledger/wallet";
import { chargeBooking } from "./charge";
import { adapterFor, providerContext } from "@/server/providers/registry";
import { newId } from "@/server/util/ids";

/**
 * Bookings the courier accepted without giving the AWB / LR yet (Delhivery B2B answers with a job number and makes the LR a
 * few seconds later), and bookings that timed out. Owner 2026-12-21: the AWB must show at once, nobody should wait for it.
 *  1. waitForAwb: the booking request itself keeps asking for some seconds, so the customer usually sees the AWB right away.
 *  2. The booking.reconcile job asks again every 15-60 seconds (it used to wait 2, 4, 8, 16 … minutes between tries).
 *  3. A sweep asks every minute for the first 3 hours, then every 15 minutes for 14 days (jobs/handlers.ts).
 * lookupBooking only reads: asking often can never create a second booking.
 */
export type ReconcilePayload = { orderId: string; quoteId: string; reservationId: string | null; shipmentId?: string; bookingRef?: string; /** from the sweep: it asks again itself */ sweep?: boolean };

/** The courier took the booking a moment ago: "not found" then only means it is not in their system yet. Money stays on hold. */
const TOO_EARLY_MS = 2 * 60_000;

/** Seconds until the next try while the courier is still making the AWB. */
const PENDING_RETRY_SEC = [15, 15, 15, 30, 30, 60, 60];

/**
 * An ambiguous or async booking: ask the provider whether the booking exists BEFORE any retry/rebook.
 * Confirmed -> persist + settle once. Definitely absent -> release hold. Still unknown -> back off. Never invents an AWB.
 */
export async function reconcileBooking(p: ReconcilePayload, attempt: number): Promise<JobResult> {
  const { orderId, quoteId, reservationId, shipmentId: jobShipmentId, bookingRef } = p;
  const db = await getDb();
  const S = schema.shipments;
  const [order] = await db.select().from(schema.orders).where(eq(schema.orders.id, orderId));
  const [quote] = await db.select().from(schema.quotes).where(eq(schema.quotes.id, quoteId));
  if (!order || !quote) return { dead: "order or quote missing" };
  const [wallet] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, order.orgId));
  const [acct] = await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, quote.providerAccountId!));
  const ad = acct && adapterFor(acct);
  if (!ad) return { dead: "adapter unavailable" };
  // The shipment THIS booking attempt created (by id, else by its quote) — never another attempt's shipment of the same
  // order. (Bug 2026-11-19, VSMWN3MT67: the check read the first, failed attempt's job and released the second, accepted
  // booking's wallet hold and marked the order failed.)
  const [existing] = jobShipmentId
    ? await db.select().from(S).where(and(eq(S.id, jobShipmentId), eq(S.orderId, orderId)))
    : await db.select().from(S).where(and(eq(S.orderId, orderId), eq(S.quoteId, quoteId), ne(S.bookingStatus, "cancelled")));
  // already finished by the booking request, another try or a cancellation: a late job must not touch it again
  if (existing && jobShipmentId && existing.bookingStatus !== "pending") return { done: true };

  /** Not there yet: a pending shipment is asked again soon, a timed-out attempt (no shipment) backs off as before. */
  const later = async (error: string): Promise<JobResult> => {
    if (existing?.bookingStatus !== "pending") return { retryInSec: Math.min(3600, 60 * 2 ** attempt), error };
    await db.update(S).set({ lastSyncError: error.slice(0, 300) }).where(and(eq(S.id, existing.id), eq(S.bookingStatus, "pending")));
    const wait = p.sweep ? undefined : PENDING_RETRY_SEC[attempt - 1];
    return wait ? { retryInSec: wait, error } : { done: true }; // the sweep goes on asking
  };

  // async carriers (Delhivery B2B) need the job / LR reference returned at booking
  const r = await ad.lookupBooking(await providerContext(acct), { vishwashipOrderId: bookingRef ?? orderId, providerOrderRef: existing?.providerOrderRef ?? undefined });
  if (!r.ok) return later(r.error.message);
  if (r.value && r.value.state === "confirmed") {
    const priced = quote.priced as { carrierName: string; costPreTax: number; chargeableWeightGrams: number; payer?: { sender: number; receiver: number } };
    const senderPays = existing?.sellPaise ?? priced.payer?.sender ?? quote.totalPaise, fod = order.paymentType === "fod";
    const shipmentId = existing?.id ?? newId("shp");
    if (reservationId) await chargeBooking({ orgId: order.orgId, walletId: wallet.id, reservationId, shipmentId, amountPaise: senderPays, orderNumber: `${order.orderNumber} (reconciled)`, awb: null });
    if (existing) {
      const mine = await db.update(S).set({ bookingStatus: "confirmed", providerOrderRef: r.value.providerOrderRef || existing.providerOrderRef, awb: r.value.awb ?? existing.awb, lrNumber: r.value.lrNumber ?? existing.lrNumber, pieceIds: r.value.pieceIds ?? existing.pieceIds, labelStatus: r.value.labelAvailable ? "available" : existing.labelStatus, lastSyncError: null })
        .where(and(eq(S.id, existing.id), eq(S.bookingStatus, existing.bookingStatus))).returning({ id: S.id });
      if (!mine.length) return { done: true }; // another try was faster and has done the rest
      await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: order.orgId, kind: "tracking", title: `Booking confirmed by the courier${r.value.lrNumber ? ` — LR ${r.value.lrNumber}` : r.value.awb ? ` — AWB ${r.value.awb}` : ""}`, href: `/portal/orders/${orderId}/` });
    } else {
      await db.insert(S).values({
        id: shipmentId, orgId: order.orgId, orderId, providerAccountId: acct.id, provider: acct.adapter, carrierCode: quote.carrierCode, carrierName: priced.carrierName,
        serviceName: quote.serviceName, providerOrderRef: r.value.providerOrderRef, awb: r.value.awb, lrNumber: r.value.lrNumber ?? null, bookingStatus: "confirmed",
        status: "booked", quoteId, sellPaise: senderPays, costPaise: priced.costPreTax, reservationId,
        freightPayer: fod ? "receiver" : "sender", receiverFreightPaise: priced.payer?.receiver ?? 0, fodStatus: fod ? "pending_collection" : null, chargeableWeightGrams: priced.chargeableWeightGrams,
      });
    }
    if (r.value.carrierChargePaise != null) await (await import("@/server/booking/service")).recordCarrierCharge(shipmentId, r.value.carrierChargePaise, priced.costPreTax);
    await db.update(schema.orders).set({ status: "booked" }).where(eq(schema.orders.id, orderId));
    // what was waiting for the AWB goes on now: the pickup request, and the tracking number in the seller's own store
    await db.update(schema.jobs).set({ runAt: new Date() }).where(and(eq(schema.jobs.dedupeKey, `pickup.auto:${shipmentId}`), eq(schema.jobs.status, "queued")));
    if (order.externalStoreId && r.value.awb && acct.adapter !== "demo") await db.insert(schema.jobs).values({ id: newId("job"), queue: "store.push_tracking", payload: { orderId }, dedupeKey: `push:${shipmentId}` }).onConflictDoNothing();
    await audit({ actorKind: "system", orgId: order.orgId, action: "booking.reconciled_confirmed", targetType: "order", targetId: orderId, details: { awb: r.value.awb, secondsAfterBooking: existing ? Math.round((Date.now() - existing.createdAt.getTime()) / 1000) : null } });
    return { done: true };
  }
  if (r.value === null) {
    if (existing?.bookingStatus === "pending" && Date.now() - existing.createdAt.getTime() < TOO_EARLY_MS) return later("Courier does not show the booking yet");
    if (existing && existing.bookingStatus === "confirmed") return { dead: "shipment exists but provider reports none — manual review" };
    if (reservationId) await withLedger((s) => release(s, { walletId: wallet.id, reservationId, idempotencyKey: `release:${reservationId}`, refType: "order", refId: orderId, memo: `Released: ${order.orderNumber} not booked (reconciled)` }));
    if (existing) await db.update(S).set({ bookingStatus: "failed", status: "cancelled" }).where(eq(S.id, existing.id));
    // Another attempt of this order may already be booked: only then keep the order booked.
    const [live] = await db.select({ id: S.id }).from(S)
      .where(and(eq(S.orderId, orderId), inArray(S.bookingStatus, ["confirmed", "pending"]), ne(S.status, "cancelled")));
    if (!live) await db.update(schema.orders).set({ status: "booking_failed" }).where(eq(schema.orders.id, orderId));
    await audit({ actorKind: "system", orgId: order.orgId, action: "booking.reconciled_absent", targetType: "order", targetId: orderId });
    return { done: true };
  }
  return later(r.value.note ? `Courier is still processing the booking (${r.value.note})` : "provider still processing");
}

/** How long the booking request waits for the AWB before it answers "pending" (tests change it). */
export const AWB_WAIT = { ms: 9_000, stepMs: 1_500 };

/** Keep asking for a short while after an async booking. Never throws: the job and the sweep go on when this gives up. */
export async function waitForAwb(p: ReconcilePayload & { shipmentId: string }, maxMs = AWB_WAIT.ms) {
  const db = await getDb();
  const S = schema.shipments;
  const read = async () => (await db.select({ awb: S.awb, bookingStatus: S.bookingStatus }).from(S).where(eq(S.id, p.shipmentId)))[0] ?? null;
  const end = Date.now() + maxMs;
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, Math.max(0, ms)));
  while (Date.now() + AWB_WAIT.stepMs <= end) {
    await sleep(AWB_WAIT.stepMs);
    const ask = reconcileBooking({ ...p, sweep: true }, 1).catch((e) => { console.error("[booking] awb wait", (e as Error).message); });
    await Promise.race([ask, sleep(end - Date.now())]); // a slow courier answer goes on in the background
    const now = await read();
    if (now?.bookingStatus !== "pending") return now;
  }
  return read();
}

/** The customer has the booking open and its AWB is missing: ask the courier now (portal screens, every few seconds). */
export async function awbNow(orderId: string, orgId: string) {
  const db = await getDb();
  const S = schema.shipments;
  const read = async () => (await db.select({ id: S.id, quoteId: S.quoteId, reservationId: S.reservationId, awb: S.awb, bookingStatus: S.bookingStatus, provider: S.provider }).from(S)
    .where(and(eq(S.orderId, orderId), eq(S.orgId, orgId))).orderBy(sql`${S.createdAt} desc`).limit(1))[0] ?? null;
  const s = await read();
  if (!s || s.bookingStatus !== "pending" || s.provider === "demo") return s;
  await reconcileBooking({ orderId, quoteId: s.quoteId, reservationId: s.reservationId, shipmentId: s.id, sweep: true }, 1).catch((e) => { console.error("[booking] awb now", (e as Error).message); });
  return read();
}
