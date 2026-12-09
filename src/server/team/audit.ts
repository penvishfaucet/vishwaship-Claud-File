import "server-only";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";

type Tx = { insert: Awaited<ReturnType<typeof getDb>>["insert"] };

/**
 * Portal audit entry: who, what, before / after, when, and the reason for overrides. The table is append-only
 * (database trigger, migration 0083). Pass `tx` to write it inside the same transaction as the change.
 * Never put salary figures, document contents or bank numbers in before / after: record that they changed, not the values.
 */
export async function teamAudit(e: {
  actorUserId: string | null; actorKind?: "staff" | "candidate" | "system" | "provider"; action: string; targetType: string; targetId: string;
  before?: Record<string, unknown> | null; after?: Record<string, unknown> | null; reason?: string | null; details?: Record<string, unknown>;
}, tx?: Tx) {
  const db = tx ?? (await getDb());
  await db.insert(schema.auditLog).values({
    id: newId("aud"), actorUserId: e.actorUserId, actorKind: e.actorKind ?? "staff", action: e.action, targetType: e.targetType, targetId: e.targetId,
    before: e.before ?? null, after: e.after ?? null, reason: e.reason ?? null, details: e.details ?? null,
  });
}
