import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { apiCustomer } from "@/server/auth/session";
import { hasFeature } from "@/server/features";
import { decryptJson } from "@/server/security/crypto";
import { shopHost } from "@/server/stores/shopify-app";
import { PENDING_COOKIE, saveOneClickConnection, type PendingStore } from "@/server/stores/shopify-connect";

/**
 * Last step for a merchant who installed the app from Shopify before logging in to Vishwaship: after login / sign-up
 * they land here and the store that was approved a moment ago (encrypted cookie set by …/shopify/callback, valid
 * 1 hour, this browser only) is attached to their account.
 */
export async function GET(req: Request) {
  const appUrl = (process.env.APP_URL ?? new URL(req.url).origin).replace(/\/+$/, "");
  const s = await apiCustomer();
  if (!s) return NextResponse.redirect(`${appUrl}/login/?next=${encodeURIComponent("/api/portal/stores/shopify/claim/")}`);
  const done = (q: string) => {
    const r = NextResponse.redirect(`${appUrl}/portal/integrations/?${q}`);
    r.cookies.delete({ name: PENDING_COOKIE, path: "/api/portal/stores/shopify" });
    return r;
  };
  const again = "Open the Vishwaship app from your Shopify admin again, or use One Click Integration here.";
  let p: PendingStore | null = null;
  try { p = decryptJson<PendingStore>((await cookies()).get(PENDING_COOKIE)?.value ?? ""); } catch { /* missing or not ours */ }
  const shop = shopHost(p?.shop ?? null);
  if (!p || !shop || !p.creds || Date.now() - p.at > 3600_000) return done(`shopify_error=${encodeURIComponent(`The Shopify approval was not found or has expired. ${again}`)}`);
  if (!(await hasFeature(s.orgId, "store_channels"))) return done(`shopify_error=${encodeURIComponent("Store channels is not enabled for your account")}`);
  try {
    const r = await saveOneClickConnection({ orgId: s.orgId, userId: s.userId, shop, creds: p.creds, appUrl });
    return done(`shopify=${r.hasPickup ? "connected" : "needs_pickup"}`);
  } catch (e) {
    return done(`shopify_error=${encodeURIComponent((e as Error).message.slice(0, 200))}`);
  }
}
