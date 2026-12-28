import "server-only";
import { and, eq, inArray, or } from "drizzle-orm";
import { revokeAllSessions } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { hashPassword, verifyPassword } from "@/server/security/crypto";
import { newId } from "@/server/util/ids";
import { normMobile } from "@/lib/crm";
import type { CrmActor } from "./actor";
import { CrmError, activity, log, needOwner } from "./core";

/**
 * The account's own sales staff: a separate login (users.kind = client_staff, no org_id) that opens only /client-crm/.
 * It never opens the portal: orders, wallet, KYC and COD stay with the account owner. Only the owner manages staff.
 */
const U = schema.users, M = schema.ccrmMembers, L = schema.ccrmLeads;
export const MAX_STAFF = 25;
export async function staffList(orgId: string) {
  return (await getDb()).select({ id: U.id, name: U.name, mobile: U.mobile, email: U.email, role: M.role, getsLeads: M.getsLeads, active: M.active }).from(M).innerJoin(U, eq(U.id, M.userId)).where(eq(M.orgId, orgId)).orderBy(M.createdAt);
}
const goodPassword = (p: string) => { if (p.length < 8 || p.length > 128) throw new CrmError("The password must have at least 8 characters"); };
async function member(a: CrmActor, userId: string) {
  needOwner(a);
  const [m] = await (await getDb()).select().from(M).where(and(eq(M.userId, userId), eq(M.orgId, a.orgId)));
  if (!m) throw new CrmError("Staff member not found", "not_found");
  return m;
}
export async function addStaff(a: CrmActor, v: { name: string; mobile: string; email: string; role: string; password: string }) {
  needOwner(a); goodPassword(v.password);
  const mobile = normMobile(v.mobile), email = v.email.trim().toLowerCase() || null, name = v.name.trim().slice(0, 80);
  if (name.length < 2) throw new CrmError("Write the staff member's name");
  if (!/^[6-9]\d{9}$/.test(mobile)) throw new CrmError("Enter a valid 10-digit mobile number");
  const db = await getDb();
  if ((await staffList(a.orgId)).filter((s) => s.active).length >= MAX_STAFF) throw new CrmError(`At most ${MAX_STAFF} staff members`);
  const [taken] = await db.select({ id: U.id }).from(U).where(and(eq(U.kind, "client_staff"), or(eq(U.mobile, mobile), email ? eq(U.email, email) : undefined)));
  if (taken) throw new CrmError("This mobile number or email already has a CRM staff login. Use another one.");
  const id = newId("usr"), passwordHash = await hashPassword(v.password);
  await db.transaction(async (tx) => {
    await tx.insert(U).values({ id, kind: "client_staff", name, mobile, email, passwordHash });
    await tx.insert(M).values({ userId: id, orgId: a.orgId, role: v.role === "manager" ? "manager" : "executive" });
  });
  await log(a, "staff_add", id, { role: v.role });
  return id;
}
export async function editStaff(a: CrmActor, userId: string, v: { role?: string; getsLeads?: boolean; password?: string }) {
  await member(a, userId);
  const db = await getDb();
  if (v.password) { goodPassword(v.password); await db.update(U).set({ passwordHash: await hashPassword(v.password) }).where(eq(U.id, userId)); await revokeAllSessions(userId); }
  if (v.role !== undefined || v.getsLeads !== undefined) await db.update(M).set({ ...(v.role === undefined ? {} : { role: v.role === "manager" ? "manager" : "executive" }), ...(v.getsLeads === undefined ? {} : { getsLeads: v.getsLeads }) }).where(and(eq(M.userId, userId), eq(M.orgId, a.orgId)));
  await log(a, "staff_edit", userId, { role: v.role, getsLeads: v.getsLeads, password: v.password ? "changed" : undefined });
}
/** Switched off: signed out at once; their open leads go back to Ready to Assign. Switched on again: the same login works. */
export async function setStaffActive(a: CrmActor, userId: string, active: boolean) {
  await member(a, userId);
  const db = await getDb();
  await db.update(M).set({ active }).where(and(eq(M.userId, userId), eq(M.orgId, a.orgId)));
  let freed = 0;
  if (!active) {
    await revokeAllSessions(userId);
    const rows = await db.update(L).set({ assignedTo: null, assignedAt: null, updatedAt: new Date() }).where(and(eq(L.orgId, a.orgId), eq(L.assignedTo, userId), inArray(L.stage, ["new", "follow_up", "potential"]))).returning({ id: L.id });
    for (const r of rows) await activity(a.orgId, r.id, "assign", "Salesman switched off: back to Ready to Assign", a.userId, { from: userId });
    freed = rows.length;
  }
  await log(a, active ? "staff_on" : "staff_off", userId, { freed });
  return freed;
}
export async function changeOwnPassword(a: CrmActor, old: string, pw: string) {
  if (a.role === "owner") throw new CrmError("Change your password in Settings");
  goodPassword(pw);
  const db = await getDb();
  const [u] = await db.select({ h: U.passwordHash }).from(U).where(and(eq(U.id, a.userId), eq(U.kind, "client_staff")));
  if (!u || !(await verifyPassword(old, u.h))) throw new CrmError("The old password is wrong");
  await db.update(U).set({ passwordHash: await hashPassword(pw) }).where(eq(U.id, a.userId));
}
