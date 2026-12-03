import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { audit } from "@/server/audit";
import { newId } from "@/server/util/ids";

/**
 * Versioned markup rules. A change never edits an existing row: it clears the active row and
 * inserts a new version, so saved quotes keep the rule they were priced with.
 */
async function nextVersion(provider: string, orgId: string | null) {
  const db = await getDb();
  const [last] = await db.select().from(schema.markupRules)
    .where(and(eq(schema.markupRules.provider, provider), orgId ? eq(schema.markupRules.orgId, orgId) : isNull(schema.markupRules.orgId)))
    .orderBy(desc(schema.markupRules.version)).limit(1);
  return (last?.version ?? 0) + 1;
}

async function clearActive(provider: string, orgId: string | null) {
  const db = await getDb();
  await db.update(schema.markupRules).set({ clearedAt: new Date() })
    .where(and(eq(schema.markupRules.provider, provider), orgId ? eq(schema.markupRules.orgId, orgId) : isNull(schema.markupRules.orgId), isNull(schema.markupRules.clearedAt)));
}

export async function setMarkup(provider: string, orgId: string | null, bps: number, actorUserId: string) {
  if (!Number.isInteger(bps) || bps < 0 || bps > 50_000) throw new Error("Markup must be between 0% and 500%");
  const db = await getDb();
  const version = await nextVersion(provider, orgId);
  await clearActive(provider, orgId);
  const id = newId("mk");
  await db.insert(schema.markupRules).values({ id, provider, orgId, bps, version, effectiveFrom: new Date(), createdBy: actorUserId });
  await audit({ actorUserId, actorKind: "staff", orgId, action: orgId ? "pricing.override_set" : "pricing.global_set", targetType: "markup_rule", targetId: id, details: { provider, bps, version } });
  return { id, version };
}

export async function clearOverride(provider: string, orgId: string, actorUserId: string) {
  await clearActive(provider, orgId);
  await audit({ actorUserId, actorKind: "staff", orgId, action: "pricing.override_cleared", details: { provider } });
}

/** Remove a provider / service default so that provider falls back to the global default. */
export async function clearProviderDefault(provider: string, actorUserId: string) {
  if (provider === "*") throw new Error("The global default cannot be cleared");
  await clearActive(provider, null);
  await audit({ actorUserId, actorKind: "staff", action: "pricing.provider_default_cleared", details: { provider } });
}

/**
 * A client's own margin per provider (Admin → Customers → Pricing). Each entry: bps, or null = back to the default.
 * Only what changed gets a new version; returns the keys that changed.
 */
export async function saveClientMargins(orgId: string, wanted: Array<{ key: string; bps: number | null }>, actorUserId: string) {
  const db = await getDb();
  const active = await db.select().from(schema.markupRules).where(and(eq(schema.markupRules.orgId, orgId), isNull(schema.markupRules.clearedAt)));
  const current = (key: string) => active.filter((r) => r.provider === key).sort((a, b) => b.version - a.version)[0];
  const changed: string[] = [];
  for (const w of wanted) {
    const cur = current(w.key);
    if (w.bps == null) { if (cur) { await clearOverride(w.key, orgId, actorUserId); changed.push(w.key); } }
    else if (!cur || cur.bps !== w.bps) { await setMarkup(w.key, orgId, w.bps, actorUserId); changed.push(w.key); }
  }
  return changed;
}
