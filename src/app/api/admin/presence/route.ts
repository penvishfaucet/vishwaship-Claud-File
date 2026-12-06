import { NextResponse } from "next/server";
import { apiStaff } from "@/server/auth/session";
import { recordHeartbeat } from "@/server/crm/presence";

/** Team Live heartbeat from the admin panel (every ~60 s while it is on screen). Login-as-customer sessions never count. */
export async function POST(req: Request) {
  const s = await apiStaff();
  if (!s) return NextResponse.json({ ok: false }, { status: 401 });
  const b = (await req.json().catch(() => ({}))) as { path?: unknown; active?: unknown };
  await recordHeartbeat(s.userId, { path: typeof b.path === "string" ? b.path : "", active: b.active === true });
  return NextResponse.json({ ok: true });
}
