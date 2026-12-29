import { bookingMode } from "@/lib/booking-offers";
import { orderRov, secureTermsAccepted } from "@/lib/secure";
import { ewayRequired, validEway } from "@/lib/order-form";
import { modeAllowed, paymentConfig } from "@/server/payment-modes";
import { isNszError, isServiceabilityError, nszMessage, rejectedPin, rememberNsz, rememberUnserviceable, serviceabilityMessage } from "@/server/carriers/nsz";
import { CARRIER_SPECS } from "@/server/carriers/specs";
import type { PaymentMode } from "@/server/providers/types";
import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { audit } from "@/server/audit";
import { InsufficientBalanceError, release, reserve } from "@/server/ledger/wallet";
import { chargeBooking } from "./charge";
import { withLedger } from "@/server/ledger/db-store";
import { adapterFor, providerContext } from "@/server/providers/registry";
import type { BookRequest, QuoteRequest } from "@/server/providers/types";
import { getQuotes, quotesByIds, sameService } from "@/server/quotes/service";
import { canTakeBookings, noteCapability } from "@/server/carriers/verification";
import { registerWarehouseAt } from "@/server/carriers/automation";
import { hideProviders } from "@/server/customer-safe";
import { ACTIVATION_MESSAGE, onboardingState } from "@/server/onboarding";
import { courierEmail } from "@/server/client-email";
import { sellsBelowCost } from "@/server/pricing/engine";

/** Comparable view of a quote request (field order and optional defaults normalised). */
function normReq(r: QuoteRequest) {
  return { m: r.mode, o: r.originPincode, d: r.destinationPincode, p: r.paymentType, c: r.codAmount ?? 0, v: r.declaredValue ?? 0, r: r.direction ?? "forward", s: r.rov ?? "owner",
    k: r.packages.map((x) => [x.count, x.lengthMm, x.breadthMm, x.heightMm, x.actualWeightGrams]) };
}
import { newId } from "@/server/util/ids";
import { liteMarginFor } from "@/server/franchise-lite/service";
import { modeByWeight } from "@/server/quotes/booking-quotes";

export type BookOutcome =
  | { ok: true; shipmentId: string; awb: string | null; state: "confirmed" | "pending_async" }
  | { ok: false; code: "not_found" | "quote_expired" | "quote_mismatch" | "insufficient_balance" | "wallet_negative" | "cod_hold" | "already_booked" | "provider_failed" | "not_serviceable" | "ambiguous" | "unsupported" | "agreement_required"; message: string }
  | { ok: false; code: "price_changed"; message: string; newQuoteId: string; oldTotal: number; newTotal: number };

/**
 * Book one order against a saved quote.
 *
 * 1. Revalidate: order belongs to org, is bookable, quote belongs to org + is unexpired + matches order.
 * 2. Reserve wallet funds (row-locked; insufficient balance -> stop).
 * 3. Call the provider with a stable idempotent reference (our order id).
 * 4. Success -> settle reservation (one debit) + persist shipment with provider refs.
 *    Definitive failure -> release reservation.
 *    Timeout / unknown -> keep the hold, mark the order needs_reconcile; a job calls lookupBooking()
 *    before anything is retried or rebooked elsewhere. No AWB is ever invented.
 */
/** Customer-facing: messages never name the aggregator behind a quote. awbWaitMs: how long to wait for a late AWB (bulk booking waits less). */
export async function bookOrder(args: { orgId: string; orderId: string; quoteId: string; actorUserId: string; awbWaitMs?: number }): Promise<BookOutcome> {
  const r = await bookOrderInner(args);
  return r.ok ? r : { ...r, message: hideProviders(r.message) };
}

async function bookOrderInner(args: { orgId: string; orderId: string; quoteId: string; actorUserId: string; awbWaitMs?: number }): Promise<BookOutcome> {
  const db = await getDb();
  const [order] = await db.select().from(schema.orders).where(and(eq(schema.orders.id, args.orderId), eq(schema.orders.orgId, args.orgId)));
  if (!order) return { ok: false, code: "not_found", message: "Order not found" };
  if (order.status === "cod_hold") return { ok: false, code: "cod_hold", message: "Waiting for buyer COD confirmation on WhatsApp" };
  if (["booked", "booking"].includes(order.status)) return { ok: false, code: "already_booked", message: "This order is already booked or being booked" };
  if (order.status === "needs_reconcile") return { ok: false, code: "ambiguous", message: "A previous booking attempt is being reconciled with the courier. Please wait." };
  // Owner 2026-12-13: a wallet below zero blocks EVERY new booking (prepaid, COD and FoD; manual, bulk, API, store,
  // auto-assign) until it is recharged; the order is put on hold with the reason (src/server/wallet-hold.ts).
  const { walletGate, holdOrder } = await import("@/server/wallet-hold");
  const wg = await walletGate(args.orgId);
  if (wg.blocked) {
    await holdOrder(order.id, wg.balancePaise, args.quoteId);
    await audit({ actorUserId: args.actorUserId, actorKind: args.actorUserId.startsWith("api:") ? "api_key" : "customer", orgId: args.orgId, action: "booking.wallet_negative_hold", targetType: "order", targetId: order.id, details: { balancePaise: wg.balancePaise } });
    return { ok: false, code: "wallet_negative", message: wg.message };
  }
  // Owner 2026-11-28: the account must be Active (profile complete + KYC approved by Admin) before any booking,
  // so the first shipment needs approved KYC. Rates can be activated before that; quotes still work.
  const ob = await onboardingState(args.orgId);
  if (ob.step !== "active") return { ok: false, code: "unsupported", message: ACTIVATION_MESSAGE[ob.step] };
  // Owner 2026-12-22: Client Services Agreement signed first, when Admin → Client Agreements makes it a must
  const unsigned = await (await import("@/server/client-agreement")).agreementBookingBlock(args.orgId);
  if (unsigned) return { ok: false, code: "agreement_required", message: unsigned };

  const [quote] = await db.select().from(schema.quotes).where(and(eq(schema.quotes.id, args.quoteId), eq(schema.quotes.orgId, args.orgId)));
  if (!quote) return { ok: false, code: "not_found", message: "Quote not found" };
  // Plans (owner 2026-12-03): the plan this price is on — after its trial shipments, one recharge of its minimum activates it
  const quotePlan = (quote.priced as { plan?: import("@/lib/plans").PlanKey }).plan;
  const gate = await (await import("@/server/plans")).planBookingGate(args.orgId, quotePlan);
  if (!gate.ok) return { ok: false, code: "unsupported", message: gate.message };
  // A surcharge (e.g. ODA) whose amount the carrier has not confirmed: never book at an unverified rate.
  const pendingReason = (quote.priced as { pending?: string }).pending;
  if (pendingReason) return { ok: false, code: "unsupported", message: `Rate pending confirmation — ${pendingReason}. This service cannot be booked until the charge is confirmed; choose another courier or try again later.` };
  // Owner 2026-12-05: never charge a client less than the courier charges Vishwaship
  if (sellsBelowCost(quote.priced as { costPreTax?: number; sellingSubtotal?: number })) {
    await audit({ actorUserId: args.actorUserId, actorKind: "customer", orgId: args.orgId, action: "booking.below_cost_blocked", targetType: "quote", targetId: quote.id, details: { priced: quote.priced } });
    return { ok: false, code: "unsupported", message: "This rate could not be confirmed. Refresh rates and choose again." };
  }
  // Owner 2026-12-08: every courier refuses a shipment of ₹50,000 or more without a GST E-Way Bill — never book without one.
  if (ewayRequired(order.declaredValuePaise) && !validEway(order.ewayBill)) {
    return { ok: false, code: "unsupported", message: "E-Way Bill needed: this shipment's invoice value is ₹50,000 or more. Edit the order, enter the 12-digit E-Way Bill number (and upload the E-Way Bill copy), then book." };
  }
  const entered = order.consignee as BookRequest["consignee"];
  // couriers require a receiver email; it is optional for our customers → the client's own account email is sent instead
  const consignee: BookRequest["consignee"] = { ...entered, email: await courierEmail(args.orgId, entered.email) };

  const [acct] = await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, quote.providerAccountId!));
  const pilots = ((acct?.configPublic as Record<string, unknown> | undefined)?.pilotOrgIds as string[] | undefined) ?? [];
  if (!acct || !((acct.status === "enabled" && canTakeBookings(acct)) || (acct.status === "disabled" && pilots.includes(args.orgId)))) {
    return { ok: false, code: "unsupported", message: acct?.status === "paused" ? "This courier service is paused for new bookings. Choose another courier." : "This courier account is not accepting new bookings." };
  }

  // Expired quote, or order details changed since quoting: re-check the same provider service before charging.
  const [whNow] = order.warehouseId ? await db.select().from(schema.warehouses).where(eq(schema.warehouses.id, order.warehouseId)) : [];
  const qreq = quote.request as QuoteRequest;
  // a B2B (LTL) service picked on a light B2C order (owner 2026-12-24): booked, and from then on kept, as a B2B order
  // and an order saved with the other type is booked at the type its weight gives, as every courier list quotes it
  const pkgNow = await db.select().from(schema.packages).where(eq(schema.packages.orderId, order.id));
  const byWeight = await modeByWeight({ packages: pkgNow, paymentType: order.paymentType as PaymentMode, rov: orderRov(order) });
  const mode = qreq.mode === byWeight ? byWeight : bookingMode(order, qreq.mode) as "B2C" | "B2B";
  const reqNow: QuoteRequest = {
    mode, originPincode: whNow?.pincode ?? qreq.originPincode, destinationPincode: consignee.pincode, paymentType: order.paymentType as PaymentMode,
    codAmount: order.codAmountPaise, declaredValue: order.declaredValuePaise, direction: order.direction as "forward" | "reverse", rov: orderRov(order),
    packages: pkgNow.map((p) => ({ count: p.count, lengthMm: p.lengthMm, breadthMm: p.breadthMm, heightMm: p.heightMm, actualWeightGrams: p.actualWeightGrams })),
  };
  const changed = JSON.stringify(normReq(qreq)) !== JSON.stringify(normReq(reqNow));
  if (quote.expiresAt.getTime() < Date.now() || changed) {
    const fresh = await getQuotes(reqNow, args.orgId, { onlyAccountId: acct.id, ...(quotePlan ? { plan: quotePlan } : {}) }); // same plan as chosen
    const prev = { carrierCode: quote.carrierCode, serviceName: quote.serviceName, providerQuoteRef: (quote.priced as { providerQuoteRef?: string }).providerQuoteRef };
    const rows = await quotesByIds(fresh.offers.map((o) => o.quoteId));
    const matchRow = rows.find((r) => sameService(prev, { carrierCode: r.carrierCode, serviceName: r.serviceName, providerQuoteRef: (r.priced as { providerQuoteRef?: string }).providerQuoteRef }));
    if (!matchRow) return { ok: false, code: "quote_expired", message: `${quote.serviceName} is no longer available for this shipment — refresh rates and choose again.` };
    if ((matchRow.priced as { pending?: string }).pending) return { ok: false, code: "unsupported", message: `Rate pending confirmation — ${(matchRow.priced as { pending?: string }).pending}. Choose another courier or try again later.` };
    if (matchRow.totalPaise !== quote.totalPaise) {
      return { ok: false, code: "price_changed", message: `The rate for ${quote.serviceName} changed from ₹${(quote.totalPaise / 100).toFixed(2)} to ₹${(matchRow.totalPaise / 100).toFixed(2)}. Confirm the new price to book.`, newQuoteId: matchRow.id, oldTotal: quote.totalPaise, newTotal: matchRow.totalPaise };
    }
    return bookOrder({ ...args, quoteId: matchRow.id }); // same price: continue with the fresh quote
  }
  const adapter = adapterFor(acct);
  if (!adapter) return { ok: false, code: "unsupported", message: "Adapter required" };
  // Vishwaship Secure: never booked unless the customer accepted the current claim terms (owner 2026-12-14)
  if ((quote.priced as { secure?: unknown }).secure && !secureTermsAccepted(order.meta)) return { ok: false, code: "unsupported", message: "Accept the Vishwaship Secure terms & conditions on the order (Packages step) before booking, or choose Owner's Risk." };

  const [wallet] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, args.orgId));
  const [wh] = order.warehouseId ? await db.select().from(schema.warehouses).where(and(eq(schema.warehouses.id, order.warehouseId), eq(schema.warehouses.orgId, args.orgId))) : [];
  if (!wh || !wh.active) return { ok: false, code: "not_found", message: "Select an active pickup address" };
  if (!wh.mobileVerifiedAt && (await (await import("@/server/warehouses")).pickupOtpRequired())) return { ok: false, code: "not_found", message: "Verify the pickup mobile number with OTP before booking" };

  // Payment mode must be enabled for this carrier account (Admin → Carrier Integrations) — enforced here, not only in the UI.
  const pay = paymentConfig(acct, adapter);
  const modeOk = modeAllowed(pay, order.paymentType as PaymentMode);
  if (!modeOk.ok) return { ok: false, code: "unsupported", message: modeOk.reason };
  const pricedQ = quote.priced as { payer?: { sender: number; receiver: number; basis: string } };
  const senderPays = pricedQ.payer?.sender ?? quote.totalPaise;
  const receiverPays = pricedQ.payer?.receiver ?? 0;

  // Carrier pickup location (registered once per warehouse + carrier account).
  let providerWarehouseRef: string | undefined;
  if (adapter.registerWarehouse) {
    const reg = await registerWarehouseAt(wh, acct);
    if (!reg.ok) return { ok: false, code: "provider_failed", message: `Could not register this pickup address with the courier partner: ${reg.error.message}` };
    providerWarehouseRef = reg.value.ref ?? undefined;
  }

  // Claim the order (prevents double-submit races).
  const claimed = await db.update(schema.orders).set({ status: "booking", mode })
    .where(and(eq(schema.orders.id, order.id), eq(schema.orders.status, order.status))).returning({ id: schema.orders.id });
  if (!claimed.length) return { ok: false, code: "already_booked", message: "This order is already being booked" };

  // FOD with the full rate collected from the receiver: nothing is held from the sender's wallet.
  // An order booked again after its shipment was cancelled (wallet-negative auto-cancel) must get a NEW reservation:
  // the old one is settled, and reusing its id would replay the old ledger entries and book the shipment free.
  const [{ n: cancelledBefore }] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.shipments).where(and(eq(schema.shipments.orderId, order.id), eq(schema.shipments.bookingStatus, "cancelled")));
  const rebook = cancelledBefore ? `_r${cancelledBefore}` : ""; // also keeps reconcile / store-push jobs of the new attempt from being deduped away
  // EVERY attempt gets its own hold and its own reconcile job (Ekkam, 7 Dec 2026: the first try was refused and its hold
  // released; the second try on the same rate reused that dead hold, so the courier booked and the wallet paid nothing).
  const attempt = `${rebook}_${newId("t", 6)}`;
  const reservationId = senderPays > 0 ? `res_${order.id}_${quote.id}${attempt}` : null;
  try {
    if (reservationId) await withLedger((s) => reserve(s, { walletId: wallet.id, amount: senderPays, reservationId, idempotencyKey: `reserve:${reservationId}`, refType: "order", refId: order.id, memo: `Hold for ${order.orderNumber}` }));
  } catch (e) {
    await db.update(schema.orders).set({ status: order.status, mode: order.mode }).where(eq(schema.orders.id, order.id));
    if (e instanceof InsufficientBalanceError) return { ok: false, code: "insufficient_balance", message: "Insufficient wallet balance. Recharge to continue." };
    throw e;
  }

  const pkgs = await db.select().from(schema.packages).where(eq(schema.packages.orderId, order.id));
  const priced = quote.priced as { providerQuoteRef?: string; carrierName: string; costPreTax: number; chargeableWeightGrams: number; etaDays?: number };
  const ctx = await providerContext(acct);
  const [seller] = await db.select({ gstin: schema.orgs.gstin }).from(schema.orgs).where(eq(schema.orgs.id, args.orgId));
  const req: BookRequest = {
    // booked again after a cancel: a new reference, so the courier never hands back (or refuses as duplicate) the old booking
    vishwashipOrderId: `${order.id}${rebook}`, orderNumber: order.orderNumber,
    quote: { carrierCode: quote.carrierCode, serviceName: quote.serviceName, providerQuoteRef: priced.providerQuoteRef },
    mode, paymentType: order.paymentType as PaymentMode, codAmount: order.codAmountPaise,
    declaredValue: order.declaredValuePaise, ...((priced as { secure?: unknown }).secure ? { rov: "carrier" as const } : {}),
    pickup: { name: wh.contactName, mobile: wh.mobile, line1: wh.line1, line2: wh.line2 ?? undefined, pincode: wh.pincode, city: wh.city, state: wh.state, providerWarehouseRef },
    consignee, packages: pkgs.map((p) => ({ count: p.count, lengthMm: p.lengthMm, breadthMm: p.breadthMm, heightMm: p.heightMm, actualWeightGrams: p.actualWeightGrams })),
    products: (order.products as BookRequest["products"]) ?? [], invoiceNumber: order.invoiceNumber ?? undefined, invoiceDate: order.createdAt, ewayBill: order.ewayBill ?? undefined, sellerGstin: seller?.gstin ?? undefined,
  };

  let res;
  try {
    res = await adapter.book(ctx, req);
  } catch (e) {
    res = { ok: false as const, error: { category: "ambiguous" as const, message: (e as Error).message, retryable: false } };
  }

  if (!res.ok) {
    const ambiguous = res.error.category === "timeout" || res.error.category === "ambiguous" || res.error.category === "upstream";
    if (ambiguous) {
      await db.update(schema.orders).set({ status: "needs_reconcile" }).where(eq(schema.orders.id, order.id));
      await db.insert(schema.jobs).values({ id: newId("job"), queue: "booking.reconcile", payload: { orderId: order.id, quoteId: quote.id, reservationId, bookingRef: `${order.id}${rebook}` }, dedupeKey: `reconcile:${order.id}:${quote.id}${attempt}` }).onConflictDoNothing();
      await audit({ actorUserId: args.actorUserId, actorKind: "customer", orgId: args.orgId, action: "booking.ambiguous", targetType: "order", targetId: order.id, details: { provider: acct.adapter, message: res.error.message } });
      return { ok: false, code: "ambiguous", message: "The courier did not confirm in time. Funds stay on hold while we check with the courier — no duplicate booking will be made." };
    }
    if (reservationId) await withLedger((s) => release(s, { walletId: wallet.id, reservationId, idempotencyKey: `release:${reservationId}`, refType: "order", refId: order.id, memo: `Released: ${order.orderNumber} not booked` }));
    await db.update(schema.orders).set({ status: "booking_failed", mode: order.mode }).where(eq(schema.orders.id, order.id));
    // The courier quoted but refused the PIN ("Destination Center is NSZ", "Error due to serviceability for pincode …").
    // Remember it so this courier is not offered there again for a while, and tell the customer plainly what to do.
    if (isServiceabilityError(res.error.message)) {
      const { side, pin } = rejectedPin(res.error.message, wh.pincode, consignee.pincode);
      await rememberUnserviceable(acct.adapter, quote.carrierCode, side, pin).catch(() => {});
      // a direct integration is one courier: an NSZ there leaves out the whole integration (as before)
      const nsz = isNszError(res.error.message);
      if (nsz && side === "d" && CARRIER_SPECS[acct.adapter]?.route !== "aggregator") await rememberNsz(acct.adapter, pin).catch(() => {});
      await audit({ actorUserId: args.actorUserId, actorKind: "customer", orgId: args.orgId, action: nsz ? "booking.nsz" : "booking.not_serviceable", targetType: "order", targetId: order.id, details: { provider: acct.adapter, carrierCode: quote.carrierCode, side, pin, message: res.error.message } });
      const name = priced.carrierName || quote.serviceName || "This courier";
      return { ok: false, code: "not_serviceable", message: nsz && side === "d" ? nszMessage(name, pin) : serviceabilityMessage(name, side, pin) };
    }
    // the courier's own words are kept, so a refusal can be looked up later
    await audit({ actorUserId: args.actorUserId, actorKind: "customer", orgId: args.orgId, action: "booking.failed", targetType: "order", targetId: order.id, details: { provider: acct.adapter, carrierCode: quote.carrierCode, category: res.error.category, message: res.error.message, ...(res.error.detail ? { detail: res.error.detail } : {}) } });
    return { ok: false, code: res.error.category === "unsupported" ? "unsupported" : "provider_failed", message: res.error.message };
  }

  const b = res.value;
  const shipmentId = newId("shp");
  await db.insert(schema.shipments).values({
    id: shipmentId, orgId: args.orgId, orderId: order.id, providerAccountId: acct.id, provider: acct.adapter,
    carrierCode: quote.carrierCode, carrierName: priced.carrierName, serviceName: quote.serviceName,
    providerOrderRef: b.providerOrderRef, awb: b.awb, lrNumber: b.lrNumber ?? null, pieceIds: b.pieceIds ?? null,
    bookingStatus: b.state === "confirmed" ? "confirmed" : "pending", labelStatus: b.labelAvailable ? "available" : "not_generated",
    pickupStatus: b.pickupRef || b.pickupScheduled ? "scheduled" : "not_scheduled", pickupRef: b.pickupRef ?? null,
    status: "booked", quoteId: quote.id, sellPaise: senderPays, costPaise: priced.costPreTax, reservationId,
    liteMarginPaise: receiverPays > 0 ? 0 : await liteMarginFor(args.orgId, senderPays),
    freightPayer: order.paymentType === "fod" ? "receiver" : "sender", receiverFreightPaise: receiverPays, fodStatus: order.paymentType === "fod" ? "pending_collection" : null,
    chargeableWeightGrams: priced.chargeableWeightGrams, etaDate: priced.etaDays ? new Date(Date.now() + priced.etaDays * 86400_000) : null,
  });
  if (!priced.etaDays) await (await import("@/server/tracking/eta")).fillMissingEta(shipmentId).catch((e) => console.error("[missing eta]", (e as Error).message));
  if (b.carrierChargePaise != null) await recordCarrierCharge(shipmentId, b.carrierChargePaise, priced.costPreTax);
  if (b.state === "confirmed") {
    // never throws: the courier has the parcel, so the booking is finished in any case; a failed charge is taken by the 5-minute check
    if (reservationId) await chargeBooking({ orgId: args.orgId, walletId: wallet.id, reservationId, shipmentId, amountPaise: senderPays, orderNumber: order.orderNumber, awb: b.awb });
  } else {
    // Async manifestation (e.g. Delhivery B2B): keep the hold until lookup confirms.
    await db.insert(schema.jobs).values({ id: newId("job"), queue: "booking.reconcile", payload: { orderId: order.id, quoteId: quote.id, reservationId, shipmentId, bookingRef: `${order.id}${rebook}` }, dedupeKey: `reconcile:${order.id}:${quote.id}${attempt}` }).onConflictDoNothing();
  }
  await db.update(schema.orders).set({ status: "booked" }).where(eq(schema.orders.id, order.id));
  await (await import("@/server/wallet-hold")).clearHold(order.id);
  if (order.externalStoreId && b.awb && acct.adapter !== "demo") {
    await db.insert(schema.jobs).values({ id: newId("job"), queue: "store.push_tracking", payload: { orderId: order.id }, dedupeKey: `push:${order.id}${rebook}` }).onConflictDoNothing();
  }
  await db.insert(schema.shipmentEvents).values({ id: newId("ev"), shipmentId, dedupeKey: `booked:${shipmentId}`, status: "booked", rawStatus: "BOOKED", occurredAt: new Date(), source: "manual" });
  // buyer WhatsApp: order placed (and pickup scheduled when the courier already took the pickup) — each only when switched on
  { const wa = await import("@/server/whatsapp/service"); await wa.queueOrderPlacedAfterBooking(order.id).catch(() => null); if (b.pickupRef || b.pickupScheduled) await wa.queueShipmentEvent("pickup_pending", shipmentId, order.orgId).catch(() => null); }
  if (b.pickupRef || b.pickupScheduled) await db.insert(schema.shipmentEvents).values({ id: newId("ev"), shipmentId, dedupeKey: `pickup_req:${shipmentId}`, status: "pickup_pending", rawStatus: b.pickupRef ? `Pickup scheduled (ref ${b.pickupRef})` : "Pickup scheduled automatically by the courier", occurredAt: new Date(), source: "manual" });
  // Couriers that need a pickup request (PR) get one automatically right after booking.
  if (!b.pickupRef && !b.pickupScheduled && adapter.implemented.includes("pickup") && acct.adapter !== "demo") {
    await db.insert(schema.jobs).values({ id: newId("job"), queue: "pickup.auto", payload: { shipmentId }, dedupeKey: `pickup.auto:${shipmentId}` }).onConflictDoNothing();
  }
  await noteCapability(acct.id, "book", true, { evidence: `shipment ${shipmentId}${b.awb ? ` · AWB ${b.awb}` : ""}` });
  if (b.pickupRef) await noteCapability(acct.id, "pickup", true, { evidence: `pickup ${b.pickupRef}` });
  await audit({ actorUserId: args.actorUserId, actorKind: "customer", orgId: args.orgId, action: "booking.created", targetType: "shipment", targetId: shipmentId, details: { quoteId: quote.id, totalPaise: quote.totalPaise, senderPays, receiverPays, paymentMode: order.paymentType, provider: acct.adapter, providerRef: b.providerOrderRef } });
  if (b.state === "pending_async") {
    const { waitForAwb } = await import("./reconcile");
    const w = await waitForAwb({ orderId: order.id, quoteId: quote.id, reservationId, shipmentId, bookingRef: `${order.id}${rebook}` }, args.awbWaitMs).catch(() => null);
    if (w?.bookingStatus === "confirmed") return { ok: true, shipmentId, awb: w.awb, state: "confirmed" };
  }
  return { ok: true, shipmentId, awb: b.awb, state: b.state };
}

/**
 * The carrier reported what it actually charges for a shipment. A charge above the quoted carrier cost is flagged
 * for Admin (Order Exceptions); the customer is never charged above the amount they approved.
 */
export async function recordCarrierCharge(shipmentId: string, chargePaise: number, quotedCostPaise: number) {
  if (!Number.isFinite(chargePaise) || chargePaise < 0) return;
  const db = await getDb();
  const check = chargePaise > quotedCostPaise ? "higher" : "ok";
  await db.update(schema.shipments).set({ carrierChargePaise: Math.round(chargePaise), chargeCheck: check }).where(eq(schema.shipments.id, shipmentId));
  if (check === "higher") await audit({ actorKind: "system", action: "shipment.carrier_charge_higher", targetType: "shipment", targetId: shipmentId, details: { chargePaise, quotedCostPaise, differencePaise: chargePaise - quotedCostPaise } });
}
