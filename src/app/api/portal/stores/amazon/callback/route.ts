import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { apiCustomer } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { encryptJson } from "@/server/security/crypto";
import { AMAZON_IN, amazon, amazonExchangeCode } from "@/server/stores/clients";
import { newId } from "@/server/util/ids";

/** Amazon sends the seller back here with a one-time code; we swap it for a refresh token and save it encrypted. */
export async function GET(req: Request) {
  const appUrl = process.env.APP_URL ?? new URL(req.url).origin;
  const back = (q: string) => {
    const r = NextResponse.redirect(`${appUrl}/portal/integrations/?${q}`);
    r.cookies.delete({ name: "vs_amz_oauth", path: "/api/portal/stores/amazon" });
    return r;
  };
  const fail = (m: string) => back(`amazon_error=${encodeURIComponent(m.slice(0, 200))}`);
  const s = await apiCustomer();
  if (!s) return NextResponse.redirect(`${appUrl}/login/`);
  const u = new URL(req.url).searchParams;
  let saved: { state?: string; orgId?: string; warehouseId?: string } = {};
  try { saved = JSON.parse((await cookies()).get("vs_amz_oauth")?.value ?? "{}"); } catch { /* treated as missing */ }
  const state = u.get("state"), code = u.get("spapi_oauth_code"), sellerId = u.get("selling_partner_id") ?? "";
  if (!state || state !== saved.state || saved.orgId !== s.orgId) return fail("The Amazon sign-in expired or did not match. Please click Connect with Amazon again.");
  if (!code || !/^[A-Z0-9]{8,20}$/.test(sellerId)) return fail("Amazon did not approve the connection.");
  let creds: { refreshToken: string; sellerId: string };
  try {
    creds = { refreshToken: await amazonExchangeCode(code), sellerId };
    await amazon.test(creds);
  } catch (e) { return fail((e as Error).message); }
  const db = await getDb();
  const base = `${AMAZON_IN.sellerCentral}/seller/${sellerId}`;
  const [existing] = await db.select().from(schema.storeConnections).where(and(eq(schema.storeConnections.orgId, s.orgId), eq(schema.storeConnections.storeUrl, base)));
  const id = existing?.id ?? newId("store");
  const values = { credentialsEnc: encryptJson(creds), credentialsHint: `Seller ${sellerId}`, status: "connected", lastError: null, warehouseId: saved.warehouseId ?? existing?.warehouseId ?? null };
  if (existing) await db.update(schema.storeConnections).set(values).where(eq(schema.storeConnections.id, id));
  else await db.insert(schema.storeConnections).values({ id, orgId: s.orgId, platform: "amazon", storeUrl: base, ...values });
  await audit({ actorUserId: s.userId, actorKind: "customer", orgId: s.orgId, action: "store.connect", targetType: "store_connection", targetId: id, details: { platform: "amazon", via: "oauth" } });
  return back("amazon=connected");
}
