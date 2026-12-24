"use server";
import { and, eq, or } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { audit } from "@/server/audit";
import { crmHref, safeCrmNext } from "@/lib/crm-paths";
import { getDb, schema } from "@/server/db/client";
import { verifyPassword } from "@/server/security/crypto";
import { ipFromHeaders, rateLimit } from "@/server/security/rate-limit";
import { STAFF_KEEP_MS, createSession, destroySession, readSession, revokeAllSessions } from "@/server/auth/session";
import { setStaffPassword, staffPasswordChangeUrl } from "@/server/auth/staff-password";
import { staffPasswordProblem } from "@/lib/staff-password";
import { consumeStaffResetOtp, requestStaffResetOtp } from "@/server/auth/signup-otp";

/**
 * Vishwaship CRM app sign-in: the existing staff logins (email or mobile + password). "Remember me" keeps the person
 * signed in for 30 days of use; without it the normal 12-hour staff session applies. Suspended staff (Admin → Staff,
 * deactivated) cannot sign in, and their open sessions were already revoked there.
 */
export type CrmFormState = { error?: string; ok?: string; step?: "code" } | undefined;

async function meta() {
  const h = await headers();
  return { ip: ipFromHeaders(h), ua: h.get("user-agent") ?? "" };
}

export async function crmLogin(_: CrmFormState, fd: FormData): Promise<CrmFormState> {
  const id = String(fd.get("id") ?? "").trim().toLowerCase();
  const password = String(fd.get("password") ?? "");
  const remember = fd.get("remember") === "on";
  const m = await meta();
  if (!(await rateLimit(`crm-login:${m.ip}`, 10, 900)).ok || !(await rateLimit(`crm-login:id:${id}`, 6, 900)).ok) return { error: "Too many attempts. Please wait 15 minutes." };
  const digits = id.replace(/\D/g, "");
  const mobile = digits.length === 12 && digits.startsWith("91") ? digits.slice(2) : digits;
  const db = await getDb();
  const [u] = await db.select().from(schema.users).where(and(eq(schema.users.kind, "staff"), /^[6-9]\d{9}$/.test(mobile) && !id.includes("@") ? or(eq(schema.users.mobile, mobile), eq(schema.users.mobile, `+91${mobile}`)) : eq(schema.users.email, id)));
  const ok = await verifyPassword(password, u?.passwordHash);
  if (!u || !ok) { await audit({ actorKind: "system", action: "auth.crm_login_failed", details: { id: id.slice(0, 80) } }); return { error: "Incorrect email / mobile or password." }; }
  if (!u.active) return { error: "Your access is suspended. Please contact the admin." };
  if (!u.staffRole) return { error: "This login has no CRM access. Ask the admin to give you a Sales role." };
  const change = await staffPasswordChangeUrl(u);
  if (change) redirect(change);
  await createSession(u.id, "staff", { ...m, ttlMs: remember ? STAFF_KEEP_MS : undefined });
  await audit({ actorUserId: u.id, actorKind: "staff", action: "auth.staff_login", details: { via: "crm_app", remember } });
  redirect(crmHref(safeCrmNext(fd.get("next"))));
}

export async function crmLogout() {
  const s = await readSession("staff");
  if (s) {
    const { markLogout } = await import("./presence");
    await markLogout(s.userId).catch(() => null);
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "auth.staff_logout", details: { via: "crm_app" } });
  }
  await destroySession("staff");
  redirect("/crm/login/");
}

const Reset = z.object({
  email: z.string().trim().toLowerCase().email("Enter your work email"),
  otp: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code from the email"),
  password: z.string().max(128),
  confirm: z.string(),
});

/** Forgot password, step 1: a 6-digit code to the staff member's email. Step 2: code + new password. */
export async function crmForgot(_: CrmFormState, fd: FormData): Promise<CrmFormState> {
  const m = await meta();
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  if (!fd.get("otp")) {
    const r = await requestStaffResetOtp(email, m.ip);
    return r.ok ? { ok: "We sent a 6-digit code to your email.", step: "code" } : { error: r.message };
  }
  if (!(await rateLimit(`crm-reset:${m.ip}`, 10, 3600)).ok) return { error: "Too many attempts. Please try again later.", step: "code" };
  const p = Reset.safeParse(Object.fromEntries(fd));
  if (!p.success) return { error: p.error.issues[0].message, step: "code" };
  if (p.data.password !== p.data.confirm) return { error: "The two passwords do not match", step: "code" };
  const db = await getDb();
  const [u] = await db.select().from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.email, p.data.email)));
  if (!u || !u.active) return { error: "No active staff login uses this email." };
  const weak = staffPasswordProblem(p.data.password, u); // before the code is used up
  if (weak) return { error: weak, step: "code" };
  const otp = await consumeStaffResetOtp(p.data.email, p.data.otp);
  if (!otp.ok) return { error: otp.message, step: "code" };
  const set = await setStaffPassword(u.id, p.data.password, { voluntary: true });
  if (!set.ok) return { error: `${set.message} Request a new code to try again.` };
  await revokeAllSessions(u.id);
  await audit({ actorUserId: u.id, actorKind: "staff", action: "auth.password_reset", details: { via: "crm_app_email_otp" } });
  await createSession(u.id, "staff", m);
  redirect(crmHref("/crm/"));
}
