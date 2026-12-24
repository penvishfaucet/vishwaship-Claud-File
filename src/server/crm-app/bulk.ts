import "server-only";
import { and, asc, desc, eq, inArray, isNotNull, isNull, notInArray, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { type Actor, type LeadFilter, S360Error, leadWhere, namesOf, moveOpenWork, recompute, s360Settings, salesPeople, setStage, withList } from "@/server/sales360/core";
import { OPEN_STAGES, STAGES, isStage } from "@/lib/sales360";
import { inCadence } from "@/lib/sales360-cadence";
import { appFilterWhere } from "./control";
import { needAdmin } from "./base";
import { SHOWN } from "@/server/crm/shown";

/**
 * Bulk lead assignment for 10,000+ leads (owner spec §11). Flow: preview (how many leads, who gets how many) →
 * start (the exact lead list and the plan are frozen in crm_bulk_jobs) → steps of 300 leads (the app calls "step"
 * and shows progress; the job worker also finishes a job whose screen was closed) → retry the failed ones.
 * History is kept: every change writes crm_lead_assignments + a timeline line, exactly like a single assignment, and
 * the previous owner's calls, messages, notes and follow-ups stay on the lead.
 */
export type BulkSpec = {
  /** explicit selection (ticked rows) — or, when empty, every lead matching the filter */
  ids?: string[];
  /** stages = several steps, comma separated (empty = every step, also converted and closed) */
  filter?: LeadFilter & { x?: string; stages?: string };
  exclude?: string[];
  kind?: "assign" | "stage";
  /** one = all to one person · equal = same number each (round robin) · workload = fewest open leads get more · custom = counts given */
  mode?: "one" | "equal" | "workload" | "custom" | "unassign";
  to?: string[];
  counts?: Record<string, number>;
  stage?: string;
  lostReason?: string;
  reason?: string;
};
const MAX = 50_000;
const STEP = 300;

async function resolveIds(a: Actor, spec: BulkSpec): Promise<string[]> {
  const db = await getDb();
  const L = schema.crmLeads;
  const ex = (spec.exclude ?? []).slice(0, MAX);
  if (spec.ids?.length) {
    const ids = [...new Set(spec.ids)].filter((x) => !ex.includes(x)).slice(0, MAX);
    // keep only leads this person may manage (managers: all) — and keep the order the screen showed
    const ok = new Set<string>();
    for (let i = 0; i < ids.length; i += 5000) (await db.select({ id: L.id }).from(L).where(inArray(L.id, ids.slice(i, i + 5000)))).forEach((r) => ok.add(r.id));
    return ids.filter((x) => ok.has(x));
  }
  const f = await withList({ ...(spec.filter ?? {}), listSql: undefined }) as NonNullable<typeof spec.filter>; // the ready list on screen limits "select all" too
  const steps = (f.stages ?? "").split(",").filter(Boolean);
  if (steps.some((s) => !isStage(s))) throw new S360Error("Pick the step");
  const where = and(leadWhere(a, f), steps.length ? inArray(L.stage, steps) : undefined, appFilterWhere(f.x), ex.length ? notInArray(L.id, ex) : undefined);
  const rows = await db.select({ id: L.id }).from(L).where(and(SHOWN, where)).orderBy(desc(L.score), asc(L.createdAt)).limit(MAX + 1);
  if (rows.length > MAX) throw new S360Error(`More than ${MAX.toLocaleString("en-IN")} leads match — narrow the filter`);
  return rows.map((r) => r.id);
}

/** Transfer screen: who owns how many leads in each step (also staff who left), and who can receive them. */
export async function transferOptions(a: Actor) {
  needAdmin(a);
  const db = await getDb();
  const L = schema.crmLeads;
  const [rows, people] = await Promise.all([
    db.select({ id: L.assignedTo, stage: L.stage, n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, isNotNull(L.assignedTo))).groupBy(L.assignedTo, L.stage),
    salesPeople(),
  ]);
  const names = await namesOf(rows.map((r) => r.id));
  const by = new Map<string, { id: string; name: string; active: boolean; total: number; stages: Record<string, number> }>();
  for (const r of rows) {
    const p = by.get(r.id!) ?? { id: r.id!, name: names.get(r.id!) ?? "Former staff", active: people.some((x) => x.id === r.id), total: 0, stages: {} };
    p.stages[r.stage] = Number(r.n); p.total += Number(r.n);
    by.set(r.id!, p);
  }
  return {
    from: [...by.values()].sort((x, y) => x.name.localeCompare(y.name)),
    to: people.map((p) => ({ id: p.id, name: p.name, openLeads: p.openLeads })),
    stages: STAGES.map((s) => ({ key: s.key, label: s.label })),
  };
}

/** How many leads each person gets. */
async function makePlan(spec: BulkSpec, n: number): Promise<Array<{ userId: string | null; count: number }>> {
  if (spec.kind === "stage") return [];
  if (spec.mode === "unassign") return [{ userId: null, count: n }];
  const people = await salesPeople();
  const to = [...new Set(spec.to ?? [])].filter((u) => people.some((p) => p.id === u));
  if (!to.length) throw new S360Error("Pick who gets the leads");
  if (spec.mode === "one" || to.length === 1) return [{ userId: to[0], count: n }];
  if (spec.mode === "custom") {
    const plan = to.map((u) => ({ userId: u as string | null, count: Math.max(0, Math.floor(Number(spec.counts?.[u] ?? 0))) }));
    const sum = plan.reduce((x, y) => x + y.count, 0);
    if (sum !== n) throw new S360Error(`The numbers add up to ${sum}, but ${n} leads are selected`);
    return plan;
  }
  if (spec.mode === "workload") {
    // water-filling: after assignment everyone should have about the same number of open leads
    const open = new Map(to.map((u) => [u, people.find((p) => p.id === u)?.openLeads ?? 0]));
    const give = new Map(to.map((u) => [u, 0]));
    for (let i = 0; i < n; i++) {
      const u = to.reduce((best, x) => (open.get(x)! + give.get(x)! < open.get(best)! + give.get(best)! ? x : best), to[0]);
      give.set(u, give.get(u)! + 1);
    }
    return to.map((u) => ({ userId: u, count: give.get(u)! }));
  }
  const base = Math.floor(n / to.length), extra = n % to.length;
  return to.map((u, i) => ({ userId: u, count: base + (i < extra ? 1 : 0) }));
}

export async function bulkPreview(a: Actor, spec: BulkSpec) {
  needAdmin(a);
  const ids = await resolveIds(a, spec);
  if (spec.kind === "stage") {
    if (!spec.stage || !isStage(spec.stage)) throw new S360Error("Pick the step");
    return { total: ids.length, plan: [], stage: spec.stage, already: 0 };
  }
  const plan = await makePlan(spec, ids.length);
  const names = await namesOf(plan.map((p) => p.userId));
  const db = await getDb();
  let assigned = 0;
  for (let i = 0; i < ids.length; i += 5000) {
    const [r] = await db.select({ n: sql<number>`count(*) filter (where ${schema.crmLeads.assignedTo} is not null)::int` }).from(schema.crmLeads).where(inArray(schema.crmLeads.id, ids.slice(i, i + 5000)));
    assigned += Number(r.n);
  }
  return { total: ids.length, alreadyAssigned: assigned, plan: plan.map((p) => ({ ...p, name: p.userId ? names.get(p.userId) ?? "—" : "Nobody (unassign)" })) };
}

export async function bulkStart(a: Actor, spec: BulkSpec) {
  needAdmin(a);
  const ids = await resolveIds(a, spec);
  if (!ids.length) throw new S360Error("No leads selected");
  const plan = await makePlan(spec, ids.length);
  if (spec.kind === "stage" && (!spec.stage || !isStage(spec.stage))) throw new S360Error("Pick the step");
  // per-lead target, interleaved (round robin order) so every person gets a mix of the best and newest leads
  const targets: Array<string | null> = [];
  if (spec.kind !== "stage") {
    const left = plan.map((p) => ({ ...p }));
    while (targets.length < ids.length) for (const p of left) if (p.count > 0 && targets.length < ids.length) { targets.push(p.userId); p.count--; }
  }
  const db = await getDb();
  const id = newId("cbj");
  await db.insert(schema.crmBulkJobs).values({ id, byUserId: a.userId, kind: spec.kind ?? "assign", spec: { ...spec, ids: undefined, reason: spec.reason?.slice(0, 300) }, leadIds: ids, plan: targets, total: ids.length });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "crm_app.bulk_start", targetType: "crm_bulk_job", targetId: id, details: { total: ids.length, kind: spec.kind ?? "assign", mode: spec.mode, plan } });
  return { id, total: ids.length };
}

/** Next batch of a job (safe to call from two places at once: a row lock claims the batch). */
export async function bulkStep(jobId: string, actor?: Actor) {
  const db = await getDb();
  const J = schema.crmBulkJobs;
  if (actor) {
    const [own] = await db.select({ by: J.byUserId }).from(J).where(eq(J.id, jobId));
    if (!own) throw new S360Error("Job not found", "not_found");
    if (actor.userId !== own.by && actor.s360 !== "owner") return bulkStatus(jobId); // another admin's job: just watch it
  }
  const claimed = await db.execute(sql`update crm_bulk_jobs set done = least(done + ${STEP}, total) where id = ${jobId} and status = 'running' and done < total returning done, total, lead_ids, plan, spec, by_user_id, kind`);
  const row = claimed.rows[0] as { done: number; total: number; lead_ids: string[]; plan: Array<string | null>; spec: BulkSpec; by_user_id: string; kind: string } | undefined;
  if (!row) return bulkStatus(jobId);
  const end = Number(row.done), start = Math.max(0, end - STEP);
  const ids = row.lead_ids.slice(start, end), plan = row.plan.slice(start, end);
  const by = row.by_user_id;
  let changed = 0;
  const failed: string[] = [];
  if (row.kind === "stage") {
    const a: Actor = actor ?? { userId: by, role: "owner", s360: "owner" };
    for (const id of ids) {
      try { if (await setStage(a, id, row.spec.stage!, row.spec.lostReason ?? null, row.spec.reason ? `Bulk: ${row.spec.reason}` : "Bulk update")) changed++; }
      catch { failed.push(id); }
    }
  } else {
    try { changed = await assignBatch(ids, plan, by, row.spec.reason ?? null, failed); }
    catch (e) { console.error("[crm bulk]", (e as Error).message); failed.push(...ids); }
  }
  await db.update(J).set({
    changed: sql`${J.changed} + ${changed}`, failed: sql`${J.failed} + ${failed.length}`,
    failedIds: sql`${J.failedIds} || ${JSON.stringify(failed)}::jsonb`,
    ...(end >= Number(row.total) ? { status: "done", finishedAt: new Date() } : {}),
  }).where(eq(J.id, jobId));
  if (end >= Number(row.total)) {
    const st = await bulkStatus(jobId);
    await audit({ actorUserId: by, actorKind: "staff", action: "crm_app.bulk_done", targetType: "crm_bulk_job", targetId: jobId, details: { total: st.total, changed: st.changed, failed: st.failed } });
    const { notify } = await import("./notify");
    await notify([by], "assigned", "Bulk assignment finished", `${st.changed.toLocaleString("en-IN")} leads changed, ${st.failed} failed`, `/crm/bulk/?job=${jobId}`, `bulk:${jobId}`);
  }
  return bulkStatus(jobId);
}

/** Fast path: a batch of leads with their target owners, in a few queries, with the same history as one assignment. */
async function assignBatch(ids: string[], plan: Array<string | null>, by: string, reason: string | null, failed: string[]) {
  const db = await getDb();
  const L = schema.crmLeads;
  const leads = await db.select({ id: L.id, assignedTo: L.assignedTo, firstContactAt: L.firstContactAt, cadenceStartAt: L.cadenceStartAt, stage: L.stage }).from(L).where(inArray(L.id, ids));
  const st = await s360Settings();
  const now = new Date();
  const slaDue = new Date(now.getTime() + st.slaMinutes * 60_000);
  const people = new Set((await salesPeople()).map((p) => p.id));
  const byTarget = new Map<string | null, typeof leads>();
  ids.forEach((id, i) => {
    const l = leads.find((x) => x.id === id);
    const to = plan[i] ?? null;
    if (!l) { failed.push(id); return; }
    if (to && !people.has(to)) { failed.push(id); return; }
    if (l.assignedTo === to) return;
    byTarget.set(to, [...(byTarget.get(to) ?? []), l]);
  });
  const names = await namesOf([...byTarget.keys(), ...leads.map((l) => l.assignedTo)]);
  let changed = 0;
  const startCadence: string[] = [];
  for (const [to, list] of byTarget) {
    const lids = list.map((l) => l.id);
    await db.transaction(async (tx) => {
      if (to) await moveOpenWork(tx, lids, to);
      await tx.update(L).set({
        assignedTo: to, assignedAt: to ? now : null, updatedAt: now,
        slaDueAt: to ? sql`case when ${L.firstContactAt} is null then ${slaDue}::timestamptz else ${L.slaDueAt} end` : L.slaDueAt,
        cadenceStartAt: to ? sql`case when ${L.cadenceStartAt} is null and ${L.stage} in ('new', 'potential', 'follow_up') then ${now}::timestamptz else ${L.cadenceStartAt} end` : L.cadenceStartAt,
      }).where(inArray(L.id, lids));
      await tx.insert(schema.crmLeadAssignments).values(list.map((l) => ({ id: newId("cla"), leadId: l.id, fromUserId: l.assignedTo, toUserId: to, byUserId: by, mode: "manual", reason: reason ? `Bulk: ${reason}`.slice(0, 300) : "Bulk assignment" })));
      await tx.insert(schema.crmActivities).values(list.map((l) => ({
        id: newId("cra"), leadId: l.id, kind: "assign", byUserId: by, source: "system", meta: { to, from: l.assignedTo, mode: "bulk" },
        body: to ? `Assigned to ${names.get(to) ?? "staff"}${l.assignedTo ? ` (was ${names.get(l.assignedTo) ?? "someone"})` : ""} — bulk` : "Owner removed (unassigned) — bulk",
      })));
    });
    changed += list.length;
    for (const l of list) if (to && !l.cadenceStartAt && inCadence(l.stage)) startCadence.push(l.id);
  }
  for (const id of startCadence) await recompute(id, now).catch(() => null);
  return changed;
}

export async function bulkStatus(jobId: string) {
  const db = await getDb();
  const [j] = await db.select({ id: schema.crmBulkJobs.id, kind: schema.crmBulkJobs.kind, status: schema.crmBulkJobs.status, total: schema.crmBulkJobs.total, done: schema.crmBulkJobs.done, changed: schema.crmBulkJobs.changed,
    failed: schema.crmBulkJobs.failed, createdAt: schema.crmBulkJobs.createdAt, finishedAt: schema.crmBulkJobs.finishedAt, byUserId: schema.crmBulkJobs.byUserId, spec: schema.crmBulkJobs.spec }).from(schema.crmBulkJobs).where(eq(schema.crmBulkJobs.id, jobId));
  if (!j) throw new S360Error("Job not found", "not_found");
  return { ...j, total: Number(j.total), done: Number(j.done), changed: Number(j.changed), failed: Number(j.failed) };
}

export async function bulkJobs(a: Actor) {
  needAdmin(a);
  const db = await getDb();
  const J = schema.crmBulkJobs;
  const rows = await db.select({ id: J.id, kind: J.kind, status: J.status, total: J.total, done: J.done, changed: J.changed, failed: J.failed, createdAt: J.createdAt, finishedAt: J.finishedAt, byUserId: J.byUserId })
    .from(J).orderBy(desc(J.createdAt)).limit(30);
  const names = await namesOf(rows.map((r) => r.byUserId));
  return rows.map((r) => ({ ...r, by: names.get(r.byUserId) ?? "—" }));
}

/** Retry: a new job with only the leads that failed (same targets). */
export async function bulkRetry(a: Actor, jobId: string) {
  needAdmin(a);
  const db = await getDb();
  const [j] = await db.select().from(schema.crmBulkJobs).where(eq(schema.crmBulkJobs.id, jobId));
  if (!j || j.status !== "done") throw new S360Error("Job not finished", "conflict");
  const failed = (j.failedIds as string[]) ?? [];
  if (!failed.length) throw new S360Error("Nothing failed");
  const all = j.leadIds as string[], plan = j.plan as Array<string | null>;
  const id = newId("cbj");
  await db.insert(schema.crmBulkJobs).values({ id, byUserId: a.userId, kind: j.kind, spec: { ...(j.spec as object), retryOf: jobId }, leadIds: failed, plan: failed.map((f) => plan[all.indexOf(f)] ?? null), total: failed.length });
  return { id, total: failed.length };
}

/** Job worker: keeps running jobs moving when nobody has the screen open. */
export async function sweepBulkJobs() {
  const db = await getDb();
  const rows = await db.select({ id: schema.crmBulkJobs.id }).from(schema.crmBulkJobs).where(and(eq(schema.crmBulkJobs.status, "running"))).limit(5);
  for (const r of rows) for (let i = 0; i < 10; i++) { const s = await bulkStep(r.id); if (s.status !== "running") break; }
}
void isNull; void OPEN_STAGES;
