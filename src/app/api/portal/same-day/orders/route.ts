import { NextResponse } from "next/server";
import { apiCustomer } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { BookInput } from "@/server/same-day/input";
import { createSameDay } from "@/server/same-day/service";
import { rateLimit } from "@/server/security/rate-limit";

export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!(await rateLimit(`sameday-book:${s.orgId}`, 10, 60)).ok) return apiError(429, "rate_limited", "Too many bookings at once. Please wait a minute.");
  const p = await parseJson(req, BookInput);
  if (!p.ok) return p.res;
  const r = await createSameDay({ orgId: s.orgId, userId: s.impersonatorId ?? s.userId, ...p.data });
  if (r.ok) return NextResponse.json(r, { status: 201 });
  if (r.code === "agreement_required") return apiError(403, r.code, r.message);
  const status = { forbidden: 403, invalid: 422, insufficient_balance: 402, price_changed: 409 }[r.code as string] ?? 503;
  return apiError(status, status === 403 ? "forbidden" : status === 422 ? "validation_error" : status === 402 ? "insufficient_balance" : status === 409 ? "conflict" : "provider_error", r.message, { reason: r.code, newTotal: r.newTotal });
}
