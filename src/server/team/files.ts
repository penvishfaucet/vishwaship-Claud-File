import "server-only";
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { hmacSha256Hex, safeEqual } from "@/server/security/crypto";
import { getPrivate, newKey, putPrivate, sniffUpload } from "@/server/storage";
import { newId } from "@/server/util/ids";

/**
 * Private portal documents (CVs, joining documents, offer PDFs). Stored with the existing encrypted private storage.
 * Nobody gets a storage key: viewers get a link that expires in 5 minutes, is bound to the file AND to the viewer,
 * and every link issued is recorded in team_file_access (append-only).
 */
export class FileError extends Error {}
export const LINK_TTL_SEC = 300;

export async function saveTeamFile(a: { ownerType: string; ownerId: string; kind: string; sensitivity?: "private" | "kyc"; file: File | { name: string; buffer: Buffer }; uploadedBy: string | null }) {
  const buf = "buffer" in a.file ? a.file.buffer : Buffer.from(await a.file.arrayBuffer());
  const sniff = sniffUpload(buf);
  if (!sniff) throw new FileError("Please upload a PDF, JPG or PNG file up to 5 MB.");
  const key = newKey(`team/${a.kind}`, sniff.ext);
  await putPrivate(key, buf);
  const id = newId("tf");
  const db = await getDb();
  await db.insert(schema.teamFiles).values({
    id, storageKey: key, ownerType: a.ownerType, ownerId: a.ownerId, kind: a.kind, sensitivity: a.sensitivity ?? "private",
    fileName: a.file.name.slice(0, 120).replace(/[^\w.\- ]/g, "_") || `file.${sniff.ext}`, mime: sniff.mime, sizeBytes: buf.length,
    sha256: createHash("sha256").update(buf).digest("hex"), uploadedBy: a.uploadedBy,
  });
  return { id, mime: sniff.mime, sizeBytes: buf.length };
}

const secret = () => process.env.APP_ENCRYPTION_KEY ?? "dev";
const sign = (fileId: string, viewerId: string, exp: number) => hmacSha256Hex(secret(), `teamfile:${fileId}:${viewerId}:${exp}`);

/**
 * Issue an expiring link. The CALLER must already have authorised the viewer for the record the file belongs to
 * (and, for KYC files, checked the kyc_documents field grant). This function records the access.
 */
export async function issueFileLink(a: { fileId: string; viewerId: string; viewerKind: "staff" | "candidate"; purpose: string }): Promise<string> {
  const db = await getDb();
  const [f] = await db.select().from(schema.teamFiles).where(eq(schema.teamFiles.id, a.fileId));
  if (!f || f.deletedAt) throw new FileError("This file is no longer available.");
  await db.insert(schema.teamFileAccess).values({ id: newId("tfa"), fileId: f.id, userId: a.viewerId, userKind: a.viewerKind, purpose: a.purpose });
  const exp = Math.floor(Date.now() / 1000) + LINK_TTL_SEC;
  return `/api/team/files/${f.id}/?exp=${exp}&sig=${sign(f.id, a.viewerId, exp)}`;
}

/** Serve step: the link must be unexpired, correctly signed, and opened by the same signed-in viewer it was issued to. */
export async function readFileByLink(a: { fileId: string; viewerId: string; exp: string; sig: string }): Promise<{ buf: Buffer; mime: string; fileName: string } | null> {
  const exp = Number(a.exp);
  if (!Number.isFinite(exp) || exp < Date.now() / 1000) return null;
  if (!safeEqual(sign(a.fileId, a.viewerId, exp), a.sig)) return null;
  const db = await getDb();
  const [f] = await db.select().from(schema.teamFiles).where(eq(schema.teamFiles.id, a.fileId));
  if (!f || f.deletedAt) return null;
  return { buf: await getPrivate(f.storageKey), mime: f.mime, fileName: f.fileName };
}

export async function fileMeta(fileId: string) {
  const db = await getDb();
  const [f] = await db.select().from(schema.teamFiles).where(eq(schema.teamFiles.id, fileId));
  return f ?? null;
}
