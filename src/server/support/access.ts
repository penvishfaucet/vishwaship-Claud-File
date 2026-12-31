import "server-only";
import { apiStaff, requireStaff } from "@/server/auth/session";
import { can, type StaffRole } from "@/server/auth/rbac";
import { type SupportActor, callsOf, givenSupport } from "./boxes";

/**
 * Who may open Support Chat: staff with the ticket permission see everything; anybody else (a salesman) only when the owner
 * gave him a box or a ticket, and then only that (owner 2026-12-31).
 */
export async function supportActor(s: { userId: string; name: string; role: StaffRole }): Promise<SupportActor | null> {
  const base = { userId: s.userId, name: s.name, role: s.role };
  const write = can(s.role, "tickets.write");
  if (can(s.role, "tickets.read")) return { ...base, canWrite: write, canAssign: write && (can(s.role, "staff.manage") || can(s.role, "crm.manage")), only: null };
  const only = await givenSupport(s.userId);
  return only ? { ...base, canWrite: true, canAssign: false, only, calls: await callsOf(s.userId) } : null;
}
export async function apiSupport(): Promise<SupportActor | null> {
  const s = await apiStaff();
  return s ? supportActor(s) : null;
}
/** Pages: everybody else is sent away. */
export async function pageSupport(): Promise<SupportActor> {
  const a = await supportActor(await requireStaff());
  if (a) return a;
  await requireStaff("tickets.read"); // redirects with the "denied" note
  throw new Error("Not allowed");
}
