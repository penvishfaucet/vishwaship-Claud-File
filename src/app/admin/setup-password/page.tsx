import Link from "next/link";
import { redirect } from "next/navigation";
import { and, eq, gt, isNull } from "drizzle-orm";
import { AuthShell } from "@/components/auth/AuthShell";
import { LinkOpened } from "@/components/admin/LinkOpened";
import { audit } from "@/server/audit";
import { createSession, readSession, revokeAllSessions } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { sha256 } from "@/server/security/crypto";
import { setStaffPassword } from "@/server/auth/staff-password";
import { joiningLink, markLinkOpened } from "@/server/staff-joining";
import { STAFF_PASSWORD_HINT, staffPasswordProblem } from "@/lib/staff-password";

export const metadata = { title: "Set your password — Vishwaship", robots: { index: false, follow: false }, referrer: "no-referrer" as const };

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
  // Internal portal employees have no /admin role: they go to the team portal. New staff go on to their agreement.
  const [me] = await db.select({ staffRole: schema.users.staffRole, mustSign: schema.staffJoinings.mustSign }).from(schema.users).leftJoin(schema.staffJoinings, eq(schema.staffJoinings.userId, schema.users.id)).where(eq(schema.users.id, userId!));
  redirect(me?.mustSign ? "/admin/joining/" : me?.staffRole ? "/admin/" : "/team/");
}

async function opened(token: string) {
  "use server";
  await markLinkOpened(String(token));
}

export default async function SetupPassword({ searchParams }: { searchParams: Promise<{ token?: string; err?: string; msg?: string }> }) {
  const sp = await searchParams;
  const link = sp.token ? await joiningLink(sp.token) : null;
  if (sp.token && link?.state !== "ready") {
    return (
      <AuthShell variant="staff">
        <h1 style={{ fontSize: 22 }}>{link?.state === "used" ? "This link was already used" : "This link does not work any more"}</h1>
        <p className="small">{link?.state === "used" ? "If you have set your password, log in with your email and that password. If a newer mail was sent to you, use the link in the newest one." : "The link has expired or is not complete. Ask the owner to send you the mail again."}</p>
        <Link className="btn btn-navy btn-lg btn-block" href="/admin/login/">Log in</Link>
      </AuthShell>
    );
  }
  return (
    <AuthShell variant="staff">
      <h1 style={{ fontSize: 22 }}>{link?.invited ? `Welcome, ${link.name}` : "Set your password"}</h1>
      {link?.invited && (
        <dl className="kv-list" style={{ margin: "0 0 12px", fontSize: 14 }}>
          <dt>Employee ID</dt><dd>{link.code}</dd><dt>Role</dt><dd>{link.jobTitle}</dd><dt>Login ID</dt><dd style={{ overflowWrap: "anywhere" }}>{link.email}</dd>
        </dl>
      )}
      <p className="small muted">{link?.invited ? "Step 1 of 2: choose your own password. " : ""}{STAFF_PASSWORD_HINT}</p>
      <form action={setPassword} className="col" style={{ gap: 12 }}>
        <input type="hidden" name="token" value={sp.token ?? ""} />
        <div className="field"><label htmlFor="pw">New password</label><input id="pw" name="password" type="password" className="input" minLength={12} required autoComplete="new-password" /></div>
        <div className="field"><label htmlFor="pw2">Confirm password</label><input id="pw2" name="confirm" type="password" className="input" minLength={12} required autoComplete="new-password" /></div>
        {sp.err && <p className="err small" role="alert">{sp.err === "token" ? "This link is invalid or expired. Ask the owner for a new invite." : sp.err === "rule" && sp.msg ? sp.msg.slice(0, 160) : `Both passwords must match. ${STAFF_PASSWORD_HINT}`}</p>}
        <button className="btn btn-navy btn-lg btn-block">Save password</button>
      </form>
      {link?.invited && <LinkOpened token={sp.token!} opened={opened} />}
    </AuthShell>
  );
}
