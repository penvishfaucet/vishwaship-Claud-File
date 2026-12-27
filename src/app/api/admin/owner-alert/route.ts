import { NextResponse } from "next/server";
import { z } from "zod";
import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { addDevice, deviceId, listDevices, removeDevice, sendOwnerAlert } from "@/server/owner-alert";
import { pushEndpointAllowed, vapidKeys } from "@/server/push/web-push";
import { rateLimit } from "@/server/security/rate-limit";

/** Admin → App Notifications: the phones that ring for a customer the owner should talk to. */
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("add"), endpoint: z.string().url().max(1000), keys: z.object({ p256dh: z.string().min(20).max(200), auth: z.string().min(8).max(100) }) }),
  z.object({ op: z.literal("remove"), id: z.string().max(32) }),
  z.object({ op: z.literal("test"), id: z.string().max(32) }),
  z.object({ op: z.literal("report"), id: z.string().max(32), result: z.enum(["shown", "blocked", "not_arrived"]), permission: z.string().max(12), app: z.number().int().min(0).max(9999) }),
]);
const sameSite = (req: Request) => { const o = req.headers.get("origin"); return !o || o === new URL(req.url).origin || /^https:\/\/(www\.)?vishwaship\.(in|com)$/.test(o); };

export async function GET() {
  if (!(await apiStaff("integrations.write"))) return apiError(403, "forbidden", "इसके लिए एडमिन लॉगिन चाहिए");
  return NextResponse.json({ publicKey: (await vapidKeys()).publicKey, devices: await listDevices() }, { headers: { "cache-control": "no-store" } });
}

export async function POST(req: Request) {
  const s = await apiStaff("integrations.write");
  if (!s) return apiError(403, "forbidden", "इसके लिए एडमिन लॉगिन चाहिए");
  if (!sameSite(req)) return apiError(403, "forbidden", "Not allowed");
  if (!(await rateLimit(`owner-alert:${s.userId}`, 40, 3600)).ok) return apiError(429, "rate_limited", "थोड़ी देर बाद कोशिश कीजिए");
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const b = p.data;
  if (b.op === "add") {
    if (!pushEndpointAllowed(b.endpoint)) return apiError(422, "validation_error", "इस ब्राउज़र में नोटिफिकेशन नहीं चलते");
    await addDevice({ endpoint: b.endpoint, p256dh: b.keys.p256dh, auth: b.keys.auth, userId: s.userId, userAgent: req.headers.get("user-agent") });
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "owner_alert.on", details: { device: deviceId(b.endpoint) } });
    return NextResponse.json({ ok: true, id: deviceId(b.endpoint), devices: await listDevices() });
  }
  if (b.op === "remove") {
    await removeDevice(b.id);
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "owner_alert.off", details: { device: b.id } });
    return NextResponse.json({ ok: true, devices: await listDevices() });
  }
  if (b.op === "report") { // what the phone saw after a test: tells a blocked app from a push that never came
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "owner_alert.test_result", details: { device: b.id, result: b.result, permission: b.permission, app: b.app, phone: (req.headers.get("user-agent") ?? "").slice(0, 160) } });
    return NextResponse.json({ ok: true });
  }
  let sent = 0;
  try { sent = await sendOwnerAlert({ title: "🔔 Test: zaroori grahak", body: "Yeh sirf test hai. Asli alert mein grahak ka naam aur uski problem likhi aayegi.", url: "/admin/app-notifications/", id: `test-${Date.now()}` }, { only: b.id, ring: true }); }
  catch { /* told below */ }
  return sent ? NextResponse.json({ ok: true, devices: await listDevices() }) : apiError(422, "validation_error", "अलर्ट इस फ़ोन तक नहीं पहुँचा। इसे हटाकर दोबारा चालू कीजिए।");
}
