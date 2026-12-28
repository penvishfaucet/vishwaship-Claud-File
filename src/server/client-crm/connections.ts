import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { decryptJson, encryptJson } from "@/server/security/crypto";
import { newId, randomToken } from "@/server/util/ids";
import type { CrmActor } from "./actor";
import { CrmError, log, needOwner } from "./core";

/** Tokens of a customer account's own Meta Page / WhatsApp number: encrypted (AES-256-GCM), read only on the server. */
const C = schema.ccrmConnections;
export type Connection = typeof C.$inferSelect;
export type Kind = "meta" | "meta_login" | "whatsapp";
export const secretOf = <T>(c: Pick<Connection, "secretEnc">) => decryptJson<T>(c.secretEnc);
export async function connection(orgId: string, kind: Kind): Promise<Connection | null> {
  const [c] = await (await getDb()).select().from(C).where(and(eq(C.orgId, orgId), eq(C.kind, kind))).orderBy(C.createdAt).limit(1);
  return c ?? null;
}
/** One connection of a kind per account: a new one takes the place of the old one, whose token is deleted. */
export async function saveConnection(a: CrmActor, kind: Kind, v: { externalId: string; name: string; secret: unknown; config?: Record<string, unknown> }) {
  needOwner(a);
  const db = await getDb();
  const old = await connection(a.orgId, kind);
  const same = old?.externalId === v.externalId;
  await db.transaction(async (tx) => {
    await tx.delete(C).where(and(eq(C.orgId, a.orgId), eq(C.kind, kind)));
    // the webhook address of a number that is only saved again stays the same
    await tx.insert(C).values({ id: newId("ccn"), orgId: a.orgId, kind, externalId: v.externalId, name: v.name.slice(0, 200), secretEnc: encryptJson(v.secret), config: { ...(same ? (old!.config as object) : {}), ...v.config },
      webhookKey: same ? old!.webhookKey : randomToken(24), lastOkAt: new Date(), lastEventAt: same ? old!.lastEventAt : null, createdBy: a.viaStaff ?? a.userId });
  });
  if (kind !== "meta_login") await log(a, `${kind}_connect`, v.externalId, { name: v.name });
}
export async function disconnect(a: CrmActor, kind: "meta" | "whatsapp") {
  needOwner(a);
  await (await getDb()).delete(C).where(and(eq(C.orgId, a.orgId), eq(C.kind, kind)));
  await log(a, `${kind}_disconnect`, a.orgId);
}
export async function noteResult(id: string, error: string | null, config?: Record<string, unknown>) {
  await (await getDb()).update(C).set({ lastError: error?.slice(0, 300) ?? null, ...(error ? {} : { lastOkAt: new Date() }), ...(config ? { config } : {}), updatedAt: new Date() }).where(eq(C.id, id));
}
export const idOk = (s: string, what: string) => { const v = s.trim(); if (!/^\d{5,25}$/.test(v)) throw new CrmError(`${what} is a number, for example 102938475610293`); return v; };
export const tokenOk = (s: string) => { const v = s.trim(); if (!/^[\w.|-]{30,1000}$/.test(v)) throw new CrmError("Paste the full access token from Meta"); return v; };
