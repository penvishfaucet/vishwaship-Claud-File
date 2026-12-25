import { NextResponse } from "next/server";
import { getCustomerRateLink } from "@/server/customer-rate-links";
import { siteBase } from "@/server/franchise/referral";
import { mainDomainUrl } from "@/server/public-origin";
import { PLAN_LINK_COOKIE, PLAN_LINK_DAYS } from "@/server/signup-link";

export const dynamic = "force-dynamic";

/** "Sign up" on a rate plan link: remember the link for 30 days, then open Sign up. An unknown link just opens Sign up. */
export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  // the cookie must land on the domain where Sign up is
  const main = mainDomainUrl(req);
  if (main) return NextResponse.redirect(main, 302);
  const link = await getCustomerRateLink((await params).id);
  const res = NextResponse.redirect(new URL("/signup/", await siteBase()), 302);
  if (link && !link.orgId) res.cookies.set(PLAN_LINK_COOKIE, link.id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: PLAN_LINK_DAYS * 86400 });
  return res;
}
