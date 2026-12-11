import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { apiCustomer } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { apiError } from "@/server/http";
import { normalizeStoreUrl } from "@/server/stores/clients";
import { wooAuthorizeUrl, wooState } from "@/server/stores/woo-connect";

/** "Connect WooCommerce": sends the merchant to their own store's WooCommerce approval page. */
export async function GET(req: Request) {
  const appUrl = process.env.APP_URL ?? new URL(req.url).origin;
  const back = (m: string) => NextResponse.redirect(`${appUrl}/portal/integrations/?woo_error=${encodeURIComponent(m)}`);
  const s = await apiCustomer();
  if (!s) return NextResponse.redirect(`${appUrl}/login/`);
  if (!(await hasFeature(s.orgId, "store_channels"))) return apiError(403, "forbidden", "Store channels is not enabled for your account");
  const q = new URL(req.url).searchParams;
  let base: string;
  try { base = normalizeStoreUrl("woocommerce", (q.get("storeUrl") ?? "").trim()); } catch (e) { return back((e as Error).message); }
  const db = await getDb();
  const [wh] = await db.select({ id: schema.warehouses.id }).from(schema.warehouses).where(and(eq(schema.warehouses.id, q.get("warehouseId") ?? ""), eq(schema.warehouses.orgId, s.orgId)));
  if (!wh) return back("Choose a pickup address");
  return NextResponse.redirect(wooAuthorizeUrl(base, wooState({ orgId: s.orgId, userId: s.userId, warehouseId: wh.id, base }), appUrl));
}
