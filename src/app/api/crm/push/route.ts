import { NextResponse } from "next/server";
import { z } from "zod";
import { apiStaff } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { pushEndpointAllowed, removeSubscription, saveSubscription, vapidKeys } from "@/server/push/web-push";
import { rateLimit } from "@/server/security/rate-limit";

/** Vishwaship CRM app: phone / browser notifications for a staff login (new lead, follow-up, reply, instruction…). */
const Sub = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }),
});
function sameSite(req: Request) {
  const o = req.headers.get("origin");
  return !o || o === new URL(req.url).origin || /^https:\/\/(www\.)?vishwaship\.(in|com)$/.test(o);
}

export async function GET() {
  const s = await apiStaff();
  if (!s) return apiError(401, "unauthorized", "Please sign in");
  return NextResponse.json({ publicKey: (await vapidKeys()).publicKey }, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  const s = await apiStaff();
  if (!s) return apiError(401, "unauthorized", "Please sign in");
  if (!sameSite(req)) return apiError(403, "forbidden", "Not allowed");
  if (!(await rateLimit(`push-sub-staff:${s.userId}`, 20, 3600)).ok) return apiError(429, "rate_limited", "Please try again later");
  const p = await parseJson(req, Sub);
  if (!p.ok) return p.res;
  if (!pushEndpointAllowed(p.data.endpoint)) return apiError(422, "validation_error", "This browser's notification service is not supported");
  await saveSubscription({ userId: s.userId, orgId: null, kind: "staff", sessionId: s.sessionId, endpoint: p.data.endpoint, p256dh: p.data.keys.p256dh, auth: p.data.keys.auth, userAgent: req.headers.get("user-agent") });
  return NextResponse.json({ ok: true });
}

export async function DELETE(req: Request) {
  const s = await apiStaff();
  if (!s) return apiError(401, "unauthorized", "Please sign in");
  if (!sameSite(req)) return apiError(403, "forbidden", "Not allowed");
  const p = await parseJson(req, z.object({ endpoint: z.string().url().max(1000) }));
  if (!p.ok) return p.res;
  await removeSubscription(p.data.endpoint, s.userId);
  return NextResponse.json({ ok: true });
}
