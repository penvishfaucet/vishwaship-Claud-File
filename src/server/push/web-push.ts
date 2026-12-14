import "server-only";
import { createCipheriv, createECDH, createPrivateKey, hkdfSync, randomBytes, sign } from "node:crypto";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { decrypt, encrypt } from "@/server/security/crypto";
import { safeFetch } from "@/server/security/safe-fetch";
import { newId } from "@/server/util/ids";

/**
 * Web Push (owner 2026-12-14): notifications on phones and computers that installed the Vishwaship app
 * (Android app, "Add to Home screen" on iPhone, or a browser) — no Firebase or other account needed.
 *
 * - VAPID keys are made once, on first use, and kept in pricing_settings ("web_push_vapid"); the private key is
 *   encrypted with APP_ENCRYPTION_KEY. Nothing for the owner to configure.
 * - Payloads are encrypted for each subscription (RFC 8291, aes128gcm) and sent with a VAPID JWT (RFC 8292).
 * - Only the push services of the big browsers are called (allow-list below), so a saved endpoint can never be used
 *   to make this server call some other address.
 */
const VAPID_KEY = "web_push_vapid";
/** Push services of Chrome / Android, Firefox, Safari (iPhone + Mac) and Edge. */
export const PUSH_HOSTS = ["fcm.googleapis.com", "android.googleapis.com", "push.services.mozilla.com", "push.apple.com", "notify.windows.com"];

export function pushEndpointAllowed(endpoint: string) {
  try {
    const u = new URL(endpoint);
    return u.protocol === "https:" && PUSH_HOSTS.some((h) => u.hostname === h || u.hostname.endsWith("." + h));
  } catch { return false; }
}

type Vapid = { publicKey: string; privateKey: string };
let cachedVapid: Vapid | null = null;

/** The server's VAPID key pair (public key = base64url of the uncompressed P-256 point). Created on first use. */
export async function vapidKeys(): Promise<Vapid> {
  if (cachedVapid) return cachedVapid;
  const db = await getDb();
  const read = async () => {
    const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, VAPID_KEY));
    if (!row) return null;
    const v = row.value as { publicKey: string; privateKeyEnc: string };
    return { publicKey: v.publicKey, privateKey: decrypt(v.privateKeyEnc) };
  };
  let keys = await read();
  if (!keys) {
    const ecdh = createECDH("prime256v1");
    ecdh.generateKeys();
    const value = { publicKey: ecdh.getPublicKey().toString("base64url"), privateKeyEnc: encrypt(ecdh.getPrivateKey().toString("base64url")) };
    // two servers starting at once: the first insert wins, both then read the same row
    await db.insert(schema.pricingSettings).values({ key: VAPID_KEY, value }).onConflictDoNothing();
    keys = await read();
  }
  cachedVapid = keys!;
  return cachedVapid;
}

const b64u = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** P-256 private key (raw d + public point) → KeyObject for ES256 signing. */
function privateKeyObject(v: Vapid) {
  const pub = Buffer.from(v.publicKey, "base64url");
  return createPrivateKey({ key: { kty: "EC", crv: "P-256", d: v.privateKey, x: b64u(pub.subarray(1, 33)), y: b64u(pub.subarray(33, 65)) }, format: "jwk" });
}

function vapidAuth(endpoint: string, v: Vapid) {
  const aud = new URL(endpoint).origin;
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }))}.${b64u(JSON.stringify({ aud, exp: now + 12 * 3600, sub: "mailto:support@vishwaship.com" }))}`;
  const sig = sign("sha256", Buffer.from(unsigned), { key: privateKeyObject(v), dsaEncoding: "ieee-p1363" });
  return `vapid t=${unsigned}.${b64u(sig)}, k=${v.publicKey}`;
}

/** RFC 8291 aes128gcm encryption of one payload for one subscription. */
export function encryptPayload(payload: string, p256dh: string, authSecret: string) {
  const uaPublic = Buffer.from(p256dh, "base64url");
  const auth = Buffer.from(authSecret, "base64url");
  const ecdh = createECDH("prime256v1");
  const asPublic = ecdh.generateKeys();
  const shared = ecdh.computeSecret(uaPublic);
  const ikm = Buffer.from(hkdfSync("sha256", shared, auth, Buffer.concat([Buffer.from("WebPush: info\0"), uaPublic, asPublic]), 32));
  const salt = randomBytes(16);
  const cek = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16));
  const nonce = Buffer.from(hkdfSync("sha256", ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12));
  const c = createCipheriv("aes-128-gcm", cek, nonce);
  const body = Buffer.concat([c.update(Buffer.concat([Buffer.from(payload, "utf8"), Buffer.from([2])])), c.final(), c.getAuthTag()]);
  const rs = Buffer.alloc(4); rs.writeUInt32BE(4096);
  return Buffer.concat([salt, rs, Buffer.from([asPublic.length]), asPublic, body]);
}

export type PushMessage = { title: string; body: string; url?: string; tag?: string };
type Sub = { id: string; endpoint: string; p256dh: string; auth: string };

/** Sends one message to one subscription. "gone" = the browser / app removed it (unsubscribed or uninstalled). */
export async function sendWebPush(sub: Sub, msg: PushMessage, ttlSeconds = 24 * 3600): Promise<"sent" | "gone" | "failed"> {
  if (!pushEndpointAllowed(sub.endpoint)) return "gone";
  const v = await vapidKeys();
  const res = await safeFetch(sub.endpoint, {
    method: "POST", allowedHosts: PUSH_HOSTS, timeoutMs: 10_000,
    headers: { authorization: vapidAuth(sub.endpoint, v), "content-encoding": "aes128gcm", "content-type": "application/octet-stream", ttl: String(ttlSeconds), urgency: "high" },
    body: encryptPayload(JSON.stringify(msg), sub.p256dh, sub.auth),
  });
  if (res.status === 404 || res.status === 410) return "gone";
  if (!res.ok) { console.error("[web-push]", new URL(sub.endpoint).hostname, res.status); return "failed"; }
  return "sent";
}

/** Sends to many subscriptions; removes the ones the browser has dropped. Returns how many were delivered. */
export async function sendToSubscriptions(subs: Sub[], msg: PushMessage) {
  const db = await getDb();
  let sent = 0;
  for (const s of subs) {
    try {
      const r = await sendWebPush(s, msg);
      if (r === "sent") { sent++; await db.update(schema.webPushSubscriptions).set({ lastOkAt: new Date(), failCount: 0 }).where(eq(schema.webPushSubscriptions.id, s.id)); }
      else if (r === "gone") await db.update(schema.webPushSubscriptions).set({ revokedAt: new Date() }).where(eq(schema.webPushSubscriptions.id, s.id));
      else await db.update(schema.webPushSubscriptions).set({ failCount: sql`${schema.webPushSubscriptions.failCount} + 1`, revokedAt: sql`case when ${schema.webPushSubscriptions.failCount} >= 9 then now() else null end` }).where(eq(schema.webPushSubscriptions.id, s.id));
    } catch (e) { console.error("[web-push]", (e as Error).message); }
  }
  return sent;
}

/** Active customer subscriptions of these accounts whose sign-in is still valid. */
export async function customerSubscriptions(orgIds: string[] | "all") {
  const db = await getDb();
  const w = schema.webPushSubscriptions;
  return db.select({ id: w.id, orgId: w.orgId, endpoint: w.endpoint, p256dh: w.p256dh, auth: w.auth }).from(w)
    .innerJoin(schema.sessions, eq(schema.sessions.id, w.sessionId))
    .innerJoin(schema.users, eq(schema.users.id, w.userId))
    .where(and(eq(w.kind, "customer"), isNull(w.revokedAt), isNull(schema.sessions.revokedAt), gt(schema.sessions.expiresAt, new Date()), eq(schema.users.active, true),
      ...(orgIds === "all" ? [] : [inArray(w.orgId, orgIds.length ? orgIds : ["-"])])));
}

/** Saves (or moves to this sign-in) a browser's subscription. */
export async function saveSubscription(input: { userId: string; orgId: string | null; kind: string; sessionId: string; endpoint: string; p256dh: string; auth: string; userAgent?: string | null }) {
  const db = await getDb();
  const w = schema.webPushSubscriptions;
  await db.insert(w).values({ id: newId("wps"), ...input, userAgent: input.userAgent?.slice(0, 200) ?? null })
    .onConflictDoUpdate({ target: w.endpoint, set: { userId: input.userId, orgId: input.orgId, kind: input.kind, sessionId: input.sessionId, p256dh: input.p256dh, auth: input.auth, revokedAt: null, failCount: 0, userAgent: input.userAgent?.slice(0, 200) ?? null } });
}

export async function removeSubscription(endpoint: string, userId: string) {
  const db = await getDb();
  await db.update(schema.webPushSubscriptions).set({ revokedAt: new Date() })
    .where(and(eq(schema.webPushSubscriptions.endpoint, endpoint), eq(schema.webPushSubscriptions.userId, userId)));
}
