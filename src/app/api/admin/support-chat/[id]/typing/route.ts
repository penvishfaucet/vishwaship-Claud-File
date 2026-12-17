import { NextResponse } from "next/server";
import { z } from "zod";
import { apiStaff } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { STAFF_TYPING_MS, setTyping } from "@/server/support/typing";

/** Our team is typing a reply (repeated every few seconds), or cleared the box: the customer sees "typing…" meanwhile. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiStaff("tickets.write");
  if (!s) return apiError(403, "forbidden", "Not allowed");
  const p = await parseJson(req, z.object({ on: z.boolean() }));
  if (!p.ok) return p.res;
  await setTyping((await params).id, p.data.on ? STAFF_TYPING_MS : 0);
  return NextResponse.json({ ok: true });
}
