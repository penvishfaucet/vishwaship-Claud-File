import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/** The account with this exact Merchant ID, for the search box on top of every admin page. */
export async function merchantById(q?: string) {
  const id = (q ?? "").trim();
  if (!/^\d{6}$/.test(id)) return null;
  const db = await getDb();
  const [o] = await db.select({ id: schema.orgs.id, merchantId: schema.orgs.merchantId, businessName: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.merchantId, id));
  return o ?? null;
}
