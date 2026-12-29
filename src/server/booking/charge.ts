import "server-only";
import { and, eq, gte, lt, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { withLedger } from "@/server/ledger/db-store";
import { settleOrCharge } from "@/server/ledger/wallet";
import { formatINR } from "@/lib/money";

/**
 * Owner 2026-12-29 (Ekkam, VSMXDBJME1: the courier took ₹634.93, the wallet paid nothing): a parcel the courier has
 * accepted is always charged.
 *  1. chargeBooking: right after the courier's yes. No open hold → charged straight from the wallet.
 *  2. checkBookingCharges (job booking.charge_check, every 5 minutes): any booked shipment without its charge is charged
 *     and the owner gets an alert; a booking cut off half-way (server restart) raises an alert too.
 */
/** Shipments before this day were checked by hand; an old one is never charged by itself. */
export const CHARGE_CHECK_SINCE = new Date("2026-12-29T00:00:00+05:30");
const SETTLED_AFTER_MS = 5 * 60_000, STUCK_AFTER_MS = 15 * 60_000;

const alert = async (id: string, title: string, href: string) => {
  await (await getDb()).insert(schema.staffAlerts).values({ id, kind: "booking_charge", perm: "finance.read", title: title.slice(0, 250), href }).onConflictDoNothing();
};

type Charge = { orgId: string; walletId: string; reservationId: string; shipmentId: string; amountPaise: number; orderNumber: string; awb: string | null };

/** Take the shipping charge, once. Never throws: false = not taken now, the 5-minute check takes it. */
export async function chargeBooking(a: Charge): Promise<boolean> {
  try {
    const r = await withLedger((s) => settleOrCharge(s, { walletId: a.walletId, reservationId: a.reservationId, amount: a.amountPaise, idempotencyKey: `settle:${a.reservationId}`,
      refType: "shipment", refId: a.shipmentId, memo: `Shipping charge ${a.orderNumber}${a.awb ? ` · ${a.awb}` : ""}` }));
    if (!r.replayed && !r.held) await audit({ actorKind: "system", orgId: a.orgId, action: "booking.charged_without_hold", targetType: "shipment", targetId: a.shipmentId, details: { amountPaise: a.amountPaise, reservationId: a.reservationId } })
      .catch((e) => console.error("[booking charge audit]", (e as Error).message));
    return true;
  } catch (e) {
    console.error("[booking charge]", a.orderNumber, (e as Error).message);
    return false;
  }
}

export async function checkBookingCharges(now = Date.now()): Promise<{ charged: string[]; failed: string[]; stuck: string[] }> {
  const db = await getDb();
  const S = schema.shipments, O = schema.orders, R = schema.reservations;
  const out = { charged: [] as string[], failed: [] as string[], stuck: [] as string[] };
  const rows = await db.select({ s: S, orderNumber: O.orderNumber, orderStatus: O.status, walletId: schema.wallets.id }).from(S)
    .innerJoin(O, eq(O.id, S.orderId)).innerJoin(schema.wallets, eq(schema.wallets.orgId, S.orgId))
    .where(and(eq(S.bookingStatus, "confirmed"), sql`${S.status} <> 'cancelled'`, sql`${S.sellPaise} > 0`, gte(S.createdAt, CHARGE_CHECK_SINCE), lt(S.createdAt, new Date(now - SETTLED_AFTER_MS)),
      sql`not exists (select 1 from ledger_entries l where l.kind = 'reserve_settle' and (l.ref_id = ${S.id} or l.reservation_id = ${S.reservationId}))`)).limit(100);
  for (const { s, orderNumber, orderStatus, walletId } of rows) {
    const what = `${orderNumber}${s.awb ? `, AWB ${s.awb}` : ""}: ${formatINR(s.sellPaise)}`;
    const ok = await chargeBooking({ orgId: s.orgId, walletId, reservationId: s.reservationId ?? `res_${s.id}`, shipmentId: s.id, amountPaise: s.sellPaise, orderNumber, awb: s.awb });
    (ok ? out.charged : out.failed).push(orderNumber);
    // the request that booked it stopped before its last steps
    if (orderStatus === "booking") await db.update(O).set({ status: "booked" }).where(and(eq(O.id, s.orderId), eq(O.status, "booking")));
    await alert(`${ok ? "bchg" : "bchgfail"}_${s.id}`, ok ? `Shipping charge was missing and is now taken from the wallet: ${what}` : `Shipping charge could NOT be taken from the wallet: ${what}. We try again every 5 minutes.`, `/admin/customers/${s.orgId}/?tab=wallet`);
  }
  // cut off while the courier was being asked: nobody knows whether it booked; the money stays on hold
  const stuck = await db.select({ id: O.id, orgId: O.orgId, orderNumber: O.orderNumber, paise: R.amountPaise }).from(R)
    .innerJoin(O, sql`starts_with(${R.id}, 'res_' || ${O.id} || '_')`)
    .where(and(eq(R.status, "open"), lt(R.updatedAt, new Date(now - STUCK_AFTER_MS)), gte(R.updatedAt, CHARGE_CHECK_SINCE), eq(O.status, "booking"),
      sql`not exists (select 1 from shipments x where x.reservation_id = ${R.id})`)).limit(50);
  for (const o of stuck) {
    out.stuck.push(o.orderNumber);
    await alert(`bstuck_${o.id}`, `Booking stopped half-way: ${o.orderNumber} (${formatINR(o.paise)} on hold). Check in the courier partner's panel whether it was booked.`, `/admin/customers/${o.orgId}/?tab=shipments`);
  }
  return out;
}
