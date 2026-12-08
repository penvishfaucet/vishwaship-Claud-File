import "server-only";
import { randomInt } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { verifyOtp } from "@/server/otp";
import { decrypt, sha256 } from "@/server/security/crypto";
import { rateLimit } from "@/server/security/rate-limit";
import { verifyTotp } from "@/server/auth/totp";
import { newId } from "@/server/util/ids";
import { recordStepUp, type TeamContext } from "./authz";
import { teamAudit } from "./audit";
import { deliveryMode } from "./settings";

/**
 * The second sign-in step, asked only before sensitive actions (owner decision Q1): viewing salary / KYC / bank
 * details, changing permissions, approving offers, releasing payroll. Valid for 15 minutes in this session.
 * Method: the person's authenticator app when they have one set up, otherwise a 6-digit code to their work email.
 */
const PURPOSE = "team_step_up";

export async function stepUpMethod(ctx: Pick<TeamContext, "userId">): Promise<"totp" | "otp"> {
  const db = await getDb();
  const [u] = await db.select({ on: schema.users.mfaEnabled, secret: schema.users.mfaSecretEnc }).from(schema.users).where(eq(schema.users.id, ctx.userId));
  return u?.on && u.secret ? "totp" : "otp";
}

/** Send the email code. In mock delivery mode nothing is sent and the code is returned to be shown with a "Simulated" label. */
export async function sendStepUpCode(ctx: TeamContext): Promise<{ ok: true; simulatedCode: string | null } | { ok: false; message: string }> {
  if (!ctx.email) return { ok: false, message: "Your account has no email address. Ask the Super Admin to add one." };
  const rl = await rateLimit(`team:stepup:${ctx.userId}`, 5, 900);
  if (!rl.ok) return { ok: false, message: "Too many codes requested. Please wait 15 minutes." };
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const db = await getDb();
  await db.insert(schema.otpChallenges).values({ id: newId("otp"), target: ctx.email, purpose: PURPOSE, codeHash: sha256(`${PURPOSE}:${ctx.email}:${code}`), expiresAt: new Date(Date.now() + 10 * 60_000) });
  if ((await deliveryMode()) === "mock") return { ok: true, simulatedCode: code };
  const { deliver } = await import("@/server/email/transport");
  const { senders } = await import("@/server/email/service");
  const from = (await senders()).find((s) => s.isDefault);
  const r = await deliver({ from: `${from?.displayName ?? "Vishwaship"} <${from?.email ?? "contact@vishwaship.in"}>`, to: ctx.email, subject: "Your Vishwaship confirmation code", text: `Your confirmation code is ${code}. It is valid for 10 minutes.`, html: `<p>Your confirmation code is <b>${code}</b>. It is valid for 10 minutes.</p>` });
  return r.ok ? { ok: true, simulatedCode: null } : { ok: false, message: "We could not send the code. Please try again in a minute." };
}

export async function verifyStepUp(ctx: TeamContext, code: string): Promise<{ ok: true } | { ok: false; message: string }> {
  if (ctx.preview) return { ok: false, message: "Leave preview mode first." };
  const rl = await rateLimit(`team:stepup:v:${ctx.userId}`, 10, 900);
  if (!rl.ok) return { ok: false, message: "Too many attempts. Please wait 15 minutes." };
  const clean = code.replace(/\D/g, "");
  const method = await stepUpMethod(ctx);
  if (method === "totp") {
    const db = await getDb();
    const [u] = await db.select({ secret: schema.users.mfaSecretEnc }).from(schema.users).where(eq(schema.users.id, ctx.userId));
    if (!u?.secret || !verifyTotp(decrypt(u.secret), clean)) return { ok: false, message: "That code is not right. Check your authenticator app and try again." };
  } else {
    if (!ctx.email) return { ok: false, message: "Your account has no email address." };
    const v = await verifyOtp(ctx.email, PURPOSE, clean);
    if (!v.ok) return { ok: false, message: v.message };
  }
  await recordStepUp(ctx, method);
  await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "security.step_up", targetType: "session", targetId: ctx.sessionId.slice(0, 12), details: { method } });
  return { ok: true };
}
