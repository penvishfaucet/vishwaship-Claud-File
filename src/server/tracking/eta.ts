import "server-only";
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { roughDelivery } from "@/lib/cod-template";

const MOVING = ["booked", "pickup_pending", "picked_up", "in_transit", "at_delivery_center", "out_for_delivery", "ndr"];

/**
 * Parcels without any delivery date get our own estimate from the booking day (3 working days in the same state, 5 to another
 * one), marked as ours. The courier's date replaces it with the first tracking answer that carries one.
 */
export async function fillMissingEta(shipmentId?: string): Promise<number> {
  const db = await getDb();
  const S = schema.shipments, O = schema.orders;
  const rows = await db.select({ id: S.id, at: S.createdAt, pickup: O.pickupSnapshot, to: O.consignee, wh: schema.warehouses.state }).from(S)
    .innerJoin(O, eq(O.id, S.orderId)).leftJoin(schema.warehouses, eq(schema.warehouses.id, O.warehouseId))
    .where(and(isNull(S.etaDate), ne(S.bookingStatus, "failed"), ne(S.bookingStatus, "cancelled"), inArray(S.status, MOVING), shipmentId ? eq(S.id, shipmentId) : undefined)).limit(300);
  for (const r of rows) {
    const eta = roughDelivery((r.pickup as { state?: string } | null)?.state ?? r.wh ?? undefined, (r.to as { state?: string } | null)?.state, r.at);
    // still empty: a courier date that arrived meanwhile is never overwritten
    await db.update(S).set({ etaDate: eta, etaByCourier: false }).where(and(eq(S.id, r.id), isNull(S.etaDate)));
  }
  return rows.length;
}
