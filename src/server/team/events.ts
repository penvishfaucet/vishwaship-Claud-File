import "server-only";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";

/** A drizzle database or transaction handle. */
export type Tx = Pick<Awaited<ReturnType<typeof getDb>>, "insert" | "update" | "select" | "delete" | "execute">;

/**
 * Outbox. Write the event with the SAME transaction handle as the change it describes: if the change rolls back, so
 * does the event. Automation rules run only on committed events (see automation.ts → dispatchPendingEvents).
 */
export async function emitEvent(tx: Tx, e: { type: string; recordType: string; recordId: string; actorUserId?: string | null; payload?: Record<string, unknown> }): Promise<string> {
  const id = newId("evt");
  await tx.insert(schema.domainEvents).values({ id, type: e.type, recordType: e.recordType, recordId: e.recordId, actorUserId: e.actorUserId ?? null, payload: e.payload ?? {} });
  return id;
}
