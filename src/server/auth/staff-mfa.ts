import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";

/**
 * Second step of every staff login (owner 2026-12-24, needed for Amazon): after Google or password, an OTP to the
 * mobile saved in Admin → Staff. One switch, OFF until the owner turns it on there; customers are never asked.
 * If the SMS service is down and nobody can sign in, STAFF_MFA_OFF=1 in the hosting environment lifts it.
 */
export const STAFF_MFA_KEY = "staff_mfa";

export async function staffMfaOn(): Promise<boolean> {
  if (process.env.STAFF_MFA_OFF === "1") return false;
  const db = await getDb();
  const [row] = await db.select({ value: schema.pricingSettings.value }).from(schema.pricingSettings).where(eq(schema.pricingSettings.key, STAFF_MFA_KEY));
  return (row?.value as { on?: boolean } | undefined)?.on === true;
}

/** Active staff who could not receive an OTP (no valid mobile saved). */
export async function staffWithoutMobile() {
  const db = await getDb();
  const rows = await db.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, mobile: schema.users.mobile }).from(schema.users)
    .where(and(eq(schema.users.kind, "staff"), eq(schema.users.active, true)));
  return rows.filter((u) => !/^[6-9]\d{9}$/.test(u.mobile ?? ""));
}

/** Turn the OTP step on / off. ON is refused while it would lock someone out. */
export async function setStaffMfa(on: boolean, by: { role: string; mfaPassed: boolean }, otpReady: boolean): Promise<{ ok: true } | { ok: false; reason: "owner" | "sms" | "mobiles" | "self" }> {
  if (by.role !== "owner") return { ok: false, reason: "owner" };
  if (on) {
    if (!otpReady) return { ok: false, reason: "sms" };
    if ((await staffWithoutMobile()).length) return { ok: false, reason: "mobiles" };
    if (!by.mfaPassed) return { ok: false, reason: "self" };
  }
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: STAFF_MFA_KEY, value: { on } })
    .onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: { on }, updatedAt: new Date() } });
  return { ok: true };
}

/** Where the OTP step may send the person afterwards: staff areas only. */
export const safeStaffNext = (n: unknown) => (typeof n === "string" && /^\/(admin|team|crm)\/[^\\]*$/.test(n) && !/^\/(admin\/(login|mfa)|crm\/login)/.test(n) ? n : "");
