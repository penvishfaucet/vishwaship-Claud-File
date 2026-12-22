import { NextResponse } from "next/server";
import { apologySeen } from "@/server/apology";
import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";

/** The apology popup was shown: never again for this customer account. Staff viewing the account change nothing. */
export async function POST() {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!s.impersonatorId) await apologySeen(s.orgId, s.userId);
  return NextResponse.json({ ok: true });
}
