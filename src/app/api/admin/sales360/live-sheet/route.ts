import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError } from "@/server/http";
import { apiActor } from "@/server/sales360/actor";
import { S360Error } from "@/server/sales360/core";
import { connectSheet, disconnectSheet } from "@/server/sales360/live-sheet";
import { liveSheetScript } from "@/lib/live-sheet-script";

/** Sales360 → Simple CRM → Live Google Sheet (owner only): connect = a new key inside the ready script, off = key gone. */
const Body = z.object({ op: z.enum(["connect", "off"]) });

export async function POST(req: Request) {
  const a = await apiActor();
  if (!a) return apiError(401, "unauthorized", "Sign in again");
  const p = Body.safeParse(await req.json().catch(() => null));
  if (!p.success) return apiError(400, "validation_error", "Invalid request");
  try {
    if (p.data.op === "off") { await disconnectSheet(a); return NextResponse.json({ ok: true }); }
    const origin = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
    return NextResponse.json({ ok: true, script: liveSheetScript(origin, await connectSheet(a)) }, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (e instanceof S360Error) return apiError(e.code === "forbidden" ? 403 : 400, e.code, e.message);
    console.error("[live sheet connect]", (e as Error).message);
    return apiError(500, "internal_error", "Could not save — try again");
  }
}
