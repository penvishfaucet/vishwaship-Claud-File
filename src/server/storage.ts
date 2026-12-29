import "server-only";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { dirname, join, normalize } from "node:path";
import { decrypt, encrypt, hmacSha256Hex, safeEqual } from "@/server/security/crypto";
import { randomToken } from "@/server/util/ids";

/**
 * Private document storage. Files are always encrypted (AES-GCM, APP_ENCRYPTION_KEY) before they leave the app.
 * - S3_ENDPOINT + S3_BUCKET + S3_ACCESS_KEY_ID + S3_SECRET_ACCESS_KEY set → private S3-compatible bucket
 *   (Cloudflare R2, Backblaze B2, AWS S3, …). Needed on hosts whose disk is replaced on every deploy (Hostinger).
 * - Otherwise → ./.data/private on local disk (development).
 * Reads fall back to local disk so files saved before the bucket was configured still open.
 * Documents are NEVER served from /public; viewers get short-lived signed links (/api/files).
 */
const ROOT = join(process.cwd(), ".data", "private");

type S3Conf = { endpoint: string; bucket: string; region: string; accessKeyId: string; secretAccessKey: string };
function s3Conf(): S3Conf | null {
  const endpoint = process.env.S3_ENDPOINT?.trim().replace(/\/+$/, "");
  const bucket = process.env.S3_BUCKET?.trim();
  const accessKeyId = process.env.S3_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.S3_SECRET_ACCESS_KEY?.trim();
  if (!endpoint || !bucket || !accessKeyId || !secretAccessKey) return null;
  return { endpoint, bucket, accessKeyId, secretAccessKey, region: process.env.S3_REGION?.trim() || "auto" };
}
export const storageDriver = () => (s3Conf() ? "s3" : "disk");

let s3Client: { c: S3Conf; client: import("aws4fetch").AwsClient } | null = null;
async function s3(): Promise<{ c: S3Conf; client: import("aws4fetch").AwsClient } | null> {
  const c = s3Conf();
  if (!c) return null;
  if (!s3Client || s3Client.c.accessKeyId !== c.accessKeyId || s3Client.c.endpoint !== c.endpoint) {
    const { AwsClient } = await import("aws4fetch");
    s3Client = { c, client: new AwsClient({ accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, region: c.region, service: "s3" }) };
  }
  return s3Client;
}
// Path-style URL (works for R2, B2, MinIO and AWS); keys are already restricted to [a-z0-9_-/.] by safeKey().
const objectUrl = (c: S3Conf, key: string) => `${c.endpoint}/${encodeURIComponent(c.bucket)}/${key}`;

function safeKey(key: string) {
  if (!/^[a-z0-9_\-/]+\.[a-z0-9]+$/i.test(key) || key.includes("..") || key.startsWith("/")) throw new Error("Invalid storage key");
  return key;
}

function safePath(key: string) {
  if (!/^[a-z0-9_\-/]+\.[a-z0-9]+$/i.test(key) || key.includes("..")) throw new Error("Invalid storage key");
  const p = normalize(join(ROOT, key));
  if (!p.startsWith(ROOT)) throw new Error("Invalid storage key");
  return p;
}

/** PUT a buffer with an explicit Content-Length (some S3-compatible stores, e.g. Backblaze B2, require it). */
function sendWithLength(url: string, headers: Headers, body: Buffer, timeoutMs = 30_000): Promise<{ ok: boolean; status: number }> {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const h: Record<string, string> = {};
    headers.forEach((v, k) => { h[k] = v; });
    h["content-length"] = String(body.length);
    const req = (u.protocol === "http:" ? httpRequest : httpsRequest)(u, { method: "PUT", headers: h, timeout: timeoutMs }, (res) => {
      res.resume();
      res.on("end", () => resolve({ ok: (res.statusCode ?? 0) >= 200 && (res.statusCode ?? 0) < 300, status: res.statusCode ?? 0 }));
    });
    req.on("timeout", () => req.destroy(new Error("File storage timed out")));
    req.on("error", reject);
    req.end(body);
  });
}

export async function putPrivate(key: string, data: Buffer) {
  const body = encrypt(data.toString("base64"));
  const b = await s3();
  if (b) {
    // Sign, then send the bytes with Node's own HTTP client and an explicit Content-Length: inside the app a signed
    // Request reaches the network as a stream (no Content-Length), which Backblaze B2 rejects with HTTP 411.
    const bytes = Buffer.from(body, "utf8");
    const signed = await b.client.sign(objectUrl(b.c, safeKey(key)), { method: "PUT", body: bytes, headers: { "content-type": "application/octet-stream" } });
    const res = await sendWithLength(signed.url, signed.headers, bytes);
    if (!res.ok) throw new Error(`File storage rejected the upload (HTTP ${res.status}). Check the S3_* settings.`);
    return;
  }
  const p = safePath(key);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, body);
}

export async function getPrivate(key: string): Promise<Buffer> {
  const b = await s3();
  if (b) {
    const res = await b.client.fetch(objectUrl(b.c, safeKey(key)), { method: "GET" });
    if (res.ok) return Buffer.from(decrypt(await res.text()), "base64");
    if (res.status !== 404) throw new Error(`File storage error (HTTP ${res.status})`);
    // not in the bucket: maybe saved on disk before the bucket was configured
  }
  return Buffer.from(decrypt(await readFile(safePath(key), "utf8")), "base64");
}

/** Admin check: write, read back and delete a small test object. */
export async function testStorage(): Promise<{ ok: boolean; driver: "s3" | "disk"; message: string }> {
  const b = await s3();
  if (!b) return { ok: true, driver: "disk", message: "Using local disk (.data/private). Files are lost when the host replaces the disk on deploy." };
  const key = `healthcheck/${randomToken(8).replace(/[^a-z0-9]/gi, "x")}.txt`;
  try {
    await putPrivate(key, Buffer.from("ok"));
    const back = (await getPrivate(key)).toString();
    await b.client.fetch(objectUrl(b.c, key), { method: "DELETE" });
    return back === "ok" ? { ok: true, driver: "s3", message: `Bucket "${b.c.bucket}" works: upload, download and delete succeeded.` } : { ok: false, driver: "s3", message: "Bucket returned different content" };
  } catch (e) {
    return { ok: false, driver: "s3", message: (e as Error).message };
  }
}

/** Short-lived signed link (default 5 min) for authorised viewers. */
export function signedLink(key: string, ttlSec = 300) {
  const exp = Math.floor(Date.now() / 1000) + ttlSec;
  const sig = hmacSha256Hex(process.env.APP_ENCRYPTION_KEY ?? "dev", `${key}:${exp}`);
  return `/api/files?key=${encodeURIComponent(key)}&exp=${exp}&sig=${sig}`;
}
export function verifyLink(key: string, exp: string, sig: string) {
  if (Number(exp) < Date.now() / 1000) return false;
  return safeEqual(hmacSha256Hex(process.env.APP_ENCRYPTION_KEY ?? "dev", `${key}:${exp}`), sig);
}

const MAGIC: Array<[string, number[]]> = [["application/pdf", [0x25, 0x50, 0x44, 0x46]], ["image/png", [0x89, 0x50, 0x4e, 0x47]], ["image/jpeg", [0xff, 0xd8, 0xff]]];
/** Validate by content (magic bytes), not by the client-supplied type. Max 5 MB. */
export function sniffUpload(buf: Buffer): { mime: string; ext: string } | null {
  if (buf.length === 0 || buf.length > 5 * 1024 * 1024) return null;
  for (const [mime, sig] of MAGIC) if (sig.every((b, i) => buf[i] === b)) return { mime, ext: mime === "application/pdf" ? "pdf" : mime === "image/png" ? "png" : "jpg" };
  return null;
}

export const newKey = (prefix: string, ext: string) => `${prefix}/${randomToken(12).replace(/[^a-z0-9]/gi, "x")}.${ext}`;

// ---- raw objects (database backups): the caller encrypts; bytes are stored as they are ----
/** Store bytes as they are (already encrypted by the caller). Large uploads get a long timeout. */
export async function putBlob(key: string, data: Buffer, timeoutMs = 10 * 60_000) {
  const b = await s3();
  if (b) {
    const signed = await b.client.sign(objectUrl(b.c, safeKey(key)), { method: "PUT", body: data, headers: { "content-type": "application/octet-stream" } });
    const res = await sendWithLength(signed.url, signed.headers, data, timeoutMs);
    if (!res.ok) throw new Error(`File storage rejected the upload (HTTP ${res.status}). Check the S3_* settings.`);
    return;
  }
  const p = safePath(key);
  await mkdir(dirname(p), { recursive: true });
  await writeFile(p, data);
}

/** Size in bytes, or null when the object does not exist. */
export async function blobSize(key: string): Promise<number | null> {
  const b = await s3();
  if (b) {
    const res = await b.client.fetch(objectUrl(b.c, safeKey(key)), { method: "HEAD" });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`File storage error (HTTP ${res.status})`);
    return Number(res.headers.get("content-length") ?? 0);
  }
  try { return (await stat(safePath(key))).size; } catch { return null; }
}

export async function getBlob(key: string): Promise<Buffer> {
  const b = await s3();
  if (b) {
    const res = await b.client.fetch(objectUrl(b.c, safeKey(key)), { method: "GET" });
    if (!res.ok) throw new Error(res.status === 404 ? "No such file in storage" : `File storage error (HTTP ${res.status})`);
    return Buffer.from(await res.arrayBuffer());
  }
  return readFile(safePath(key));
}

/** Delete an object; a missing object is not an error. */
export async function deleteBlob(key: string) {
  const b = await s3();
  if (b) {
    const res = await b.client.fetch(objectUrl(b.c, safeKey(key)), { method: "DELETE" });
    if (!res.ok && res.status !== 404) throw new Error(`File storage error (HTTP ${res.status})`);
    return;
  }
  await rm(safePath(key), { force: true });
}

/**
 * Delete an object with all its versions. Backblaze B2 always keeps versions: a plain DELETE only hides the file there.
 * Falls back to the plain delete when the store does not list versions.
 */
export async function deleteForever(key: string) {
  const b = await s3();
  if (b) {
    try {
      const res = await b.client.fetch(`${b.c.endpoint}/${encodeURIComponent(b.c.bucket)}?versions&prefix=${encodeURIComponent(safeKey(key))}`, { method: "GET" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      for (const v of versionsOf(await res.text(), key)) {
        const d = await b.client.fetch(`${objectUrl(b.c, key)}?versionId=${encodeURIComponent(v)}`, { method: "DELETE" });
        if (!d.ok && d.status !== 404) throw new Error(`HTTP ${d.status}`);
      }
      return;
    } catch (e) { console.error("[storage] versions not deleted, file only hidden:", (e as Error).message); }
  }
  await deleteBlob(key);
}
/** Version ids of exactly this key in an S3 ListObjectVersions answer (files and delete markers). */
export function versionsOf(xml: string, key: string): string[] {
  return [...xml.matchAll(/<(Version|DeleteMarker)>([\s\S]*?)<\/\1>/g)].filter((m) => /<Key>([^<]*)<\/Key>/.exec(m[2])?.[1] === key)
    .flatMap((m) => /<VersionId>([^<]+)<\/VersionId>/.exec(m[2])?.[1] ?? []);
}
