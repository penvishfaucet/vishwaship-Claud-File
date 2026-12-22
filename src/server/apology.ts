import "server-only";
import { and, eq, lt, ne, notInArray } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Owner 2026-12-22: a "we are sorry" popup for the customers whose parcels stood on an old status because QuickPost
 * tracking did not work (fixed that evening). Once per user, until they close it. The owner's two check accounts see it
 * too, also when staff open them with "Login as customer" (then nothing is saved).
 */
export const APOLOGY_KEY = "apologyStatus202612";
const FIXED_AT = new Date("2026-12-22T17:20:00Z");
const UNTIL = new Date("2027-01-21T18:30:00Z");
export const CHECK_ACCOUNTS = ["penvish bath fitting", "ganga super collection"];

export async function apologyFor(org: { id: string; businessName: string }, userId: string, staffView: boolean, now = new Date()): Promise<boolean> {
  if (now > UNTIL) return false;
  const check = CHECK_ACCOUNTS.includes(org.businessName.trim().toLowerCase());
  if (staffView) return check;
  const db = await getDb();
  const [u] = await db.select({ prefs: schema.users.prefs }).from(schema.users).where(eq(schema.users.id, userId));
  if ((u?.prefs as Record<string, unknown> | null)?.[APOLOGY_KEY]) return false;
  if (check) return true;
  // the courier had already moved a parcel while it still stood on "Pickup pending" here
  const S = schema.shipments, E = schema.shipmentEvents;
  const [hit] = await db.select({ id: S.id }).from(S).innerJoin(E, eq(E.shipmentId, S.id))
    .where(and(eq(S.orgId, org.id), eq(S.provider, "quickpost"), ne(S.status, "cancelled"), eq(E.source, "poll"), lt(E.occurredAt, FIXED_AT),
      notInArray(E.status, ["booked", "pickup_pending", "cancelled"]))).limit(1);
  return !!hit;
}

export async function apologySeen(userId: string) {
  const db = await getDb();
  const [u] = await db.select({ prefs: schema.users.prefs }).from(schema.users).where(eq(schema.users.id, userId));
  await db.update(schema.users).set({ prefs: { ...((u?.prefs as Record<string, unknown>) ?? {}), [APOLOGY_KEY]: new Date().toISOString() } }).where(eq(schema.users.id, userId));
}
