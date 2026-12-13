import "server-only";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import type { ProviderContext } from "@/server/providers/types";
import { metaUploadMedia } from "./meta";

/**
 * Header photos of Meta templates are sent by media ID, not by link (2026-12-08: sends failed with
 * "#131053 Media upload error — Your server hosting media content did not respond back in time": Meta's fetchers
 * could not get the photo from our host in time). The photo is uploaded once per sending number and the ID reused;
 * Meta keeps uploaded media for 30 days, so it is uploaded again after 25.
 */
const KEEP_MS = 25 * 86_400_000;
/** "en": the photos were redrawn with English text (2026-12-14), so IDs saved before that are not reused. */
const PHOTO_VERSION = "en";
const key = (phoneId: string, path: string) => `wa_media:${phoneId}:${path}#${PHOTO_VERSION}`;

/** A file under public/ (e.g. /wa/cod_confirmation.jpg); over HTTP from our own site when the build has no public folder. */
export async function readPublicFile(path: string): Promise<Uint8Array | undefined> {
  const { readFile } = await import("node:fs/promises");
  const { join } = await import("node:path");
  try { return new Uint8Array(await readFile(join(process.cwd(), "public", path))); } catch { /* standalone build: read it over HTTP */ }
  const base = (process.env.APP_URL ?? "https://vishwaship.com").replace(/\/$/, "");
  const { safeFetch } = await import("@/server/security/safe-fetch");
  const res = await safeFetch(`${base}${path}`, { timeoutMs: 20_000, allowedHosts: [new URL(base).hostname] }).catch(() => null);
  return res?.ok ? new Uint8Array(await res.arrayBuffer()) : undefined;
}

/** Meta media ID of a header photo for this sending number (uploaded on first use). Null when it cannot be uploaded. */
export async function headerMediaId(ctx: ProviderContext, path: string, now = Date.now()): Promise<string | null> {
  const phoneId = String(ctx.secrets.phoneNumberId ?? "");
  if (!phoneId) return null;
  const db = await getDb();
  const [row] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, key(phoneId, path)));
  const saved = row?.value as { id?: string; at?: number } | undefined;
  if (saved?.id && saved.at && now - saved.at < KEEP_MS) return saved.id;
  const bytes = await readPublicFile(path);
  if (!bytes) { console.error("[wa media] cannot read", path); return null; }
  const up = await metaUploadMedia(ctx, bytes, path.split("/").pop() || "header.jpg");
  if (!up.ok) { console.error("[wa media] upload", path, up.message); return null; }
  const value = { id: up.id, at: now };
  await db.insert(schema.pricingSettings).values({ key: key(phoneId, path), value })
    .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  return up.id;
}

/** Meta could not use the saved photo: upload it again next time. */
export async function forgetHeaderMedia(phoneId: string, path: string) {
  const db = await getDb();
  await db.delete(schema.pricingSettings).where(eq(schema.pricingSettings.key, key(phoneId, path)));
}
