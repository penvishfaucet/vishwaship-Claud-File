import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, parseJson } from "@/server/http";
import { apiSupport } from "@/server/support/access";
import { maySee } from "@/server/support/boxes";
import { STAFF_TYPING_MS, setTyping } from "@/server/support/typing";

/** Our team is typing a reply (repeated every few seconds), or cleared the box: the customer sees "typing…" meanwhile. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiSupport();
  if (!s?.canWrite || !(await maySee(s, (await params).id))) return apiError(403, "forbidden", "Not allowed");
  const p = await parseJson(req, z.object({ on: z.boolean() }));
  if (!p.ok) return p.res;
  await setTyping((await params).id, p.data.on ? STAFF_TYPING_MS : 0);
  return NextResponse.json({ ok: true });
}
