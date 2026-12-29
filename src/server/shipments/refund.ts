import "server-only";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { withLedger } from "@/server/ledger/db-store";
import { credit } from "@/server/ledger/wallet";
import { formatINR } from "@/lib/money";
import { newId } from "@/server/util/ids";

/**
 * One cancelled parcel = one refund and one closed booking (owner rule 2026-12-25).
 *
 * Four Ekkam parcels were refunded with a wallet adjustment. That entry was not tied to the shipment, so the booking
 * stayed open: the monthly GST invoice would have billed it, and closing it later would have refunded it a second time.
 *   - A refund staff posted by hand counts: only what is still missing is credited.
 *   - Cancelled and refunded, booking still open → closed here, every 10 minutes.
 *   - Cancelled but not refunded, or refunded but not cancelled → our software presses Cancel at the courier partner and
 *     keeps asking (cancel.ts); the refund follows by itself on proof. No work for the team (owner 2026-12-25).
 */
type Ship = Pick<typeof schema.shipments.$inferSelect, "id" | "awb" | "sellPaise" | "createdAt">;
const L = schema.ledgerEntries;

/** Does this wallet note say that THIS shipment was cancelled? By AWB, or by order number when it names no other AWB. */
export function namesCancelled(memo: string, awb: string | null, orderNumber: string): boolean {
  if (!/cancel/i.test(memo)) return false;
  const words = memo.toUpperCase().split(/[^A-Z0-9]+/);
  if (awb && words.includes(awb.toUpperCase())) return true;
  return words.includes(orderNumber.toUpperCase()) && !words.some((w) => w !== orderNumber.toUpperCase() && /^[A-Z]{0,5}\d{8,}[A-Z]{0,3}$/.test(w));
}

/** What staff already gave back by hand for this cancelled shipment (a debit that took it back counts against it). */
export async function handRefundPaise(walletId: string, ship: Ship, orderNumber: string): Promise<number> {
  const rows = await (await getDb()).select({ paise: L.amountPaise, memo: L.memo }).from(L)
    .where(and(eq(L.walletId, walletId), eq(L.refType, "staff"), inArray(L.kind, ["adjustment_credit", "adjustment_debit"]), gte(L.createdAt, ship.createdAt), sql`${L.memo} ilike '%cancel%'`));
  return Math.max(0, rows.filter((r) => namesCancelled(r.memo ?? "", ship.awb, orderNumber)).reduce((t, r) => t + r.paise, 0));
}

/** Shipping charge the wallet really paid for this shipment. */
export async function freightTakenPaise(shipmentId: string): Promise<number> {
  const S = schema.shipments;
  const [r] = await (await getDb()).select({ p: sql<string>`coalesce(sum(-${L.amountPaise}), 0)` }).from(L).innerJoin(S, eq(S.id, shipmentId))
    .where(and(eq(L.kind, "reserve_settle"), sql`(${L.refId} = ${S.id} or ${L.reservationId} = ${S.reservationId})`));
  return Number(r?.p ?? 0);
}

/** The only way a cancelled shipment is refunded. Returns what was credited now (0 = it was already refunded). */
export async function refundCancelledShipment(orgId: string, ship: Ship, orderNumber: string, memo = "Refund: shipment cancelled"): Promise<number> {
  const [w] = await (await getDb()).select({ id: schema.wallets.id }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  if (!w || ship.sellPaise <= 0) return 0;
  // never more than the wallet paid: a shipment whose charge was never taken gets nothing "back" (2026-12-29)
  const paid = Math.min(ship.sellPaise, await freightTakenPaise(ship.id));
  const due = paid - (await handRefundPaise(w.id, ship, orderNumber));
  if (due <= 0) return 0;
  const r = await withLedger((s) => credit(s, { walletId: w.id, amount: due, kind: "refund_credit", idempotencyKey: `refund:cancel:${ship.id}`, refType: "shipment", refId: ship.id, memo: `${memo}${ship.awb ? ` · ${ship.awb}` : ""}` }));
  return r.replayed ? 0 : due;
}

/** Shipments shown as cancelled whose booking is still open. */
export async function openCancelled() {
  const S = schema.shipments;
  return (await getDb()).select({ s: S, o: schema.orders, org: schema.orgs.businessName }).from(S)
    .innerJoin(schema.orders, eq(schema.orders.id, S.orderId)).innerJoin(schema.orgs, eq(schema.orgs.id, S.orgId))
    .where(and(eq(S.status, "cancelled"), eq(S.bookingStatus, "confirmed"))).orderBy(S.createdAt).limit(200);
}

/** Press Cancel at the courier partner for them; a refusal is asked again by the job shipment.cancel. */
async function pressCancel(s: typeof schema.shipments.$inferSelect, o: typeof schema.orders.$inferSelect, reason: string) {
  if ((o.meta as { cancelRequest?: unknown } | null)?.cancelRequest) return false; // being asked already
  const r = await (await import("./cancel")).cancelOrder({ orgId: s.orgId, orderId: o.id, actorUserId: null, actorKind: "system", reason, notifyBuyer: false, keepTrying: true });
  if (r.ok && r.refundedPaise > 0) await (await getDb()).insert(schema.inAppAlerts).values({ id: newId("al"), orgId: s.orgId, kind: "tracking", href: `/portal/orders/${o.id}/`,
    title: `${o.orderNumber}: cancelled by the courier${s.awb ? ` (AWB ${s.awb})` : ""} — shipping charge refunded to your wallet` });
  return r.ok;
}

/** Only for what the software cannot finish: the owner, not the team. */
const bell = async (id: string, title: string, href: string) => { await (await getDb()).insert(schema.staffAlerts).values({ id, kind: "cancel_open", perm: "staff.manage", title: title.slice(0, 200), href }).onConflictDoNothing(); };

/** Job shipments.close_cancelled, every 10 minutes. */
export async function closeRefundedCancels(): Promise<{ closed: string[]; waiting: string[] }> {
  const db = await getDb();
  const closed: string[] = [], waiting: string[] = [];
  for (const { s, o } of await openCancelled()) {
    try {
      const [w] = await db.select({ id: schema.wallets.id }).from(schema.wallets).where(eq(schema.wallets.orgId, s.orgId));
      if (w && s.sellPaise > 0 && (await handRefundPaise(w.id, s, o.orderNumber)) >= s.sellPaise) {
        await (await import("./cancel")).closeCancelledShipment(o, s, { orgId: s.orgId, actorUserId: null, notifyBuyer: false });
        await audit({ actorKind: "system", orgId: s.orgId, action: "shipment.cancel", targetType: "order", targetId: o.id, details: { awb: s.awb, refundedPaise: 0, proof: "Already refunded by hand (wallet adjustment)" } });
        closed.push(o.orderNumber);
      } else {
        (await pressCancel(s, o, "The courier shows it as cancelled") ? closed : waiting).push(o.orderNumber);
      }
    } catch (e) { console.error("[close cancelled]", o.orderNumber, (e as Error).message); }
  }
  // refunded by hand as "cancelled" while the courier still has it: we would pay the courier and earn nothing
  const notes = await db.select({ memo: L.memo, orgId: schema.wallets.orgId }).from(L).innerJoin(schema.wallets, eq(schema.wallets.id, L.walletId))
    .where(and(eq(L.refType, "staff"), eq(L.kind, "adjustment_credit"), gte(L.createdAt, new Date(Date.now() - 45 * 86400_000)), sql`${L.memo} ilike '%cancel%'`));
  const awbs = [...new Set(notes.flatMap((n) => (n.memo ?? "").toUpperCase().split(/[^A-Z0-9]+/)).filter((x) => /\d{8,}/.test(x)))];
  if (awbs.length) {
    const S = schema.shipments;
    const live = await db.select({ s: S, o: schema.orders }).from(S).innerJoin(schema.orders, eq(schema.orders.id, S.orderId))
      .where(and(inArray(S.awb, awbs), eq(S.bookingStatus, "confirmed"), sql`${S.status} <> 'cancelled'`));
    for (const { s, o } of live) {
      const n = o.orderNumber;
      if (!notes.some((x) => x.orgId === s.orgId && namesCancelled(x.memo ?? "", s.awb, n))) continue;
      const [w] = await db.select({ id: schema.wallets.id }).from(schema.wallets).where(eq(schema.wallets.orgId, s.orgId));
      if (!w || s.sellPaise <= 0 || (await handRefundPaise(w.id, s, n)) < s.sellPaise) continue;
      if (["booked", "pickup_pending"].includes(s.status)) await pressCancel(s, o, "Refunded by hand as cancelled").catch((e) => console.error("[close cancelled]", n, (e as Error).message));
      else await bell(`handrefund_${s.id}`, `Refunded by hand as cancelled, but the courier has the parcel: ${n}, AWB ${s.awb} is "${s.status.replace(/_/g, " ")}" (${formatINR(s.sellPaise)})`, `/admin/shipments/${s.id}/`);
    }
  }
  return { closed, waiting };
}
