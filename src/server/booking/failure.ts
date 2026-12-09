import "server-only";
import { and, desc, eq, inArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Why a booking failed, kept in the audit log (action "booking.failed", details.reason = customer-safe text) so the
 * Orders list can show it next to "Booking Failed" long after the toast is gone.
 */
export const BOOKING_FAILED_ACTION = "booking.failed";

/** Latest failure reason per order id (only orders that have one). */
export async function bookingFailureReasons(orderIds: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!orderIds.length) return out;
  const db = await getDb();
  const A = schema.auditLog;
  const rows = await db.select({ targetId: A.targetId, details: A.details }).from(A)
    .where(and(eq(A.action, BOOKING_FAILED_ACTION), eq(A.targetType, "order"), inArray(A.targetId, orderIds)))
    .orderBy(desc(A.createdAt)).limit(orderIds.length * 5);
  for (const r of rows) {
    const reason = (r.details as { reason?: unknown } | null)?.reason;
    if (r.targetId && typeof reason === "string" && reason && !out.has(r.targetId)) out.set(r.targetId, reason);
  }
  return out;
}
