import { NextResponse } from "next/server";
import { apologySeen } from "@/server/apology";
import { apiCustomer } from "@/server/auth/session";
import { apiError } from "@/server/http";

/** The customer closed the apology popup: not shown to this user again. Staff viewing the account change nothing. */
export async function POST() {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!s.impersonatorId) await apologySeen(s.userId);
  return NextResponse.json({ ok: true });
}
