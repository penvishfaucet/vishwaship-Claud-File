import { NextResponse } from "next/server";
import { z } from "zod";
import { apiCustomer } from "@/server/auth/session";
import { popupSeen } from "@/server/customer-popup";
import { apiError } from "@/server/http";

/** The customer closed the personal popup message. Staff viewing the account change nothing. */
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const b = z.object({ id: z.string().min(1).max(60) }).safeParse(await req.json().catch(() => null));
  if (!b.success) return apiError(422, "validation_error", "Message not found");
  if (!s.impersonatorId) await popupSeen(s.orgId, b.data.id);
  return NextResponse.json({ ok: true });
}
