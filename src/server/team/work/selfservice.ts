import "server-only";
import { and, desc, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { teamAudit } from "../audit";
import { authorize, can, canSeeField, logSensitiveView, requireStepUp, type TeamContext } from "../authz";
import { FileError, issueFileLink, saveTeamFile } from "../files";
import { tellStaff } from "../hiring/core";
import { memberOf, namesOf, need, usersWithRole, WorkError } from "./core";

// ---------- profile ----------
export async function myProfile(ctx: TeamContext) {
  const db = await getDb();
  const [user] = await db.select({ name: schema.users.name, email: schema.users.email, mobile: schema.users.mobile }).from(schema.users).where(eq(schema.users.id, ctx.userId));
  const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.userId, ctx.userId));
  const me = await memberOf(ctx.userId);
  const [dep] = me?.departmentId ? await db.select().from(schema.departments).where(eq(schema.departments.id, me.departmentId)) : [undefined];
  const names = await namesOf([me?.managerUserId]);
  return { user, employee: emp ?? null, department: dep?.name ?? null, managerName: me?.managerUserId ? names.get(me.managerUserId) ?? null : null, roles: ctx.roles.map((r) => r.key) };
}

// ---------- requests to HR ----------
export const REQUEST_KINDS = [{ key: "letter", label: "A letter or certificate" }, { key: "correction", label: "Correct my details" }, { key: "equipment", label: "Equipment or access" }, { key: "other", label: "Something else" }] as const;
export const REQUEST_STATUSES = ["open", "in_progress", "done", "declined"] as const;

export async function createRequest(ctx: TeamContext, input: { kind: string; subject: string; details?: string }): Promise<string> {
  authorize(ctx, "request", "create", { selfUserId: ctx.userId });
  if (!REQUEST_KINDS.some((k) => k.key === input.kind)) throw new WorkError("Choose what you need.");
  const subject = need(input.subject, "Write what you need in one line.");
  const me = await memberOf(ctx.userId);
  const id = newId("erq");
  const db = await getDb();
  await db.insert(schema.employeeRequests).values({ id, employeeId: me?.employeeId ?? null, userId: ctx.userId, kind: input.kind, subject: subject.slice(0, 200), details: (input.details ?? "").trim().slice(0, 4000) });
  const hr = [...(await usersWithRole("hr_staff")), ...(await usersWithRole("hr_manager"))].filter((u) => u !== ctx.userId);
  await tellStaff(hr, `request.created:${id}`, { title: `Request from ${ctx.name}: ${subject}`, link: "/team/requests/", record: { type: "employee_request", id } });
  return id;
}

export async function myRequests(userId: string) {
  const db = await getDb();
  return db.select().from(schema.employeeRequests).where(eq(schema.employeeRequests.userId, userId)).orderBy(desc(schema.employeeRequests.createdAt)).limit(50);
}

export const canHandleRequests = (ctx: TeamContext) => ctx.grants.some((g) => g.resource === "request" && g.action === "edit" && g.scope === "company");
/** Everyone's requests, for HR. */
export async function allRequests(ctx: TeamContext, status?: string) {
  if (!ctx.grants.some((g) => g.resource === "request" && g.action === "view" && g.scope === "company")) return [];
  const db = await getDb();
  const rows = await db.select().from(schema.employeeRequests).where(status && status !== "all" ? eq(schema.employeeRequests.status, status) : inArray(schema.employeeRequests.status, ["open", "in_progress"])).orderBy(desc(schema.employeeRequests.createdAt)).limit(200);
  const names = await namesOf(rows.flatMap((r) => [r.userId, r.handlerUserId]));
  return rows.map((r) => ({ ...r, name: names.get(r.userId) ?? "—", handlerName: r.handlerUserId ? names.get(r.handlerUserId) ?? null : null }));
}

export async function handleRequest(ctx: TeamContext, id: string, a: { status: string; response?: string }) {
  if (!canHandleRequests(ctx) || ctx.preview) throw new WorkError("Only HR can answer requests.");
  if (!(REQUEST_STATUSES as readonly string[]).includes(a.status)) throw new WorkError("Choose a status.");
  const db = await getDb();
  const [r] = await db.select().from(schema.employeeRequests).where(eq(schema.employeeRequests.id, id));
  if (!r) throw new WorkError("Request not found.", "not_found");
  if (r.userId === ctx.userId) throw new WorkError("You cannot answer your own request. Ask another HR team member.");
  if ((a.status === "done" || a.status === "declined") && !a.response?.trim()) throw new WorkError("Write a short reply for the person.");
  await db.update(schema.employeeRequests).set({ status: a.status, response: a.response?.trim() || r.response, handlerUserId: ctx.userId, updatedAt: new Date() }).where(eq(schema.employeeRequests.id, id));
  await teamAudit({ actorUserId: ctx.userId, action: `request.${a.status}`, targetType: "employee_request", targetId: id, before: { status: r.status }, after: { status: a.status } });
  await tellStaff([r.userId], `request.${a.status}:${id}`, { title: `Your request "${r.subject}" is now ${a.status.replace("_", " ")}`, link: "/team/me/?tab=requests", record: { type: "employee_request", id } });
}

// ---------- payslips ----------
export const canUploadPayslips = (ctx: TeamContext) => can(ctx, "payslip", "create") && canSeeField(ctx, "salary");

/** Finance uploads one PDF per person per month. A second upload for the same month replaces the first (audited). */
export async function uploadPayslip(ctx: TeamContext, a: { employeeId: string; period: string; file: File | null }) {
  authorize(ctx, "payslip", "create");
  if (!canSeeField(ctx, "salary")) throw new WorkError("Uploading payslips needs the salary access grant. Ask the Super Admin.");
  await requireStepUp(ctx);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(a.period)) throw new WorkError("Choose the month of the payslip.");
  if (!a.file || !a.file.size) throw new WorkError("Choose the payslip file (PDF).");
  const db = await getDb();
  const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.id, a.employeeId));
  if (!emp) throw new WorkError("Employee not found.", "not_found");
  if (emp.userId === ctx.userId) throw new WorkError("You cannot upload your own payslip. Ask another Finance team member.");
  let fileId: string;
  try { fileId = (await saveTeamFile({ ownerType: "employee", ownerId: emp.id, kind: "payslip", file: a.file, uploadedBy: ctx.userId })).id; }
  catch (e) { if (e instanceof FileError) throw new WorkError(e.message); throw e; }
  const [before] = await db.select().from(schema.payslips).where(and(eq(schema.payslips.employeeId, emp.id), eq(schema.payslips.period, a.period)));
  await db.insert(schema.payslips).values({ id: newId("psl"), employeeId: emp.id, period: a.period, fileId, uploadedBy: ctx.userId })
    .onConflictDoUpdate({ target: [schema.payslips.employeeId, schema.payslips.period], set: { fileId, uploadedBy: ctx.userId, createdAt: new Date() } });
  await teamAudit({ actorUserId: ctx.userId, action: before ? "payslip.replaced" : "payslip.uploaded", targetType: "employee", targetId: emp.id, details: { period: a.period } });
  await tellStaff([emp.userId], `payslip:${emp.id}:${a.period}:${fileId}`, { title: `Your payslip for ${a.period} is ready`, link: "/team/me/?tab=payslips", record: { type: "employee", id: emp.id } });
}

export async function myPayslips(userId: string) {
  const db = await getDb();
  const [emp] = await db.select({ id: schema.employees.id }).from(schema.employees).where(eq(schema.employees.userId, userId));
  if (!emp) return [];
  return db.select().from(schema.payslips).where(eq(schema.payslips.employeeId, emp.id)).orderBy(desc(schema.payslips.period)).limit(60);
}

export async function recentPayslips(ctx: TeamContext) {
  if (!canUploadPayslips(ctx)) return [];
  const db = await getDb();
  return db.select({ p: schema.payslips, code: schema.employees.employeeCode, name: schema.users.name }).from(schema.payslips).innerJoin(schema.employees, eq(schema.employees.id, schema.payslips.employeeId))
    .leftJoin(schema.users, eq(schema.users.id, schema.employees.userId)).orderBy(desc(schema.payslips.createdAt)).limit(50);
}

/** A payslip is salary data. Your own: one click, recorded. Someone else's: payslip permission + salary grant + the second step, recorded as a sensitive view. */
export async function payslipLink(ctx: TeamContext, payslipId: string): Promise<string> {
  const db = await getDb();
  const [row] = await db.select({ p: schema.payslips, e: schema.employees }).from(schema.payslips).innerJoin(schema.employees, eq(schema.employees.id, schema.payslips.employeeId)).where(eq(schema.payslips.id, payslipId));
  if (!row) throw new WorkError("Payslip not found.", "not_found");
  if (row.e.userId === ctx.userId) {
    authorize(ctx, "payslip", "view", { selfUserId: ctx.userId });
    await teamAudit({ actorUserId: ctx.userId, action: "payslip.viewed_own", targetType: "employee", targetId: row.e.id, details: { period: row.p.period } });
  } else {
    authorize(ctx, "payslip", "view", { departmentId: row.e.departmentId, selfUserId: row.e.userId });
    if (!canSeeField(ctx, "salary")) throw new WorkError("Seeing another person's payslip needs the salary access grant.");
    await requireStepUp(ctx);
    await logSensitiveView(ctx, "salary", "payslip", row.p.id);
  }
  return issueFileLink({ fileId: row.p.fileId, viewerId: ctx.userId, viewerKind: "staff", purpose: "payslip" });
}

// ---------- announcements ----------
export async function visibleAnnouncements(ctx: TeamContext, now = new Date()) {
  const db = await getDb();
  const me = await memberOf(ctx.userId);
  const deps = [...new Set([me?.departmentId, ...ctx.departmentIds].filter((d): d is string => !!d))];
  const rows = await db.select().from(schema.announcements).where(and(isNull(schema.announcements.withdrawnAt), or(isNull(schema.announcements.expiresAt), gt(schema.announcements.expiresAt, now)))).orderBy(desc(schema.announcements.publishedAt)).limit(50);
  const seeAll = ctx.isSuperAdmin || ctx.grants.some((g) => g.resource === "announcement" && g.action === "create" && g.scope === "company");
  const list = rows.filter((r) => !r.departmentId || seeAll || deps.includes(r.departmentId));
  const names = await namesOf(list.map((r) => r.createdBy));
  return list.map((r) => ({ ...r, by: r.createdBy ? names.get(r.createdBy) ?? "—" : "—", canWithdraw: r.createdBy === ctx.userId || can(ctx, "announcement", "create", { departmentId: r.departmentId }) }));
}

export async function publishAnnouncement(ctx: TeamContext, a: { title: string; body: string; departmentId?: string; days?: number }) {
  const title = need(a.title, "Give the announcement a title."), body = need(a.body, "Write the announcement.");
  const departmentId = a.departmentId || null;
  if (!can(ctx, "announcement", "create", { departmentId })) throw new WorkError(departmentId ? "You can post only to your own team." : "Choose your team: only HR and the Super Admin can post to everyone.");
  const days = Number(a.days);
  const id = newId("ann");
  const db = await getDb();
  await db.insert(schema.announcements).values({ id, title: title.slice(0, 160), body: body.slice(0, 4000), departmentId, createdBy: ctx.userId, expiresAt: isFinite(days) && days > 0 ? new Date(Date.now() + Math.min(days, 90) * 86400_000) : null });
  await teamAudit({ actorUserId: ctx.userId, action: "announcement.published", targetType: "announcement", targetId: id, after: { title, departmentId } });
  return id;
}

export async function withdrawAnnouncement(ctx: TeamContext, id: string) {
  const db = await getDb();
  const [r] = await db.select().from(schema.announcements).where(eq(schema.announcements.id, id));
  if (!r) throw new WorkError("Announcement not found.", "not_found");
  if (r.createdBy !== ctx.userId && !can(ctx, "announcement", "create", { departmentId: r.departmentId })) throw new WorkError("Only the person who posted it, or HR, can take it down.");
  await db.update(schema.announcements).set({ withdrawnAt: new Date() }).where(eq(schema.announcements.id, id));
  await teamAudit({ actorUserId: ctx.userId, action: "announcement.withdrawn", targetType: "announcement", targetId: id });
}

/** Active employees Finance can add a payslip for (never the uploader's own). */
export async function payslipEmployees(ctx: TeamContext): Promise<Array<{ id: string; code: string; name: string }>> {
  if (!canUploadPayslips(ctx)) return [];
  const db = await getDb();
  const rows = await db.select({ id: schema.employees.id, code: schema.employees.employeeCode, name: schema.users.name, userId: schema.employees.userId }).from(schema.employees).innerJoin(schema.users, eq(schema.users.id, schema.employees.userId)).where(eq(schema.employees.status, "active"));
  return rows.filter((r) => r.userId !== ctx.userId).sort((a, b) => a.name.localeCompare(b.name)).map(({ id, code, name }) => ({ id, code, name }));
}
