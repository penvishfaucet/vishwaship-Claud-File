import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { apiKeyAuth } from "@/server/api/auth";
import { getDb, schema } from "@/server/db/client";

/** GET /api/v1/me — test the connection: which account and what this key may do. Needs any valid key. */
export async function GET(req: Request) {
  const a = await apiKeyAuth(req, null);
  if (!a.ok) return a.res;
  const db = await getDb();
  const [o] = await db.select({ businessName: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, a.orgId));
  return NextResponse.json({ data: {
    account: o?.businessName ?? null, key_id: a.keyId, label: a.key.label, scopes: a.key.scopes,
    limits: { requests_per_minute: 120, orders_per_day: a.key.dailyOrderLimit, max_order_value_paise: a.key.maxOrderValuePaise, allowed_ips: a.key.allowedIps },
    auto_book: a.key.autoBook, expires_at: a.key.expiresAt,
  } });
}
