import { NextResponse } from "next/server";
import { porterWebhook } from "@/server/same-day/service";
import { webhookTokenOk } from "@/server/same-day/settings";
import { clientIp, rateLimit } from "@/server/security/rate-limit";

/**
 * Order updates from Porter (Admin → Same Day shows the address and the x-api-key value to give them). An unknown order
 * still gets 200, so Porter does not repeat it. The update itself is never trusted for money: the order is asked again.
 */
export async function POST(req: Request) {
  if (!(await rateLimit(`porter-hook:${clientIp(req)}`, 600, 60)).ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  if (!(await webhookTokenOk(req.headers.get("x-api-key") ?? new URL(req.url).searchParams.get("token")))) return NextResponse.json({ error: "invalid key" }, { status: 401 });
  const raw = await req.text();
  if (raw.length > 20_000) return NextResponse.json({ error: "too_large" }, { status: 413 });
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: "Body must be JSON" }, { status: 400 }); }
  return NextResponse.json({ ok: true, matched: await porterWebhook(body) });
}
