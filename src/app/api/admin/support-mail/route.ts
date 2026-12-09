import { NextResponse } from "next/server";
import { apiStaff } from "@/server/auth/session";
import { apiError } from "@/server/http";
import { forwardReceivedNow, supportMailStatus } from "@/server/weight/inbound-mail";

/** Mail written to support@ …: what arrived, what was sent on to the owner's inbox, what failed. */
export async function GET() {
  const s = await apiStaff("integrations.read");
  if (!s) return apiError(403, "forbidden", "You cannot view integrations");
  try { return NextResponse.json(await supportMailStatus()); } catch (e) { return apiError(502, "provider_error", (e as Error).message); }
}

/** Send one received mail on to the owner's inbox now. */
export async function POST(req: Request) {
  const s = await apiStaff("integrations.write");
  if (!s) return apiError(403, "forbidden", "You cannot change integrations");
  const b = (await req.json().catch(() => ({}))) as { emailId?: string };
  if (!b.emailId || !/^[\w-]{6,80}$/.test(b.emailId)) return apiError(400, "validation_error", "emailId is required");
  try { return NextResponse.json(await forwardReceivedNow(b.emailId)); } catch (e) { return apiError(502, "provider_error", (e as Error).message); }
}
