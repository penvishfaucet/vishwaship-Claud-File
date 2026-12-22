import "server-only";
import { and, eq, lt, ne, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Owner 2026-12-22: a "we are sorry" popup for the customers whose parcels stood on an old status because QuickPost
 * tracking did not work (fixed that evening).
 * Owner 2026-12-23: only those customers, and one time per customer account (not per login). It is saved as soon as it
 * is on the screen, so it never comes again. Never in the staff "Login as customer" view.
 */
export const APOLOGY_KEY = "apologyStatus202612";
const FIXED_AT = new Date("2026-12-22T17:20:00Z");
const UNTIL = new Date("2027-01-21T18:30:00Z");

export async function apologyFor(orgId: string, staffView: boolean, now = new Date()): Promise<boolean> {
  if (staffView || now > UNTIL) return false;
  const db = await getDb();
  const O = schema.orgSettings, U = schema.users;
  const [[saved], [older]] = await Promise.all([
    db.select({ key: O.key }).from(O).where(and(eq(O.orgId, orgId), eq(O.key, APOLOGY_KEY))),
    // closed on 22-23 Dec, when it was still saved per login
    db.select({ id: U.id }).from(U).where(and(eq(U.orgId, orgId), sql`${U.prefs}->>${APOLOGY_KEY} is not null`)).limit(1),
  ]);
  if (saved || older) return false;
  // the courier had already moved a parcel while it still stood on "Pickup pending" here
  const S = schema.shipments, E = schema.shipmentEvents;
  const [hit] = await db.select({ id: S.id }).from(S).innerJoin(E, eq(E.shipmentId, S.id))
    .where(and(eq(S.orgId, orgId), eq(S.provider, "quickpost"), ne(S.status, "cancelled"), eq(E.source, "poll"), lt(E.occurredAt, FIXED_AT),
      notInArray(E.status, ["booked", "pickup_pending", "cancelled"]))).limit(1);
  return !!hit;
}

export async function apologySeen(orgId: string, userId: string) {
  const db = await getDb();
  await db.insert(schema.orgSettings).values({ orgId, key: APOLOGY_KEY, value: { seenAt: new Date().toISOString() }, updatedBy: userId }).onConflictDoNothing();
}
