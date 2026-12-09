import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId, randomToken } from "@/server/util/ids";
import { sha256 } from "@/server/security/crypto";
import { authorize, type TeamContext } from "../authz";
import { teamAudit } from "../audit";
import { kickAutomation } from "../automation";
import { emitEvent, type Tx } from "../events";
import { applicationFacts } from "./applications";
import { applicationBundle, fmtDate, HiringError, move, nextCounter, tellCandidate, timeline } from "./core";
import { kycState } from "./kyc";

export const REQUIRED_POLICIES = ["policy_code_of_conduct", "policy_confidentiality"] as const;

/** Everything that must be true before a person can be activated, with a plain reason for each gap. */
export async function joiningReadiness(applicationId: string) {
  const db = await getDb();
  const [offer] = await db.select().from(schema.offers).where(and(eq(schema.offers.applicationId, applicationId), eq(schema.offers.status, "accepted")));
  const [sig] = offer ? await db.select().from(schema.signatures).where(and(eq(schema.signatures.offerId, offer.id), eq(schema.signatures.offerVersion, offer.version))) : [undefined];
  const kyc = await kycState(applicationId);
  const accepted = (await db.select().from(schema.policyAcceptances).where(eq(schema.policyAcceptances.applicationId, applicationId))).map((p) => p.templateKey);
  const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.applicationId, applicationId));
  const checks = [
    { key: "signed", label: "Offer signed", ok: sig?.status === "signed", fix: "The candidate signs the offer from their link." },
    { key: "kyc", label: "Required documents verified", ok: kyc.allRequiredVerified, fix: "HR verifies every required document." },
    { key: "start_date", label: "Start date confirmed", ok: !!(emp?.startDate ?? offer?.startDate), fix: "Confirm the start date." },
    { key: "policies", label: "Policies accepted", ok: REQUIRED_POLICIES.every((p) => accepted.includes(p)), fix: "The candidate accepts the policies in their portal." },
  ];
  return { checks, ready: checks.every((c) => c.ok), offer: offer ?? null, signature: sig ?? null, employee: emp ?? null, simulated: !!sig?.simulated };
}

/** Candidate accepts a policy (version recorded). Safe to repeat. */
export async function acceptPolicy(applicationId: string, templateKey: string, version: number, ip: string | null) {
  if (!(REQUIRED_POLICIES as readonly string[]).includes(templateKey)) throw new HiringError("Unknown policy.");
  const db = await getDb();
  await db.insert(schema.policyAcceptances).values({ id: newId("pol"), applicationId, templateKey, templateVersion: version, ip }).onConflictDoNothing();
}

const FIRST_WEEK = [
  { key: "orientation", label: "Attend orientation with your manager" },
  { key: "accounts", label: "Sign in and set your password" },
  { key: "policies", label: "Read the company policies" },
  { key: "tools", label: "Get access to the tools for your role" },
  { key: "first_task", label: "Complete your first assigned task" },
];
/** Idempotent (unique employee_id). Used by the "joining-day checklist" automation rule. */
export async function createOnboardingChecklist(employeeId: string): Promise<boolean> {
  const db = await getDb();
  const ins = await db.insert(schema.onboardingChecklists).values({ id: newId("obc"), employeeId, items: FIRST_WEEK.map((i) => ({ ...i, done: false, doneAt: null })) }).onConflictDoNothing().returning({ id: schema.onboardingChecklists.id });
  return ins.length > 0;
}

/**
 * THE joining action. One click, safe to repeat: a second click (or two people clicking at once) returns the same
 * employee and creates nothing twice. Guarded by three unique constraints (employee_code, user_id, application_id)
 * and by the status transition. Requires: signed offer, verified documents, confirmed start date, accepted policies,
 * and a named authorised person who is not activating their own record.
 */
export async function activateEmployee(ctx: TeamContext, applicationId: string, input: { startDate?: string; managerUserId?: string | null; confirm: boolean }): Promise<{ employeeId: string; employeeCode: string; already: boolean; setupLink: string | null }> {
  if (!input.confirm) throw new HiringError("Tick the confirmation to activate this person.", "prerequisite");
  const b = await applicationBundle(applicationId);
  authorize(ctx, "employee", "create", await applicationFacts(b.app));
  if (b.cand.userId && b.cand.userId === ctx.userId) throw new HiringError("You cannot activate your own record.", "prerequisite");
  const db = await getDb();
  const [done] = await db.select().from(schema.employees).where(and(eq(schema.employees.applicationId, applicationId), eq(schema.employees.status, "active")));
  if (done) return { employeeId: done.id, employeeCode: done.employeeCode, already: true, setupLink: null };
  const ready = await joiningReadiness(applicationId);
  const startDate = input.startDate ? new Date(`${input.startDate}T00:00:00+05:30`) : ready.employee?.deferredTo ?? ready.employee?.startDate ?? ready.offer?.startDate ?? null;
  const gaps = ready.checks.filter((c) => !c.ok && !(c.key === "start_date" && startDate));
  if (gaps.length) throw new HiringError(`Not ready to join yet: ${gaps.map((g) => g.label.toLowerCase()).join(", ")}.`, "prerequisite");
  const [req] = await db.select({ r: schema.requisitions, v: schema.vacancies }).from(schema.vacancies).innerJoin(schema.requisitions, eq(schema.requisitions.id, schema.vacancies.requisitionId)).where(eq(schema.vacancies.id, b.app.vacancyId));
  const managerUserId = input.managerUserId ?? req?.r.reportingManagerId ?? null;
  const email = b.cand.email, mobile = b.cand.mobile;
  if (!email) throw new HiringError("The candidate needs an email address before joining (it becomes their sign-in).", "prerequisite");

  let setupToken: string | null = null;
  const out = await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    // 1. the staff login: reuse an existing staff user with this email (no duplicate user), else create one with no /admin role
    let [staff] = await tx.select().from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.email, email)));
    if (!staff) {
      const uid = newId("usr");
      const mobileFree = mobile ? !(await tx.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.mobile, mobile)))).length : false;
      await tx.insert(schema.users).values({ id: uid, kind: "staff", name: b.cand.name, email, mobile: mobileFree ? mobile : null, staffRole: null, mustResetPassword: true, emailVerifiedAt: b.cand.emailVerifiedAt });
      [staff] = await tx.select().from(schema.users).where(eq(schema.users.id, uid));
      setupToken = randomToken(32);
      await tx.insert(schema.oneTimeTokens).values({ id: sha256(setupToken), userId: uid, purpose: "staff_invite", expiresAt: new Date(Date.now() + 72 * 3600_000) });
    }
    // 2. the employee record: one per application, one per user
    let [emp] = await tx.select().from(schema.employees).where(eq(schema.employees.applicationId, applicationId));
    if (!emp) {
      const n = await nextCounter(tx, "employee");
      const id = newId("emp");
      await tx.insert(schema.employees).values({ id, employeeCode: `VS-${String(n).padStart(4, "0")}`, applicationId, candidateId: b.cand.id, departmentId: b.app.departmentId, managerUserId,
        jobTitle: ready.offer!.jobTitle, employmentType: ready.offer!.templateType, location: req?.r.location ?? null, startDate });
      [emp] = await tx.select().from(schema.employees).where(eq(schema.employees.id, id));
    }
    // 3. activate (fails cleanly if someone else activated a moment ago)
    await move(tx, { record: "employee", id: emp.id, event: "activate", actor: { id: ctx.userId, kind: "staff" }, applicationId, candidateVisible: true, simulated: ready.simulated,
      patch: { userId: staff.id, joinedAt: new Date(), startDate, managerUserId, activatedBy: ctx.userId, deferredTo: null }, payload: { employeeId: emp.id } });
    // 4. department role access
    const [role] = await tx.select().from(schema.teamRoles).where(eq(schema.teamRoles.key, "department_staff"));
    const has = await tx.select({ id: schema.teamUserRoles.id }).from(schema.teamUserRoles).where(and(eq(schema.teamUserRoles.userId, staff.id), eq(schema.teamUserRoles.roleId, role.id), sql`${schema.teamUserRoles.revokedAt} is null`));
    if (!has.length) await tx.insert(schema.teamUserRoles).values({ id: newId("tur"), userId: staff.id, roleId: role.id, departmentId: b.app.departmentId, grantedBy: ctx.userId, reason: "Joined through hiring" });
    // 5. compensation carried over from the signed offer (stays encrypted)
    const [o] = await tx.select().from(schema.offers).where(eq(schema.offers.id, ready.offer!.id));
    await tx.insert(schema.employeeCompensation).values({ id: newId("cmp"), employeeId: emp.id, effectiveFrom: startDate ?? new Date(), payEnc: o.payEnc, annualCtcPaiseEnc: o.annualCtcPaiseEnc, offerId: o.id, createdBy: ctx.userId });
    // 6. count the vacancy; the system fills it when the last opening is taken
    const [v] = await tx.update(schema.vacancies).set({ filled: sql`${schema.vacancies.filled} + 1` }).where(eq(schema.vacancies.id, b.app.vacancyId)).returning();
    if (v && v.filled >= v.openings && ["open", "paused"].includes(v.status)) await move(tx, { record: "vacancy", id: v.id, event: "fill", actor: { id: null, kind: "system" } });
    await emitEvent(tx, { type: "employee.activated", recordType: "employee", recordId: emp.id, actorUserId: ctx.userId, payload: { applicationId, userId: staff.id } });
    return { employeeId: emp.id, employeeCode: emp.employeeCode, managerUserId: emp.managerUserId ?? managerUserId };
  }).catch(async (e) => {
    // lost a race with another click: return what the winner created
    const [emp] = await db.select().from(schema.employees).where(and(eq(schema.employees.applicationId, applicationId), eq(schema.employees.status, "active")));
    if (emp) return { employeeId: emp.id, employeeCode: emp.employeeCode, managerUserId: emp.managerUserId, raced: true as const };
    throw e;
  });
  if ("raced" in out) return { employeeId: out.employeeId, employeeCode: out.employeeCode, already: true, setupLink: null };
  const [mgr] = out.managerUserId ? await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, out.managerUserId)) : [undefined];
  await tellCandidate(applicationId, `employee.activated:${out.employeeId}`, "joining_confirmed", { start_date: fmtDate(startDate), employee_code: out.employeeCode, manager_name: mgr?.name ?? "your manager" });
  await kickAutomation(); // the "joining-day checklist" rule creates the onboarding checklist
  return { employeeId: out.employeeId, employeeCode: out.employeeCode, already: false, setupLink: setupToken ? `/admin/setup-password/?token=${setupToken}` : null };
}

async function pendingEmployee(tx: Tx, applicationId: string, b: Awaited<ReturnType<typeof applicationBundle>>) {
  const [emp] = await tx.select().from(schema.employees).where(eq(schema.employees.applicationId, applicationId));
  if (emp) return emp;
  const [offer] = await tx.select().from(schema.offers).where(and(eq(schema.offers.applicationId, applicationId), eq(schema.offers.status, "accepted")));
  if (!offer) throw new HiringError("There is no accepted offer for this candidate.", "prerequisite");
  const n = await nextCounter(tx, "employee");
  const id = newId("emp");
  await tx.insert(schema.employees).values({ id, employeeCode: `VS-${String(n).padStart(4, "0")}`, applicationId, candidateId: b.cand.id, departmentId: b.app.departmentId, jobTitle: offer.jobTitle, employmentType: offer.templateType, startDate: offer.startDate });
  const [created] = await tx.select().from(schema.employees).where(eq(schema.employees.id, id));
  return created;
}

/** Joining deferred to a new date, or the person did not show up. */
export async function joiningException(ctx: TeamContext, applicationId: string, event: "defer" | "no_show", input: { reason: string; newDate?: string }) {
  if (!input.reason.trim()) throw new HiringError("Please give a reason.", "prerequisite");
  const b = await applicationBundle(applicationId);
  authorize(ctx, "employee", "edit", await applicationFacts(b.app));
  const newDate = input.newDate ? new Date(`${input.newDate}T00:00:00+05:30`) : null;
  if (event === "defer" && (!newDate || isNaN(+newDate))) throw new HiringError("Choose the new joining date.", "prerequisite");
  const db = await getDb();
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const emp = await pendingEmployee(tx, applicationId, b);
    await move(tx, { record: "employee", id: emp.id, event, actor: { id: ctx.userId, kind: "staff" }, applicationId, reason: input.reason, candidateVisible: true, patch: { statusReason: input.reason.trim(), ...(event === "defer" ? { deferredTo: newDate } : {}) } });
    if (event === "defer") await timeline(tx, { applicationId, recordType: "employee", recordId: emp.id, event: "joining_deferred", actor: { id: ctx.userId, kind: "staff" }, note: `New date: ${fmtDate(newDate)}`, candidateVisible: true });
  });
  await kickAutomation();
}

export async function employeeForApplication(applicationId: string) {
  const db = await getDb();
  const [emp] = await db.select().from(schema.employees).where(eq(schema.employees.applicationId, applicationId));
  if (!emp) return null;
  const [list] = await db.select().from(schema.onboardingChecklists).where(eq(schema.onboardingChecklists.employeeId, emp.id));
  const names = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, [emp.managerUserId ?? "", emp.activatedBy ?? ""].filter(Boolean).concat("none")));
  return { emp, checklist: list ?? null, managerName: names.find((n) => n.id === emp.managerUserId)?.name ?? null, activatedByName: names.find((n) => n.id === emp.activatedBy)?.name ?? null };
}
