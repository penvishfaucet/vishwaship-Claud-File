import "server-only";
import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";

/**
 * Automation engine — one shared mechanism for the whole portal.
 *  Triggers: "event" (a committed domain event), "deadline" (a time relative to a record) and "schedule" (daily / weekly).
 *  Guarantees: runs only on committed events; every run has a unique dedupe key, so retries and overlapping workers
 *  are safe; every run is logged with its result; failures show on Team → Admin → Automation with a Retry button;
 *  each rule has an on/off switch and timings stored in data (no code change needed).
 *  Automation never approves anything: actions can notify, create, assign, escalate and queue for approval only.
 */
export type RuleRow = typeof schema.automationRules.$inferSelect;
export type EventRow = typeof schema.domainEvents.$inferSelect;
export type RunResult = Record<string, unknown>;

/** What a rule does for one committed event. */
export type EventAction = (rule: RuleRow, event: EventRow) => Promise<RunResult>;
/** Finds what is due for a deadline / schedule rule. `slot` makes the dedupe key (e.g. the interview's start time, or today's date). */
export type DueItem = { recordType: string; recordId: string; slot: string; run: () => Promise<RunResult> };
export type DueSource = (rule: RuleRow, now: Date) => Promise<DueItem[]>;

const eventActions = new Map<string, EventAction>();
const dueSources = new Map<string, DueSource>();
export function registerEventAction(actionType: string, fn: EventAction) { eventActions.set(actionType, fn); }
export function registerDueSource(source: string, fn: DueSource) { dueSources.set(source, fn); }

export interface RuleDef {
  key: string; name: string; description: string; triggerType: "event" | "deadline" | "schedule";
  triggerConfig: Record<string, unknown>; actionType: string; actionConfig?: Record<string, unknown>;
  /** false = the part of the product this rule needs is delivered in a later phase; the row exists but is off. */
  enabled: boolean;
}
const ruleDefs: RuleDef[] = [];
export function defineRules(defs: RuleDef[]) { for (const d of defs) if (!ruleDefs.some((r) => r.key === d.key)) ruleDefs.push(d); }
export const definedRules = () => ruleDefs;

let rulesReady: Promise<void> | null = null;
/** Insert rules that are not in the table yet. Rows an admin has changed are never overwritten. */
export async function ensureDefaultRules(force = false): Promise<void> {
  if (rulesReady && !force) return rulesReady;
  rulesReady = (async () => {
    await import("./hiring/rules"); // registers the default rules and their actions (once)
    await import("./work/rules"); // daily-work rules (Phase 2)
    await import("./dept/rules"); // department rules (Phase 4)
    const db = await getDb();
    for (const d of ruleDefs) {
      await db.insert(schema.automationRules).values({
        id: `rule_${d.key}`, key: d.key, name: d.name, description: d.description, triggerType: d.triggerType, triggerConfig: d.triggerConfig,
        actionType: d.actionType, actionConfig: d.actionConfig ?? {}, enabled: d.enabled,
      }).onConflictDoNothing();
    }
  })().catch((e) => { rulesReady = null; throw e; });
  return rulesReady;
}

/** Claim a run by its dedupe key, execute it once, record the outcome. Returns the status, or "duplicate". */
async function runOnce(rule: RuleRow, dedupeKey: string, meta: { eventId?: string; recordType?: string; recordId?: string }, fn: () => Promise<RunResult>): Promise<"ok" | "failed" | "duplicate"> {
  const db = await getDb();
  const id = newId("run");
  const claimed = await db.insert(schema.automationRuns).values({ id, ruleId: rule.id, eventId: meta.eventId ?? null, recordType: meta.recordType ?? null, recordId: meta.recordId ?? null, dedupeKey, status: "running", attempts: 1 })
    .onConflictDoNothing().returning({ id: schema.automationRuns.id });
  if (!claimed.length) return "duplicate";
  try {
    const result = await fn();
    await db.update(schema.automationRuns).set({ status: "ok", result, finishedAt: new Date() }).where(eq(schema.automationRuns.id, id));
    return "ok";
  } catch (e) {
    await db.update(schema.automationRuns).set({ status: "failed", error: (e as Error).message.slice(0, 500), finishedAt: new Date() }).where(eq(schema.automationRuns.id, id));
    return "failed";
  }
}

async function enabledRules(triggerType: string): Promise<RuleRow[]> {
  await ensureDefaultRules();
  const db = await getDb();
  return db.select().from(schema.automationRules).where(and(eq(schema.automationRules.triggerType, triggerType), eq(schema.automationRules.enabled, true)));
}

/** Run event rules for committed events that have not been dispatched yet. Safe to call from several places at once. */
export async function dispatchPendingEvents(limit = 100): Promise<{ events: number; runs: number; failed: number }> {
  await ensureDefaultRules();
  const db = await getDb();
  const events = await db.select().from(schema.domainEvents).where(isNull(schema.domainEvents.dispatchedAt)).orderBy(asc(schema.domainEvents.createdAt)).limit(limit);
  if (!events.length) return { events: 0, runs: 0, failed: 0 };
  const rules = await enabledRules("event");
  let runs = 0, failed = 0;
  for (const ev of events) {
    for (const rule of rules.filter((r) => (r.triggerConfig as { event?: string }).event === ev.type)) {
      const action = eventActions.get(rule.actionType);
      if (!action) continue;
      const r = await runOnce(rule, `${rule.key}:${ev.id}`, { eventId: ev.id, recordType: ev.recordType, recordId: ev.recordId }, () => action(rule, ev));
      if (r === "ok") runs++; else if (r === "failed") failed++;
    }
    await db.update(schema.domainEvents).set({ dispatchedAt: new Date() }).where(and(eq(schema.domainEvents.id, ev.id), isNull(schema.domainEvents.dispatchedAt)));
  }
  return { events: events.length, runs, failed };
}

/** Run deadline and schedule rules for whatever is due now. */
export async function runDueRules(now = new Date()): Promise<{ runs: number; failed: number }> {
  let runs = 0, failed = 0;
  for (const rule of [...(await enabledRules("deadline")), ...(await enabledRules("schedule"))]) {
    const source = dueSources.get((rule.triggerConfig as { source?: string }).source ?? "");
    if (!source) continue;
    let items: DueItem[] = [];
    try { items = await source(rule, now); } catch (e) { console.error(`[automation] ${rule.key}: ${(e as Error).message}`); continue; }
    for (const it of items) {
      const r = await runOnce(rule, `${rule.key}:${it.recordType}:${it.recordId}:${it.slot}`, { recordType: it.recordType, recordId: it.recordId }, it.run);
      if (r === "ok") runs++; else if (r === "failed") failed++;
    }
  }
  return { runs, failed };
}

/** One round: used by the job queue every minute, and directly after a change so the person sees the effect at once. */
export async function automationTick(now = new Date()) {
  const a = await dispatchPendingEvents();
  const b = await runDueRules(now);
  return { ...a, runs: a.runs + b.runs, failed: a.failed + b.failed };
}
/** Best effort, after a commit. A failure here is not an error for the person: the job queue catches up within a minute. */
export async function kickAutomation() {
  try { await dispatchPendingEvents(); } catch (e) { console.error("[automation] kick:", (e as Error).message); }
}

/** Admin "Retry" on a failed run: remove the failed attempt and run it again (event rules now, due rules on the next round). */
export async function retryRun(runId: string): Promise<"retried" | "not_failed"> {
  const db = await getDb();
  const [run] = await db.select().from(schema.automationRuns).where(eq(schema.automationRuns.id, runId));
  if (!run || run.status !== "failed") return "not_failed";
  await db.delete(schema.automationRuns).where(and(eq(schema.automationRuns.id, runId), eq(schema.automationRuns.status, "failed")));
  if (run.eventId) {
    const [rule] = await db.select().from(schema.automationRules).where(eq(schema.automationRules.id, run.ruleId));
    const [ev] = await db.select().from(schema.domainEvents).where(eq(schema.domainEvents.id, run.eventId));
    const action = rule && eventActions.get(rule.actionType);
    if (rule && ev && action) await runOnce(rule, run.dedupeKey, { eventId: ev.id, recordType: ev.recordType, recordId: ev.recordId }, () => action(rule, ev));
  } else await runDueRules();
  return "retried";
}

export async function setRule(key: string, patch: { enabled?: boolean; triggerConfig?: Record<string, unknown> }, by: string) {
  const db = await getDb();
  const [before] = await db.select().from(schema.automationRules).where(eq(schema.automationRules.key, key));
  if (!before) return null;
  const triggerConfig = patch.triggerConfig ? { ...(before.triggerConfig as object), ...patch.triggerConfig } : before.triggerConfig;
  await db.update(schema.automationRules).set({ enabled: patch.enabled ?? before.enabled, triggerConfig, updatedBy: by, updatedAt: new Date() }).where(eq(schema.automationRules.key, key));
  return { before, after: { ...before, enabled: patch.enabled ?? before.enabled, triggerConfig } };
}

export async function automationHealth() {
  await ensureDefaultRules();
  const db = await getDb();
  const rules = await db.select().from(schema.automationRules).orderBy(asc(schema.automationRules.name));
  const stats = await db.select({ ruleId: schema.automationRuns.ruleId, status: schema.automationRuns.status, n: sql<number>`count(*)::int`, last: sql<Date | null>`max(${schema.automationRuns.startedAt})` })
    .from(schema.automationRuns).groupBy(schema.automationRuns.ruleId, schema.automationRuns.status);
  const failed = await db.select().from(schema.automationRuns).where(eq(schema.automationRuns.status, "failed")).orderBy(desc(schema.automationRuns.startedAt)).limit(50);
  const [pending] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.domainEvents).where(isNull(schema.domainEvents.dispatchedAt));
  return {
    rules: rules.map((r) => ({ ...r, ok: stats.find((s) => s.ruleId === r.id && s.status === "ok")?.n ?? 0, failed: stats.find((s) => s.ruleId === r.id && s.status === "failed")?.n ?? 0,
      lastRun: stats.filter((s) => s.ruleId === r.id).map((s) => s.last).filter(Boolean).sort().pop() ?? null })),
    failed, pendingEvents: pending.n,
  };
}
