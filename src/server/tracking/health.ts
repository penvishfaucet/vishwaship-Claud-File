import "server-only";
import { and, eq, gte, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

const MOVING = ["booked", "pickup_pending", "picked_up", "in_transit", "at_delivery_center", "out_for_delivery", "ndr", "rto_initiated", "rto_in_transit"];
/** About an hour of failed checks in a row. */
export const BROKEN_AFTER = 6;

/**
 * One courier account whose tracking stopped working (owner 2026-12-22: 18 QuickPost parcels stood on "Pickup pending" for
 * days because a setting was missing, and nobody was told): bell + phone push to staff, once a day per account.
 * "No tracking data yet" is normal for a new booking and does not count.
 */
export async function alertBrokenTracking(now = new Date()) {
  const db = await getDb();
  const S = schema.shipments;
  const failing = sql<number>`count(*) filter (where ${S.syncFailures} >= ${BROKEN_AFTER} and coalesce(${S.lastSyncError}, '') not ilike '%no tracking data yet%')::int`;
  const rows = await db.select({ id: S.providerAccountId, all: sql<number>`count(*)::int`, failing }).from(S)
    .where(and(eq(S.bookingStatus, "confirmed"), ne(S.provider, "demo"), isNotNull(S.awb), inArray(S.status, MOVING), gte(S.createdAt, new Date(now.getTime() - 30 * 86400_000))))
    .groupBy(S.providerAccountId);
  const day = new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  let sent = 0;
  for (const r of rows) {
    if (!r.failing || (r.failing < 3 && r.failing < r.all)) continue; // one odd parcel is not a broken account
    const [a] = await db.select({ label: schema.providerAccounts.label }).from(schema.providerAccounts).where(eq(schema.providerAccounts.id, r.id));
    const title = `Tracking stopped: ${a?.label ?? "courier account"} — ${r.failing} parcel${r.failing === 1 ? "" : "s"} not updating`.slice(0, 200);
    const made = await db.insert(schema.staffAlerts).values({ id: `trk_${r.id}_${day}`, kind: "tracking_broken", title, href: "/admin/order-exceptions/", perm: "shipments.read" }).onConflictDoNothing().returning({ id: schema.staffAlerts.id });
    if (!made.length) continue;
    sent++;
    await (await import("@/server/ndr/panel-return")).phones(`Tracking stopped: ${a?.label ?? "courier"}`, `${r.failing} parcels show an old status. Open Order Exceptions to see the reason.`, `trk:${r.id}:${day}`, "/admin/order-exceptions/")
      .catch((e) => console.error("[tracking alert push]", (e as Error).message));
  }
  return sent;
}
