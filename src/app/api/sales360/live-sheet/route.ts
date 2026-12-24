import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/server/http";
import { S360Error } from "@/server/sales360/core";
import { PUSH_MAX, sheetActor, sheetPull, sheetPush } from "@/server/sales360/live-sheet";
import { clientIp, rateLimit } from "@/server/security/rate-limit";

/** Called by the owner's Google Sheet (lib/live-sheet-script.ts) with its secret key; no login, no other access. */
const Cell = z.string().max(2000).optional();
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("pull"), since: z.string().max(40).optional().default("") }),
  z.object({ op: z.literal("push"), changes: z.array(z.object({ id: z.string().min(1).max(40), owner: Cell, note: Cell, follow: Cell, status: Cell })).min(1).max(PUSH_MAX) }),
]);

export async function POST(req: Request) {
  const key = req.headers.get("x-sheet-key") ?? "";
  try {
    const a = await sheetActor(key);
    if (!a) {
      // only wrong keys are counted: Google's servers share addresses with other people's scripts
      if (!(await rateLimit(`livesheet-bad:${clientIp(req)}`, 30, 300)).ok) return apiError(429, "rate_limited", "Too many tries");
      return apiError(401, "unauthorized", "This sheet is not connected any more. Connect it again on Sales360 - Simple CRM.");
    }
    if (!(await rateLimit("livesheet", 240, 60)).ok) return apiError(429, "rate_limited", "Too many changes at once. They are saved in the next sync.");
    const p = Body.safeParse(await req.json().catch(() => null));
    if (!p.success) return apiError(400, "validation_error", "Invalid request");
    const r = p.data.op === "pull" ? await sheetPull(a, p.data.since) : await sheetPush(a, p.data.changes);
    return NextResponse.json({ ok: true, ...r }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof S360Error) return apiError(400, e.code, e.message);
    console.error("[live sheet]", (e as Error).message);
    return apiError(500, "internal_error", "Could not sync - it is tried again");
  }
}
