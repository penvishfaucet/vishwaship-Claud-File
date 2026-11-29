import "server-only";
import { and, desc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { revokeAllSessions } from "@/server/auth/session";
import { newId, randomToken } from "@/server/util/ids";
import { sha256 } from "@/server/security/crypto";
import { ALL_FR_PERMS, FR_ROLES, cleanPerms, effectivePerms, franchiseAllowed, type FrPerm, type FrRole } from "@/lib/franchise-perms";
import { FranchiseError, type Franchise } from "./service";
import { SETUP_HOURS } from "./portal";

/**
 * Franchise team (owner 2026-11-29). The owner (franchises.user_id) adds staff logins; each staff member has a role
 * or picked permissions, always cut down to what Admin allows the franchise. Only the owner manages the team.
 * Every change is in the audit log with the real actor.
 */
export type FrContext = { franchise: Franchise; owner: boolean; memberId: string | null; role: FrRole | "owner"; perms: Set<FrPerm> };

/** Who this franchise login is: the owner or an active staff member of a franchise that is not terminated. */
export async function franchiseContext(userId: string): Promise<FrContext | null> {
  const db = await getDb();
  const [own] = await db.select().from(schema.franchises).where(eq(schema.franchises.userId, userId));
  if (own) return own.status === "terminated" ? null : { franchise: own, owner: true, memberId: null, role: "owner", perms: effectivePerms(own.permissions, { owner: true }) };
  const [m] = await db.select({ m: schema.franchiseMembers, f: schema.franchises }).from(schema.franchiseMembers)
    .innerJoin(schema.franchises, eq(schema.franchises.id, schema.franchiseMembers.franchiseId))
    .where(and(eq(schema.franchiseMembers.userId, userId), eq(schema.franchiseMembers.active, true)));
  if (!m || m.f.status === "terminated") return null;
  return { franchise: m.f, owner: false, memberId: m.m.id, role: (m.m.role as FrRole) in FR_ROLES ? (m.m.role as FrRole) : "custom", perms: effectivePerms(m.f.permissions, { owner: false, perms: m.m.permissions }) };
}

export const StaffInput = z.object({
  name: z.string().trim().min(2, "Enter the name").max(80),
  email: z.string().trim().toLowerCase().email("Enter a valid email").max(160),
  role: z.enum(Object.keys(FR_ROLES) as [FrRole, ...FrRole[]]),
  perms: z.array(z.string()).max(20).default([]),
});

/** The permissions a role gives (custom = the boxes ticked), cut down to what the franchise has. */
function permsFor(f: Franchise, role: FrRole, picked: string[]) {
  const want = role === "custom" ? cleanPerms(picked) : [...FR_ROLES[role].perms];
  const allowed = new Set(franchiseAllowed(f.permissions));
  return want.filter((p) => allowed.has(p));
}

function ownerOnly(ctx: FrContext) {
  if (!ctx.owner) throw new FranchiseError("Only the franchise owner can manage the team");
  if (ctx.franchise.status !== "active") throw new FranchiseError("The team can be changed only while the franchise is active");
}

async function setupLink(userId: string) {
  const db = await getDb();
  await db.update(schema.oneTimeTokens).set({ usedAt: new Date() }).where(and(eq(schema.oneTimeTokens.userId, userId), isNull(schema.oneTimeTokens.usedAt)));
  const token = randomToken(32);
  await db.insert(schema.oneTimeTokens).values({ id: sha256(token), userId, purpose: "password_setup", expiresAt: new Date(Date.now() + SETUP_HOURS * 3600_000) });
  return token;
}

/** Add a staff login. Returns the one-time set-password token (shown once to the owner). */
export async function addStaff(ctx: FrContext, input: z.input<typeof StaffInput>) {
  ownerOnly(ctx);
  const s = StaffInput.parse(input);
  const db = await getDb();
  const [taken] = await db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.kind, "franchise"), eq(schema.users.email, s.email)));
  if (taken) throw new FranchiseError("This email already has a franchise login. Use another email.");
  const count = (await db.select({ id: schema.franchiseMembers.id }).from(schema.franchiseMembers).where(and(eq(schema.franchiseMembers.franchiseId, ctx.franchise.id), eq(schema.franchiseMembers.active, true)))).length;
  if (count >= 25) throw new FranchiseError("Up to 25 staff logins per franchise");
  const userId = newId("usr");
  const perms = permsFor(ctx.franchise, s.role, s.perms);
  await db.insert(schema.users).values({ id: userId, kind: "franchise", name: s.name, email: s.email, mobile: null, mustResetPassword: true });
  const id = newId("frm");
  await db.insert(schema.franchiseMembers).values({ id, franchiseId: ctx.franchise.id, userId, role: s.role, permissions: perms, invitedBy: ctx.franchise.userId });
  const token = await setupLink(userId);
  await audit({ actorUserId: ctx.franchise.userId, actorKind: "franchise", action: "franchise.staff_added", targetType: "franchise", targetId: ctx.franchise.id, details: { memberId: id, email: s.email, role: s.role, perms } });
  return { token, email: s.email };
}

export async function updateStaff(ctx: FrContext, memberId: string, role: FrRole, picked: string[]) {
  ownerOnly(ctx);
  if (!(role in FR_ROLES)) throw new FranchiseError("Pick a role");
  const db = await getDb();
  const perms = permsFor(ctx.franchise, role, picked);
  const r = await db.update(schema.franchiseMembers).set({ role, permissions: perms, updatedAt: new Date() })
    .where(and(eq(schema.franchiseMembers.id, memberId), eq(schema.franchiseMembers.franchiseId, ctx.franchise.id))).returning({ userId: schema.franchiseMembers.userId });
  if (!r.length) throw new FranchiseError("Staff member not found");
  await audit({ actorUserId: ctx.franchise.userId, actorKind: "franchise", action: "franchise.staff_access", targetType: "franchise", targetId: ctx.franchise.id, details: { memberId, role, perms } });
}

/** Turn a staff login off or on again (off signs them out everywhere). Returning on gives a fresh set-password link. */
export async function setStaffActive(ctx: FrContext, memberId: string, active: boolean) {
  ownerOnly(ctx);
  const db = await getDb();
  const [m] = await db.select().from(schema.franchiseMembers).where(and(eq(schema.franchiseMembers.id, memberId), eq(schema.franchiseMembers.franchiseId, ctx.franchise.id)));
  if (!m) throw new FranchiseError("Staff member not found");
  await db.update(schema.franchiseMembers).set({ active, updatedAt: new Date() }).where(eq(schema.franchiseMembers.id, m.id));
  await db.update(schema.users).set({ active, ...(active ? { mustResetPassword: true } : {}) }).where(eq(schema.users.id, m.userId));
  await revokeAllSessions(m.userId);
  let token: string | null = null;
  if (active) token = await setupLink(m.userId);
  else await db.update(schema.oneTimeTokens).set({ usedAt: new Date() }).where(and(eq(schema.oneTimeTokens.userId, m.userId), isNull(schema.oneTimeTokens.usedAt)));
  await audit({ actorUserId: ctx.franchise.userId, actorKind: "franchise", action: active ? "franchise.staff_enabled" : "franchise.staff_disabled", targetType: "franchise", targetId: ctx.franchise.id, details: { memberId } });
  return token;
}

export async function teamOf(franchiseId: string) {
  const db = await getDb();
  return db.select({ m: schema.franchiseMembers, name: schema.users.name, email: schema.users.email, hasPassword: schema.users.passwordHash, must: schema.users.mustResetPassword })
    .from(schema.franchiseMembers).innerJoin(schema.users, eq(schema.users.id, schema.franchiseMembers.userId))
    .where(eq(schema.franchiseMembers.franchiseId, franchiseId)).orderBy(desc(schema.franchiseMembers.active), schema.franchiseMembers.createdAt);
}

/** Admin: what this franchise may do (null / all ticked = everything). Staff permissions shrink with it at once. */
export async function saveFranchisePermissions(actor: string, franchiseId: string, picked: string[]) {
  const perms = cleanPerms(picked);
  const value = perms.length === ALL_FR_PERMS.length ? null : perms;
  const db = await getDb();
  const r = await db.update(schema.franchises).set({ permissions: value, updatedAt: new Date() }).where(eq(schema.franchises.id, franchiseId)).returning({ id: schema.franchises.id });
  if (!r.length) throw new FranchiseError("Franchise not found");
  await audit({ actorUserId: actor, actorKind: "staff", action: "franchise.permissions", targetType: "franchise", targetId: franchiseId, details: { permissions: value ?? "all" } });
}
