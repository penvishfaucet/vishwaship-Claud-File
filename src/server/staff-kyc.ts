import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { istDate } from "@/lib/staff-pay";
import { KYC_FILES, type KycData, type KycFile, parseKyc } from "@/lib/staff-kyc";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { encryptJson } from "@/server/security/crypto";
import { deleteBlob, newKey, putPrivate, sniffUpload } from "@/server/storage";
import { newId } from "@/server/util/ids";
import { JoiningError } from "./staff-joining";

/** KYC of the staff (owner 2026-12-26): the person fills it on /admin/joining/, the owner approves or sends it back. */
const K = schema.staffKyc, U = schema.users;
const OPEN = ["draft", "returned"] as const;
export const isKycFile = (v: unknown): v is KycFile => typeof v === "string" && Object.hasOwn(KYC_FILES, v);

export async function saveKycFile(userId: string, kind: unknown, data: Buffer) {
  if (!isKycFile(kind)) throw new JoiningError("Unknown file.");
  const f = sniffUpload(data);
  if (!f) throw new JoiningError("Upload a photo (JPG, PNG) or PDF up to 5 MB.");
  if (kind === "photo" && f.mime === "application/pdf") throw new JoiningError("The photo must be a picture, not a PDF.");
  const db = await getDb();
  await db.insert(K).values({ userId }).onConflictDoNothing();
  const [k] = await db.select().from(K).where(eq(K.userId, userId));
  if (!(OPEN as readonly string[]).includes(k.status)) throw new JoiningError("Your KYC is already sent.");
  const key = newKey("staff-kyc", f.ext);
  await putPrivate(key, data);
  // merged in the database: several files can arrive at the same time
  const won = await db.update(K).set({ files: sql`${K.files} || ${JSON.stringify({ [kind]: key })}::jsonb`, updatedAt: new Date() }).where(and(eq(K.userId, userId), inArray(K.status, [...OPEN]))).returning({ u: K.userId });
  if (!won.length) { await deleteBlob(key).catch(() => {}); throw new JoiningError("Your KYC is already sent."); }
  if (k.files[kind]) await deleteBlob(k.files[kind]).catch(() => {});
}

export async function submitKyc(userId: string, input: Partial<Record<keyof KycData, unknown>>) {
  const p = parseKyc(input, istDate(new Date()));
  if (!p.ok) throw new JoiningError(p.message);
  const db = await getDb();
  const [k] = await db.select().from(K).where(eq(K.userId, userId));
  const missing = (Object.keys(KYC_FILES) as KycFile[]).filter((f) => KYC_FILES[f].need && !k?.files[f]);
  if (missing.length) throw new JoiningError(`Please add: ${missing.map((f) => KYC_FILES[f].label).join(", ")}.`);
  const won = await db.update(K).set({ dataEnc: encryptJson(p.data), status: "submitted", note: null, submittedAt: new Date(), updatedAt: new Date() }).where(and(eq(K.userId, userId), inArray(K.status, [...OPEN]))).returning({ u: K.userId });
  if (!won.length) throw new JoiningError("Your KYC is already sent.");
  const [u] = await db.select({ name: U.name }).from(U).where(eq(U.id, userId));
  await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "staff_kyc", title: `${u?.name ?? "Staff"} sent the KYC form. Please check it`.slice(0, 200), href: `/admin/staff/${userId}/`, perm: "staff.manage" });
  await audit({ actorUserId: userId, actorKind: "staff", action: "staff.kyc_sent", targetType: "user", targetId: userId });
}

export async function reviewKyc(actor: string, userId: string, ok: boolean, note: string): Promise<{ mail: boolean | null }> {
  const why = note.trim().slice(0, 500);
  if (!ok && why.length < 5) throw new JoiningError("Write what has to be corrected. The person reads it.");
  const db = await getDb();
  const won = await db.update(K).set({ status: ok ? "approved" : "returned", note: ok ? null : why, reviewedBy: actor, reviewedAt: new Date(), updatedAt: new Date() }).where(and(eq(K.userId, userId), inArray(K.status, ok ? ["submitted"] : ["submitted", "approved"]))).returning({ u: K.userId });
  if (!won.length) throw new JoiningError("There is no KYC form to check.");
  await audit({ actorUserId: actor, actorKind: "staff", action: ok ? "staff.kyc_approved" : "staff.kyc_returned", targetType: "user", targetId: userId });
  if (ok) return { mail: null };
  const [u] = await db.select().from(U).where(eq(U.id, userId));
  if (!u?.email) return { mail: false };
  const { sendEmail } = await import("@/server/email/service");
  const r = await sendEmail({ event: "staff_kyc_returned", to: u.email, toKind: "signup", vars: { customer_name: u.name, correction: why, tracking_link: `${(process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "")}/admin/joining/` } }).catch(() => ({ status: "failed" as const }));
  return { mail: r.status === "sent" };
}
export async function kycFileKey(userId: string, kind: string) {
  const db = await getDb();
  const [k] = await db.select({ files: K.files }).from(K).where(eq(K.userId, userId));
  return isKycFile(kind) ? k?.files[kind] ?? null : null;
}
