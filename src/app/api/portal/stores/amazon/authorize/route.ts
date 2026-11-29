import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { apiCustomer } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { apiError } from "@/server/http";
import { AMAZON_IN, amazonAppConfig } from "@/server/stores/clients";
import { newId } from "@/server/util/ids";

/**
 * "Connect with Amazon": sends the seller to Amazon Seller Central's consent page for Vishwaship's SP-API app.
 * Needs AMAZON_SPAPI_APP_ID / AMAZON_LWA_CLIENT_ID / AMAZON_LWA_CLIENT_SECRET (set after Amazon approves the app),
 * and `${APP_URL}/api/portal/stores/amazon/callback` registered as the app's OAuth redirect URI.
 */
export async function GET(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!(await hasFeature(s.orgId, "store_channels"))) return apiError(403, "forbidden", "Store channels is not enabled for your account");
  const app = amazonAppConfig();
  if (!app) return apiError(503, "provider_error", "One-click Amazon connect is not switched on yet. Use your own SP-API app credentials instead.");
  const warehouseId = new URL(req.url).searchParams.get("warehouseId") ?? "";
  const db = await getDb();
  const [wh] = await db.select({ id: schema.warehouses.id }).from(schema.warehouses).where(and(eq(schema.warehouses.id, warehouseId), eq(schema.warehouses.orgId, s.orgId)));
  if (!wh) return apiError(422, "validation_error", "Choose a pickup address");
  const state = newId("amz", 24);
  const appUrl = process.env.APP_URL ?? new URL(req.url).origin;
  const consent = new URL(`${AMAZON_IN.sellerCentral}/apps/authorize/consent`);
  consent.searchParams.set("application_id", app.appId);
  consent.searchParams.set("state", state);
  consent.searchParams.set("redirect_uri", `${appUrl}/api/portal/stores/amazon/callback`);
  if (app.draft) consent.searchParams.set("version", "beta");
  const res = NextResponse.redirect(consent.toString());
  res.cookies.set("vs_amz_oauth", JSON.stringify({ state, orgId: s.orgId, warehouseId: wh.id }), { httpOnly: true, secure: true, sameSite: "lax", path: "/api/portal/stores/amazon", maxAge: 900 });
  return res;
}
