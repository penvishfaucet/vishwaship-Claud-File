import "server-only";
import { createHash } from "node:crypto";
import { and, asc, eq, isNull } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { getBlob, putBlob, storageDriver } from "@/server/storage";
import { hotCache } from "./hot-cache";

/**
 * Store photos. A photo never changes under its id, so the server keeps recently shown ones in memory (at most 48 MB).
 * Every photo is also copied to the private file storage (copyPhotosToStorage) and the copy is read back and compared.
 * The database copy stays for now; a photo without one is read from the file storage.
 */
type Photo = { mime: string; data: Buffer };
const photos = hotCache<Photo | null>("store-photos", { ttlMs: 60 * 60_000, staleMs: 24 * 3600_000, maxWeight: 48 * 1024 * 1024, keep: (p) => !!p, weigh: (p) => p?.data.length ?? 1 });

export const photoKey = (id: string) => `store-media/${id}.bin`;
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const T = schema.storeMedia;

export const readPhoto = (id: string): Promise<Photo | null> => photos.get(id, async () => {
  const [m] = await (await getDb()).select({ mime: T.mime, data: T.data, storageKey: T.storageKey }).from(T).where(eq(T.id, id));
  if (!m) return null;
  if (m.data) return { mime: m.mime, data: Buffer.from(m.data) };
  if (!m.storageKey) return null;
  return { mime: m.mime, data: await getBlob(m.storageKey) };
});

/**
 * Copy up to `limit` photos that have no copy yet, one at a time. Marked as copied only after the file was read back
 * and is identical. Without a bucket (local disk is wiped on every deploy) nothing is done.
 */
export async function copyPhotosToStorage(limit = 15, budgetMs = 60_000): Promise<{ copied: number; more: boolean }> {
  if (storageDriver() !== "s3") return { copied: 0, more: false };
  const db = await getDb(), t0 = Date.now();
  const todo = await db.select({ id: T.id }).from(T).where(isNull(T.storageKey)).orderBy(asc(T.createdAt)).limit(limit);
  let copied = 0;
  for (const { id } of todo) {
    if (Date.now() - t0 > budgetMs) return { copied, more: true };
    const [m] = await db.select({ data: T.data }).from(T).where(eq(T.id, id));
    if (!m?.data) continue;
    const data = Buffer.from(m.data), key = photoKey(id);
    await putBlob(key, data, 30_000);
    if (sha(await getBlob(key)) !== sha(data)) throw new Error(`Photo ${id}: the copy in file storage is not identical`);
    await db.update(T).set({ storageKey: key }).where(and(eq(T.id, id), isNull(T.storageKey)));
    copied++;
  }
  return { copied, more: todo.length === limit };
}
