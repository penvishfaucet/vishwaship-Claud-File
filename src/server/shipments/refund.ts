import "server-only";
import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { withLedger } from "@/server/ledger/db-store";
import { credit } from "@/server/ledger/wallet";
import { formatINR } from "@/lib/money";

/**
 * One cancelled parcel = one refund and one closed booking (owner rule 2026-12-25).
 *
 * Four Ekkam parcels were refunded with a wallet adjustment. That entry was not tied to the shipment, so the booking
 * stayed open: the monthly GST invoice would have billed it, and closing it later would have refunded it a second time.
 *   - A refund staff posted by hand counts: only what is still missing is credited.
 *   - Cancelled and refunded, booking still open → closed here, every 10 minutes.
 *   - Cancelled but not refunded, or refunded but not cancelled → staff bell, once. No money moves without proof.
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

/** The only way a cancelled shipment is refunded. Returns what was credited now (0 = it was already refunded). */
export async function refundCancelledShipment(orgId: string, ship: Ship, orderNumber: string, memo = "Refund: shipment cancelled"): Promise<number> {
  const [w] = await (await getDb()).select({ id: schema.wallets.id }).from(schema.wallets).where(eq(schema.wallets.orgId, orgId));
  if (!w || ship.sellPaise <= 0) return 0;
  const due = ship.sellPaise - (await handRefundPaise(w.id, ship, orderNumber));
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

const bell = async (id: string, title: string, href: string) => { await (await getDb()).insert(schema.staffAlerts).values({ id, kind: "cancel_open", perm: "shipments.read", title: title.slice(0, 200), href }).onConflictDoNothing(); };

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
        waiting.push(o.orderNumber);
        await bell(`cancelopen_${s.id}`, `Cancelled by the courier, not refunded yet: ${o.orderNumber}, AWB ${s.awb ?? "-"} (${s.provider}). Check the partner panel, then confirm it`, "/admin/order-exceptions/#cancel-open");
      }
    } catch (e) { console.error("[close cancelled]", o.orderNumber, (e as Error).message); }
  }
  // refunded by hand as "cancelled" while the courier still has it: we would pay the courier and earn nothing
  const notes = await db.select({ memo: L.memo, orgId: schema.wallets.orgId }).from(L).innerJoin(schema.wallets, eq(schema.wallets.id, L.walletId))
    .where(and(eq(L.refType, "staff"), eq(L.kind, "adjustment_credit"), gte(L.createdAt, new Date(Date.now() - 45 * 86400_000)), sql`${L.memo} ilike '%cancel%'`));
  const awbs = [...new Set(notes.flatMap((n) => (n.memo ?? "").toUpperCase().split(/[^A-Z0-9]+/)).filter((x) => /\d{8,}/.test(x)))];
  if (awbs.length) {
    const S = schema.shipments;
    const live = await db.select({ s: S, n: schema.orders.orderNumber }).from(S).innerJoin(schema.orders, eq(schema.orders.id, S.orderId))
      .where(and(inArray(S.awb, awbs), eq(S.bookingStatus, "confirmed"), sql`${S.status} <> 'cancelled'`));
    for (const { s, n } of live) if (notes.some((x) => x.orgId === s.orgId && namesCancelled(x.memo ?? "", s.awb, n)))
      await bell(`handrefund_${s.id}`, `Refunded by hand as cancelled, but the booking is open: ${n}, AWB ${s.awb} is "${s.status.replace(/_/g, " ")}" (${formatINR(s.sellPaise)}). Cancel it at the courier`, `/admin/shipments/${s.id}/`);
  }
  return { closed, waiting };
}
