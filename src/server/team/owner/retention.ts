import "server-only";
import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { backupStatus, runDailyBackup } from "@/server/backup/db-backup";
import { deleteBlob, storageDriver } from "@/server/storage";
import { newId } from "@/server/util/ids";
import { teamAudit } from "../audit";
import { authorize, requireStepUp, type TeamContext } from "../authz";
import type { Tx } from "../events";
import { deliveryMode, hiringSettings, saveTeamSetting } from "../settings";
import { istDay, need, WorkError } from "../work/core";

/**
 * Keeping periods (owner decision Q4): the personal data of a declined or withdrawn candidate is kept for N days
 * (default 180, set under Hiring settings) and is then DUE for removal. Nothing is removed automatically.
 * The Super Admin sees who is due, and removes them with one button, a written reason and the second confirmation.
 *
 * What removal does for each candidate: the name, email, mobile and city are blanked (on the candidate record and on
 * their sign-in), their CV, joining documents and offer letters are deleted from storage, internal notes are deleted
 * and free-text answers are cleared. What stays: that an application existed, for which opening, and how it ended,
 * so hiring numbers remain correct. The audit log is never changed.
 */
const ENDED = ["rejected", "withdrawn"];
const PER_RUN = 200;
export const REMOVED_NAME = "Removed candidate";

export interface DueCandidate { candidateId: string; applications: number; lastChange: Date }
async function dueCandidates(now: Date, limit: number): Promise<{ cutoff: Date; days: number; due: DueCandidate[]; total: number }> {
  const db = await getDb();
  const days = (await hiringSettings()).candidateRetentionDays;
  const cutoff = new Date(+now - days * 86400_000);
  const A = schema.applications, C = schema.candidates;
  const rows = await db.select({ candidateId: A.candidateId, n: sql<number>`count(*)::int`, open: sql<number>`count(*) filter (where ${A.status} not in ('rejected','withdrawn'))::int`, last: sql<string>`max(${A.updatedAt})::text` })
    .from(A).innerJoin(C, eq(C.id, A.candidateId)).where(isNull(C.removedAt)).groupBy(A.candidateId);
  const all = rows.filter((r) => r.open === 0 && new Date(r.last) < cutoff).map((r) => ({ candidateId: r.candidateId, applications: r.n, lastChange: new Date(r.last) })).sort((a, b) => +a.lastChange - +b.lastChange);
  return { cutoff, days, due: all.slice(0, limit), total: all.length };
}

export async function retentionOverview(ctx: TeamContext, now = new Date()) {
  authorize(ctx, "data", "view");
  const db = await getDb();
  const d = await dueCandidates(now, 20);
  const names = d.due.length ? await db.select({ id: schema.candidates.id, name: schema.candidates.name }).from(schema.candidates).where(inArray(schema.candidates.id, d.due.map((x) => x.candidateId))) : [];
  const runs = await db.select({ r: schema.retentionRuns, by: schema.users.name }).from(schema.retentionRuns).leftJoin(schema.users, eq(schema.users.id, schema.retentionRuns.runBy)).orderBy(desc(schema.retentionRuns.createdAt)).limit(20);
  return { keepDays: d.days, cutoffDay: istDay(d.cutoff), dueTotal: d.total, sample: d.due.map((x) => ({ ...x, name: names.find((n) => n.id === x.candidateId)?.name ?? "—" })), perRun: PER_RUN,
    runs: runs.map(({ r, by }) => ({ ...r, by: by ?? "—" })) };
}

/** Remove the personal data of candidates who are past the keeping period. Super Admin only, second confirmation, written reason. */
export async function removeExpiredCandidates(ctx: TeamContext, reasonRaw: string, now = new Date()): Promise<{ candidates: number; files: number; notes: number; left: number }> {
  authorize(ctx, "data", "edit");
  if (!ctx.isSuperAdmin) throw new WorkError("Only the Super Admin can remove personal data.");
  const reason = need(reasonRaw, "Write why the data is being removed (for example: past the 180-day keeping period).");
  if (reason.length < 10) throw new WorkError("Please write a fuller reason (at least 10 characters).");
  await requireStepUp(ctx);
  const db = await getDb();
  const d = await dueCandidates(now, PER_RUN);
  if (!d.due.length) throw new WorkError("Nobody is due for removal today.");
  const ids = d.due.map((x) => x.candidateId);
  const keys: string[] = [];
  let notes = 0;
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    // only people whose every application has ended: checked again inside the transaction
    const apps = await tx.select().from(schema.applications).where(inArray(schema.applications.candidateId, ids));
    const safeIds = ids.filter((id) => apps.filter((a) => a.candidateId === id).every((a) => ENDED.includes(a.status)));
    const appIds = apps.filter((a) => safeIds.includes(a.candidateId)).map((a) => a.id);
    if (!safeIds.length) throw new WorkError("Nobody is due for removal today.");
    const fileIds = new Set<string>(apps.filter((a) => safeIds.includes(a.candidateId)).flatMap((a) => (a.cvFileId ? [a.cvFileId] : [])));
    if (appIds.length) {
      for (const k of await tx.select({ f: schema.kycSubmissions.fileId }).from(schema.kycSubmissions).where(inArray(schema.kycSubmissions.applicationId, appIds))) if (k.f) fileIds.add(k.f);
      for (const o of await tx.select({ f: schema.offers.pdfFileId }).from(schema.offers).where(inArray(schema.offers.applicationId, appIds))) if (o.f) fileIds.add(o.f);
      for (const f of await tx.select({ id: schema.teamFiles.id }).from(schema.teamFiles).where(and(eq(schema.teamFiles.ownerType, "application"), inArray(schema.teamFiles.ownerId, appIds)))) fileIds.add(f.id);
      const del = await tx.delete(schema.applicationNotes).where(inArray(schema.applicationNotes.applicationId, appIds)).returning({ id: schema.applicationNotes.id });
      notes = del.length;
      await tx.update(schema.applications).set({ cvFileId: null, currentJob: null, coverNote: null, expectedPayPaise: null, noticePeriodDays: null, updatedAt: now }).where(inArray(schema.applications.id, appIds));
      await tx.update(schema.kycSubmissions).set({ maskedNumber: null }).where(inArray(schema.kycSubmissions.applicationId, appIds));
      await tx.update(schema.scorecards).set({ comments: null }).where(inArray(schema.scorecards.applicationId, appIds));
    }
    if (fileIds.size) {
      const files = await tx.select().from(schema.teamFiles).where(and(inArray(schema.teamFiles.id, [...fileIds]), isNull(schema.teamFiles.deletedAt)));
      for (const f of files) keys.push(f.storageKey);
      if (files.length) await tx.update(schema.teamFiles).set({ deletedAt: now, fileName: "removed" }).where(inArray(schema.teamFiles.id, files.map((f) => f.id)));
    }
    const cands = await tx.select().from(schema.candidates).where(inArray(schema.candidates.id, safeIds));
    await tx.update(schema.candidates).set({ name: REMOVED_NAME, email: null, mobile: null, city: null, removedAt: now }).where(inArray(schema.candidates.id, safeIds));
    const userIds = cands.map((c) => c.userId).filter((u): u is string => !!u);
    if (userIds.length) {
      // the candidate's sign-in: only rows of kind "candidate" are ever touched
      await tx.update(schema.users).set({ name: REMOVED_NAME, email: null, mobile: null, active: false }).where(and(inArray(schema.users.id, userIds), eq(schema.users.kind, "candidate")));
      await tx.delete(schema.sessions).where(inArray(schema.sessions.userId, userIds));
    }
    const counts = { candidates: safeIds.length, applications: appIds.length, files: keys.length, notes };
    await tx.insert(schema.retentionRuns).values({ id: newId("ret"), kind: "candidates", cutoffDay: istDay(d.cutoff), counts, reason: reason.slice(0, 500), runBy: ctx.userId, createdAt: now });
    await teamAudit({ actorUserId: ctx.userId, action: "security.candidate_data_removed", targetType: "retention", targetId: istDay(d.cutoff), reason, details: counts }, tx);
    ids.length = 0; ids.push(...safeIds);
  });
  // stored files are deleted after the database change is saved; a failure here leaves an unreachable file, never a visible one
  let gone = 0;
  for (const k of keys) { try { await deleteBlob(k); gone++; } catch (e) { console.error("[retention] could not delete a stored file", (e as Error).message); } }
  if (gone !== keys.length) await teamAudit({ actorUserId: ctx.userId, action: "security.candidate_files_left", targetType: "retention", targetId: istDay(d.cutoff), details: { expected: keys.length, deleted: gone } });
  return { candidates: ids.length, files: gone, notes, left: Math.max(0, d.total - ids.length) };
}

// ------------------------------------------------------------------ backups (the existing nightly database backup)

/** The last days of the existing nightly backup. Restoring is never done from a screen: see docs/portal/runbook.md. */
export async function backupOverview(ctx: TeamContext, now = new Date()) {
  authorize(ctx, "data", "view");
  let days: Array<{ day: string; bytes: number | null }> = [], error: string | null = null;
  try { days = await backupStatus(7, now); } catch (e) { error = (e as Error).message.slice(0, 200); }
  const last = days.find((d) => d.bytes != null) ?? null;
  return { storage: storageDriver(), days, last, error, missingToday: !days.some((d) => d.day === istDay(now) && d.bytes != null) };
}
export async function backupNow(ctx: TeamContext) {
  authorize(ctx, "data", "edit");
  const out = await runDailyBackup();
  await teamAudit({ actorUserId: ctx.userId, action: "security.backup_requested", targetType: "backup", targetId: out.day, details: { status: out.status, rows: out.info?.rows ?? null } });
  return out;
}

// ------------------------------------------------------------------ practice mode or live messages

/**
 * Switch portal messages between practice mode (stored, labelled "Simulated", nothing leaves) and live (real email).
 * Super Admin only, with a reason and the second confirmation. Live can be switched on only on the live site, so a
 * development computer can never send real messages. WhatsApp stays simulated either way until its templates are approved.
 */
export async function setDeliveryMode(ctx: TeamContext, mode: string, reasonRaw: string, env = process.env.NODE_ENV): Promise<"mock" | "live"> {
  authorize(ctx, "automation", "edit");
  if (!ctx.isSuperAdmin) throw new WorkError("Only the Super Admin can change how messages are sent.");
  if (mode !== "mock" && mode !== "live") throw new WorkError("Choose practice mode or live.");
  const reason = need(reasonRaw, "Write why you are changing this.");
  if (mode === "live" && env !== "production") throw new WorkError("Live sending can only be switched on on the live site. This computer stays in practice mode.");
  await requireStepUp(ctx);
  const before = await deliveryMode();
  if (before === mode) throw new WorkError(mode === "live" ? "Messages are already live." : "Practice mode is already on.");
  await saveTeamSetting("team_delivery_mode", { mode });
  await teamAudit({ actorUserId: ctx.userId, action: "security.delivery_mode_changed", targetType: "settings", targetId: "team_delivery_mode", before: { mode: before }, after: { mode }, reason });
  return mode;
}
