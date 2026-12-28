import { NextResponse } from "next/server";
import { publicOrigin } from "@/server/public-origin";
import { apiCrmActor } from "@/server/client-crm/actor";
import { facebookReady, facebookUrl } from "@/server/client-crm/meta";

/** "Connect with Facebook" for the leads of the account's own Page. */
export async function GET(req: Request) {
  const a = await apiCrmActor("portal");
  if (!a) return NextResponse.redirect(`${publicOrigin(req)}/login/`);
  if (!facebookReady()) return NextResponse.redirect(`${publicOrigin(req)}/portal/crm/connect/?err=${encodeURIComponent("Connect with Facebook is not switched on yet. Use the access token way.")}`);
  return NextResponse.redirect(facebookUrl(a) ?? `${publicOrigin(req)}/portal/crm/connect/`);
}
