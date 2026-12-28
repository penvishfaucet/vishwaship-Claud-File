import { NextResponse } from "next/server";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { safeEqual } from "@/server/security/crypto";
import { byWebhookKey, receive, signed } from "@/server/client-crm/whatsapp";

/**
 * WhatsApp events of ONE customer account's own number (Client CRM). The address has that connection's random key, and
 * every event must be signed with that account's own app secret: one account can never write into another's CRM.
 */
type Ctx = { params: Promise<{ key: string }> };
export async function GET(req: Request, { params }: Ctx) {
  if (!(await rateLimit(`ccwa:v:${clientIp(req)}`, 60, 60)).ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const x = await byWebhookKey((await params).key), u = new URL(req.url).searchParams, token = u.get("hub.verify_token") ?? "";
  if (!x || u.get("hub.mode") !== "subscribe" || !token || !safeEqual(token, x.s.verifyToken)) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  return new NextResponse(u.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } });
}
export async function POST(req: Request, { params }: Ctx) {
  const key = (await params).key;
  if (!(await rateLimit(`ccwa:${key.slice(0, 80)}`, 1200, 60)).ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const x = await byWebhookKey(key);
  if (!x) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const raw = await req.text();
  if (raw.length > 256_000) return NextResponse.json({ error: "too_large" }, { status: 413 });
  if (!signed(x.s, raw, req.headers.get("x-hub-signature-256"))) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: Parameters<typeof receive>[1];
  try { body = JSON.parse(raw); } catch { return NextResponse.json({ error: "bad_json" }, { status: 400 }); }
  return NextResponse.json({ ok: true, messages: await receive(x.c, body) });
}
