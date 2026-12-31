import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, parseJson } from "@/server/http";
import { SUPPORT_BOX_KEYS } from "@/lib/support-boxes";
import { apiSupport } from "@/server/support/access";
import { boxOverview, saveBoxPeople } from "@/server/support/boxes";

export const dynamic = "force-dynamic";

/** Admin → Support Chat, first screen: every box with its open tickets and its people. */
export async function GET() {
  const a = await apiSupport();
  if (!a) return apiError(403, "forbidden", "Not allowed");
  return NextResponse.json(await boxOverview(a), { headers: { "cache-control": "no-store" } });
}

/** Who works a box (owner and managers). */
export async function POST(req: Request) {
  const a = await apiSupport();
  if (!a?.canAssign) return apiError(403, "forbidden", "Only the owner or a manager can choose the team of a box");
  const p = await parseJson(req, z.object({ box: z.enum(SUPPORT_BOX_KEYS), people: z.array(z.string().max(64)).max(20) }));
  if (!p.ok) return p.res;
  return NextResponse.json(await saveBoxPeople(p.data.box, p.data.people, a.userId));
}
