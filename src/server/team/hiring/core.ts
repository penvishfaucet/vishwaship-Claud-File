import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { nextStatus, type RecordType, type Transition, TransitionError } from "@/lib/team/transitions";
import type { TemplateVar } from "@/lib/team/templates";
import { teamAudit } from "../audit";
import { emitEvent, type Tx } from "../events";
import { type Channel, notify } from "../notifications";

/** The one place a hiring record changes stage. Everything else calls move(). */
const TABLES = {
  requisition: schema.requisitions, vacancy: schema.vacancies, application: schema.applications, interview: schema.interviews,
  offer: schema.offers, signature: schema.signatures, kyc: schema.kycSubmissions, employee: schema.employees,
} as const;
const HAS_UPDATED_AT: RecordType[] = ["requisition", "application", "interview", "offer", "employee"];

export interface Actor { id: string | null; kind: "staff" | "candidate" | "system" | "provider" }
export class HiringError extends Error {
  constructor(message: string, public readonly code: "invalid" | "not_found" | "prerequisite" | "duplicate" = "invalid") { super(message); this.name = "HiringError"; }
}
export { TransitionError };

/**
 * Validate the move against the transition table, change the status only if it is still what we read (so two people
 * acting at once cannot both succeed), write the timeline entry, the audit entry and the domain event — all in `tx`.
 */
export async function move(tx: Tx, a: {
  record: RecordType; id: string; event: string; actor: Actor; applicationId?: string | null; patch?: Record<string, unknown>;
  note?: string | null; reason?: string | null; candidateVisible?: boolean; simulated?: boolean; payload?: Record<string, unknown>;
}): Promise<{ from: string; to: string; transition: Transition }> {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const table = TABLES[a.record] as any;
  const [row] = (await tx.select({ status: table.status }).from(table).where(eq(table.id, a.id))) as Array<{ status: string }>;
  if (!row) throw new HiringError("Record not found.", "not_found");
  const t = nextStatus(a.record, a.event, row.status);
  const set: Record<string, unknown> = { ...(a.patch ?? {}), status: t.to };
  if (HAS_UPDATED_AT.includes(a.record)) set.updatedAt = new Date();
  const won = (await tx.update(table).set(set).where(and(eq(table.id, a.id), eq(table.status, row.status))).returning({ id: table.id })) as unknown[];
  if (!won.length) throw new TransitionError("This record was changed by someone else a moment ago. Refresh and try again.", "stale");
  if (a.applicationId) {
    await tx.insert(schema.applicationEvents).values({
      id: newId("aev"), applicationId: a.applicationId, recordType: a.record, recordId: a.id, event: a.event, fromStatus: row.status, toStatus: t.to,
      actorUserId: a.actor.id, actorKind: a.actor.kind, note: a.note ?? null, candidateVisible: a.candidateVisible ?? false, simulated: a.simulated ?? false,
    });
  }
  await teamAudit({ actorUserId: a.actor.id, actorKind: a.actor.kind, action: `${a.record}.${a.event}`, targetType: a.record, targetId: a.id, before: { status: row.status }, after: { status: t.to }, reason: a.reason ?? null, details: a.simulated ? { simulated: true } : undefined }, tx);
  await emitEvent(tx, { type: `${a.record}.${a.event}`, recordType: a.record, recordId: a.id, actorUserId: a.actor.id, payload: { from: row.status, to: t.to, applicationId: a.applicationId ?? null, ...(a.payload ?? {}) } });
  return { from: row.status, to: t.to, transition: t };
}

/** A timeline entry that is not a status change (note added, link resent, file viewed …). */
export async function timeline(tx: Tx, a: { applicationId: string; recordType: string; recordId: string; event: string; actor: Actor; note?: string | null; candidateVisible?: boolean; simulated?: boolean }) {
  await tx.insert(schema.applicationEvents).values({ id: newId("aev"), applicationId: a.applicationId, recordType: a.recordType, recordId: a.recordId, event: a.event, actorUserId: a.actor.id, actorKind: a.actor.kind, note: a.note ?? null, candidateVisible: a.candidateVisible ?? false, simulated: a.simulated ?? false });
}

export const appUrl = () => (process.env.APP_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const IST = "Asia/Kolkata";
/** DD MMM YYYY, India time. */
export const fmtDate = (d: Date | null | undefined) => (d ? d.toLocaleDateString("en-GB", { timeZone: IST, day: "2-digit", month: "short", year: "numeric" }) : "—");
export const fmtTime = (d: Date | null | undefined) => (d ? d.toLocaleTimeString("en-IN", { timeZone: IST, hour: "numeric", minute: "2-digit", hour12: true }) : "—");
export const fmtDateTime = (d: Date | null | undefined) => (d ? `${fmtDate(d)}, ${fmtTime(d)}` : "—");
export const fmtINR = (paise: number | null | undefined) => (paise == null ? "—" : `₹${Math.round(paise / 100).toLocaleString("en-IN")}`);

/** Everything needed to message the candidate of an application. */
export async function applicationBundle(applicationId: string) {
  const db = await getDb();
  const [row] = await db.select({ app: schema.applications, cand: schema.candidates, vac: schema.vacancies, dep: schema.departments })
    .from(schema.applications)
    .innerJoin(schema.candidates, eq(schema.candidates.id, schema.applications.candidateId))
    .innerJoin(schema.vacancies, eq(schema.vacancies.id, schema.applications.vacancyId))
    .innerJoin(schema.departments, eq(schema.departments.id, schema.applications.departmentId))
    .where(eq(schema.applications.id, applicationId));
  if (!row) throw new HiringError("Application not found.", "not_found");
  const vars: Partial<Record<TemplateVar, string>> = {
    candidate_name: row.cand.name.split(/\s+/)[0], role_title: row.vac.title, department: row.dep.name, reference_id: row.app.referenceId,
    portal_link: `${appUrl()}/candidate/`, today: fmtDate(new Date()),
  };
  return { ...row, vars, to: { userId: row.cand.userId, name: row.cand.name.split(/\s+/)[0], email: row.cand.email, mobile: row.cand.mobile } };
}

/** Send the candidate-facing templates for an event (after commit). */
export async function tellCandidate(applicationId: string, eventKey: string, templateKey: string, extra: Partial<Record<TemplateVar, string>> = {}, channels: Channel[] = ["email", "whatsapp"]) {
  const b = await applicationBundle(applicationId);
  return notify({ eventKey, templateKey, channels, to: { ...b.to, userId: null }, vars: { ...b.vars, ...extra }, record: { type: "application", id: applicationId } });
}

/** Tell a team member (in-app plus email). */
export async function tellStaff(userIds: Array<string | null | undefined>, eventKey: string, a: { title: string; due?: Date | null; link: string; record?: { type: string; id: string } }) {
  const ids = [...new Set(userIds.filter((u): u is string => !!u))];
  if (!ids.length) return;
  const db = await getDb();
  for (const id of ids) {
    const [u] = await db.select({ name: schema.users.name, email: schema.users.email, active: schema.users.active }).from(schema.users).where(eq(schema.users.id, id));
    if (!u?.active) continue;
    await notify({ eventKey, templateKey: "staff_action_needed", channels: ["in_app", "email"], to: { userId: id, name: u.name.split(/\s+/)[0], email: u.email },
      vars: { item_title: a.title, due_date: a.due ? fmtDateTime(a.due) : "as soon as possible", portal_link: `${appUrl()}${a.link}` }, record: a.record });
  }
}

export async function superAdminIds(): Promise<string[]> {
  const db = await getDb();
  const owners = await db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.staffRole, "owner"), eq(schema.users.active, true)));
  const assigned = await db.select({ id: schema.teamUserRoles.userId }).from(schema.teamUserRoles).innerJoin(schema.teamRoles, eq(schema.teamRoles.id, schema.teamUserRoles.roleId))
    .where(eq(schema.teamRoles.key, "super_admin"));
  return [...new Set([...owners.map((o) => o.id), ...assigned.map((a) => a.id)])];
}

/** Next number of a counter, taken inside the caller's transaction (row lock), e.g. employee codes. */
export async function nextCounter(tx: Tx, key: string): Promise<number> {
  await tx.insert(schema.teamCounters).values({ key, value: 0 }).onConflictDoNothing();
  const [row] = await tx.update(schema.teamCounters).set({ value: sql`${schema.teamCounters.value} + 1` }).where(eq(schema.teamCounters.key, key)).returning({ value: schema.teamCounters.value });
  return row.value;
}
