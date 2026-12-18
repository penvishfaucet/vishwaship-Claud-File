import "server-only";
import { randomBytes } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { sha256 } from "@/server/security/crypto";
import { randomToken } from "@/server/util/ids";
import { z } from "zod";
import { AUTO_BOOK, type ApiScope } from "./auth";

/** Limits a customer (or the owner) sets on a key. Upper caps protect Vishwaship from a runaway or stolen key. */
export const MAX_DAILY_ORDERS = 5000;
export const MAX_ORDER_VALUE_RUPEES = 5_00_000;
const ip = z.string().trim().regex(/^(\d{1,3}\.){1,3}(\d{1,3}|\*)?$|^[0-9a-fA-F:]{2,39}$/, "Enter an IP like 49.36.12.7 or 49.36.12.*");
export const KeyLimits = z.object({
  dailyOrderLimit: z.number().int().min(1).max(MAX_DAILY_ORDERS).optional(),
  maxOrderValueRupees: z.number().min(100).max(MAX_ORDER_VALUE_RUPEES).optional(),
  allowedIps: z.array(ip).max(20).optional(),
  autoBook: z.enum(AUTO_BOOK).optional(),
});
export type KeyLimitsInput = z.infer<typeof KeyLimits>;
const limitCols = (l: KeyLimitsInput) => ({
  ...(l.dailyOrderLimit !== undefined ? { dailyOrderLimit: l.dailyOrderLimit } : {}),
  ...(l.maxOrderValueRupees !== undefined ? { maxOrderValuePaise: Math.round(l.maxOrderValueRupees * 100) } : {}),
  ...(l.allowedIps !== undefined ? { allowedIps: [...new Set(l.allowedIps.map((x) => x.replace(/\*$/, "")))] } : {}),
  ...(l.autoBook !== undefined ? { autoBook: l.autoBook } : {}),
});

/** Change a key's limits (not its secret or scopes). */
export async function updateKeyLimits(id: string, orgId: string | undefined, l: KeyLimitsInput) {
  const db = await getDb();
  const where = orgId ? and(eq(schema.apiKeys.id, id), eq(schema.apiKeys.orgId, orgId)) : eq(schema.apiKeys.id, id);
  const r = await db.update(schema.apiKeys).set(limitCols(l)).where(where).returning({ id: schema.apiKeys.id, orgId: schema.apiKeys.orgId });
  return r[0] ?? null;
}

/**
 * Vishwaship API credentials (for /api/v1). Key ID is public; the secret is shown ONCE and only its
 * SHA-256 hash is stored. Callers send:  Authorization: Bearer <key_id>.<secret>
 * Every key belongs to one customer workspace (orgId) — that is the tenant the API acts for.
 */
const newSecret = () => randomToken(32);

export async function createApiKey(a: { orgId: string; label: string; scopes: ApiScope[]; expiresInDays?: number; createdBy: string } & KeyLimitsInput) {
  const id = `vsk_${randomBytes(8).toString("hex")}`; // always 16 hex chars
  const secret = newSecret();
  const db = await getDb();
  await db.insert(schema.apiKeys).values({
    id, orgId: a.orgId, label: a.label, secretHash: sha256(secret), scopes: a.scopes, createdBy: a.createdBy,
    expiresAt: a.expiresInDays ? new Date(Date.now() + a.expiresInDays * 86400_000) : null,
    ...limitCols(a),
  });
  return { id, secret };
}

/** Rotate: issue a new secret for the same key ID; the old secret stops working immediately. */
export async function rotateApiKey(id: string, orgId?: string) {
  const secret = newSecret();
  const db = await getDb();
  const where = orgId ? and(eq(schema.apiKeys.id, id), eq(schema.apiKeys.orgId, orgId)) : eq(schema.apiKeys.id, id);
  const [k] = await db.select().from(schema.apiKeys).where(where);
  if (!k || k.revokedAt) return null;
  await db.update(schema.apiKeys).set({ secretHash: sha256(secret) }).where(eq(schema.apiKeys.id, id));
  return { id, secret };
}

export async function revokeApiKey(id: string, orgId?: string) {
  const db = await getDb();
  const where = orgId ? and(eq(schema.apiKeys.id, id), eq(schema.apiKeys.orgId, orgId)) : eq(schema.apiKeys.id, id);
  const r = await db.update(schema.apiKeys).set({ revokedAt: new Date() }).where(where).returning({ id: schema.apiKeys.id, orgId: schema.apiKeys.orgId });
  return r[0] ?? null;
}
