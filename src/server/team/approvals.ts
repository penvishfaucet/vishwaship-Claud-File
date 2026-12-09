import "server-only";
import { and, desc, eq, inArray, isNull, lte, or, gt } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import type { TeamContext } from "./authz";
import { teamAudit } from "./audit";
import { emitEvent, type Tx } from "./events";
import { HIRING_DEFAULTS } from "./settings";

/**
 * One approval queue for the whole portal: headcount, compensation, exception, joining (and later leave, expense,
 * payroll, rate exceptions …). Rules enforced here, on the server:
 *  - only the named owner (a user, or anyone holding the owner role, or their delegate, or the Super Admin) may decide;
 *  - nobody decides their own request;
 *  - a decision applies to one version of the record: the row is updated only while it is still "pending", so two
 *    people deciding at once cannot both win, and an edited record needs a fresh approval.
 */
export type ApprovalKind = "headcount" | "compensation" | "exception" | "joining" | "leave" | "staffing" | "exit" | "creative" | "budget" | "payroll" | "expense" | "payable" | "rate_exception" | "salary";
export type Decision = "approved" | "changes_requested" | "rejected";
export class ApprovalError extends Error {}

export async function requestApproval(tx: Tx, a: {
  kind: ApprovalKind; recordType: string; recordId: string; recordVersion: number; departmentId?: string | null; title: string; summary?: string;
  amountPaise?: number | null; requestedBy: string; ownerRole?: string; ownerUserId?: string | null;
}): Promise<string> {
  // read through the open transaction (a second connection would wait on this one)
  const [row] = await tx.select().from(schema.pricingSettings).where(eq(schema.pricingSettings.key, "team_hiring"));
  const s = { ...HIRING_DEFAULTS, ...((row?.value as Partial<typeof HIRING_DEFAULTS> | undefined) ?? {}) };
  // an older pending request for the same record is superseded (the record was edited)
  await tx.update(schema.approvals).set({ status: "cancelled", reason: "Superseded: the record was edited", decidedAt: new Date() })
    .where(and(eq(schema.approvals.recordType, a.recordType), eq(schema.approvals.recordId, a.recordId), eq(schema.approvals.kind, a.kind), eq(schema.approvals.status, "pending")));
  const id = newId("apr");
  await tx.insert(schema.approvals).values({
    id, kind: a.kind, recordType: a.recordType, recordId: a.recordId, recordVersion: a.recordVersion, departmentId: a.departmentId ?? null, title: a.title,
    summary: a.summary ?? "", amountPaise: a.amountPaise ?? null, requestedBy: a.requestedBy, ownerRole: a.ownerRole ?? "super_admin", ownerUserId: a.ownerUserId ?? null,
    dueAt: new Date(Date.now() + s.approvalDueHours * 3600_000),
  });
  await tx.insert(schema.approvalEvents).values({ id: newId("ape"), approvalId: id, actorUserId: a.requestedBy, action: "requested", note: a.summary ?? null });
  await emitEvent(tx, { type: "approval.requested", recordType: "approval", recordId: id, actorUserId: a.requestedBy, payload: { kind: a.kind } });
  return id;
}

async function delegatedFrom(userId: string): Promise<string[]> {
  const db = await getDb();
  const now = new Date();
  const rows = await db.select().from(schema.delegations)
    .where(and(eq(schema.delegations.toUserId, userId), lte(schema.delegations.startsAt, now), or(isNull(schema.delegations.endsAt), gt(schema.delegations.endsAt, now))));
  return rows.map((r) => r.fromUserId);
}

export async function mayDecide(ctx: TeamContext, a: { requestedBy: string; ownerRole: string; ownerUserId: string | null }): Promise<{ ok: boolean; why?: string }> {
  if (ctx.preview) return { ok: false, why: "Preview mode is read-only." };
  if (a.requestedBy === ctx.userId) return { ok: false, why: "You cannot approve your own request." };
  if (ctx.isSuperAdmin) return { ok: true };
  if (a.ownerUserId) {
    if (a.ownerUserId === ctx.userId || (await delegatedFrom(ctx.userId)).includes(a.ownerUserId)) return { ok: true };
    return { ok: false, why: "This approval belongs to someone else." };
  }
  return ctx.roles.some((r) => r.key === a.ownerRole) ? { ok: true } : { ok: false, why: "This approval belongs to another role." };
}

type AfterDecision = (tx: Tx, a: typeof schema.approvals.$inferSelect, decision: Decision, ctx: TeamContext, reason: string | null) => Promise<void>;
const handlers = new Map<string, AfterDecision>();
/** Each record type registers what a decision does to the record (inside the same transaction). */
export function onApprovalDecided(recordType: string, h: AfterDecision) { handlers.set(recordType, h); }

export async function decideApproval(ctx: TeamContext, id: string, decision: Decision, reason: string | null) {
  const db = await getDb();
  const [a] = await db.select().from(schema.approvals).where(eq(schema.approvals.id, id));
  if (!a) throw new ApprovalError("Approval not found.");
  if (a.status !== "pending") throw new ApprovalError("This request was already decided or has changed. Refresh to see the latest.");
  const may = await mayDecide(ctx, a);
  if (!may.ok) throw new ApprovalError(may.why!);
  if (decision !== "approved" && !(reason ?? "").trim()) throw new ApprovalError("Please give a reason.");
  await db.transaction(async (tx) => {
    const won = await tx.update(schema.approvals).set({ status: decision, decidedBy: ctx.userId, decidedAt: new Date(), reason: reason?.trim() || null })
      .where(and(eq(schema.approvals.id, id), eq(schema.approvals.status, "pending"))).returning({ id: schema.approvals.id });
    if (!won.length) throw new ApprovalError("Someone else decided this request a moment ago. Refresh to see the latest.");
    await tx.insert(schema.approvalEvents).values({ id: newId("ape"), approvalId: id, actorUserId: ctx.userId, action: decision, note: reason?.trim() || null });
    await teamAudit({ actorUserId: ctx.userId, action: `approval.${decision}`, targetType: a.recordType, targetId: a.recordId, before: { status: "pending" }, after: { status: decision }, reason, details: { approvalId: id, kind: a.kind, recordVersion: a.recordVersion } }, tx);
    const h = handlers.get(a.recordType);
    if (h) await h(tx as unknown as Tx, a, decision, ctx, reason?.trim() || null);
    await emitEvent(tx as unknown as Tx, { type: `approval.${decision}`, recordType: "approval", recordId: id, actorUserId: ctx.userId, payload: { kind: a.kind } });
  });
}

/** The queue a person sees: what they can decide, plus what they asked for. */
export async function approvalQueue(ctx: TeamContext, status: "pending" | "all" = "pending") {
  const db = await getDb();
  const rows = await db.select().from(schema.approvals).where(status === "pending" ? eq(schema.approvals.status, "pending") : undefined).orderBy(desc(schema.approvals.createdAt)).limit(200);
  const out: Array<(typeof rows)[number] & { canDecide: boolean; mine: boolean; blocked?: string }> = [];
  for (const a of rows) {
    const may = await mayDecide(ctx, a);
    const mine = a.requestedBy === ctx.userId;
    if (may.ok || mine || ctx.isSuperAdmin) out.push({ ...a, canDecide: may.ok, mine, blocked: may.ok ? undefined : may.why });
  }
  return out;
}

export async function approvalHistory(recordType: string, recordId: string) {
  const db = await getDb();
  const list = await db.select().from(schema.approvals).where(and(eq(schema.approvals.recordType, recordType), eq(schema.approvals.recordId, recordId))).orderBy(desc(schema.approvals.createdAt));
  if (!list.length) return [];
  const events = await db.select().from(schema.approvalEvents).where(inArray(schema.approvalEvents.approvalId, list.map((l) => l.id)));
  return list.map((l) => ({ ...l, events: events.filter((e) => e.approvalId === l.id).sort((x, y) => +x.createdAt - +y.createdAt) }));
}

/** Manager replacement / emergency reassignment: move every pending approval owned by one person to another. */
export async function reassignApprovals(tx: Tx, fromUserId: string, toUserId: string, actorUserId: string): Promise<number> {
  const moved = await tx.update(schema.approvals).set({ ownerUserId: toUserId })
    .where(and(eq(schema.approvals.ownerUserId, fromUserId), eq(schema.approvals.status, "pending"))).returning({ id: schema.approvals.id });
  for (const m of moved) await tx.insert(schema.approvalEvents).values({ id: newId("ape"), approvalId: m.id, actorUserId, action: "reassigned", note: `From ${fromUserId} to ${toUserId}` });
  return moved.length;
}
