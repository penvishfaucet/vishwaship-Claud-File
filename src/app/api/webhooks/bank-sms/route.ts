import { NextResponse } from "next/server";
import { ingestBankMessage } from "@/server/payments/bank-credits";
import { getPaymentSettings } from "@/server/payments/settings";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { safeEqual } from "@/server/security/crypto";

/**
 * Bank credit SMS forwarded by an "SMS to URL / webhook" app on the owner's phone (Admin → Payment Settings →
 * Auto-verify shows the URL with its secret key). Accepts JSON ({"text"|"message"|"body", "from"|"sender"}),
 * form fields with the same names, or the plain SMS text as the body. Never trusts anything without the key.
 */
const pick = (o: Record<string, unknown>, keys: string[]) => {
  for (const k of keys) { const v = o[k]; if (typeof v === "string" && v.trim()) return v; }
  return "";
};

export async function POST(req: Request) {
  if (!(await rateLimit(`banksms:${clientIp(req)}`, 120, 60)).ok) return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  const m = (await getPaymentSettings()).manual;
  const key = new URL(req.url).searchParams.get("key") ?? req.headers.get("x-webhook-key") ?? "";
  if (!m.smsKey || !key || !safeEqual(key, m.smsKey)) return NextResponse.json({ error: "invalid key" }, { status: 401 });
  const raw = await req.text();
  if (raw.length > 20_000) return NextResponse.json({ error: "too_large" }, { status: 413 });
  let text = "", sender = "";
  const type = req.headers.get("content-type") ?? "";
  try {
    if (type.includes("json") || raw.trim().startsWith("{")) {
      const o = JSON.parse(raw) as Record<string, unknown>;
      text = pick(o, ["text", "message", "body", "msg", "content", "sms"]);
      sender = pick(o, ["from", "sender", "address", "phone", "number"]);
    } else if (type.includes("x-www-form-urlencoded")) {
      const f = Object.fromEntries(new URLSearchParams(raw));
      text = pick(f, ["text", "message", "body", "msg", "content", "sms"]);
      sender = pick(f, ["from", "sender", "address", "phone", "number"]);
    } else text = raw;
  } catch { text = raw; }
  if (!text.trim()) return NextResponse.json({ status: "ignored", message: "Empty message" });
  const r = await ingestBankMessage({ text, sender, source: "sms" });
  return NextResponse.json({ status: r.status, message: r.message });
}
