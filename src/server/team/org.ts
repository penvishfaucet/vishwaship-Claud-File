import "server-only";
import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { revokeAllSessions } from "@/server/auth/session";
import { newId } from "@/server/util/ids";
import { ACTIONS, PROTECTED_FIELDS, type ProtectedField, RESOURCES, ROLE_KEYS, SCOPES, type Scope, scopeRank } from "@/lib/team/permissions";
import { DEFAULT_TEMPLATES, templateDef, validateTemplateBody } from "@/lib/team/templates";
import { authorize, ensurePermissionDefaults, grantsForRole, holds, legacyMapping, requireStepUp, type TeamContext } from "./authz";
import { reassignApprovals } from "./approvals";
import { teamAudit } from "./audit";
import type { Tx } from "./events";
import { nextCounter } from "./hiring/core";

/** Organisation administration. Every change here is a permission change: authorised, second-step confirmed where it grants rights, and audited with before / after. */
export class OrgError extends Error { constructor(message: string) { super(message); this.name = "OrgError"; } }
const need = (v: string | undefined | null, msg: string) => { if (!v?.trim()) throw new OrgError(msg); return v.trim(); };

export async function listDepartments() {
  const db = await getDb();
  return db.select().from(schema.departments).orderBy(asc(schema.departments.name));
}
export async function listRoles() {
  const db = await getDb();
  return db.select().from(schema.teamRoles).orderBy(asc(schema.teamRoles.name));
}

/** Names of active team members, for "assign to" and "reports to" pickers. Names only. */
export async function staffDirectory(): Promise<Array<{ id: string; name: string }>> {
  const db = await getDb();
  return db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.active, true))).orderBy(asc(schema.users.name));
}

/** People who may be made the owner of an application: active staff holding an HR or Super Admin role. */
export async function hiringOwners(): Promise<Array<{ id: string; name: string }>> {
  const db = await getDb();
  const rows = await db.select({ id: schema.users.id, name: schema.users.name, key: schema.teamRoles.key }).from(schema.teamUserRoles)
    .innerJoin(schema.teamRoles, eq(schema.teamRoles.id, schema.teamUserRoles.roleId)).innerJoin(schema.users, eq(schema.users.id, schema.teamUserRoles.userId))
    .where(and(isNull(schema.teamUserRoles.revokedAt), eq(schema.users.active, true), eq(schema.users.kind, "staff"))).orderBy(asc(schema.users.name));
  const seen = new Set<string>();
  return rows.filter((r) => ["super_admin", "hr_manager", "hr_staff"].includes(r.key) && !seen.has(r.id) && seen.add(r.id)).map(({ id, name }) => ({ id, name }));
}

/** Everyone who can enter the portal, with their roles, employee record and protected-field grants. */
export async function listPeople(ctx: TeamContext) {
  authorize(ctx, "permission", "view");
  const db = await getDb();
  const staff = await db.select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, active: schema.users.active, staffRole: schema.users.staffRole})
    .from(schema.users).where(eq(schema.users.kind, "staff")).orderBy(asc(schema.users.name));
  const roles = await db.select({ ur: schema.teamUserRoles, r: schema.teamRoles }).from(schema.teamUserRoles).innerJoin(schema.teamRoles, eq(schema.teamRoles.id, schema.teamUserRoles.roleId)).where(isNull(schema.teamUserRoles.revokedAt));
  const emps = await db.select().from(schema.employees);
  const grants = await db.select().from(schema.teamFieldGrants).where(isNull(schema.teamFieldGrants.revokedAt));
  const now = new Date();
  return staff.map((u) => ({ ...u, roles: roles.filter((x) => x.ur.userId === u.id).map((x) => ({ id: x.ur.id, key: x.r.key, name: x.r.name, departmentId: x.ur.departmentId })),
    employee: emps.find((e) => e.userId === u.id) ?? null, fields: grants.filter((g) => g.userId === u.id && (!g.expiresAt || g.expiresAt > now)) }));
}

/** Give a person a role. You can only give a role whose every permission you hold yourself. */
export async function assignRole(ctx: TeamContext, a: { userId: string; roleKey: string; departmentId?: string | null; reason: string }) {
  authorize(ctx, "permission", "assign");
  await requireStepUp(ctx);
  const reason = need(a.reason, "Give a reason for this change.");
  if (!(ROLE_KEYS as readonly string[]).includes(a.roleKey)) throw new OrgError("Unknown role.");
  if (a.userId === ctx.userId) throw new OrgError("You cannot change your own access. Ask another Super Admin.");
  const departmentId = a.departmentId || null;
  if (!["super_admin", "hr_manager", "hr_staff"].includes(a.roleKey) && !departmentId && a.roleKey !== "department_staff") throw new OrgError("Choose a department for this role.");
  const wanted = await grantsForRole(a.roleKey, departmentId);
  const missing = wanted.find((g) => !holds(ctx, g));
  if (missing) throw new OrgError(`You cannot give this role: you do not hold "${missing.resource} — ${missing.action}" yourself.`);
  const db = await getDb();
  const [user] = await db.select().from(schema.users).where(and(eq(schema.users.id, a.userId), eq(schema.users.kind, "staff")));
  if (!user) throw new OrgError("Person not found.");
  const [role] = await db.select().from(schema.teamRoles).where(eq(schema.teamRoles.key, a.roleKey));
  const cond = and(eq(schema.teamUserRoles.userId, a.userId), eq(schema.teamUserRoles.roleId, role.id), isNull(schema.teamUserRoles.revokedAt), departmentId ? eq(schema.teamUserRoles.departmentId, departmentId) : isNull(schema.teamUserRoles.departmentId));
  if ((await db.select({ id: schema.teamUserRoles.id }).from(schema.teamUserRoles).where(cond)).length) return; // already has it: nothing to do
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.insert(schema.teamUserRoles).values({ id: newId("tur"), userId: a.userId, roleId: role.id, departmentId, grantedBy: ctx.userId, reason });
    await ensureEmployee(tx, user, departmentId);
    await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "permission.role_assigned", targetType: "user", targetId: a.userId, after: { role: a.roleKey, departmentId }, reason }, tx);
  });
}

export async function revokeRole(ctx: TeamContext, userRoleId: string, reason: string) {
  authorize(ctx, "permission", "revoke");
  await requireStepUp(ctx);
  need(reason, "Give a reason for this change.");
  const db = await getDb();
  const [row] = await db.select({ ur: schema.teamUserRoles, r: schema.teamRoles }).from(schema.teamUserRoles).innerJoin(schema.teamRoles, eq(schema.teamRoles.id, schema.teamUserRoles.roleId)).where(eq(schema.teamUserRoles.id, userRoleId));
  if (!row || row.ur.revokedAt) return;
  if (row.ur.userId === ctx.userId) throw new OrgError("You cannot change your own access. Ask another Super Admin.");
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.update(schema.teamUserRoles).set({ revokedAt: new Date(), revokedBy: ctx.userId }).where(and(eq(schema.teamUserRoles.id, userRoleId), isNull(schema.teamUserRoles.revokedAt)));
    if (row.r.key === "department_manager" && row.ur.departmentId) await tx.update(schema.departments).set({ managerUserId: null }).where(and(eq(schema.departments.id, row.ur.departmentId), eq(schema.departments.managerUserId, row.ur.userId)));
    await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "permission.role_revoked", targetType: "user", targetId: row.ur.userId, before: { role: row.r.key, departmentId: row.ur.departmentId }, reason }, tx);
  });
}

/**
 * Appoint or replace a department manager in ONE transaction: the old manager's manager role is revoked at once, their
 * pending approvals and their team move to the new manager, and the change is audited. Nothing is left half done.
 */
export async function appointManager(ctx: TeamContext, a: { departmentId: string; userId: string; reason: string }): Promise<{ replaced: string | null; approvalsMoved: number; reportsMoved: number }> {
  authorize(ctx, "department", "assign");
  await requireStepUp(ctx);
  const reason = need(a.reason, "Give a reason for this change.");
  const db = await getDb();
  const [dep] = await db.select().from(schema.departments).where(eq(schema.departments.id, a.departmentId));
  const [user] = await db.select().from(schema.users).where(and(eq(schema.users.id, a.userId), eq(schema.users.kind, "staff"), eq(schema.users.active, true)));
  if (!dep || !user) throw new OrgError("Department or person not found.");
  if (dep.managerUserId === a.userId) return { replaced: null, approvalsMoved: 0, reportsMoved: 0 };
  const [role] = await db.select().from(schema.teamRoles).where(eq(schema.teamRoles.key, "department_manager"));
  return db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const old = dep.managerUserId;
    let approvalsMoved = 0, reportsMoved = 0;
    if (old) {
      await tx.update(schema.teamUserRoles).set({ revokedAt: new Date(), revokedBy: ctx.userId, reason: `Replaced as manager: ${reason}` })
        .where(and(eq(schema.teamUserRoles.userId, old), eq(schema.teamUserRoles.roleId, role.id), eq(schema.teamUserRoles.departmentId, dep.id), isNull(schema.teamUserRoles.revokedAt)));
      await tx.update(schema.managerAppointments).set({ toAt: new Date() }).where(and(eq(schema.managerAppointments.departmentId, dep.id), eq(schema.managerAppointments.userId, old), isNull(schema.managerAppointments.toAt)));
      approvalsMoved = await reassignApprovals(tx, old, a.userId, ctx.userId);
      reportsMoved = (await tx.update(schema.employees).set({ managerUserId: a.userId, updatedAt: new Date() }).where(and(eq(schema.employees.managerUserId, old), eq(schema.employees.departmentId, dep.id))).returning({ id: schema.employees.id })).length;
      await tx.update(schema.requisitions).set({ reportingManagerId: a.userId }).where(and(eq(schema.requisitions.reportingManagerId, old), eq(schema.requisitions.departmentId, dep.id), inArray(schema.requisitions.status, ["draft", "submitted", "changes_requested", "approved"])));
    }
    await tx.update(schema.departments).set({ managerUserId: a.userId }).where(eq(schema.departments.id, dep.id));
    await tx.insert(schema.managerAppointments).values({ id: newId("mgr"), departmentId: dep.id, userId: a.userId, appointedBy: ctx.userId, reason });
    const has = await tx.select({ id: schema.teamUserRoles.id }).from(schema.teamUserRoles).where(and(eq(schema.teamUserRoles.userId, a.userId), eq(schema.teamUserRoles.roleId, role.id), eq(schema.teamUserRoles.departmentId, dep.id), isNull(schema.teamUserRoles.revokedAt)));
    if (!has.length) await tx.insert(schema.teamUserRoles).values({ id: newId("tur"), userId: a.userId, roleId: role.id, departmentId: dep.id, grantedBy: ctx.userId, reason });
    await ensureEmployee(tx, user, dep.id);
    await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "department.manager_appointed", targetType: "department", targetId: dep.id, before: { managerUserId: old }, after: { managerUserId: a.userId, approvalsMoved, reportsMoved }, reason }, tx);
    return { replaced: old, approvalsMoved, reportsMoved };
  });
}

/** Suspend (or restore) a person: sign-in is blocked and every open session ends at once. Their approvals go to the Super Admin doing it. */
export async function setSuspended(ctx: TeamContext, userId: string, suspended: boolean, reason: string) {
  authorize(ctx, "permission", "revoke");
  await requireStepUp(ctx);
  need(reason, "Give a reason for this change.");
  if (userId === ctx.userId) throw new OrgError("You cannot suspend yourself.");
  const db = await getDb();
  const [u] = await db.select().from(schema.users).where(and(eq(schema.users.id, userId), eq(schema.users.kind, "staff")));
  if (!u) throw new OrgError("Person not found.");
  if (u.staffRole === "owner") throw new OrgError("The owner account cannot be suspended from here.");
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.update(schema.users).set({ active: !suspended }).where(eq(schema.users.id, userId));
    if (suspended) await reassignApprovals(tx, userId, ctx.userId, ctx.userId);
    await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: suspended ? "permission.suspended" : "permission.restored", targetType: "user", targetId: userId, before: { active: u.active }, after: { active: !suspended }, reason }, tx);
  });
  if (suspended) await revokeAllSessions(userId);
}

/** Explicit permission to see one protected field (salary, KYC documents, bank details). Super Admin only. */
export async function grantField(ctx: TeamContext, a: { userId: string; field: string; reason: string; days?: number | null }) {
  authorize(ctx, "permission", "assign");
  if (!ctx.isSuperAdmin) throw new OrgError("Only the Super Admin can give access to protected fields.");
  await requireStepUp(ctx);
  const reason = need(a.reason, "Give a reason for this access.");
  if (!PROTECTED_FIELDS.some((f) => f.key === a.field)) throw new OrgError("Unknown field.");
  const db = await getDb();
  const open = await db.select().from(schema.teamFieldGrants).where(and(eq(schema.teamFieldGrants.userId, a.userId), eq(schema.teamFieldGrants.field, a.field), isNull(schema.teamFieldGrants.revokedAt)));
  if (open.some((g) => !g.expiresAt || g.expiresAt > new Date())) return;
  const expiresAt = a.days && a.days > 0 ? new Date(Date.now() + a.days * 86_400_000) : null;
  await db.insert(schema.teamFieldGrants).values({ id: newId("tfg"), userId: a.userId, field: a.field as ProtectedField, grantedBy: ctx.userId, reason, expiresAt });
  await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "permission.field_granted", targetType: "user", targetId: a.userId, after: { field: a.field, expiresAt }, reason });
}
export async function revokeField(ctx: TeamContext, grantId: string, reason: string) {
  authorize(ctx, "permission", "revoke");
  if (!ctx.isSuperAdmin) throw new OrgError("Only the Super Admin can change access to protected fields.");
  await requireStepUp(ctx);
  need(reason, "Give a reason for this change.");
  const db = await getDb();
  const [g] = await db.update(schema.teamFieldGrants).set({ revokedAt: new Date() }).where(and(eq(schema.teamFieldGrants.id, grantId), isNull(schema.teamFieldGrants.revokedAt))).returning();
  if (g) await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "permission.field_revoked", targetType: "user", targetId: g.userId, before: { field: g.field }, reason });
}

/** The permission matrix of one role. */
export async function rolePermissions(ctx: TeamContext, roleKey: string) {
  authorize(ctx, "permission", "view");
  await ensurePermissionDefaults();
  const db = await getDb();
  const rows = await db.select({ p: schema.teamRolePermissions }).from(schema.teamRolePermissions).innerJoin(schema.teamRoles, eq(schema.teamRoles.id, schema.teamRolePermissions.roleId)).where(eq(schema.teamRoles.key, roleKey));
  return rows.map((r) => r.p);
}
/** Set (or clear, with scope "none") one cell of the matrix. You cannot hand out what you do not hold; the Super Admin role itself is fixed. */
export async function setRolePermission(ctx: TeamContext, a: { roleKey: string; resource: string; action: string; scope: string; reason: string }) {
  authorize(ctx, "permission", "edit");
  await requireStepUp(ctx);
  const reason = need(a.reason, "Give a reason for this change.");
  if (a.roleKey === "super_admin") throw new OrgError("The Super Admin role cannot be changed.");
  if (!RESOURCES.some((r) => r.key === a.resource) || !(ACTIONS as readonly string[]).includes(a.action)) throw new OrgError("Unknown permission.");
  if (a.scope !== "none" && !(SCOPES as readonly string[]).includes(a.scope)) throw new OrgError("Unknown scope.");
  if (a.scope !== "none" && !holds(ctx, { resource: a.resource, action: a.action, scope: a.scope as Scope })) throw new OrgError("You cannot give a permission you do not hold yourself.");
  const db = await getDb();
  const [role] = await db.select().from(schema.teamRoles).where(eq(schema.teamRoles.key, a.roleKey));
  if (!role) throw new OrgError("Unknown role.");
  const where = and(eq(schema.teamRolePermissions.roleId, role.id), eq(schema.teamRolePermissions.resource, a.resource), eq(schema.teamRolePermissions.action, a.action));
  const [before] = await db.select().from(schema.teamRolePermissions).where(where);
  if ((before?.scope ?? "none") === a.scope) return;
  if (a.scope === "none") await db.delete(schema.teamRolePermissions).where(where);
  else if (before) await db.update(schema.teamRolePermissions).set({ scope: a.scope, updatedBy: ctx.userId, updatedAt: new Date() }).where(where);
  else await db.insert(schema.teamRolePermissions).values({ id: newId("trp"), roleId: role.id, resource: a.resource, action: a.action, scope: a.scope, updatedBy: ctx.userId });
  await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "permission.matrix_changed", targetType: "role", targetId: a.roleKey, before: { resource: a.resource, action: a.action, scope: before?.scope ?? "none" }, after: { scope: a.scope }, reason });
}
export { scopeRank };

/** Hand a person's pending approvals to someone else for a time (leave) or at once (emergency). */
export async function delegate(ctx: TeamContext, a: { fromUserId: string; toUserId: string; reason: string; days?: number | null; moveNow?: boolean }) {
  authorize(ctx, "permission", "assign");
  await requireStepUp(ctx);
  const reason = need(a.reason, "Give a reason for this change.");
  if (a.fromUserId === a.toUserId) throw new OrgError("Choose two different people.");
  const db = await getDb();
  const to = await db.select().from(schema.users).where(and(eq(schema.users.id, a.toUserId), eq(schema.users.kind, "staff"), eq(schema.users.active, true)));
  if (!to.length) throw new OrgError("The person taking over was not found or is suspended.");
  let moved = 0;
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.insert(schema.delegations).values({ id: newId("dlg"), fromUserId: a.fromUserId, toUserId: a.toUserId, scope: "approvals", endsAt: a.days && a.days > 0 ? new Date(Date.now() + a.days * 86_400_000) : null, reason, createdBy: ctx.userId });
    if (a.moveNow) moved = await reassignApprovals(tx, a.fromUserId, a.toUserId, ctx.userId);
    await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "permission.delegated", targetType: "user", targetId: a.fromUserId, after: { toUserId: a.toUserId, days: a.days ?? null, moved }, reason }, tx);
  });
  return { moved };
}

async function ensureEmployee(tx: Tx, user: { id: string; name: string }, departmentId: string | null) {
  const [emp] = await tx.select().from(schema.employees).where(eq(schema.employees.userId, user.id));
  if (emp) { if (!emp.departmentId && departmentId) await tx.update(schema.employees).set({ departmentId }).where(eq(schema.employees.id, emp.id)); return emp.id; }
  const n = await nextCounter(tx, "employee");
  const id = newId("emp");
  await tx.insert(schema.employees).values({ id, employeeCode: `VS-${String(n).padStart(4, "0")}`, userId: user.id, departmentId, status: "active", source: "existing_staff", joinedAt: new Date() });
  return id;
}

/**
 * Owner decision Q5: bring today's /admin staff into the portal. sales → Sales, finance → Finance, owner → Super Admin;
 * operations / support / readonly get an employee record with no department. Safe to run again: it only adds what is missing.
 */
export async function syncExistingStaff(ctx: TeamContext): Promise<{ added: number; skipped: number }> {
  authorize(ctx, "permission", "assign");
  if (!ctx.isSuperAdmin) throw new OrgError("Only the Super Admin can do this.");
  await requireStepUp(ctx);
  const db = await getDb();
  const staff = await db.select().from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.active, true)));
  const deps = await db.select().from(schema.departments);
  const roles = await db.select().from(schema.teamRoles);
  let added = 0, skipped = 0;
  for (const u of staff) {
    const m = legacyMapping(u.staffRole);
    if (!m) { skipped++; continue; }
    const dep = m.department ? deps.find((d) => d.key === m.department) ?? null : null;
    const role = roles.find((r) => r.key === m.role)!;
    const did = await db.transaction(async (txx) => {
      const tx = txx as unknown as Tx;
      const has = await tx.select({ id: schema.teamUserRoles.id }).from(schema.teamUserRoles).where(and(eq(schema.teamUserRoles.userId, u.id), isNull(schema.teamUserRoles.revokedAt)));
      await ensureEmployee(tx, u, dep?.id ?? null);
      if (has.length) return false;
      await tx.insert(schema.teamUserRoles).values({ id: newId("tur"), userId: u.id, roleId: role.id, departmentId: dep?.id ?? null, grantedBy: ctx.userId, reason: "Existing staff brought into the portal" });
      await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "permission.role_assigned", targetType: "user", targetId: u.id, after: { role: m.role, departmentId: dep?.id ?? null }, reason: "Existing staff brought into the portal" }, tx);
      return true;
    });
    if (did) added++; else skipped++;
  }
  return { added, skipped };
}

// ---------- templates ----------
export async function listTemplates(ctx: TeamContext) {
  authorize(ctx, "template", "view");
  const db = await getDb();
  const saved = await db.select().from(schema.teamTemplates).orderBy(desc(schema.teamTemplates.version));
  return DEFAULT_TEMPLATES.map((d) => {
    const channels = (["email", "whatsapp", "document"] as const).filter((c) => d[c]);
    return { def: d, channels: channels.map((c) => { const versions = saved.filter((s) => s.key === d.key && s.channel === c); return { channel: c, current: versions.find((v) => v.status === "approved") ?? null, latest: versions[0] ?? null, versions: versions.length }; }) };
  });
}
/** Save a new version. Messages go live at once; letters and policies stay "pending legal review" until the Super Admin marks them approved. */
export async function saveTemplateVersion(ctx: TeamContext, a: { key: string; channel: string; subject?: string; body: string; markApproved?: boolean }) {
  authorize(ctx, "template", "edit");
  const def = templateDef(a.key);
  if (!def || !["email", "whatsapp", "document"].includes(a.channel)) throw new OrgError("Unknown template.");
  if (!a.body.trim()) throw new OrgError("The template cannot be empty.");
  const bad = validateTemplateBody(a.body);
  if (bad) throw new OrgError(bad);
  const variables = [...new Set([...a.body.matchAll(/{{s*(w+)s*}}/g)].map((m) => m[1]))];
  const legal = def.kind !== "message";
  if (legal && a.markApproved && !ctx.isSuperAdmin) throw new OrgError("Only the Super Admin can mark a letter or policy as legally reviewed.");
  const db = await getDb();
  const [last] = await db.select({ v: sql<number>`coalesce(max(${schema.teamTemplates.version}), 0)::int` }).from(schema.teamTemplates).where(and(eq(schema.teamTemplates.key, a.key), eq(schema.teamTemplates.channel, a.channel)));
  const version = (last?.v ?? 0) + 1, status = legal ? (a.markApproved ? "approved" : "pending_legal_review") : "approved";
  await db.insert(schema.teamTemplates).values({ id: newId("tpl"), key: a.key, channel: a.channel, kind: def.kind, version, name: def.name, subject: a.channel === "email" ? a.subject?.trim() || def.subject || null : null, body: a.body, variables, status, createdBy: ctx.userId });
  await teamAudit({ actorUserId: ctx.userId, actorKind: "staff", action: "template.version_saved", targetType: "template", targetId: `${a.key}:${a.channel}`, after: { version, status } });
  return { version, status };
}

// ---------- audit ----------
/** Portal audit entries, newest first. Passwords, codes and document contents are never written to the audit log. */
export async function auditList(ctx: TeamContext, f: { q?: string; action?: string; limit?: number } = {}) {
  authorize(ctx, "audit", "view");
  const db = await getDb();
  const prefixes = ["requisition.", "vacancy.", "application.", "interview.", "scorecard.", "decision.", "offer.", "signature.", "kyc.", "employee.", "permission.", "department.", "template.", "automation.", "approval.", "security.", "settings.", "report.", "file."];
  const rows = await db.select({ a: schema.auditLog, actor: schema.users.name }).from(schema.auditLog).leftJoin(schema.users, eq(schema.users.id, schema.auditLog.actorUserId))
    .where(sql`(${sql.join(prefixes.map((p) => sql`${schema.auditLog.action} like ${p + "%"}`), sql` or `)})`).orderBy(desc(schema.auditLog.createdAt)).limit(f.limit ?? 300);
  const q = f.q?.trim().toLowerCase();
  return rows.filter((r) => (!f.action || r.a.action.startsWith(f.action)) && (!q || `${r.a.action} ${r.a.targetId ?? ""} ${r.actor ?? ""} ${r.a.reason ?? ""}`.toLowerCase().includes(q)));
}
export async function sensitiveViewList(ctx: TeamContext) {
  authorize(ctx, "audit", "view");
  const db = await getDb();
  return db.select({ v: schema.teamSensitiveViews, who: schema.users.name }).from(schema.teamSensitiveViews).leftJoin(schema.users, eq(schema.users.id, schema.teamSensitiveViews.userId)).orderBy(desc(schema.teamSensitiveViews.createdAt)).limit(100);
}
