import "server-only";
import { and, eq, gte, inArray, notInArray, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { nextPickupDate, registerWarehouseAt } from "@/server/carriers/automation";
import { hideProviders } from "@/server/customer-safe";
import { sellsBelowCost } from "@/server/pricing/engine";
import { getQuotes, quotesByIds, sameService } from "@/server/quotes/service";
import { presentOffer } from "@/server/quotes/present";
import type { QuoteRequest } from "@/server/providers/types";
import { newId } from "@/server/util/ids";
import { carrierKey } from "@/lib/carrier-key";
import { formatINR } from "@/lib/money";
import { byCustomerPrice } from "@/lib/offer-order";
import { canAskNow, istClock, MAX_ASKS, pickupDueAt, type GuaranteeStatus, type PickupScore } from "@/lib/pickup-guarantee";
import { orderRov } from "@/lib/secure";
import type { PlanKey } from "@/lib/plans";

/**
 * Pickup Guarantee (owner 2026-12-17), only for accounts with the module "pickup_guarantee".
 *
 * A courier sometimes never comes, and a complaint takes 2–4 days. So: from 6 PM on the pickup day a parcel without a
 * pickup scan is asked about ("did the courier come?"). "No" → the old booking is cancelled, its charge goes back to the
 * wallet, and the backup courier is booked with a new label. One AWB exists at a time: two live bookings for one parcel
 * would mean two labels and two riders.
 *
 * Money: no fee of its own. The customer pays the backup courier's normal price from the wallet, never more than the
 * amount they approved, and the old booking is not touched until the price, the courier and the wallet are all checked.
 * Nothing is ever switched without the customer's "No": a parcel can be collected while its scan is still late.
 */
const PRE_PICKUP = ["booked", "pickup_pending"];
/** The sender takes the parcel to the post office: there is no pickup to miss. */
const DROP_OFF = ["indiapost"];
const LOOK_BACK_DAYS = 15;
const CHECKS_PER_RUN = 12;
const STUCK_MS = 10 * 60_000;

type Ship = typeof schema.shipments.$inferSelect;
type Order = typeof schema.orders.$inferSelect;
type Row = typeof schema.pickupGuarantees.$inferSelect;
type PricedQuote = { providerQuoteRef?: string; carrierName?: string; pending?: string; plan?: PlanKey; payer?: { sender: number }; costPreTax?: number; sellingSubtotal?: number };

const href = (orderId: string) => `/portal/orders/${orderId}/`;
const waiting = (s: Ship) => s.bookingStatus === "confirmed" && PRE_PICKUP.includes(s.status);
export const shipmentDueAt = (s: Pick<Ship, "pickupDate" | "createdAt">) =>
  pickupDueAt(s.pickupDate ? istClock(s.pickupDate).toISOString().slice(0, 10) : nextPickupDate(s.createdAt));

async function tellCustomer(orgId: string, title: string, link: string) {
  await (await getDb()).insert(schema.inAppAlerts).values({ id: newId("al"), orgId, kind: "tracking", title: title.slice(0, 250), href: link });
}
async function tellTeam(title: string) {
  await (await getDb()).insert(schema.staffAlerts).values({ id: newId("sal"), kind: "pickup_missed", title: title.slice(0, 200), href: "/admin/callbacks/", perm: "shipments.read" });
}
async function setRow(id: string, v: Partial<Row>) {
  await (await getDb()).update(schema.pickupGuarantees).set({ ...v, updatedAt: new Date() }).where(eq(schema.pickupGuarantees.id, id));
}

/** The order with its live shipment (the newest one that was not cancelled). */
async function load(orgId: string, orderId: string) {
  const db = await getDb();
  const [order] = await db.select().from(schema.orders).where(and(eq(schema.orders.id, orderId), eq(schema.orders.orgId, orgId)));
  if (!order) return null;
  const ships = await db.select().from(schema.shipments).where(and(eq(schema.shipments.orderId, orderId), notInArray(schema.shipments.bookingStatus, ["cancelled", "failed"])));
  const ship = ships.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  return ship ? { order, ship } : null;
}

async function rowFor(s: Ship): Promise<Row> {
  const db = await getDb();
  const G = schema.pickupGuarantees;
  const [have] = await db.select().from(G).where(eq(G.shipmentId, s.id));
  if (have) return have;
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(G).where(and(eq(G.orderId, s.orderId), eq(G.status, "switched")));
  await db.insert(G).values({ id: newId("pg"), orgId: s.orgId, orderId: s.orderId, shipmentId: s.id, attempt: Number(n) + 1 }).onConflictDoNothing();
  const [made] = await db.select().from(G).where(eq(G.shipmentId, s.id));
  return made;
}

async function requestOf(order: Order): Promise<QuoteRequest | null> {
  const db = await getDb();
  const [wh] = order.warehouseId ? await db.select().from(schema.warehouses).where(eq(schema.warehouses.id, order.warehouseId)) : [];
  if (!wh) return null;
  const pk = await db.select().from(schema.packages).where(eq(schema.packages.orderId, order.id));
  return {
    mode: order.mode as "B2C" | "B2B", originPincode: wh.pincode, destinationPincode: (order.consignee as { pincode: string }).pincode, paymentType: order.paymentType as QuoteRequest["paymentType"],
    codAmount: order.codAmountPaise, declaredValue: order.declaredValuePaise, direction: order.direction as "forward" | "reverse", rov: orderRov(order),
    packages: pk.map((p) => ({ count: p.count, lengthMm: p.lengthMm, breadthMm: p.breadthMm, heightMm: p.heightMm, actualWeightGrams: p.actualWeightGrams })),
  };
}

/** The plan (Bronze / Silver / Gold) of the first booking: the backup courier is priced on the same one. */
async function planOf(s: Ship) {
  const [q] = await quotesByIds([s.quoteId]);
  return (q?.priced as PricedQuote | undefined)?.plan;
}

const MIN_HISTORY = 5;
/**
 * Pickups done by each courier at a PICKUP PIN in the last 90 days (all accounts together, no names), else for its
 * 3-digit area. A shipment the Pickup Guarantee had to move to another courier counts as a missed pickup.
 */
export async function pickupScores(pin: string): Promise<Record<string, PickupScore>> {
  if (!/^[1-9]\d{5}$/.test(pin)) return {};
  const db = await getDb();
  const r = await db.execute(sql`
    select s.carrier_code as code, (coalesce(o.pickup_snapshot->>'pincode', w.pincode) = ${pin}) as same_pin,
      count(*) filter (where g.id is not null or s.status not in ('booked','pickup_pending') or s.created_at < now() - interval '2 days')::int as due,
      count(*) filter (where g.id is null and s.status not in ('booked','pickup_pending'))::int as picked
    from shipments s join orders o on o.id = s.order_id left join warehouses w on w.id = o.warehouse_id
      left join pickup_guarantees g on g.shipment_id = s.id and g.status = 'switched'
    where o.direction = 'forward' and s.created_at > now() - interval '90 days'
      and (s.booking_status = 'confirmed' or g.id is not null) and (s.status <> 'cancelled' or g.id is not null)
      and left(coalesce(o.pickup_snapshot->>'pincode', w.pincode), 3) = ${pin.slice(0, 3)}
    group by 1, 2`);
  const rows = ((r as unknown as { rows?: unknown[] }).rows ?? r) as Array<{ code: string; same_pin: boolean; due: number; picked: number }>;
  const sum = new Map<string, { pin: [number, number]; area: [number, number] }>();
  for (const x of rows) {
    const k = carrierKey(x.code), v = sum.get(k) ?? { pin: [0, 0], area: [0, 0] };
    v.area[0] += Number(x.due); v.area[1] += Number(x.picked);
    if (x.same_pin) { v.pin[0] += Number(x.due); v.pin[1] += Number(x.picked); }
    sum.set(k, v);
  }
  return Object.fromEntries([...sum].map(([k, v]) => {
    const scope = v.pin[0] >= MIN_HISTORY ? "pin" as const : "area" as const;
    const [due, picked] = v[scope];
    return [k, { due, picked, scope, pct: due >= MIN_HISTORY ? Math.round((picked * 100) / due) : null }];
  }));
}

export type GuaranteeView = {
  orderId: string; orderNumber: string; shipmentId: string; awb: string | null; courier: string; status: GuaranteeStatus; attempt: number;
  /** the pickup day is over (6 PM) and there is no pickup scan */
  missed: boolean; dueAt: string; paidPaise: number; backup: { name: string; maxPaise: number } | null; note: string | null;
};

const view = (o: Order, s: Ship, g: Row | null, now: Date): GuaranteeView => ({
  orderId: o.id, orderNumber: o.orderNumber, shipmentId: s.id, awb: s.awb, courier: s.carrierName, status: (g?.status ?? "watch") as GuaranteeStatus, attempt: g?.attempt ?? 1,
  missed: shipmentDueAt(s) <= now, dueAt: shipmentDueAt(s).toISOString(), paidPaise: s.sellPaise,
  backup: g?.backupQuoteId && g.backupName && g.backupMaxPaise != null ? { name: g.backupName, maxPaise: g.backupMaxPaise } : null, note: g?.note ?? null,
});

/** The card on the order page; null when the account, the order or the courier has no Pickup Guarantee. */
export async function guaranteeFor(orgId: string, orderId: string, now = new Date()): Promise<GuaranteeView | null> {
  if (!(await hasFeature(orgId, "pickup_guarantee"))) return null;
  const x = await load(orgId, orderId);
  if (!x || x.order.direction !== "forward" || !waiting(x.ship) || DROP_OFF.includes(x.ship.provider)) return null;
  const [g] = await (await getDb()).select().from(schema.pickupGuarantees).where(eq(schema.pickupGuarantees.shipmentId, x.ship.id));
  return view(x.order, x.ship, g ?? null, now);
}

/** Every parcel of the account whose question is open (the pickup-check page and the banner). */
export async function openQuestions(orgId: string, now = new Date()): Promise<GuaranteeView[]> {
  const db = await getDb();
  const G = schema.pickupGuarantees;
  const rows = await db.select({ g: G, s: schema.shipments, o: schema.orders }).from(G)
    .innerJoin(schema.shipments, eq(schema.shipments.id, G.shipmentId)).innerJoin(schema.orders, eq(schema.orders.id, G.orderId))
    .where(and(eq(G.orgId, orgId), eq(G.status, "asked"), eq(schema.shipments.bookingStatus, "confirmed"), inArray(schema.shipments.status, PRE_PICKUP))).orderBy(G.askedAt).limit(50);
  return rows.map((r) => view(r.o, r.s, r.g, now));
}

/** Other couriers for this order, cheapest first, each with its pickup record at this pickup PIN. */
export async function backupOffers(orgId: string, orderId: string) {
  const x = (await guaranteeFor(orgId, orderId)) && (await load(orgId, orderId));
  if (!x) return null;
  const req = await requestOf(x.order);
  if (!req) return null;
  const plan = await planOf(x.ship);
  const [{ offers }, scores] = await Promise.all([getQuotes(req, orgId, plan ? { plan } : {}), pickupScores(req.originPincode)]);
  const now = carrierKey(x.ship.carrierCode);
  return offers.filter((o) => carrierKey(o.carrierCode) !== now && !o.pending && !DROP_OFF.includes(o.provider)).sort(byCustomerPrice).map((o) => {
    const p = presentOffer(o);
    return { quoteId: p.quoteId, carrierCode: p.carrierCode, carrierName: p.carrierName, serviceName: p.serviceName, etaDays: p.etaDays ?? null, total: p.total, warning: p.warning, pickup: scores[carrierKey(o.carrierCode)] ?? null };
  });
}

export type GuaranteeResult =
  | { ok: true; state: "saved" | "picked" | "choose" | "switched"; message: string; awb?: string | null }
  | { ok: false; code: "not_found" | "not_yet" | "busy" | "unavailable" | "price_changed" | "balance" | "team" | "rebook" | "agreement_required"; message: string; newQuoteId?: string; newTotal?: number; needPaise?: number };

const NOT_FOUND: GuaranteeResult = { ok: false, code: "not_found", message: "This shipment is not waiting for a pickup any more" };

/** The customer picks a backup courier and agrees to its price (nothing is booked or charged now). */
export async function saveBackup(a: { orgId: string; orderId: string; quoteId: string; userId: string; staff?: boolean }): Promise<GuaranteeResult> {
  if (!(await guaranteeFor(a.orgId, a.orderId))) return NOT_FOUND;
  const x = (await load(a.orgId, a.orderId))!;
  const [q] = await (await getDb()).select().from(schema.quotes).where(and(eq(schema.quotes.id, a.quoteId), eq(schema.quotes.orgId, a.orgId)));
  if (!q || carrierKey(q.carrierCode) === carrierKey(x.ship.carrierCode)) return { ok: false, code: "unavailable", message: "Choose a different courier as the backup" };
  const g = await rowFor(x.ship);
  if (["switching", "switched"].includes(g.status)) return { ok: false, code: "busy", message: "The courier is being changed right now" };
  const name = (q.priced as PricedQuote).carrierName ?? q.serviceName;
  await setRow(g.id, { backupQuoteId: q.id, backupName: name, backupMaxPaise: q.totalPaise, approvedBy: a.userId, approvedAt: new Date() });
  await audit({ actorUserId: a.userId, actorKind: a.staff ? "staff" : "customer", orgId: a.orgId, action: "pickup_guarantee.backup", targetType: "shipment", targetId: x.ship.id, details: { quoteId: q.id, name, maxPaise: q.totalPaise } });
  return { ok: true, state: "saved", message: `${name} is your backup courier, up to ${formatINR(q.totalPaise)}. You pay only if we have to change the courier.` };
}

/** "Did the courier collect your parcel?" — yes: we stop asking; no: the backup courier takes over, or the customer chooses one. */
export async function answerPickup(a: { orgId: string; orderId: string; picked: boolean; userId: string; staff?: boolean }, now = new Date()): Promise<GuaranteeResult> {
  const v = await guaranteeFor(a.orgId, a.orderId, now);
  if (!v) return NOT_FOUND;
  const x = (await load(a.orgId, a.orderId))!;
  const g = await rowFor(x.ship);
  if (["switching", "switched"].includes(g.status)) return { ok: false, code: "busy", message: "The courier is being changed right now" };
  if (!a.picked && !v.missed) return { ok: false, code: "not_yet", message: "The courier still has time today. If nobody comes by 6 PM, tell us here and we will change the courier." };
  await setRow(g.id, { answer: a.picked ? "picked" : "not_picked", answeredAt: now, ...(a.picked ? { status: "picked_said" } : {}) });
  await audit({ actorUserId: a.userId, actorKind: a.staff ? "staff" : "customer", orgId: a.orgId, action: "pickup_guarantee.answer", targetType: "shipment", targetId: x.ship.id, details: { picked: a.picked } });
  if (a.picked) return { ok: true, state: "picked", message: "Thank you. Tracking will update after the courier's first scan." };
  if (g.backupQuoteId && g.backupMaxPaise != null) return switchCourier({ orgId: a.orgId, orderId: a.orderId, quoteId: g.backupQuoteId, maxPaise: g.backupMaxPaise, userId: a.userId, staff: a.staff }, now);
  return { ok: true, state: "choose", message: "Sorry about that. Choose another courier and we will change it right away." };
}

/**
 * Cancel the courier that did not come and book the chosen one. Everything that can be checked is checked first; only
 * then is the old booking cancelled. If the courier refuses to cancel, nothing changes and our team takes over.
 */
export async function switchCourier(a: { orgId: string; orderId: string; quoteId: string; maxPaise: number; userId: string; staff?: boolean }, now = new Date()): Promise<GuaranteeResult> {
  const db = await getDb();
  const v = await guaranteeFor(a.orgId, a.orderId, now);
  if (!v) return NOT_FOUND;
  if (!v.missed) return { ok: false, code: "not_yet", message: "The courier still has time today. You can change the courier after 6 PM if nobody comes." };
  // before the old booking is cancelled: without the agreement the new one could not be booked
  const unsigned = await (await import("@/server/client-agreement")).agreementBookingBlock(a.orgId);
  if (unsigned) return { ok: false, code: "agreement_required", message: unsigned };
  let x = (await load(a.orgId, a.orderId))!;

  // a late scan: the parcel may have been collected after all
  await (await import("@/server/tracking/service")).refreshFromCarrier(x.ship.id).catch(() => null);
  x = (await load(a.orgId, a.orderId))!;
  const g = await rowFor(x.ship);
  if (!waiting(x.ship)) {
    await setRow(g.id, { status: "done" });
    return { ok: true, state: "picked", message: `${x.ship.carrierName} has just updated this shipment: ${x.ship.status.replace(/_/g, " ")}. The courier was not changed.` };
  }

  // the chosen courier must still take this parcel, at no more than the approved price
  const [q] = await db.select().from(schema.quotes).where(and(eq(schema.quotes.id, a.quoteId), eq(schema.quotes.orgId, a.orgId)));
  const req = await requestOf(x.order);
  if (!q?.providerAccountId || !req || carrierKey(q.carrierCode) === carrierKey(x.ship.carrierCode)) return { ok: false, code: "unavailable", message: "Choose a different courier" };
  const chosen = q.priced as PricedQuote;
  const { offers } = await getQuotes(req, a.orgId, { onlyAccountId: q.providerAccountId, ...(chosen.plan ? { plan: chosen.plan } : {}) });
  const fresh = (await quotesByIds(offers.map((o) => o.quoteId))).find((r) => sameService(
    { carrierCode: q.carrierCode, serviceName: q.serviceName, providerQuoteRef: chosen.providerQuoteRef },
    { carrierCode: r.carrierCode, serviceName: r.serviceName, providerQuoteRef: (r.priced as PricedQuote).providerQuoteRef }));
  const price = fresh?.priced as PricedQuote | undefined;
  const name = price?.carrierName ?? chosen.carrierName ?? q.serviceName;
  if (!fresh || !price || price.pending || sellsBelowCost(price)) return { ok: false, code: "unavailable", message: `${name} cannot take this parcel right now. Choose another courier.` };
  if (fresh.totalPaise > a.maxPaise) return { ok: false, code: "price_changed", message: `${name} now costs ${formatINR(fresh.totalPaise)} instead of ${formatINR(a.maxPaise)}.`, newQuoteId: fresh.id, newTotal: fresh.totalPaise };

  // the refund of the old booking counts, because it comes back before the new charge
  const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, a.orgId));
  const pay = price.payer?.sender ?? fresh.totalPaise;
  const free = (w?.postedPaise ?? 0) - (w?.reservedPaise ?? 0) + x.ship.sellPaise;
  if (free < pay) return { ok: false, code: "balance", message: `Your wallet needs ${formatINR(pay - free)} more to change to ${name}. Your present booking is not cancelled.`, needPaise: pay - free };

  // the new courier must accept this pickup address before the old booking is given up
  const [acct] = await db.select().from(schema.providerAccounts).where(eq(schema.providerAccounts.id, q.providerAccountId));
  const [wh] = x.order.warehouseId ? await db.select().from(schema.warehouses).where(eq(schema.warehouses.id, x.order.warehouseId)) : [];
  const reg = acct && wh ? await registerWarehouseAt(wh, acct) : null;
  if (!reg?.ok) return { ok: false, code: "unavailable", message: `${name} did not accept this pickup address. Choose another courier.` };

  // one switch at a time, whatever the number of clicks
  const G = schema.pickupGuarantees;
  const claimed = await db.update(G).set({ status: "switching", switchingAt: now, answer: "not_picked", answeredAt: g.answeredAt ?? now, updatedAt: new Date() })
    .where(and(eq(G.id, g.id), notInArray(G.status, ["switching", "switched"]))).returning({ id: G.id });
  if (!claimed.length) return { ok: false, code: "busy", message: "The courier is being changed right now" };

  const old = x.ship;
  const { cancelOrder } = await import("@/server/shipments/cancel");
  const c = await cancelOrder({ orgId: a.orgId, orderId: a.orderId, actorUserId: a.userId, actorKind: a.staff ? "staff" : "customer", reason: "Pickup Guarantee: courier did not come, moved to another courier", notifyBuyer: false });
  if (!c.ok) {
    await setRow(g.id, { status: "needs_team", note: c.message.slice(0, 300), teamAlertedAt: new Date() });
    await tellTeam(`Pickup missed ${x.order.orderNumber} (${old.carrierName}): the courier did not cancel, please call. ${c.message}`);
    return { ok: false, code: "team", message: `${old.carrierName} did not accept the cancellation, so your booking is unchanged. Our team has been told and will take it up.` };
  }
  await db.update(schema.orders).set({ status: "ready" }).where(and(eq(schema.orders.id, a.orderId), eq(schema.orders.status, "cancelled")));

  const { bookOrder } = await import("@/server/booking/service");
  const b = await bookOrder({ orgId: a.orgId, orderId: a.orderId, quoteId: fresh.id, actorUserId: a.userId });
  await audit({ actorUserId: a.userId, actorKind: a.staff ? "staff" : "customer", orgId: a.orgId, action: b.ok ? "pickup_guarantee.switched" : "pickup_guarantee.rebook_failed", targetType: "order", targetId: a.orderId,
    details: { from: old.carrierName, oldAwb: old.awb, to: name, refundedPaise: c.refundedPaise, paidPaise: pay, ...(b.ok ? { shipmentId: b.shipmentId, awb: b.awb } : { code: b.code, message: b.message }) } });
  if (!b.ok) {
    const checking = b.code === "ambiguous"; // the booking job asks the courier and finishes or releases it by itself
    await setRow(g.id, { status: "needs_choice", note: b.message.slice(0, 300), teamAlertedAt: new Date() });
    await tellTeam(`Pickup missed ${x.order.orderNumber}: ${old.carrierName} cancelled but ${name} was not booked. ${b.message}`);
    const message = checking ? `${old.carrierName} is cancelled. ${name} has not confirmed yet; we are checking with them.`
      : `${old.carrierName} is cancelled and ${formatINR(c.refundedPaise)} is back in your wallet, but ${name} could not be booked: ${hideProviders(b.message)} Please choose another courier on this order.`;
    await tellCustomer(a.orgId, `${x.order.orderNumber}: ${message}`, href(a.orderId));
    return { ok: false, code: "rebook", message };
  }
  await setRow(g.id, { status: "switched", newShipmentId: b.shipmentId, note: null });
  const [made] = await db.select().from(schema.shipments).where(eq(schema.shipments.id, b.shipmentId));
  if (made) await rowFor(made);
  const diff = pay - c.refundedPaise;
  const money = diff > 0 ? `${formatINR(diff)} extra was charged` : diff < 0 ? `${formatINR(-diff)} came back to your wallet` : "The price is the same";
  const message = `Courier changed from ${old.carrierName} to ${name}${b.awb ? ` (AWB ${b.awb})` : ""}. ${money}. Remove the old label and paste the new one before pickup.`;
  await tellCustomer(a.orgId, `${x.order.orderNumber}: ${message}`, href(a.orderId));
  return { ok: true, state: "switched", message, awb: b.awb };
}

/** Bell (and app push), email, and WhatsApp once Meta has approved the template. A failed message never stops the others. */
async function ask(orgId: string, list: GuaranteeView[]) {
  const db = await getDb();
  const one = list[0];
  const title = list.length === 1 ? `Did ${one.courier} collect your parcel ${one.orderNumber}? Tap to answer; if not, we will change the courier.`
    : `Did the courier collect your ${list.length} parcels? Tap to answer; if not, we will change the courier.`;
  await tellCustomer(orgId, title, "/portal/pickup-check/");
  try {
    const { clientEmail } = await import("@/server/client-email");
    const to = await clientEmail(orgId);
    if (to) {
      const [org] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, orgId));
      const { sendEmail } = await import("@/server/email/service");
      await sendEmail({ event: "pickup_check", to, toKind: "client", orgId, dedupeKey: `pickup_check:${istClock(new Date()).toISOString().slice(0, 10)}:${list.map((l) => l.shipmentId).sort().join(",")}`.slice(0, 250),
        vars: { customer_name: org?.name ?? "", shipment_list: list.map((l) => `• ${l.orderNumber}: ${l.courier}${l.awb ? `, AWB ${l.awb}` : ""}`).join("\n"), tracking_link: `${(process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "")}/portal/pickup-check/` } });
    }
  } catch (e) { console.error("[pickup check email]", (e as Error).message); }
  try {
    const [lead] = await db.select({ id: schema.crmLeads.id }).from(schema.crmLeads).where(eq(schema.crmLeads.orgId, orgId)).limit(1);
    if (lead) {
      const { CRM_EXTRA_TEMPLATES } = await import("@/server/crm/onboarding-wa");
      const r = await (await import("@/server/crm/whatsapp")).sendTemplate(lead.id, CRM_EXTRA_TEMPLATES.pickupCheck.name, "");
      if (!r.ok) console.warn("[pickup check whatsapp]", r.message);
    }
  } catch (e) { console.error("[pickup check whatsapp]", (e as Error).message); }
}

/** Every 10 minutes: close finished rows, then ask about parcels whose pickup day ended without a pickup scan. */
export async function sweepPickups(now = new Date()) {
  const db = await getDb();
  const G = schema.pickupGuarantees, S = schema.shipments;
  const out = { asked: 0, done: 0, team: 0 };
  const closed = await db.update(G).set({ status: "done", updatedAt: new Date() }).where(and(inArray(G.status, ["watch", "asked", "picked_said", "needs_team"]),
    sql`exists (select 1 from shipments s where s.id = ${G.shipmentId} and (s.booking_status <> 'confirmed' or s.status not in ('booked', 'pickup_pending')))`)).returning({ id: G.id });
  out.done = closed.length;
  // a switch cut off half-way (server restart): a person must look at it
  for (const g of await db.select({ g: G, n: schema.orders.orderNumber }).from(G).innerJoin(schema.orders, eq(schema.orders.id, G.orderId)).where(eq(G.status, "switching"))) {
    if (now.getTime() - (g.g.switchingAt?.getTime() ?? 0) < STUCK_MS) continue;
    await setRow(g.g.id, { status: "needs_team", note: "The courier change did not finish", teamAlertedAt: new Date() });
    await tellTeam(`Pickup missed ${g.n}: the courier change stopped half-way. Check the booking and the wallet.`);
    out.team++;
  }
  if (!canAskNow(now)) return out;

  const rows = await db.select({ s: S, o: schema.orders }).from(S).innerJoin(schema.orders, eq(schema.orders.id, S.orderId))
    .where(and(eq(S.bookingStatus, "confirmed"), inArray(S.status, PRE_PICKUP), eq(schema.orders.direction, "forward"), notInArray(S.provider, DROP_OFF), gte(S.createdAt, new Date(now.getTime() - LOOK_BACK_DAYS * 86400_000)))).orderBy(S.createdAt);
  const on = new Map<string, boolean>();
  const questions = new Map<string, GuaranteeView[]>();
  const today = istClock(now).toISOString().slice(0, 10);
  let checks = 0;
  for (const { s, o } of rows) {
    if (shipmentDueAt(s) > now) continue;
    if (!on.has(s.orgId)) on.set(s.orgId, await hasFeature(s.orgId, "pickup_guarantee"));
    if (!on.get(s.orgId)) continue;
    const g = await rowFor(s);
    if (g.status === "picked_said") {
      // collected, says the customer, but no scan a day later: the parcel may be lost between rider and hub
      if (!g.teamAlertedAt && g.answeredAt && now.getTime() - g.answeredAt.getTime() > 86400_000) {
        await setRow(g.id, { teamAlertedAt: new Date() });
        await tellTeam(`${o.orderNumber} (${s.carrierName}, AWB ${s.awb ?? "-"}): the customer says it was collected, but there is no scan for a day. Please ask the courier.`);
        out.team++;
      }
      continue;
    }
    if (!["watch", "asked"].includes(g.status) || g.asks >= MAX_ASKS) continue;
    if (g.askedAt && istClock(g.askedAt).toISOString().slice(0, 10) === today) continue;
    if (checks++ >= CHECKS_PER_RUN) break; // the rest in the next run
    await (await import("@/server/tracking/service")).refreshFromCarrier(s.id).catch(() => null);
    const [cur] = await db.select().from(S).where(eq(S.id, s.id));
    if (!cur || !waiting(cur)) { await setRow(g.id, { status: "done" }); out.done++; continue; }
    const asks = g.asks + 1;
    const escalate = !g.teamAlertedAt && (asks >= 2 || g.attempt >= 2);
    const claimed = await db.update(G).set({ status: "asked", asks, askedAt: now, updatedAt: new Date(), ...(escalate ? { teamAlertedAt: new Date() } : {}) })
      .where(and(eq(G.id, g.id), eq(G.asks, g.asks), inArray(G.status, ["watch", "asked"]))).returning();
    if (!claimed.length) continue;
    if (escalate) {
      await tellTeam(g.attempt >= 2 ? `${o.orderNumber}: the backup courier ${s.carrierName} did not come either. Please call the customer and the courier.` : `${o.orderNumber} (${s.carrierName}): still not collected and the customer has not answered. Please call them.`);
      out.team++;
    }
    questions.set(s.orgId, [...(questions.get(s.orgId) ?? []), view(o, cur, claimed[0], now)]);
    out.asked++;
  }
  for (const [orgId, list] of questions) await ask(orgId, list);
  return out;
}

/** Admin: parcels that need a person, and what happened lately. */
export async function guaranteeBoard() {
  const db = await getDb();
  const G = schema.pickupGuarantees;
  const rows = await db.select({ g: G, orderNumber: schema.orders.orderNumber, customer: schema.orgs.businessName, courier: schema.shipments.carrierName, awb: schema.shipments.awb }).from(G)
    .innerJoin(schema.orders, eq(schema.orders.id, G.orderId)).innerJoin(schema.orgs, eq(schema.orgs.id, G.orgId)).innerJoin(schema.shipments, eq(schema.shipments.id, G.shipmentId))
    .where(inArray(G.status, ["asked", "picked_said", "switching", "switched", "needs_choice", "needs_team"])).orderBy(sql`${G.updatedAt} desc`).limit(100);
  return rows.map((r) => ({ ...r, g: { ...r.g, status: r.g.status as GuaranteeStatus } }));
}
