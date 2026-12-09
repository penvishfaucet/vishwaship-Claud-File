import "server-only";
import { and, eq, gt, isNull, or } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import {
  type Action, DEFAULT_ROLE_PERMISSIONS, LEGACY_ROLE_MAP, PHASE2_RESOURCES, PHASE4_RESOURCES, PHASE5_RESOURCES, SIGNUP_RESOURCES, type ProtectedField, type Resource, ROLE_KEYS, type RoleKey, type Scope, scopeRank,
} from "@/lib/team/permissions";

/**
 * Internal portal authorisation. One function, `authorize()`, decides every page, record, field, file and export.
 * Permissions come from the database (team_role_permissions via team_user_roles); nothing is decided from UI state.
 */
export interface Grant { role: string; departmentId: string | null; resource: string; action: string; scope: Scope }
export interface TeamContext {
  userId: string;
  sessionId: string;
  name: string;
  email: string | null;
  /** The existing /admin role, if the person has one. Only "owner" matters here: it is the Super Admin. */
  legacyRole: string | null;
  isSuperAdmin: boolean;
  roles: Array<{ key: string; departmentId: string | null }>;
  grants: Grant[];
  /** Departments the person belongs to through any role. */
  departmentIds: string[];
  /** Protected fields the person holds an explicit grant for. */
  fields: ProtectedField[];
  /** Set while a Super Admin is using "preview as role": read-only, with that role's rights. */
  preview: { role: string; departmentId: string | null } | null;
}

/** What a record exposes for scope checks. Leave a property out when it does not apply. */
export interface RecordFacts {
  departmentId?: string | null;
  /** Users the record is assigned to (owner, panel member, reviewer …). */
  assignedUserIds?: Array<string | null | undefined>;
  /** The user the record is about (an employee's own record). */
  selfUserId?: string | null;
  /** Manager of the person the record belongs to. */
  managerUserId?: string | null;
}

export class Forbidden extends Error {
  constructor(public readonly resource: string, public readonly action: string, message = "You do not have permission to do this.") { super(message); this.name = "Forbidden"; }
}

function grantCovers(ctx: Pick<TeamContext, "userId">, g: Grant, rec?: RecordFacts): boolean {
  if (!rec) return true; // page-level check: holding the permission at any scope opens the page; lists are then filtered by scope
  switch (g.scope) {
    case "company": return true;
    case "department": return !!g.departmentId && rec.departmentId === g.departmentId;
    case "team": return rec.managerUserId === ctx.userId || (!!g.departmentId && rec.departmentId === g.departmentId && rec.managerUserId === undefined);
    case "assigned": return (rec.assignedUserIds ?? []).includes(ctx.userId) || rec.selfUserId === ctx.userId;
    case "self": return rec.selfUserId === ctx.userId;
    default: return false;
  }
}

/** Pure decision. `rec` omitted = "may the person use this permission at all". */
export function can(ctx: TeamContext, resource: Resource, action: Action, rec?: RecordFacts): boolean {
  if (ctx.preview && action !== "view") return false; // preview is read-only
  return ctx.grants.some((g) => g.resource === resource && g.action === action && grantCovers(ctx, g, rec));
}

export function authorize(ctx: TeamContext, resource: Resource, action: Action, rec?: RecordFacts): void {
  if (!can(ctx, resource, action, rec)) throw new Forbidden(resource, action);
}

/**
 * For list queries: which rows the person may see for this permission.
 * `all` = every row; otherwise rows in `departmentIds`, plus rows assigned to / about the user when `assigned` / `self`.
 */
export function listScope(ctx: TeamContext, resource: Resource, action: Action = "view"): { all: boolean; departmentIds: string[]; assigned: boolean; self: boolean; none: boolean } {
  const gs = ctx.grants.filter((g) => g.resource === resource && g.action === action);
  const all = gs.some((g) => g.scope === "company");
  const departmentIds = [...new Set(gs.filter((g) => (g.scope === "department" || g.scope === "team") && g.departmentId).map((g) => g.departmentId!))];
  const assigned = gs.some((g) => g.scope === "assigned");
  const self = gs.some((g) => g.scope === "self" || g.scope === "assigned");
  return { all, departmentIds, assigned, self, none: !gs.length };
}

/** A person may only hand out what they hold themselves, at the same or a narrower scope. */
export function holds(ctx: TeamContext, p: { resource: string; action: string; scope: Scope }): boolean {
  return ctx.grants.some((g) => g.resource === p.resource && g.action === p.action && scopeRank(g.scope) >= scopeRank(p.scope));
}

export const canSeeField = (ctx: TeamContext, field: ProtectedField) => !ctx.preview && (ctx.isSuperAdmin || ctx.fields.includes(field));

// ------------------------------------------------------------------ loading

let defaultsReady: Promise<void> | null = null;
/** Copy the default mapping into the table once (rows the Super Admin has changed or removed are never put back). */
export async function ensurePermissionDefaults(force = false): Promise<void> {
  if (defaultsReady && !force) return defaultsReady;
  defaultsReady = (async () => {
    const db = await getDb();
    const roles = await db.select().from(schema.teamRoles);
    // Each seed runs once, guarded by its own marker. "v2" adds only the Phase 2 (daily work) permissions, so an
    // install that already had the Phase 1 defaults gets the new ones without touching anything the Super Admin changed.
    const seeds: Array<{ marker: string; only: readonly string[] | null }> = [{ marker: "team_permission_defaults", only: null }, { marker: "team_permission_defaults_v2", only: PHASE2_RESOURCES }, { marker: "team_permission_defaults_v3", only: PHASE4_RESOURCES }, { marker: "team_permission_defaults_v4", only: PHASE5_RESOURCES }, { marker: "team_permission_defaults_v5", only: SIGNUP_RESOURCES }];
    for (const seed of seeds) {
      const [marker] = await db.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, seed.marker));
      if (marker && !force) continue;
      for (const key of ROLE_KEYS) {
        const role = roles.find((r) => r.key === key);
        if (!role) continue;
        const rows = DEFAULT_ROLE_PERMISSIONS[key].filter(([resource]) => !seed.only || seed.only.includes(resource)).map(([resource, action, scope]) => ({ id: newId("trp"), roleId: role.id, resource, action, scope }));
        for (let i = 0; i < rows.length; i += 50) await db.insert(schema.teamRolePermissions).values(rows.slice(i, i + 50)).onConflictDoNothing();
      }
      await db.insert(schema.pricingSettings).values({ key: seed.marker, value: { seededAt: new Date().toISOString() } }).onConflictDoNothing();
    }
  })().catch((e) => { defaultsReady = null; throw e; });
  return defaultsReady;
}

export async function grantsForRole(roleKey: string, departmentId: string | null): Promise<Grant[]> {
  const db = await getDb();
  const rows = await db.select({ p: schema.teamRolePermissions, r: schema.teamRoles }).from(schema.teamRolePermissions)
    .innerJoin(schema.teamRoles, eq(schema.teamRoles.id, schema.teamRolePermissions.roleId)).where(eq(schema.teamRoles.key, roleKey));
  return rows.map(({ p, r }) => ({ role: r.key, departmentId, resource: p.resource, action: p.action, scope: p.scope as Scope }));
}

/** Build the context for a signed-in staff user. `null` = this person has no place in the internal portal. */
export async function loadTeamContext(s: { userId: string; sessionId: string; name: string; email: string | null; role: string | null }, previewCookie?: string | null): Promise<TeamContext | null> {
  await ensurePermissionDefaults();
  const db = await getDb();
  const now = new Date();
  const assigned = await db.select({ ur: schema.teamUserRoles, r: schema.teamRoles }).from(schema.teamUserRoles)
    .innerJoin(schema.teamRoles, eq(schema.teamRoles.id, schema.teamUserRoles.roleId))
    .where(and(eq(schema.teamUserRoles.userId, s.userId), isNull(schema.teamUserRoles.revokedAt)));
  const roles = assigned.map(({ ur, r }) => ({ key: r.key, departmentId: ur.departmentId }));
  // The existing owner is the Super Admin even before any portal role is assigned (ASSUMPTIONS A5).
  if (s.role === "owner" && !roles.some((r) => r.key === "super_admin")) roles.push({ key: "super_admin", departmentId: null });
  if (!roles.length) return null;

  const isSuperAdmin = roles.some((r) => r.key === "super_admin");
  let preview: TeamContext["preview"] = null;
  if (isSuperAdmin && previewCookie) {
    const [role, dep] = previewCookie.split(":");
    if ((ROLE_KEYS as readonly string[]).includes(role) && role !== "super_admin") preview = { role, departmentId: dep || null };
  }
  const effective = preview ? [{ key: preview.role, departmentId: preview.departmentId }] : roles;
  const grants: Grant[] = [];
  for (const r of effective) grants.push(...(await grantsForRole(r.key, r.departmentId)));

  const fieldRows = await db.select().from(schema.teamFieldGrants)
    .where(and(eq(schema.teamFieldGrants.userId, s.userId), isNull(schema.teamFieldGrants.revokedAt), or(isNull(schema.teamFieldGrants.expiresAt), gt(schema.teamFieldGrants.expiresAt, now))));
  return {
    userId: s.userId, sessionId: s.sessionId, name: s.name, email: s.email, legacyRole: s.role,
    isSuperAdmin: isSuperAdmin && !preview, roles: effective, grants,
    departmentIds: [...new Set(effective.map((r) => r.departmentId).filter((d): d is string => !!d))],
    fields: preview ? [] : fieldRows.map((f) => f.field as ProtectedField),
    preview,
  };
}

// ------------------------------------------------------------------ protected fields and the second step

/** Record that a protected field was shown. Call it at the moment the value is put on the page or in a file. */
export async function logSensitiveView(ctx: TeamContext, field: ProtectedField, recordType: string, recordId: string) {
  const db = await getDb();
  await db.insert(schema.teamSensitiveViews).values({ id: newId("tsv"), userId: ctx.userId, field, recordType, recordId });
}

export const STEP_UP_MINUTES = 15;
type Reader = Pick<Awaited<ReturnType<typeof getDb>>, "select">;
/** Pass `reader` (the open transaction) when calling from inside one, so the check does not wait on a second connection. */
export async function hasStepUp(ctx: Pick<TeamContext, "sessionId">, now = new Date(), reader?: Reader): Promise<boolean> {
  const db = reader ?? (await getDb());
  const [row] = await db.select().from(schema.teamStepUps).where(and(eq(schema.teamStepUps.sessionId, ctx.sessionId), gt(schema.teamStepUps.expiresAt, now)));
  return !!row;
}
export async function recordStepUp(ctx: Pick<TeamContext, "sessionId" | "userId">, method: "totp" | "otp", now = new Date()) {
  const db = await getDb();
  const expiresAt = new Date(now.getTime() + STEP_UP_MINUTES * 60_000);
  await db.insert(schema.teamStepUps).values({ sessionId: ctx.sessionId, userId: ctx.userId, method, verifiedAt: now, expiresAt })
    .onConflictDoUpdate({ target: schema.teamStepUps.sessionId, set: { method, verifiedAt: now, expiresAt } });
}
export class StepUpRequired extends Error {
  constructor() { super("Please confirm it is you before continuing."); this.name = "StepUpRequired"; }
}
export async function requireStepUp(ctx: TeamContext, reader?: Reader) {
  if (!(await hasStepUp(ctx, new Date(), reader))) throw new StepUpRequired();
}

/** Legacy mapping used when existing staff are brought into the portal. */
export const legacyMapping = (legacyRole: string | null): { role: RoleKey; department: string | null } | null => (legacyRole ? LEGACY_ROLE_MAP[legacyRole] ?? null : null);
