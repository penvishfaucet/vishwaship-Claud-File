import { NextResponse, type NextRequest } from "next/server";

export const dynamic = "force-dynamic";

/**
 * The Android app's start address (app 2.2.1+): /api/app/open/?appv=<versionCode>.
 * Remembers the app's version in a cookie (read by AppUpdate for "New version available") and opens the portal.
 * Done here, not on /portal itself, because a signed-out /portal visit is redirected to /login/ on the server and the
 * ?appv would be lost. (A Next.js middleware was tried for this and broke the build: instrumentation is Node-only.)
 * The redirect is RELATIVE on purpose: it must stay on the host the app opened (vishwaship.in, the verified app
 * domain); an absolute URL built from APP_URL would send it to vishwaship.com (URL bar shows, cookie lost).
 */
export function GET(req: NextRequest) {
  const res = new NextResponse(null, { status: 302, headers: { Location: "/portal/?source=app", "Cache-Control": "no-store" } });
  const v = req.nextUrl.searchParams.get("appv");
  if (v && /^\d{1,4}$/.test(v)) {
    res.cookies.set("vs_appv", v, { path: "/", maxAge: 400 * 86400, sameSite: "lax", secure: true });
  }
  return res;
}
