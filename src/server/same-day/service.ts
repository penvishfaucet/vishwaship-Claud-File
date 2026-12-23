import "server-only";
import { randomBytes } from "node:crypto";
import { and, asc, desc, eq, inArray, isNotNull, isNull, lt, lte, ne, notInArray, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { dbLedgerStore } from "@/server/ledger/db-store";
import { InsufficientBalanceError, credit, debit, release, reserve, settle } from "@/server/ledger/wallet";
import { ACTIVATION_MESSAGE, onboardingState } from "@/server/onboarding";
import { newId } from "@/server/util/ids";
import { walletGate } from "@/server/wallet-hold";
import { formatINR } from "@/lib/money";
import { CANCELLABLE, type SameDayStatus, type Stop, pinProblem, priceFor } from "@/lib/same-day";
import { customerReason, ownerProblem, porterCancel, porterCreate, porterQuote, porterTrack, type PorterTrack } from "./porter";
import { connFor, isReady, priceRule, sameDaySettings } from "./settings";

/**
 * Same Day Delivery within the city via Porter (owner 2026-12-17). A system of its own: it never reads or writes the
 * normal orders / shipments / quotes. The only shared thing is the customer's wallet.
 *
 * Money: hold the price → Porter says yes → charge it. When the trip ends, Porter's FINAL fare is priced with the same
 * rule and the difference is returned or charged once, so what we took always follows what Porter bills us.
 * If Porter gives no clear answer the hold stays and a person decides: never "not booked" by guess, never booked twice.
 */
const O = schema.sameDayOrders;
export type SameDayOrder = typeof O.$inferSelect;
export const SAME_DAY = "same_day_porter" as const;
const FINISHED: SameDayStatus[] = ["ended", "cancelled", "failed"];
const POLL_MS = 65_000; // Porter allows one status question a minute per order
const MIN_FARE = 1000; // a fare below ₹10 is a wrong unit, not a price

async function event(orderId: string, kind: string, details?: unknown) {
  await (await getDb()).insert(schema.sameDayEvents).values({ id: newId("sde"), orderId, kind, details: details ?? null });
}
async function tellStaff(title: string) {
  await (await getDb()).insert(schema.staffAlerts).values({ id: newId("sal"), kind: "same_day", title: title.slice(0, 200), href: "/admin/same-day/", perm: "shipments.read" });
}
async function tellCustomer(o: Pick<SameDayOrder, "id" | "orgId">, title: string) {
  await (await getDb()).insert(schema.inAppAlerts).values({ id: newId("al"), orgId: o.orgId, kind: "same_day", title, href: `/portal/same-day/${o.id}/` });
}

export type Fail = { ok: false; code: "off" | "forbidden" | "agreement_required" | "invalid" | "rejected" | "checking" | "insufficient_balance" | "price_changed" | "not_found"; message: string; newTotal?: number };
const fail = (code: Fail["code"], message: string, newTotal?: number): Fail => ({ ok: false, code, message, ...(newTotal != null ? { newTotal } : {}) });

export type SameDayOffer = { vehicleType: string; label: string; etaMins: number | null; capacityKg: number | null; sizeCm: string | null; total: number; farePaise: number; costPaise: number };

async function prices(a: { city: string; pickup: Stop; drop: Stop }) {
  const s = await sameDaySettings();
  const conn = isReady(s) ? connFor(s, s.mode) : null;
  if (!conn) return fail("off", "Same Day Delivery is not open for booking yet. We are waiting for Porter to activate our account.");
  const pin = pinProblem(a.city, a.pickup, a.drop);
  if (pin) return fail("invalid", pin);
  const r = await porterQuote(conn, { pickup: a.pickup, drop: a.drop, name: a.pickup.name, mobile: a.pickup.mobile });
  if (!r.ok) {
    if (ownerProblem(r.code)) await tellStaff(`Porter refused a price check: ${r.message}`);
    return fail("rejected", customerReason(r.code, r.message));
  }
  const rule = priceRule(s);
  const offers = r.value.filter((v) => s.vehicles.includes(v.vehicleType) && v.farePaise >= MIN_FARE).map((v): SameDayOffer => {
    const p = priceFor(v.farePaise, rule);
    return { vehicleType: v.vehicleType, label: v.label, etaMins: v.etaMins, capacityKg: v.capacityKg, sizeCm: v.sizeCm, total: p.totalPaise, farePaise: v.farePaise, costPaise: p.costPaise };
  }).sort((x, y) => x.total - y.total);
  if (!offers.length) return fail("rejected", "No vehicle is free near the pickup right now. Please try again after some time.");
  return { ok: true as const, offers, mode: s.mode, conn, rule };
}

/** Live prices for the form. Porter's fare and our cost only for our own staff (Admin view). */
export async function quoteSameDay(a: { orgId: string; adminView: boolean; city: string; pickup: Stop; drop: Stop }) {
  if (!(await hasFeature(a.orgId, SAME_DAY))) return fail("forbidden", "Same Day Delivery is not available on this account");
  const r = await prices(a);
  if (!r.ok) return r;
  return { ok: true as const, test: r.mode === "test", offers: r.offers.map(({ farePaise, costPaise, ...o }) => (a.adminView ? { ...o, farePaise, costPaise } : o)) };
}

export type CreateInput = { orgId: string; userId: string; clientKey: string; city: string; warehouseId?: string | null; pickup: Stop; drop: Stop; goods: string; note?: string | null; vehicleType: string; expectedTotal: number };
export async function createSameDay(a: CreateInput): Promise<{ ok: true; id: string } | Fail> {
  if (!(await hasFeature(a.orgId, SAME_DAY))) return fail("forbidden", "Same Day Delivery is not available on this account");
  const db = await getDb();
  const again = async () => (await db.select({ id: O.id }).from(O).where(and(eq(O.orgId, a.orgId), eq(O.clientKey, a.clientKey))))[0];
  const dup = await again();
  if (dup) return { ok: true, id: dup.id };
  const ob = await onboardingState(a.orgId);
  if (ob.step !== "active") return fail("forbidden", ACTIVATION_MESSAGE[ob.step]);
  const unsigned = await (await import("@/server/client-agreement")).agreementBookingBlock(a.orgId);
  if (unsigned) return fail("agreement_required", unsigned);
  const gate = await walletGate(a.orgId);
  if (gate.blocked) return fail("insufficient_balance", gate.message);
  if (a.warehouseId) {
    const [w] = await db.select({ id: schema.warehouses.id }).from(schema.warehouses).where(and(eq(schema.warehouses.id, a.warehouseId), eq(schema.warehouses.orgId, a.orgId)));
    if (!w) return fail("invalid", "Choose the pickup address again");
  }
  // the price is asked again at booking: the customer never pays more than the price on the button
  const q = await prices(a);
  if (!q.ok) return q;
  const offer = q.offers.find((v) => v.vehicleType === a.vehicleType);
  if (!offer) return fail("rejected", "This vehicle is no longer free near the pickup. Please check the price again.");
  if (offer.total > a.expectedTotal) return fail("price_changed", `The price is now ${formatINR(offer.total)}. Please check and book again.`, offer.total);

  const live = q.mode === "live";
  const id = newId("sd"), reservationId = live ? newId("res") : null;
  const number = `SD${randomBytes(4).toString("hex").toUpperCase()}`, requestId = randomBytes(16).toString("hex");
  const [wallet] = await db.select({ id: schema.wallets.id }).from(schema.wallets).where(eq(schema.wallets.orgId, a.orgId));
  if (live && !wallet) return fail("insufficient_balance", "Please recharge your wallet first.");
  try {
    await db.transaction(async (tx) => {
      await tx.insert(O).values({ id, orgId: a.orgId, number, clientKey: a.clientKey, requestId, mode: q.mode, status: "creating", city: a.city, warehouseId: a.warehouseId ?? null, vehicleType: offer.vehicleType, vehicleLabel: offer.label,
        pickup: a.pickup, drop: a.drop, goods: a.goods, note: a.note || null, pricing: q.rule, quotedFarePaise: offer.farePaise, costPaise: offer.costPaise, sellPaise: offer.total, reservationId, createdBy: a.userId });
      if (reservationId) await reserve(dbLedgerStore(tx), { walletId: wallet.id, amount: offer.total, reservationId, idempotencyKey: `reserve:${reservationId}`, refType: "same_day", refId: id, memo: `Same Day ${number}` });
    });
  } catch (e) {
    if (e instanceof InsufficientBalanceError) return fail("insufficient_balance", `Your wallet has ${formatINR(Math.max(0, e.available))}. This delivery needs ${formatINR(offer.total)}. Please recharge.`);
    const other = await again(); // the same form was sent twice at the same moment
    if (other) return { ok: true, id: other.id };
    throw e;
  }
  await audit({ actorUserId: a.userId, actorKind: "customer", orgId: a.orgId, action: "same_day.create", targetType: "same_day_order", targetId: id, details: { number, mode: q.mode, vehicle: offer.vehicleType, total: offer.total } });

  const req = { requestId, vehicleType: offer.vehicleType, city: a.city, pickup: a.pickup, drop: a.drop, goods: a.goods, note: a.note || null, reference: `Vishwaship ${number}` };
  let r = await porterCreate(q.conn, req);
  if (!r.ok && r.kind === "unknown") {
    await event(id, "porter_unclear", { code: r.code, message: r.message });
    // Same request id: Porter books it at most once. Only a clear yes counts now — a "no" may just mean the first one worked.
    const second = r.code === "duplicate_request" ? r : await porterCreate(q.conn, req);
    r = second.ok ? second : { ...second, kind: "unknown" };
  }
  if (r.ok) { await markPlaced(id, r.value); return { ok: true, id }; }
  if (r.kind === "unknown") {
    await needsCheck(id, `Porter gave no clear answer (${r.message}). Look for "Vishwaship ${number}" in the Porter dashboard.`);
    return { ok: true, id }; // its page says "being checked": do not book again
  }
  const reason = customerReason(r.code, r.message);
  await markNotBooked(id, reason);
  await event(id, "porter_refused", { code: r.code, message: r.message });
  if (ownerProblem(r.code)) await tellStaff(`Porter refused ${number}: ${r.message}`);
  return fail("rejected", reason);
}

async function needsCheck(id: string, why: string) {
  const db = await getDb();
  const [o] = await db.update(O).set({ status: "checking", attention: why, updatedAt: new Date() }).where(and(eq(O.id, id), eq(O.status, "creating"))).returning({ number: O.number });
  if (o) await tellStaff(`Same Day ${o.number}: check in Porter whether it was booked`);
}

type Tx = Parameters<Parameters<Awaited<ReturnType<typeof getDb>>["transaction"]>[0]>[0];
async function lock(tx: Tx, id: string) {
  const [o] = await tx.select().from(O).where(eq(O.id, id)).for("update");
  if (!o) throw new Error("Same Day order not found");
  const [w] = await tx.select({ id: schema.wallets.id }).from(schema.wallets).where(eq(schema.wallets.orgId, o.orgId));
  return { o, walletId: w?.id ?? "" };
}

/** Porter has the order: the hold becomes the charge, once. */
async function markPlaced(id: string, p: { porterOrderId: string; trackingUrl: string | null; estimatedPickupAt: Date | null }) {
  // written first: whatever happens next, the Porter number is not lost
  await event(id, "booked", { porterOrderId: p.porterOrderId });
  const db = await getDb();
  await db.transaction(async (tx) => {
    const { o, walletId } = await lock(tx, id);
    if (!["creating", "checking"].includes(o.status)) return;
    if (o.reservationId) await settle(dbLedgerStore(tx), { walletId, reservationId: o.reservationId, idempotencyKey: `settle:${o.reservationId}`, refType: "same_day", refId: id, memo: `Same Day delivery ${o.number}` });
    await tx.update(O).set({ status: "open", porterOrderId: p.porterOrderId, trackingUrl: p.trackingUrl, estimatedPickupAt: p.estimatedPickupAt, chargedPaise: o.reservationId ? o.sellPaise : 0, attention: null, error: null, nextPollAt: new Date(Date.now() + POLL_MS), updatedAt: new Date() }).where(eq(O.id, id));
  });
}

/** Porter definitely has no order: the hold goes back to the wallet. */
async function markNotBooked(id: string, reason: string) {
  const db = await getDb();
  await db.transaction(async (tx) => {
    const { o, walletId } = await lock(tx, id);
    if (!["creating", "checking"].includes(o.status)) return;
    if (o.reservationId) await release(dbLedgerStore(tx), { walletId, reservationId: o.reservationId, idempotencyKey: `release:${o.reservationId}`, refType: "same_day", refId: id, memo: `Released: Same Day ${o.number} not booked` });
    await tx.update(O).set({ status: "failed", error: reason, attention: null, fareFinal: true, costPaise: 0, sellPaise: 0, nextPollAt: null, updatedAt: new Date() }).where(eq(O.id, id));
  });
}

/** Moves the wallet to what Porter's final fare really costs. Runs once per order (fare_final), whoever calls it. */
async function settleFinal(id: string, status: "ended" | "cancelled", farePaise: number) {
  const db = await getDb();
  const done = await db.transaction(async (tx) => {
    const { o, walletId } = await lock(tx, id);
    if (o.fareFinal) return null;
    const p = priceFor(farePaise, o.pricing);
    const target = o.mode === "live" ? p.totalPaise : 0, diff = target - o.chargedPaise;
    const common = { walletId, idempotencyKey: `same_day_final:${id}`, refType: "same_day", refId: id };
    if (diff < 0) await credit(dbLedgerStore(tx), { ...common, amount: -diff, kind: "refund_credit", memo: status === "cancelled" ? `Same Day ${o.number} cancelled` : `Same Day ${o.number}: final fare was lower` });
    if (diff > 0) await debit(dbLedgerStore(tx), { ...common, amount: diff, kind: "adjustment_debit", allowNegative: true, memo: `Same Day ${o.number}: final fare was higher` });
    await tx.update(O).set({ status, fareFinal: true, actualFarePaise: farePaise, costPaise: p.costPaise, sellPaise: p.totalPaise, chargedPaise: target, attention: null, nextPollAt: null, updatedAt: new Date() }).where(eq(O.id, id));
    return { o, diff, target };
  });
  if (!done) return;
  await event(id, "fare_final", { farePaise, charged: done.target, difference: done.diff });
  if (status === "cancelled") await tellCustomer(done.o, `Same Day ${done.o.number} was cancelled${done.diff < 0 ? `. ${formatINR(-done.diff)} is back in your wallet` : ""}`);
  else if (done.diff) await tellCustomer(done.o, `Same Day ${done.o.number}: final fare. ${formatINR(Math.abs(done.diff))} ${done.diff < 0 ? "returned to" : "taken from"} your wallet`);
}

/** Porter's own status → our order. Finished orders never go back. */
async function applyTrack(o: SameDayOrder, t: PorterTrack) {
  const db = await getDb();
  const over = t.status === "ended" || t.status === "cancelled";
  const [was] = await db.select({ status: O.status }).from(O).where(eq(O.id, o.id));
  const [now] = await db.update(O).set({
    status: t.status, driver: t.status === "open" ? null : t.driver ?? o.driver, acceptedAt: t.acceptedAt ?? o.acceptedAt, startedAt: t.startedAt ?? o.startedAt,
    ...(t.status === "ended" ? { endedAt: t.endedAt ?? o.endedAt ?? new Date() } : {}), ...(t.status === "cancelled" ? { cancelledAt: o.cancelledAt ?? new Date() } : {}), updatedAt: new Date(),
  }).where(and(eq(O.id, o.id), over ? ne(O.status, "failed") : notInArray(O.status, FINISHED))).returning();
  if (!now) return;
  if (was && was.status !== t.status) {
    await event(o.id, t.status);
    if (t.status === "accepted") await tellCustomer(o, `Same Day ${o.number}: ${t.driver?.name ?? "the driver"} is coming for pickup`);
    if (t.status === "ended") await tellCustomer(o, `Same Day ${o.number} is delivered`);
  }
  if (!over || now.fareFinal) return;
  // cancelled without a fare = nothing to pay; a delivered trip always has one, so wait for it
  const fare = t.actualFarePaise ?? (t.status === "cancelled" ? 0 : null);
  if (fare == null || (t.status === "ended" && fare === 0)) return;
  const odd = t.status === "ended" ? fare < o.quotedFarePaise * 0.2 || fare > o.quotedFarePaise * 3 : fare > o.quotedFarePaise;
  if (odd) return askTeam(o, `Porter's final fare ${formatINR(fare)} is very different from the quoted ${formatINR(o.quotedFarePaise)}. Check it in Porter and enter the right fare.`);
  if (t.status === "cancelled" && fare > 0) await tellStaff(`Same Day ${o.number}: Porter took ${formatINR(fare)} for a cancelled trip`);
  await settleFinal(o.id, t.status as "ended" | "cancelled", fare);
}

/** Puts the order on the team's list with one alert, and stops asking Porter about it. */
async function askTeam(o: SameDayOrder, why: string) {
  const db = await getDb();
  const [n] = await db.update(O).set({ attention: why, nextPollAt: null, updatedAt: new Date() }).where(and(eq(O.id, o.id), or(isNull(O.attention), ne(O.attention, why)))).returning({ id: O.id });
  if (n) await tellStaff(`Same Day ${o.number} needs a check`);
}

/** Every minute: ask Porter about running deliveries (at most once a minute each) and catch bookings cut off half way. */
export async function pollSameDay(limit = 40) {
  const db = await getDb();
  const cut = await db.select({ id: O.id, number: O.number }).from(O).where(and(eq(O.status, "creating"), lt(O.createdAt, new Date(Date.now() - 3 * 60_000)))).limit(20);
  for (const c of cut) await needsCheck(c.id, `The booking was cut off before Porter's answer was saved. Look for "Vishwaship ${c.number}" in the Porter dashboard.`);
  const due = await db.select().from(O).where(and(isNotNull(O.porterOrderId), eq(O.fareFinal, false), isNotNull(O.nextPollAt), lte(O.nextPollAt, new Date()))).orderBy(asc(O.nextPollAt)).limit(limit);
  if (!due.length) return 0;
  const s = await sameDaySettings();
  for (const o of due) {
    const age = Date.now() - +o.createdAt;
    const next = new Date(Date.now() + (age < 3 * 3600_000 ? POLL_MS : 600_000));
    // claim it, so two workers never ask for the same order in the same minute
    const [mine] = await db.update(O).set({ nextPollAt: next, polls: o.polls + 1 }).where(and(eq(O.id, o.id), eq(O.polls, o.polls))).returning({ id: O.id });
    if (!mine) continue;
    try {
      const conn = connFor(s, o.mode);
      const r = conn ? await porterTrack(conn, o.porterOrderId!) : null;
      if (r?.ok) await applyTrack(o, r.value);
    } catch (e) { console.error("[same day poll]", o.id, (e as Error).message); }
    if (age > 48 * 3600_000) {
      const [left] = await db.select({ final: O.fareFinal, attention: O.attention }).from(O).where(eq(O.id, o.id));
      if (left && !left.final && !left.attention) await askTeam(o, "Porter has not closed this trip in 2 days. Check it in Porter and enter the final fare.");
    }
  }
  return due.length;
}

/** Cancel before pickup. The refund follows once Porter confirms what it billed. */
export async function cancelSameDay(a: { orgId: string; id: string; userId: string }): Promise<{ ok: true } | Fail> {
  const db = await getDb();
  const [o] = await db.select().from(O).where(and(eq(O.id, a.id), eq(O.orgId, a.orgId)));
  if (!o) return fail("not_found", "Delivery not found");
  if (o.status === "cancelled") return { ok: true };
  if (!CANCELLABLE.includes(o.status as SameDayStatus) || !o.porterOrderId) return fail("invalid", "This delivery can no longer be cancelled.");
  const conn = connFor(await sameDaySettings(), o.mode);
  if (!conn) return fail("off", "Cancelling is not possible right now. Please contact support.");
  const r = await porterCancel(conn, o.porterOrderId);
  await event(o.id, "cancel_asked", { by: a.userId, ok: r.ok, ...(r.ok ? {} : { message: r.message }) });
  // either way the real state is read at the next round: that is what decides the refund
  await db.update(O).set({ ...(r.ok ? { status: "cancelled", cancelledAt: new Date() } : {}), nextPollAt: new Date(), updatedAt: new Date() })
    .where(and(eq(O.id, o.id), inArray(O.status, CANCELLABLE)));
  await audit({ actorUserId: a.userId, actorKind: "customer", orgId: a.orgId, action: "same_day.cancel", targetType: "same_day_order", targetId: o.id, details: { ok: r.ok } });
  if (r.ok) return { ok: true };
  return r.kind === "unknown" ? fail("checking", "No clear answer yet. Please wait a minute and look at the status before trying again.") : fail("rejected", "It could not be cancelled: the parcel may already be picked up. The status will update in a minute.");
}

/** Status update pushed by Porter. It only speeds things up: money and status always come from asking Porter. */
export async function porterWebhook(body: unknown): Promise<boolean> {
  const b = (body && typeof body === "object" ? body : {}) as { status?: unknown; order_id?: unknown };
  if (typeof b.order_id !== "string" || typeof b.status !== "string" || !/^order_(accepted|start_trip|end_job|reopen|cancel)$/.test(b.status)) return false;
  const db = await getDb();
  const [o] = await db.update(O).set({ nextPollAt: new Date() }).where(and(eq(O.porterOrderId, b.order_id), eq(O.fareFinal, false), isNull(O.attention))).returning({ id: O.id });
  if (o) await event(o.id, `webhook_${b.status}`);
  return !!o;
}

// ---------- our team ----------
/** "Being checked": with Porter's order number it is booked; without one it was not, and the hold is released. */
export async function resolveCheck(a: { id: string; crn: string | null; staffId: string }): Promise<{ ok: boolean; message: string }> {
  const db = await getDb();
  const [o] = await db.select().from(O).where(eq(O.id, a.id));
  if (!o || o.status !== "checking") return { ok: false, message: "This delivery is not waiting for a check" };
  if (a.crn) {
    const crn = a.crn.trim().toUpperCase();
    if (!/^CRN\d{5,20}$/.test(crn)) return { ok: false, message: "Porter's order number looks like CRN123456789" };
    const [used] = await db.select({ number: O.number }).from(O).where(eq(O.porterOrderId, crn));
    if (used) return { ok: false, message: `${crn} already belongs to ${used.number}` };
    const conn = connFor(await sameDaySettings(), o.mode);
    const t = conn ? await porterTrack(conn, crn) : null;
    if (!t?.ok) return { ok: false, message: `Could not find ${crn} in Porter${t ? `: ${t.message}` : ""}` };
    await markPlaced(o.id, { porterOrderId: crn, trackingUrl: null, estimatedPickupAt: null });
  } else await markNotBooked(o.id, "Porter did not take this booking. The amount on hold is back in your wallet.");
  await audit({ actorUserId: a.staffId, actorKind: "staff", orgId: o.orgId, action: "same_day.check_resolved", targetType: "same_day_order", targetId: o.id, details: { crn: a.crn } });
  await tellCustomer(o, a.crn ? `Same Day ${o.number} is booked` : `Same Day ${o.number} was not booked. The amount on hold is back in your wallet`);
  return { ok: true, message: a.crn ? "Linked: the delivery is booked" : "Closed: not booked, money released" };
}

/** Final fare typed by our team when Porter's answer was missing or odd. */
export async function enterFinalFare(a: { id: string; rupees: number; staffId: string }): Promise<{ ok: boolean; message: string }> {
  const db = await getDb();
  const [o] = await db.select().from(O).where(eq(O.id, a.id));
  if (!o || o.fareFinal || !o.porterOrderId || !o.attention) return { ok: false, message: "This delivery does not need a fare" };
  const fare = Math.round(a.rupees * 100), cancelled = o.status === "cancelled";
  if (!Number.isSafeInteger(fare) || fare < (cancelled ? 0 : MIN_FARE) || fare > 50_000_00) return { ok: false, message: "Enter Porter's final fare in rupees" };
  await settleFinal(o.id, cancelled ? "cancelled" : "ended", fare);
  await audit({ actorUserId: a.staffId, actorKind: "staff", orgId: o.orgId, action: "same_day.fare_entered", targetType: "same_day_order", targetId: o.id, details: { farePaise: fare } });
  return { ok: true, message: "Final fare saved and the wallet corrected" };
}

// ---------- lists ----------
export async function listSameDay(orgId: string, limit = 100) {
  return (await getDb()).select().from(O).where(eq(O.orgId, orgId)).orderBy(desc(O.createdAt)).limit(limit);
}
export async function getSameDay(orgId: string, id: string) {
  return (await (await getDb()).select().from(O).where(and(eq(O.id, id), eq(O.orgId, orgId))))[0] ?? null;
}
export async function sameDayBoard(limit = 200) {
  const db = await getDb();
  return db.select({ o: O, customer: schema.orgs.businessName }).from(O).innerJoin(schema.orgs, eq(schema.orgs.id, O.orgId)).orderBy(sql`(${O.attention} is null)`, desc(O.createdAt)).limit(limit);
}
/** The map pin used last time for each saved pickup address, so it is set only once. */
export async function lastPins(orgId: string): Promise<Record<string, { lat: number; lng: number; city: string }>> {
  const rows = await (await getDb()).select({ w: O.warehouseId, p: O.pickup, city: O.city }).from(O).where(and(eq(O.orgId, orgId), isNotNull(O.warehouseId), ne(O.status, "failed"))).orderBy(desc(O.createdAt)).limit(500);
  return Object.fromEntries(rows.reverse().map((r) => [r.w!, { lat: r.p.lat, lng: r.p.lng, city: r.city }]));
}
