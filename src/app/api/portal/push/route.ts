import { NextResponse } from "next/server";
import { z } from "zod";
import { apiCustomer } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { pushEndpointAllowed, removeSubscription, saveSubscription, vapidKeys } from "@/server/push/web-push";
import { rateLimit } from "@/server/security/rate-limit";

const Sub = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
});

/** Only this site may turn notifications on or off for the signed-in customer. */
function sameSite(req: Request) {
  const o = req.headers.get("origin");
  return !o || o === new URL(req.url).origin || /^https:\/\/(www\.)?vishwaship\.(in|com)$/.test(o);
}

/** The key the browser needs to subscribe. */
export async function GET() {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  return NextResponse.json({ publicKey: (await vapidKeys()).publicKey }, { headers: { "cache-control": "no-store" } });
}

/** Turn notifications on for this phone / browser. */
export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!sameSite(req)) return apiError(403, "forbidden", "Not allowed");
  const rl = await rateLimit(`push-sub:${s.userId}`, 20, 3600);
  if (!rl.ok) return apiError(429, "rate_limited", "Please try again later");
  const p = await parseJson(req, Sub);
  if (!p.ok) return p.res;
  if (!pushEndpointAllowed(p.data.endpoint)) return apiError(422, "validation_error", "This browser's notification service is not supported");
  await saveSubscription({ userId: s.userId, orgId: s.orgId, kind: "customer", sessionId: s.sessionId, endpoint: p.data.endpoint, p256dh: p.data.keys.p256dh, auth: p.data.keys.auth, userAgent: req.headers.get("user-agent") });
  return NextResponse.json({ ok: true });
}

/** Turn notifications off for this phone / browser. */
export async function DELETE(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!sameSite(req)) return apiError(403, "forbidden", "Not allowed");
  const p = await parseJson(req, z.object({ endpoint: z.string().url().max(1000) }));
  if (!p.ok) return p.res;
  await removeSubscription(p.data.endpoint, s.userId);
  return NextResponse.json({ ok: true });
}
