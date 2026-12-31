import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, parseJson } from "@/server/http";
import { SUPPORT_BOX_KEYS } from "@/lib/support-boxes";
import { apiSupport } from "@/server/support/access";
import { placeTicket } from "@/server/support/boxes";

/** Move one ticket to another box, or give it to somebody of the team. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const a = await apiSupport();
  if (!a?.canWrite) return apiError(403, "forbidden", "Not allowed");
  const p = await parseJson(req, z.object({ box: z.enum(SUPPORT_BOX_KEYS).optional(), assignedTo: z.string().max(64).nullable().optional() }));
  if (!p.ok) return p.res;
  const bad = await placeTicket(a, (await params).id, p.data);
  return bad ? apiError(400, "validation_error", bad) : NextResponse.json({ ok: true });
}
