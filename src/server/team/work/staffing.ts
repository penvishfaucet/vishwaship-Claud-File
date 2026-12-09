import "server-only";
import { and, desc, eq, inArray, isNull, or } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { onApprovalDecided, requestApproval } from "../approvals";
import { teamAudit } from "../audit";
import { authorize, can, listScope, type TeamContext } from "../authz";
import { emitEvent, type Tx } from "../events";
import { addCandidateByHr } from "../hiring/applications";
import { nextCounter, superAdminIds, tellStaff } from "../hiring/core";
import { memberOf, namesOf, need, usersWithRole, WorkError } from "./core";

/**
 * "Add Staff": a manager asks for a person, HR handles the gates.
 *  - New hire: the manager picks an OPEN vacancy and names the person. HR accepts, which puts the person into
 *    recruitment as a candidate for that vacancy. From there the normal gates apply (interview, offer approval,
 *    signature, documents, activation). Nothing is skipped.
 *  - Transfer: the manager asks for an existing employee. HR reviews, then the Super Admin approves (it changes
 *    the person's access). Only on approval do the department, manager and role change, in one transaction.
 */
export type StaffingRow = typeof schema.staffingRequests.$inferSelect;
/** Roles a manager may ask for. Manager and HR / Finance roles are given only by the Super Admin under People & roles. */
export const REQUESTABLE_ROLES = ["department_staff", "interviewer"] as const;
export const STAFFING_STATUS: Record<string, { label: string; next: string }> = {
  submitted: { label: "With HR", next: "HR reviews the request." },
  hr_accepted: { label: "Waiting for approval", next: "The Super Admin approves the transfer." },
  completed: { label: "Done", next: "Nothing more to do here." },
  rejected: { label: "Not accepted", next: "See the note. You can send a new request." },
  cancelled: { label: "Withdrawn", next: "Nothing more to do here." },
};

export async function createStaffingRequest(ctx: TeamContext, input: { kind: string; departmentId: string; vacancyId?: string; employeeId?: string; personName?: string; personEmail?: string; personMobile?: string; roleTitle?: string; reportingManagerId?: string; location?: string; requestedRoleKey?: string; requestedAccessNote?: string; reason: string }): Promise<string> {
  const kind = input.kind === "transfer" ? "transfer" : "new_hire";
  const departmentId = need(input.departmentId, "Choose the department.");
  authorize(ctx, "staffing", "create", { departmentId });
  const reason = need(input.reason, "Say why this person is needed.");
  const roleKey = (REQUESTABLE_ROLES as readonly string[]).includes(input.requestedRoleKey ?? "") ? input.requestedRoleKey! : "department_staff";
  const db = await getDb();
  const [dep] = await db.select().from(schema.departments).where(eq(schema.departments.id, departmentId));
  if (!dep) throw new WorkError("Department not found.", "not_found");
  const reportingManagerId = input.reportingManagerId || dep.managerUserId || ctx.userId;
  if (!(await memberOf(reportingManagerId))) throw new WorkError("Choose who the person will report to.");
  let vacancyId: string | null = null, employeeId: string | null = null, personName = (input.personName ?? "").trim(), personContact: string | null = null, roleTitle = (input.roleTitle ?? "").trim();
  if (kind === "new_hire") {
    const [v] = await db.select().from(schema.vacancies).where(eq(schema.vacancies.id, input.vacancyId ?? ""));
    if (!v || v.departmentId !== departmentId) throw new WorkError("Choose an open vacancy of this department. If there is none, raise a hiring request under Openings first.", "prerequisite");
    if (v.status !== "open") throw new WorkError("This vacancy is not open for applications.", "prerequisite");
    vacancyId = v.id; roleTitle = roleTitle || v.title;
    personName = need(personName, "Enter the person's name.");
    const email = (input.personEmail ?? "").trim().toLowerCase(), mobile = (input.personMobile ?? "").replace(/\D/g, "").slice(-10);
    if (!email && !mobile) throw new WorkError("Enter the person's email address or mobile number so HR can reach them.");
    personContact = JSON.stringify({ email: email || null, mobile: mobile || null });
  } else {
    const [row] = await db.select({ e: schema.employees, name: schema.users.name }).from(schema.employees).innerJoin(schema.users, eq(schema.users.id, schema.employees.userId)).where(eq(schema.employees.id, input.employeeId ?? ""));
    if (!row || row.e.status !== "active") throw new WorkError("Choose an active employee.", "not_found");
    if (row.e.userId === ctx.userId) throw new WorkError("You cannot ask for your own transfer here. Raise a request to HR from My profile.");
    if (row.e.departmentId === departmentId) throw new WorkError("This person is already in this department.");
    const [manages] = await db.select({ id: schema.departments.id }).from(schema.departments).where(eq(schema.departments.managerUserId, row.e.userId!));
    if (manages) throw new WorkError("This person manages a department. The Super Admin must appoint a new manager there first.", "prerequisite");
    const open = await db.select({ id: schema.staffingRequests.id }).from(schema.staffingRequests).where(and(eq(schema.staffingRequests.employeeId, row.e.id), inArray(schema.staffingRequests.status, ["submitted", "hr_accepted"])));
    if (open.length) throw new WorkError("There is already an open transfer request for this person.", "duplicate");
    employeeId = row.e.id; personName = row.name; roleTitle = need(roleTitle || row.e.jobTitle, "Enter the role the person will do.");
  }
  const id = newId("stf");
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const n = await nextCounter(tx, "staffing");
    await tx.insert(schema.staffingRequests).values({ id, number: `STF-${String(n).padStart(4, "0")}`, kind, departmentId, vacancyId, employeeId, personName, personContact, roleTitle, reportingManagerId, location: (input.location ?? "").trim(),
      requestedRoleKey: roleKey, requestedAccessNote: (input.requestedAccessNote ?? "").trim().slice(0, 1000), reason, requestedBy: ctx.userId });
    await teamAudit({ actorUserId: ctx.userId, action: "staffing.requested", targetType: "staffing_request", targetId: id, after: { kind, departmentId, employeeId, vacancyId, requestedRoleKey: roleKey }, reason }, tx);
    await emitEvent(tx, { type: "staffing.requested", recordType: "staffing_request", recordId: id, actorUserId: ctx.userId, payload: { kind } });
  });
  const hr = [...(await usersWithRole("hr_manager")), ...(await usersWithRole("hr_staff"))].filter((u) => u !== ctx.userId);
  await tellStaff(hr.length ? hr : await superAdminIds(), `staffing.requested:${id}`, { title: `Add Staff request: ${personName} — ${roleTitle} (${dep.name})`, link: `/team/staffing/${id}/`, record: { type: "staffing_request", id } });
  return id;
}

async function load(ctx: TeamContext, id: string) {
  const db = await getDb();
  const [r] = await db.select().from(schema.staffingRequests).where(eq(schema.staffingRequests.id, id));
  if (!r) throw new WorkError("Request not found.", "not_found");
  if (r.requestedBy !== ctx.userId) authorize(ctx, "staffing", "view", { departmentId: r.departmentId });
  return r;
}
const canHandle = (ctx: TeamContext, r: Pick<StaffingRow, "departmentId" | "requestedBy">) => can(ctx, "staffing", "edit", { departmentId: r.departmentId }) && r.requestedBy !== ctx.userId;

export async function getStaffingRequest(ctx: TeamContext, id: string) {
  const r = await load(ctx, id);
  const db = await getDb();
  const [dep] = await db.select().from(schema.departments).where(eq(schema.departments.id, r.departmentId));
  const [vac] = r.vacancyId ? await db.select().from(schema.vacancies).where(eq(schema.vacancies.id, r.vacancyId)) : [undefined];
  const [emp] = r.employeeId ? await db.select().from(schema.employees).where(eq(schema.employees.id, r.employeeId)) : [undefined];
  const [fromDep] = emp?.departmentId ? await db.select().from(schema.departments).where(eq(schema.departments.id, emp.departmentId)) : [undefined];
  const names = await namesOf([r.requestedBy, r.reportingManagerId, r.hrUserId]);
  const handle = canHandle(ctx, r);
  // contact details are for the people who will act on them (HR), and the person who typed them
  const contact = r.personContact && (handle || r.requestedBy === ctx.userId || can(ctx, "application", "edit")) ? (JSON.parse(r.personContact) as { email: string | null; mobile: string | null }) : null;
  return { request: r, department: dep?.name ?? "—", vacancy: vac ?? null, employee: emp ?? null, fromDepartment: fromDep?.name ?? null, names, canHandle: handle, contact };
}

export async function listStaffingRequests(ctx: TeamContext, f: { status?: string } = {}) {
  const scope = listScope(ctx, "staffing");
  const db = await getDb();
  const mine = eq(schema.staffingRequests.requestedBy, ctx.userId);
  const vis = scope.all ? undefined : scope.departmentIds.length ? or(inArray(schema.staffingRequests.departmentId, scope.departmentIds), mine) : mine;
  const st = f.status === "all" ? undefined : f.status === "closed" ? inArray(schema.staffingRequests.status, ["completed", "rejected", "cancelled"]) : inArray(schema.staffingRequests.status, ["submitted", "hr_accepted"]);
  const rows = await db.select().from(schema.staffingRequests).where(and(vis, st)).orderBy(desc(schema.staffingRequests.createdAt)).limit(200);
  const deps = await db.select().from(schema.departments);
  const names = await namesOf(rows.map((r) => r.requestedBy));
  return rows.map((r) => ({ ...r, department: deps.find((d) => d.id === r.departmentId)?.name ?? "—", requestedByName: names.get(r.requestedBy) ?? "—" }));
}

/** HR accepts. New hire → the person becomes a candidate on the vacancy (returns the application). Transfer → goes to the Super Admin for approval. */
export async function hrAcceptStaffing(ctx: TeamContext, id: string, note?: string): Promise<{ applicationId: string | null }> {
  const r = await load(ctx, id);
  if (!canHandle(ctx, r)) throw new WorkError("Only HR can accept this request (and not the person who raised it).");
  if (r.status !== "submitted") throw new WorkError("This request was already handled.");
  const db = await getDb();
  if (r.kind === "new_hire") {
    const c = JSON.parse(r.personContact ?? "{}") as { email?: string | null; mobile?: string | null };
    const appId = await addCandidateByHr(ctx, { vacancyId: r.vacancyId!, name: r.personName, email: c.email ?? undefined, mobile: c.mobile ?? undefined, note: `Added from Add Staff request ${r.number}. ${r.reason}` });
    await db.update(schema.staffingRequests).set({ status: "completed", applicationId: appId, hrUserId: ctx.userId, hrNote: note?.trim() || null, updatedAt: new Date() }).where(and(eq(schema.staffingRequests.id, id), eq(schema.staffingRequests.status, "submitted")));
    await teamAudit({ actorUserId: ctx.userId, action: "staffing.sent_to_recruitment", targetType: "staffing_request", targetId: id, after: { applicationId: appId } });
    await tellStaff([r.requestedBy], `staffing.accepted:${id}`, { title: `${r.personName} is now a candidate for ${r.roleTitle}. HR will take it through interview, offer and joining.`, link: `/team/staffing/${id}/`, record: { type: "staffing_request", id } });
    return { applicationId: appId };
  }
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const won = await tx.update(schema.staffingRequests).set({ status: "hr_accepted", hrUserId: ctx.userId, hrNote: note?.trim() || null, updatedAt: new Date() }).where(and(eq(schema.staffingRequests.id, id), eq(schema.staffingRequests.status, "submitted"))).returning({ id: schema.staffingRequests.id });
    if (!won.length) throw new WorkError("This request was handled by someone else a moment ago.");
    await requestApproval(tx, { kind: "staffing", recordType: "staffing_request", recordId: id, recordVersion: r.version, departmentId: r.departmentId, requestedBy: ctx.userId, ownerRole: "super_admin",
      title: `Transfer: ${r.personName} → ${r.roleTitle}`, summary: `${r.reason}\nAccess asked for: ${r.requestedRoleKey.replace("_", " ")}${r.requestedAccessNote ? ` (${r.requestedAccessNote})` : ""}${note?.trim() ? `\nHR: ${note.trim()}` : ""}` });
    await teamAudit({ actorUserId: ctx.userId, action: "staffing.hr_accepted", targetType: "staffing_request", targetId: id, before: { status: "submitted" }, after: { status: "hr_accepted" } }, tx);
  });
  await tellStaff(await superAdminIds(), `staffing.approval:${id}`, { title: `Approve transfer: ${r.personName} → ${r.roleTitle}`, link: "/team/approvals/", record: { type: "staffing_request", id } });
  return { applicationId: null };
}

export async function closeStaffing(ctx: TeamContext, id: string, action: "reject" | "cancel", reason: string) {
  const why = need(reason, "Give a reason.");
  const r = await load(ctx, id);
  if (r.status !== "submitted") throw new WorkError("This request was already handled.");
  if (action === "cancel" ? r.requestedBy !== ctx.userId : !canHandle(ctx, r)) throw new WorkError(action === "cancel" ? "Only the person who raised the request can withdraw it." : "Only HR can turn down this request.");
  const status = action === "cancel" ? "cancelled" : "rejected";
  const db = await getDb();
  await db.update(schema.staffingRequests).set({ status, hrUserId: action === "reject" ? ctx.userId : r.hrUserId, hrNote: why, updatedAt: new Date() }).where(and(eq(schema.staffingRequests.id, id), eq(schema.staffingRequests.status, "submitted")));
  await teamAudit({ actorUserId: ctx.userId, action: `staffing.${status}`, targetType: "staffing_request", targetId: id, before: { status: "submitted" }, after: { status }, reason: why });
  if (action === "reject") await tellStaff([r.requestedBy], `staffing.rejected:${id}`, { title: `Add Staff request ${r.number} was not accepted: ${why}`, link: `/team/staffing/${id}/`, record: { type: "staffing_request", id } });
}

// The Super Admin's decision on a transfer. Approval is the ONLY place the person's department, manager and access change.
onApprovalDecided("staffing_request", async (tx, a, decision, ctx, reason) => {
  const [r] = await tx.select().from(schema.staffingRequests).where(eq(schema.staffingRequests.id, a.recordId));
  if (!r || r.status !== "hr_accepted") return;
  if (decision !== "approved") {
    await tx.update(schema.staffingRequests).set({ status: "rejected", hrNote: [r.hrNote, `Not approved: ${reason ?? ""}`].filter(Boolean).join("\n"), updatedAt: new Date() }).where(eq(schema.staffingRequests.id, r.id));
    await emitEvent(tx, { type: "staffing.decided", recordType: "staffing_request", recordId: r.id, actorUserId: ctx.userId, payload: { status: "rejected" } });
    return;
  }
  const [emp] = await tx.select().from(schema.employees).where(eq(schema.employees.id, r.employeeId ?? ""));
  if (!emp || emp.status !== "active" || !emp.userId) throw new WorkError("This person is no longer an active employee. Reject the request instead.");
  if (emp.userId === ctx.userId) throw new WorkError("You cannot approve your own transfer.");
  const roles = await tx.select().from(schema.teamRoles);
  const roleId = (k: string) => roles.find((x) => x.key === k)!.id;
  // the old department's working roles end; HR / Finance / Super Admin roles are not touched here
  const ended = await tx.update(schema.teamUserRoles).set({ revokedAt: new Date(), revokedBy: ctx.userId, reason: `Transfer ${r.number}` })
    .where(and(eq(schema.teamUserRoles.userId, emp.userId), isNull(schema.teamUserRoles.revokedAt), inArray(schema.teamUserRoles.roleId, [roleId("department_staff"), roleId("interviewer")]), emp.departmentId ? or(eq(schema.teamUserRoles.departmentId, emp.departmentId), isNull(schema.teamUserRoles.departmentId)) : isNull(schema.teamUserRoles.departmentId)))
    .returning({ id: schema.teamUserRoles.id });
  await tx.insert(schema.teamUserRoles).values({ id: newId("tur"), userId: emp.userId, roleId: roleId(r.requestedRoleKey), departmentId: r.departmentId, grantedBy: ctx.userId, reason: `Transfer ${r.number}` });
  await tx.update(schema.employees).set({ departmentId: r.departmentId, managerUserId: r.reportingManagerId, jobTitle: r.roleTitle, location: r.location || emp.location, updatedAt: new Date() }).where(eq(schema.employees.id, emp.id));
  await tx.update(schema.staffingRequests).set({ status: "completed", updatedAt: new Date() }).where(eq(schema.staffingRequests.id, r.id));
  await teamAudit({ actorUserId: ctx.userId, action: "employee.transferred", targetType: "employee", targetId: emp.id, before: { departmentId: emp.departmentId, managerUserId: emp.managerUserId, jobTitle: emp.jobTitle }, after: { departmentId: r.departmentId, managerUserId: r.reportingManagerId, jobTitle: r.roleTitle, role: r.requestedRoleKey, rolesEnded: ended.length }, reason: `Add Staff request ${r.number}` }, tx);
  await emitEvent(tx, { type: "staffing.decided", recordType: "staffing_request", recordId: r.id, actorUserId: ctx.userId, payload: { status: "completed", employeeId: emp.id } });
});

/** After-commit notices for a transfer decision (run by an automation rule). */
export async function tellStaffingDecision(id: string) {
  const db = await getDb();
  const [r] = await db.select().from(schema.staffingRequests).where(eq(schema.staffingRequests.id, id));
  if (!r) return false;
  const ok = r.status === "completed";
  const [emp] = r.employeeId ? await db.select().from(schema.employees).where(eq(schema.employees.id, r.employeeId)) : [undefined];
  await tellStaff([r.requestedBy, r.hrUserId], `staffing.decided:${id}`, { title: ok ? `Transfer approved: ${r.personName} is now in your team as ${r.roleTitle}` : `Transfer not approved: ${r.personName}`, link: `/team/staffing/${id}/`, record: { type: "staffing_request", id } });
  if (ok) await tellStaff([emp?.userId, r.reportingManagerId], `staffing.moved:${id}`, { title: `Team change: ${r.personName} now works as ${r.roleTitle}`, link: "/team/", record: { type: "staffing_request", id } });
  return true;
}

/** What the Add Staff form needs: the manager's departments, their open vacancies, and employees of OTHER departments. */
export async function staffingOptions(ctx: TeamContext) {
  const scope = listScope(ctx, "staffing", "create");
  const db = await getDb();
  const deps = (await db.select().from(schema.departments).where(eq(schema.departments.active, true))).filter((d) => scope.all || scope.departmentIds.includes(d.id));
  const vacancies = deps.length ? await db.select().from(schema.vacancies).where(and(eq(schema.vacancies.status, "open"), inArray(schema.vacancies.departmentId, deps.map((d) => d.id)))) : [];
  const emps = await db.select({ id: schema.employees.id, code: schema.employees.employeeCode, departmentId: schema.employees.departmentId, userId: schema.employees.userId, name: schema.users.name, jobTitle: schema.employees.jobTitle })
    .from(schema.employees).innerJoin(schema.users, eq(schema.users.id, schema.employees.userId)).where(eq(schema.employees.status, "active"));
  return { departments: deps, vacancies, employees: emps.filter((e) => e.userId !== ctx.userId) };
}
