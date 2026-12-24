import { redirect } from "next/navigation";
import { and, eq, gt, isNull } from "drizzle-orm";
import { AuthShell } from "@/components/auth/AuthShell";
import { audit } from "@/server/audit";
import { createSession, readSession, revokeAllSessions } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { sha256 } from "@/server/security/crypto";
import { setStaffPassword } from "@/server/auth/staff-password";
import { STAFF_PASSWORD_HINT, staffPasswordProblem } from "@/lib/staff-password";

async function setPassword(fd: FormData) {
  "use server";
  const token = String(fd.get("token") ?? "");
  const pw = String(fd.get("password") ?? ""), pw2 = String(fd.get("confirm") ?? "");
  if (staffPasswordProblem(pw) || pw !== pw2) redirect(`/admin/setup-password/?token=${encodeURIComponent(token)}&err=pw`);
  const db = await getDb();
  let userId: string | null = null, tokenId: string | null = null, mfaPassed = false;
  if (token) {
    const [t] = await db.select().from(schema.oneTimeTokens).where(and(eq(schema.oneTimeTokens.id, sha256(token)), isNull(schema.oneTimeTokens.usedAt), gt(schema.oneTimeTokens.expiresAt, new Date())));
    if (!t || !["password_setup", "staff_invite", "password_reset"].includes(t.purpose)) redirect("/admin/setup-password/?err=token");
    userId = t.userId;
    tokenId = t.id;
  } else {
    const s = await readSession("staff");
    if (!s?.mustResetPassword) redirect("/admin/login/");
    userId = s.userId;
    mfaPassed = s.mfaPassed;
  }
  const set = await setStaffPassword(userId!, pw);
  if (!set.ok) redirect(`/admin/setup-password/?token=${encodeURIComponent(token)}&err=rule&msg=${encodeURIComponent(set.message)}`);
  if (tokenId) await db.update(schema.oneTimeTokens).set({ usedAt: new Date() }).where(eq(schema.oneTimeTokens.id, tokenId));
  await revokeAllSessions(userId!);
  await audit({ actorUserId: userId, actorKind: "staff", action: "auth.password_set" });
  await createSession(userId!, "staff", { mfaPassed });
  // Internal portal employees have no /admin role: they go to the team portal.
  const [me] = await db.select({ staffRole: schema.users.staffRole }).from(schema.users).where(eq(schema.users.id, userId!));
  redirect(me?.staffRole ? "/admin/" : "/team/");
}

export default async function SetupPassword({ searchParams }: { searchParams: Promise<{ token?: string; err?: string; msg?: string }> }) {
  const sp = await searchParams;
  return (
    <AuthShell variant="staff">
      <h1 style={{ fontSize: 22 }}>Set your password</h1>
      <p className="small muted">{STAFF_PASSWORD_HINT}</p>
      <form action={setPassword} className="col" style={{ gap: 12 }}>
        <input type="hidden" name="token" value={sp.token ?? ""} />
        <div className="field"><label htmlFor="pw">New password</label><input id="pw" name="password" type="password" className="input" minLength={12} required autoComplete="new-password" /></div>
        <div className="field"><label htmlFor="pw2">Confirm password</label><input id="pw2" name="confirm" type="password" className="input" minLength={12} required autoComplete="new-password" /></div>
        {sp.err && <p className="err small" role="alert">{sp.err === "token" ? "This link is invalid or expired. Ask the owner for a new invite." : sp.err === "rule" && sp.msg ? sp.msg.slice(0, 160) : `Both passwords must match. ${STAFF_PASSWORD_HINT}`}</p>}
        <button className="btn btn-navy btn-lg btn-block">Save password</button>
      </form>
    </AuthShell>
  );
}
