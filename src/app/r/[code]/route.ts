import { NextResponse } from "next/server";
import { REF_COOKIE, REF_DAYS, activeFranchiseByCode, siteBase } from "@/server/franchise/referral";
import { mainDomainUrl } from "@/server/public-origin";
import { CAMPAIGN_COOKIE } from "@/server/franchise/marketing";

export const dynamic = "force-dynamic";

/** Franchise referral link: remember the code for 30 days, then open Sign up. Unknown or inactive codes just open Sign up. */
export async function GET(req: Request, { params }: { params: Promise<{ code: string }> }) {
  // Old links on another of our domains (vishwaship.in): hop to the main domain first, so the cookie lands where Sign up is.
  const main = mainDomainUrl(req);
  if (main) return NextResponse.redirect(main, 302);
  const { code } = await params;
  const f = await activeFranchiseByCode(decodeURIComponent(code));
  // Public site address (APP_URL), never the request URL: behind the host's proxy that is the internal 0.0.0.0:3000.
  const res = NextResponse.redirect(new URL("/signup/", await siteBase()), 302);
  if (f) {
    const opts = { httpOnly: true, sameSite: "lax" as const, secure: process.env.NODE_ENV === "production", path: "/", maxAge: REF_DAYS * 86400 };
    res.cookies.set(REF_COOKIE, f.code, opts);
    // campaign link (?c=slug): remembered with the code; checked against this franchise's campaigns at signup
    const c = new URL(req.url).searchParams.get("c");
    if (c && /^[a-z0-9-]{1,40}$/.test(c)) res.cookies.set(CAMPAIGN_COOKIE, `${f.code}:${c}`, opts);
    else res.cookies.delete(CAMPAIGN_COOKIE);
  }
  return res;
}
