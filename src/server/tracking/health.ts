import "server-only";
import { and, eq, gte, inArray, isNotNull, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

const MOVING = ["booked", "pickup_pending", "picked_up", "in_transit", "at_delivery_center", "out_for_delivery", "ndr", "rto_initiated", "rto_in_transit"];
/** About an hour of failed checks in a row. */
export const BROKEN_AFTER = 6;

/** The courier said nothing new for this long about a parcel on the way: a person should look. */
export const QUIET_HOURS = 72;

/** Admin → Order Exceptions: is every courier account's tracking alive, and which parcels stand still? Read only. */
export async function trackingOverview(now = new Date()) {
  const db = await getDb();
  const S = schema.shipments;
  const quietAt = new Date(now.getTime() - QUIET_HOURS * 3600_000);
  const open = and(eq(S.bookingStatus, "confirmed"), ne(S.provider, "demo"), isNotNull(S.awb), inArray(S.status, MOVING));
  const quiet = sql`coalesce(${S.lastEventAt}, ${S.createdAt}) < ${quietAt.toISOString()}::timestamptz`;
  const accounts = await db.select({
    id: S.providerAccountId, label: schema.providerAccounts.label, active: sql<number>`count(*)::int`,
    late: sql<number>`count(*) filter (where ${S.lastSyncAt} is null or ${S.lastSyncAt} < ${new Date(now.getTime() - 60 * 60_000).toISOString()}::timestamptz)::int`,
    failing: sql<number>`count(*) filter (where ${S.syncFailures} > 0)::int`, quiet: sql<number>`count(*) filter (where ${quiet})::int`,
    oldest: sql<string | null>`min(${S.lastSyncAt})`,
  }).from(S).leftJoin(schema.providerAccounts, eq(schema.providerAccounts.id, S.providerAccountId)).where(open).groupBy(S.providerAccountId, schema.providerAccounts.label).orderBy(schema.providerAccounts.label);
  const still = await db.select({ id: S.id, awb: S.awb, carrier: S.carrierName, status: S.status, lastEventAt: S.lastEventAt, createdAt: S.createdAt, order: schema.orders.orderNumber, org: schema.orgs.businessName })
    .from(S).innerJoin(schema.orders, eq(schema.orders.id, S.orderId)).innerJoin(schema.orgs, eq(schema.orgs.id, S.orgId)).where(and(open, quiet))
    .orderBy(sql`coalesce(${S.lastEventAt}, ${S.createdAt}) asc`).limit(100);
  return { accounts: accounts.map((a) => ({ ...a, oldest: a.oldest ? new Date(a.oldest) : null })), still };
}

const DONE = ["delivered", "rto_delivered", "cancelled", "lost"];
/**
 * The courier's current status and ours differ in a way the rules did not settle (one says finished, the other on the
 * way; one says going back, the other going out): staff bell, once per parcel and courier status, so it is found by us
 * and not by the customer. Small differences (a scan apart) are normal and not reported.
 */
export async function alertDifferentStatus(s: { id: string; orderId: string; awb: string | null; carrierName: string; bookingStatus: string }, ours: string, courier: string): Promise<boolean> {
  if (s.bookingStatus !== "confirmed" || ours === courier || courier === "booked") return false;
  const back = (x: string) => x.startsWith("rto_");
  if (DONE.includes(ours) === DONE.includes(courier) && back(ours) === back(courier)) return false;
  if (back(ours) && ["picked_up", "in_transit", "at_delivery_center", "out_for_delivery"].includes(courier)) return false; // the way back, in the courier's plain words
  if (ours === "cancelled" && ["pickup_pending", "booked"].includes(courier)) return false; // no proof that it is alive
  const db = await getDb();
  const [o] = await db.select({ n: schema.orders.orderNumber }).from(schema.orders).where(eq(schema.orders.id, s.orderId));
  const say = (x: string) => x.replace(/_/g, " ").replace(/^rto/, "RTO");
  const made = await db.insert(schema.staffAlerts).values({ id: `trkdiff_${s.id}_${courier}`, kind: "tracking_differs", perm: "shipments.read", href: `/admin/shipments/${s.id}/`,
    title: `Status differs: ${o?.n ?? s.awb} (${s.carrierName} ${s.awb}) shows "${say(ours)}", the courier partner says "${say(courier)}"`.slice(0, 200) }).onConflictDoNothing().returning({ id: schema.staffAlerts.id });
  return made.length > 0;
}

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
