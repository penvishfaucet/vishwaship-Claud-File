import "server-only";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import type { Action, Resource } from "@/lib/team/permissions";
import { can, Forbidden, type RecordFacts, type TeamContext } from "../authz";

/** Shared helpers for the daily-work part of the portal (tasks, calls, attendance, leave, self-service, Add Staff). */
export class WorkError extends Error {
  constructor(message: string, public readonly code: "invalid" | "not_found" | "prerequisite" | "duplicate" = "invalid") { super(message); this.name = "WorkError"; }
}
export const need = (v: string | null | undefined, msg: string) => { if (!v?.trim()) throw new WorkError(msg); return v.trim(); };

// ---------- India time ----------
const IST_OFFSET_MS = 5.5 * 3600_000;
/** YYYY-MM-DD of a moment, India time. */
export const istDay = (d: Date) => new Date(+d + IST_OFFSET_MS).toISOString().slice(0, 10);
export const istHour = (d: Date) => new Date(+d + IST_OFFSET_MS).getUTCHours();
/** The moment a given India-time day and hour starts. */
export const istAt = (day: string, hour = 0, minute = 0) => new Date(`${day}T${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}:00+05:30`);
export const isDay = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(+istAt(s));
export const addDays = (day: string, n: number) => new Date(+new Date(`${day}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
/** 1 = Monday … 7 = Sunday. */
export const weekday = (day: string) => { const w = new Date(`${day}T00:00:00Z`).getUTCDay(); return w === 0 ? 7 : w; };
/** Working days are Monday to Saturday (ASSUMPTIONS P2-3). There is no holiday calendar yet. */
export const isWorkingDay = (day: string) => weekday(day) !== 7;
export const nextWorkingDay = (day: string) => { let d = addDays(day, 1); while (!isWorkingDay(d)) d = addDays(d, 1); return d; };
export function workingDaysBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to && out.length < 400; d = addDays(d, 1)) if (isWorkingDay(d)) out.push(d);
  return out;
}
/** "2026-W50": the ISO week of a day. */
export function isoWeek(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 4 - (d.getUTCDay() || 7));
  const yearStart = Date.UTC(d.getUTCFullYear(), 0, 1);
  return `${d.getUTCFullYear()}-W${String(Math.ceil(((+d - yearStart) / 86400_000 + 1) / 7)).padStart(2, "0")}`;
}

// ---------- permission helper ----------
/**
 * A role holds one scope per permission. A manager's "department" scope must still let them work on a record that is
 * their own (their own task in no department, their own leave): this adds exactly that, and nothing else.
 */
export function canOwn(ctx: TeamContext, resource: Resource, action: Action, rec: RecordFacts): boolean {
  if (can(ctx, resource, action, rec)) return true;
  if (ctx.preview && action !== "view") return false;
  const mine = (rec.assignedUserIds ?? []).includes(ctx.userId) || rec.selfUserId === ctx.userId;
  return mine && ctx.grants.some((g) => g.resource === resource && g.action === action);
}
export function authorizeOwn(ctx: TeamContext, resource: Resource, action: Action, rec: RecordFacts) {
  if (!canOwn(ctx, resource, action, rec)) throw new Forbidden(resource, action);
}

// ---------- people ----------
export interface Member { userId: string; name: string; departmentId: string | null; roleKeys: string[]; managerUserId: string | null; employeeId: string | null; jobTitle: string | null }

/** Active portal members. With `departmentIds`, only people who belong to one of those departments. */
export async function members(departmentIds?: string[] | null): Promise<Member[]> {
  const db = await getDb();
  const roles = await db.select({ userId: schema.teamUserRoles.userId, departmentId: schema.teamUserRoles.departmentId, key: schema.teamRoles.key, name: schema.users.name })
    .from(schema.teamUserRoles).innerJoin(schema.teamRoles, eq(schema.teamRoles.id, schema.teamUserRoles.roleId)).innerJoin(schema.users, eq(schema.users.id, schema.teamUserRoles.userId))
    .where(and(isNull(schema.teamUserRoles.revokedAt), eq(schema.users.active, true), eq(schema.users.kind, "staff")));
  const emps = await db.select().from(schema.employees).where(eq(schema.employees.status, "active"));
  const deps = await db.select().from(schema.departments);
  const map = new Map<string, Member>();
  for (const r of roles) {
    const emp = emps.find((e) => e.userId === r.userId);
    const m = map.get(r.userId) ?? { userId: r.userId, name: r.name, departmentId: emp?.departmentId ?? null, roleKeys: [], managerUserId: emp?.managerUserId ?? null, employeeId: emp?.id ?? null, jobTitle: emp?.jobTitle ?? null };
    if (!m.departmentId && r.departmentId) m.departmentId = r.departmentId;
    if (!m.roleKeys.includes(r.key)) m.roleKeys.push(r.key);
    map.set(r.userId, m);
  }
  for (const m of map.values()) {
    if (!m.managerUserId && m.departmentId) { const mgr = deps.find((d) => d.id === m.departmentId)?.managerUserId ?? null; m.managerUserId = mgr && mgr !== m.userId ? mgr : null; }
  }
  const list = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
  return departmentIds ? list.filter((m) => m.departmentId && departmentIds.includes(m.departmentId)) : list;
}
export async function memberOf(userId: string): Promise<Member | null> { return (await members()).find((m) => m.userId === userId) ?? null; }

export async function namesOf(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
  const list = [...new Set(ids.filter((i): i is string => !!i))];
  if (!list.length) return new Map();
  const db = await getDb();
  const rows = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, list));
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** People a manager may see in the manager view: everyone (company scope), their departments, plus direct reports. */
export async function teamFor(ctx: TeamContext, resource: Resource = "team"): Promise<Member[]> {
  const gs = ctx.grants.filter((g) => g.resource === resource && g.action === "view");
  const all = await members();
  if (gs.some((g) => g.scope === "company")) return all;
  const deps = gs.filter((g) => (g.scope === "department" || g.scope === "team") && g.departmentId).map((g) => g.departmentId!);
  return all.filter((m) => (m.departmentId && deps.includes(m.departmentId)) || m.managerUserId === ctx.userId);
}

/** People marked on approved leave for a day (written when a leave request is approved). */
export async function onLeaveUserIds(day: string): Promise<Set<string>> {
  const db = await getDb();
  const rows = await db.select({ userId: schema.attendanceDays.userId }).from(schema.attendanceDays).where(and(eq(schema.attendanceDays.day, day), eq(schema.attendanceDays.status, "leave")));
  return new Set(rows.map((r) => r.userId));
}

/** Active people holding a portal role (e.g. every HR Manager). */
export async function usersWithRole(roleKey: string): Promise<string[]> {
  return (await members()).filter((m) => m.roleKeys.includes(roleKey)).map((m) => m.userId);
}
