import "server-only";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { cleanRules } from "@/lib/sales360-cadence";
import { istDate, monthLabel, shiftMonth } from "@/lib/staff-pay";
import { audit } from "@/server/audit";
import { repMoney } from "@/server/crm/sales";
import { getDb, schema } from "@/server/db/client";
import { S360_SETTINGS_KEY, salesPeople } from "@/server/sales360/core";
import { deleteBlob } from "@/server/storage";
import type { Tx } from "@/server/team/events";
import { newId } from "@/server/util/ids";
import { payMonths } from "./staff-attendance";
import { JoiningError, staffCard } from "./staff-joining";

/**
 * Delete a staff member for good (owner 2026-12-28), so that the same email and mobile can be registered again from zero.
 *
 * Removed: login, sessions, KYC, signed agreements, pay terms, attendance with selfies, leave, salary months, targets,
 * work timer, notifications and the files behind them. The new registration gets a new login and a new employee ID.
 * Moved: leads and customers to the chosen salesman (or to nobody); open tasks, calls, promises and approvals to the same
 * person (or to the owner who deletes), so nothing promised to a customer is lost.
 * Kept, because it is the company's own record: the money already booked (salary expense, commission, payouts, claims),
 * lead / ticket history and the audit log. Those rows point at this user row, which stays only as an empty shell:
 * kind "deleted", name "Deleted staff VS-0007", no email, mobile or password. No staff list or login reads that kind.
 */
export const DELETED_KIND = "deleted";
const U = schema.users, E = schema.employees, L = schema.crmLeads;
type Due = { label: string; paise: number };

export async function deletePreview(userId: string, now = new Date()) {
  const card = await staffCard(userId);
  if (!card) return null;
  const db = await getDb();
  const n = async (q: ReturnType<typeof sql>) => { const r = await db.execute(q) as unknown as { rows?: Array<{ n: unknown }> } & Array<{ n: unknown }>; return Number((r.rows ?? r)[0]?.n ?? 0); };
  const [leads, customers, work, days, money, claims, people] = await Promise.all([
    n(sql`select count(*) n from crm_leads where assigned_to = ${userId}`),
    n(sql`select count(*) n from orgs where sales_user_id = ${userId}`),
    n(sql`select (select count(*) from tasks where owner_user_id = ${userId} and status in ('open','in_progress','blocked')) + (select count(*) from calls where assignee_user_id = ${userId} and status = 'scheduled') + (select count(*) from crm_commitments where user_id = ${userId} and status = 'open') + (select count(*) from crm_events where user_id = ${userId} and status = 'planned') n`),
    n(sql`select count(*) n from attendance_days where user_id = ${userId}`),
    repMoney([userId], now),
    n(sql`select coalesce(sum(amount_paise), 0) n from expense_claims where user_id = ${userId} and status in ('pending','approved')`),
    salesPeople(),
  ]);
  const dues: Due[] = [];
  const m = money.get(userId)!;
  if (m.balance + m.requested > 0) dues.push({ label: "Sales commission not paid", paise: m.balance + m.requested });
  if (claims > 0) dues.push({ label: "Expense claims not paid", paise: claims });
  // salary of the last 12 months that is not marked as paid
  const from = card.joining?.attendanceFrom?.slice(0, 7), thisMonth = istDate(now).slice(0, 7);
  if (from) {
    const months = Array.from({ length: 12 }, (_, i) => shiftMonth(thisMonth, i - 11)).filter((x) => x >= from);
    for (const p of (await Promise.all(months.map((x) => payMonths(x, userId, now)))).flat()) if (p.status !== "paid" && p.totalPaise > 0) dues.push({ label: `Salary ${monthLabel(p.month)}${p.month === thisMonth ? " (up to today)" : ""}`, paise: p.totalPaise });
  }
  return { user: card.user, code: card.employee.employeeCode, role: card.role, leads, customers, work, days, signed: card.signed, hasKyc: !!card.kyc, dues, heirs: people.filter((p) => p.id !== userId).map((p) => ({ id: p.id, name: p.name })) };
}

export type DeleteInput = { code: string; heir: string; settled: boolean };
/** What the owner may want to type again in the new registration. */
export type DeletedStaff = { code: string; name: string; email: string; mobile: string; role: string; extra: string[]; filesLeft: number };

/** `heir`: a user id, "none" (leads wait as unassigned), or "" when there is nothing to hand over. */
export async function deleteStaff(actor: { userId: string; role: string }, userId: string, i: DeleteInput, now = new Date()): Promise<DeletedStaff> {
  if (actor.role !== "owner") throw new JoiningError("Only the owner can delete a staff member.");
  if (userId === actor.userId) throw new JoiningError("You cannot delete your own login.");
  const p = await deletePreview(userId, now);
  if (!p) throw new JoiningError("This staff member is already deleted.");
  if (i.code.trim().toUpperCase() !== p.code.toUpperCase()) throw new JoiningError(`Type the employee ID ${p.code} to confirm.`);
  if (p.dues.length && !i.settled) throw new JoiningError("Money is still open for this person. Settle it first, then tick the box.");
  const heir = i.heir && i.heir !== "none" ? i.heir : null;
  if (heir && !p.heirs.some((h) => h.id === heir)) throw new JoiningError("Choose who gets the leads and customers.");
  if (!i.heir && p.leads + p.customers > 0) throw new JoiningError("Choose who gets the leads and customers.");
  const next = heir ?? actor.userId; // open work always needs a person

  const db = await getDb();
  const keys = new Set<string>();
  const gone = await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const [u] = await tx.select().from(U).where(and(eq(U.id, userId), eq(U.kind, "staff"))).for("update");
    if (!u) throw new JoiningError("This staff member is already deleted.");
    if (heir) {
      const [h] = await tx.select({ id: U.id }).from(U).where(and(eq(U.id, heir), eq(U.kind, "staff"), eq(U.active, true))).for("share");
      if (!h) throw new JoiningError("Choose who gets the leads and customers.");
    }
    const [emp] = await tx.select().from(E).where(eq(E.userId, userId));
    const label = `Deleted staff ${p.code}`;

    // ---------------- hand over: leads (with their history), customers, open work
    await tx.execute(sql`insert into crm_lead_assignments (id, lead_id, from_user_id, to_user_id, by_user_id, mode, reason)
      select 'cla_' || md5(random()::text || id), id, ${userId}, ${heir}::text, ${actor.userId}, 'manual', 'Staff member deleted' from crm_leads where assigned_to = ${userId}`);
    await tx.execute(sql`insert into crm_activities (id, lead_id, kind, body, by_user_id, meta)
      select 'cra_' || md5(random()::text || id), id, 'assign', ${heir ? `Moved to ${p.heirs.find((h) => h.id === heir)!.name} (${label})` : `Owner removed (${label})`}::text, ${actor.userId}, ${JSON.stringify({ from: userId, to: heir })}::jsonb from crm_leads where assigned_to = ${userId}`);
    await tx.update(L).set({ assignedTo: heir, assignedAt: heir ? now : null, updatedAt: now }).where(eq(L.assignedTo, userId));
    await tx.update(schema.orgs).set({ salesUserId: heir }).where(eq(schema.orgs.salesUserId, userId));
    await tx.update(schema.stores).set({ assignedStaffId: heir }).where(eq(schema.stores.assignedStaffId, userId));
    await tx.update(schema.tickets).set({ assignedTo: heir }).where(eq(schema.tickets.assignedTo, userId));
    await tx.update(schema.clientChecklists).set({ salesUserId: heir }).where(eq(schema.clientChecklists.salesUserId, userId));
    await tx.update(schema.accountHandoffs).set({ salesUserId: heir }).where(eq(schema.accountHandoffs.salesUserId, userId));
    await tx.update(schema.crmCommitments).set({ userId: next }).where(and(eq(schema.crmCommitments.userId, userId), eq(schema.crmCommitments.status, "open")));
    await tx.update(schema.crmEvents).set({ userId: next, updatedAt: now }).where(and(eq(schema.crmEvents.userId, userId), eq(schema.crmEvents.status, "planned")));
    await tx.update(schema.tasks).set({ ownerUserId: next, updatedAt: now }).where(and(eq(schema.tasks.ownerUserId, userId), inArray(schema.tasks.status, ["open", "in_progress", "blocked"])));
    await tx.update(schema.calls).set({ assigneeUserId: next, updatedAt: now }).where(and(eq(schema.calls.assigneeUserId, userId), eq(schema.calls.status, "scheduled")));
    await tx.update(schema.approvals).set({ ownerUserId: next }).where(and(eq(schema.approvals.ownerUserId, userId), eq(schema.approvals.status, "pending")));
    await tx.update(schema.employeeRequests).set({ handlerUserId: null }).where(eq(schema.employeeRequests.handlerUserId, userId));
    await tx.update(schema.departments).set({ managerUserId: null }).where(eq(schema.departments.managerUserId, userId));
    await tx.update(E).set({ managerUserId: null }).where(eq(E.managerUserId, userId));
    await tx.update(schema.managerAppointments).set({ toAt: now }).where(and(eq(schema.managerAppointments.userId, userId), isNull(schema.managerAppointments.toAt)));
    // automatic lead assignment must not name this person any more, or its settings page cannot be saved
    const S = schema.pricingSettings;
    const [st] = await tx.select().from(S).where(eq(S.key, S360_SETTINGS_KEY)).for("update");
    const value = st?.value as { rules?: unknown } | undefined;
    if (value?.rules && JSON.stringify(value.rules).includes(userId)) {
      const r = cleanRules(value.rules);
      const rules = { ...r, people: r.people.filter((x) => x.userId !== userId), routes: r.routes.map((x) => ({ ...x, to: x.to.filter((t) => t !== userId) })).filter((x) => x.to.length) };
      await tx.update(S).set({ value: { ...value, rules }, updatedAt: now }).where(eq(S.key, S360_SETTINGS_KEY));
    }

    // ---------------- files: remember the storage keys, they are deleted after the commit
    const add = (k: unknown) => { if (typeof k === "string" && k) keys.add(k); };
    const D = schema.attendanceDays;
    for (const d of await tx.select({ a: D.inPhoto, b: D.outPhoto }).from(D).where(eq(D.userId, userId))) for (const k of [d.a, d.b]) if (k?.startsWith("attendance/")) add(k);
    for (const k of await tx.select({ f: schema.staffKyc.files }).from(schema.staffKyc).where(eq(schema.staffKyc.userId, userId))) Object.values(k.f).forEach(add);
    const SU = schema.staffSignups, X = schema.expenseClaims, F = schema.teamFiles;
    const signups = (await tx.select({ id: SU.id }).from(SU).where(or(eq(SU.userId, userId), emp ? eq(SU.employeeId, emp.id) : undefined))).map((x) => x.id);
    const drop = await tx.delete(X).where(and(eq(X.userId, userId), inArray(X.status, ["pending", "rejected"]))).returning({ id: X.id });
    const owners = [...(emp ? [and(eq(F.ownerType, "employee"), eq(F.ownerId, emp.id))] : []), ...(signups.length ? [and(eq(F.ownerType, "staff_signup"), inArray(F.ownerId, signups))] : []), ...(drop.length ? [and(eq(F.ownerType, "expense_claim"), inArray(F.ownerId, drop.map((x) => x.id)))] : [])];
    if (owners.length) for (const f of await tx.update(F).set({ deletedAt: now, fileName: "removed" }).where(and(or(...owners), isNull(F.deletedAt))).returning({ k: F.storageKey })) add(f.k);

    // ---------------- the person's own data
    if (emp) {
      const e = emp.id;
      await tx.delete(schema.payslips).where(eq(schema.payslips.employeeId, e));
      await tx.delete(schema.employeeCompensation).where(eq(schema.employeeCompensation.employeeId, e));
      await tx.delete(schema.employeeBankDetails).where(eq(schema.employeeBankDetails.employeeId, e));
      await tx.delete(schema.onboardingChecklists).where(eq(schema.onboardingChecklists.employeeId, e));
      await tx.delete(schema.employeePolicyAcks).where(eq(schema.employeePolicyAcks.employeeId, e));
      await tx.delete(schema.probationReviews).where(eq(schema.probationReviews.employeeId, e));
      await tx.delete(schema.salaryChanges).where(eq(schema.salaryChanges.employeeId, e));
      await tx.delete(schema.employeeExits).where(eq(schema.employeeExits.employeeId, e));
      // the ID stays used, so an old payment "Staff VS-0007" never points at somebody new
      await tx.update(E).set({ status: "exited", statusReason: "Deleted by the owner", jobTitle: "", applicationId: null, managerUserId: null, startDate: null, updatedAt: now }).where(eq(E.id, e));
    }
    if (signups.length) await tx.delete(SU).where(inArray(SU.id, signups));
    await tx.delete(schema.crmWorkItems).where(eq(schema.crmWorkItems.userId, userId)); // before its sessions
    const mine = [
      schema.sessions, schema.oneTimeTokens, schema.mobileDevices, schema.webPushSubscriptions, schema.staffPresence,
      schema.staffJoinings, schema.staffKyc, schema.staffAgreements, schema.staffPayMonths, schema.attendanceDays, schema.leaveRequests, schema.leaveBalances, schema.employeeRequests,
      schema.salesReps, schema.salesTargets, schema.crmWorkSessions, schema.crmStatusLog, schema.crmNotifications, schema.crmSaves, schema.crmRemarks,
      schema.teamUserRoles, schema.teamFieldGrants, schema.teamStepUps, schema.teamDigests,
    ];
    for (const t of mine) await tx.delete(t).where(eq(t.userId, userId));
    await tx.delete(schema.teamNotifications).where(eq(schema.teamNotifications.recipientUserId, userId));
    await tx.delete(schema.delegations).where(or(eq(schema.delegations.fromUserId, userId), eq(schema.delegations.toUserId, userId)));
    await tx.delete(schema.staffAlerts).where(eq(schema.staffAlerts.href, `/admin/staff/${userId}/`));
    // customer accounts this person has open through "Login as customer"
    await tx.update(schema.sessions).set({ revokedAt: now }).where(and(eq(schema.sessions.impersonatorId, userId), isNull(schema.sessions.revokedAt)));
    // a payout nobody will pay any more; the UPI ID of paid ones is personal, the UTR stays
    const PO = schema.salesPayouts;
    await tx.update(PO).set({ status: "rejected", note: "Staff member deleted", decidedBy: actor.userId, decidedAt: now }).where(and(eq(PO.userId, userId), eq(PO.status, "requested")));
    await tx.update(PO).set({ upiId: null, accountName: null }).where(eq(PO.userId, userId));

    await tx.update(U).set({ kind: DELETED_KIND, name: label, email: null, mobile: null, emailVerifiedAt: null, mobileVerifiedAt: null, googleSub: null, passwordHash: null, passwordHistory: [], passwordChangedAt: null, mustResetPassword: true, staffRole: null, extraRoles: [], mfaSecretEnc: null, mfaEnabled: false, active: false, prefs: {} }).where(eq(U.id, userId));
    return u;
  });
  const left: string[] = [];
  for (const k of keys) { try { await deleteBlob(k); } catch { left.push(k); } }
  await audit({ actorUserId: actor.userId, actorKind: "staff", action: "staff.deleted", targetType: "user", targetId: userId, details: { code: p.code, role: p.role, leads: p.leads, customers: p.customers, to: heir, openDues: p.dues.length > 0, files: keys.size, ...(left.length ? { filesLeft: left } : {}) } });
  return { code: p.code, name: gone.name, email: gone.email ?? "", mobile: gone.mobile ?? "", role: gone.staffRole ?? "sales", extra: gone.extraRoles, filesLeft: left.length };
}
