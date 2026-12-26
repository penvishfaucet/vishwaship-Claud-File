import { NextResponse } from "next/server";
import { z } from "zod";
import { LiteMarginInput, LiteSellerInput, toMargin } from "@/lib/franchise-lite";
import { audit } from "@/server/audit";
import { apiCustomer } from "@/server/auth/session";
import { hasFeature } from "@/server/features";
import { LITE, saveMargin, saveSeller } from "@/server/franchise-lite/service";
import { apiError, parseJson } from "@/server/http";

/** Franchise Lite: the account changes its own margin, or its own details on its bills. */
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!(await hasFeature(s.orgId, LITE))) return apiError(403, "forbidden", "Franchise Lite is not switched on for this account");
  const p = await parseJson(req, z.object({ margin: LiteMarginInput.optional(), seller: LiteSellerInput.optional() }));
  if (!p.ok) return p.res;
  const margin = p.data.margin ? toMargin(p.data.margin) : null;
  if (margin) await saveMargin(s.orgId, margin, s.userId);
  if (p.data.seller) await saveSeller(s.orgId, p.data.seller, s.userId);
  await audit({ actorUserId: s.userId, actorKind: s.impersonatorKind === "staff" ? "staff" : s.impersonatorKind === "franchise" ? "franchise" : "customer", orgId: s.orgId, action: "franchise_lite.settings", targetType: "org", targetId: s.orgId, details: { ...(margin ? { margin } : {}), ...(p.data.seller ? { seller: true } : {}) } });
  return NextResponse.json({ ok: true, margin });
}
