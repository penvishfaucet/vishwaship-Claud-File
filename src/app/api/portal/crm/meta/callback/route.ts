import { NextResponse } from "next/server";
import { publicOrigin } from "@/server/public-origin";
import { rateLimit } from "@/server/security/rate-limit";
import { apiCrmActor } from "@/server/client-crm/actor";
import { CrmError } from "@/server/client-crm/core";
import { facebookReady, finishFacebook } from "@/server/client-crm/meta";
import { checkState } from "@/server/store/meta-connect";

/** Facebook sends the owner back here. The state is signed for the account that started it (CSRF). */
export async function GET(req: Request) {
  const back = (q: Record<string, string>) => NextResponse.redirect(`${publicOrigin(req)}/portal/crm/connect/?${new URLSearchParams(q)}`);
  const a = await apiCrmActor("portal"), u = new URL(req.url).searchParams, code = u.get("code");
  if (!a) return NextResponse.redirect(`${publicOrigin(req)}/login/`);
  if (!facebookReady() || !checkState(u.get("state") ?? "", a.orgId)) return back({ err: "The Facebook sign-in expired. Press Connect again." });
  if (!code) return back({ err: "Facebook did not approve the connection." });
  if (!(await rateLimit(`ccrm:${a.orgId}:fb`, 10, 600)).ok) return back({ err: "Too many tries. Please wait a few minutes." });
  try { await finishFacebook(a, code); return back({ pages: "1" }); }
  catch (e) {
    if (!(e instanceof CrmError)) console.error("[client crm facebook]", (e as Error).message);
    return back({ err: e instanceof CrmError ? e.message : "Facebook could not be connected. Please try again." });
  }
}
