import { NextResponse } from "next/server";
import { extendCustomerSession } from "@/server/auth/session";

/** Stay signed in: the portal calls this while the customer uses it (see extendCustomerSession). */
export async function POST() {
  const ok = await extendCustomerSession();
  return NextResponse.json({ ok }, { headers: { "cache-control": "no-store" } });
}
