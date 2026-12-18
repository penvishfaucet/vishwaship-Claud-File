import "server-only";
import { hasFeature } from "@/server/features";
import { createHash } from "node:crypto";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { NextResponse } from "next/server";
import { getDb, schema } from "@/server/db/client";
import { sha256, safeEqual } from "@/server/security/crypto";
import { clientIp, rateLimit } from "@/server/security/rate-limit";

export const API_SCOPES = ["quotes:read", "orders:read", "orders:write", "shipments:write", "tracking:read", "labels:read", "ndr:write"] as const;
export type ApiScope = (typeof API_SCOPES)[number];

export function v1Error(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

export type ApiKeyRow = typeof schema.apiKeys.$inferSelect;
export const AUTO_BOOK = ["off", "rules", "cheapest"] as const;

/** Too many wrong keys from one IP -> that IP is refused for a while (stops guessing; secrets are 256-bit anyway). */
const BAD_AUTH_LIMIT = 20, BAD_AUTH_WINDOW = 600;
async function badAuth(ip: string, message: string) {
  await rateLimit(`api-bad:${ip}`, BAD_AUTH_LIMIT, BAD_AUTH_WINDOW);
  return { ok: false as const, res: v1Error(401, "unauthorized", message) };
}

/** Is this IP allowed by the key's list? Exact IPv4/IPv6 match or an IPv4 prefix ending in "." / "*" (e.g. 49.36.12.*). */
export function ipAllowed(list: string[], ip: string) {
  if (!list.length) return true;
  const plain = ip.replace(/^::ffff:/, "");
  return list.some((x) => {
    const r = x.trim().replace(/\*$/, "");
    return r && (r === plain || (r.endsWith(".") && plain.startsWith(r)));
  });
}

/** Bearer <key_id>.<secret>; tenant comes from the key, never from the request. */
/** scope null = any valid key (e.g. GET /me to test the connection). */
export async function apiKeyAuth(req: Request, scope: ApiScope | null) {
  const ip = clientIp(req);
  const db = await getDb();
  const [blocked] = await db.select({ count: schema.rateLimits.count, at: schema.rateLimits.windowStart }).from(schema.rateLimits).where(eq(schema.rateLimits.key, `api-bad:${ip}`));
  if (blocked && blocked.count >= BAD_AUTH_LIMIT && blocked.at.getTime() > Date.now() - BAD_AUTH_WINDOW * 1000) {
    return { ok: false as const, res: NextResponse.json({ error: { code: "rate_limited", message: "Too many failed API key attempts from this IP. Try again in 10 minutes." } }, { status: 429, headers: { "retry-after": "600" } }) };
  }
  const h = req.headers.get("authorization") ?? "";
  const m = /^Bearer (vsk_[A-Za-z0-9]+)\.([A-Za-z0-9_-]{20,})$/.exec(h);
  if (!m) return badAuth(ip, "Missing or malformed API key. Send: Authorization: Bearer <API Key>.<API Secret>");
  const [k] = await db.select().from(schema.apiKeys).where(and(eq(schema.apiKeys.id, m[1]), isNull(schema.apiKeys.revokedAt), or(isNull(schema.apiKeys.expiresAt), gt(schema.apiKeys.expiresAt, new Date()))));
  if (!k || !safeEqual(k.secretHash, sha256(m[2]))) return badAuth(ip, "Invalid API key");
  if (!ipAllowed((k.allowedIps as string[]) ?? [], ip)) return { ok: false as const, res: v1Error(403, "ip_not_allowed", `This API key cannot be used from IP ${ip}. Add it to the key's allowed IPs in Profile > API Keys.`) };
  if (scope && !(k.scopes as string[]).includes(scope)) return { ok: false as const, res: v1Error(403, "forbidden", `This API key does not have the permission ${scope}`) };
  if (!k.orgId) return { ok: false as const, res: v1Error(403, "forbidden", "Service-account keys must use the admin API") };
  if (!(await hasFeature(k.orgId, "api_integration"))) return { ok: false as const, res: v1Error(403, "forbidden", "API integration is not enabled for this account") };
  const [org] = await db.select({ status: schema.orgs.status }).from(schema.orgs).where(eq(schema.orgs.id, k.orgId));
  if (!org || org.status === "suspended") return { ok: false as const, res: v1Error(403, "account_inactive", "This Vishwaship account is not active. Contact Vishwaship support.") };
  const rl = await rateLimit(`api:${k.id}`, 120, 60);
  if (!rl.ok) return { ok: false as const, res: NextResponse.json({ error: { code: "rate_limited", message: "Rate limit exceeded (120 requests per minute per key)" } }, { status: 429, headers: { "retry-after": String(rl.retryAfter) } }) };
  // lastUsedAt at most once a minute (saves a write on every call)
  if (!k.lastUsedAt || Date.now() - k.lastUsedAt.getTime() > 60_000) await db.update(schema.apiKeys).set({ lastUsedAt: new Date() }).where(eq(schema.apiKeys.id, k.id));
  return { ok: true as const, orgId: k.orgId, keyId: k.id, key: k };
}

/** Idempotency for mutations: same key + same body replays the stored response; different body -> 409. */
export async function withIdempotency(req: Request, orgId: string, keyId: string, body: string, run: () => Promise<{ status: number; body: unknown }>) {
  const ik = req.headers.get("idempotency-key");
  if (!ik || ik.length > 100) return v1Error(400, "validation_error", "Idempotency-Key header is required for this request");
  const db = await getDb();
  const key = `${orgId}:${keyId}:${ik}`;
  const hash = createHash("sha256").update(body).digest("hex");
  const [prev] = await db.select().from(schema.idempotencyRecords).where(eq(schema.idempotencyRecords.key, key));
  if (prev) {
    if (prev.requestHash !== hash) return v1Error(409, "conflict", "Idempotency-Key was used with a different request body");
    if (prev.responseStatus) return NextResponse.json(prev.responseBody, { status: prev.responseStatus, headers: { "idempotent-replay": "true" } });
    return v1Error(409, "conflict", "A request with this Idempotency-Key is still in progress");
  }
  await db.insert(schema.idempotencyRecords).values({ key, requestHash: hash });
  const out = await run();
  await db.update(schema.idempotencyRecords).set({ responseStatus: out.status, responseBody: out.body as object }).where(eq(schema.idempotencyRecords.key, key));
  return NextResponse.json(out.body, { status: out.status });
}
