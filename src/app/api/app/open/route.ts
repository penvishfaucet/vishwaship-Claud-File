import { NextResponse, type NextRequest } from "next/server";
import { publicOrigin } from "@/server/public-origin";

export const dynamic = "force-dynamic";

/**
 * The Android app's start address (app 2.2.1+): /api/app/open/?appv=<versionCode>.
 * Remembers the app's version in a cookie (read by AppUpdate for "New version available") and opens the portal.
 * Done here, not on /portal itself, because a signed-out /portal visit is redirected to /login/ on the server and the
 * ?appv would be lost. (A Next.js middleware was tried for this and broke the build: instrumentation is Node-only.)
 */
export function GET(req: NextRequest) {
  const url = new URL("/portal/?source=app", publicOrigin(req));
  const res = NextResponse.redirect(url, 302);
  const v = req.nextUrl.searchParams.get("appv");
  if (v && /^\d{1,4}$/.test(v)) {
    res.cookies.set("vs_appv", v, { path: "/", maxAge: 400 * 86400, sameSite: "lax", secure: publicOrigin(req).startsWith("https:") });
  }
  res.headers.set("Cache-Control", "no-store");
  return res;
}
