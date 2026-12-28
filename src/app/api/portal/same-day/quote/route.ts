import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { RouteInput } from "@/server/same-day/input";
import { quoteSameDay } from "@/server/same-day/service";
import { isAdminView } from "@/server/finance/admin-view-costs";
import { rateLimit } from "@/server/security/rate-limit";

export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!(await rateLimit(`sameday-quote:${s.orgId}`, 20, 60)).ok) return apiError(429, "rate_limited", "Too many price checks. Please wait a minute.");
  const p = await parseJson(req, RouteInput);
  if (!p.ok) return p.res;
  const r = await quoteSameDay({ orgId: s.orgId, adminView: isAdminView(s), ...p.data });
  return r.ok ? NextResponse.json(r) : apiError(r.code === "forbidden" ? 403 : r.code === "invalid" ? 422 : 503, r.code === "forbidden" ? "forbidden" : r.code === "invalid" ? "validation_error" : "provider_error", r.message, { reason: r.code });
}
