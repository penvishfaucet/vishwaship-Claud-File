import "server-only";
import { eq } from "drizzle-orm";
import { STAFF_PASSWORD_HISTORY, staffPasswordExpired, staffPasswordProblem } from "@/lib/staff-password";
import { getDb, schema } from "@/server/db/client";
import { hashPassword, sha256, verifyPassword } from "@/server/security/crypto";
import { randomToken } from "@/server/util/ids";
import { staffMfaOn } from "./staff-mfa";

/** Save a new staff password after the rules: strength, not the last 10, and (for a voluntary change) not twice in one day. */
export async function setStaffPassword(userId: string, pw: string, opts: { voluntary?: boolean } = {}): Promise<{ ok: true } | { ok: false; message: string }> {
  const db = await getDb();
  const [u] = await db.select().from(schema.users).where(eq(schema.users.id, userId));
  if (!u || u.kind !== "staff") return { ok: false, message: "Staff login not found" };
  const bad = staffPasswordProblem(pw, u);
  if (bad) return { ok: false, message: bad };
  if (opts.voluntary && !u.mustResetPassword && u.passwordChangedAt && Date.now() - u.passwordChangedAt.getTime() < 86_400_000) return { ok: false, message: "The password was changed less than a day ago. Try again tomorrow, or sign in with Google." };
  const old = [u.passwordHash, ...((u.passwordHistory ?? []) as string[])].filter((h): h is string => !!h).slice(0, STAFF_PASSWORD_HISTORY);
  for (const h of old) if (await verifyPassword(pw, h)) return { ok: false, message: "You used this password before. Choose a new one." };
  await db.update(schema.users).set({ passwordHash: await hashPassword(pw), passwordHistory: old, passwordChangedAt: new Date(), mustResetPassword: false }).where(eq(schema.users.id, userId));
  return { ok: true };
}

/**
 * After a correct password: where to choose a new one first, or null. No session is opened until it is changed, so the
 * step cannot be skipped. Yearly expiry (and passwords from before these rules) applies once staff OTP login is ON.
 */
export async function staffPasswordChangeUrl(u: { id: string; mustResetPassword: boolean; passwordChangedAt: Date | null }): Promise<string | null> {
  if (!u.mustResetPassword && (!staffPasswordExpired(u.passwordChangedAt) || !(await staffMfaOn()))) return null;
  const token = randomToken();
  const db = await getDb();
  await db.insert(schema.oneTimeTokens).values({ id: sha256(token), userId: u.id, purpose: "password_reset", expiresAt: new Date(Date.now() + 30 * 60_000) });
  return `/admin/setup-password/?token=${token}`;
}
