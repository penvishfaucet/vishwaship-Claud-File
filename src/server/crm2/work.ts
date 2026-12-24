import "server-only";
import { and, eq, gte, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { type Actor, S360Error, isMgr, leadFor, namesOf } from "@/server/sales360/core";
import { OPEN_STAGES } from "@/lib/sales360";
import { type Crm2Settings, type QueueKey, SKIP_REASONS, type WorkCategory, greeting, inCategory, isWorkCategory, istDayKey, istDayStart, orderQueue, queueLabel, resultLabel, slotOf } from "@/lib/crm2";
import { crm2Settings } from "./settings";
import { SHOWN } from "@/server/crm/shown";

/**
 * Start Work: one customer after the other. The session and its list live in the database, so closing the browser,
 * losing the internet or changing the phone continues at the same customer.
 */
const L = schema.crmLeads, W = schema.crmWorkSessions, I = schema.crmWorkItems;
const needWorker = (a: Actor) => { if (a.s360 === "finance") throw new S360Error("Finance can view reports only", "forbidden"); };

/** Leads that may need work: the person's own open leads and customers. */
async function myLeads(userId: string) {
  const db = await getDb();
  return db.select({
    id: L.id, stage: L.stage, life: L.life, quality: L.quality, score: L.score, nextFollowUpAt: L.nextFollowUpAt, nextAction: L.nextAction, firstContactAt: L.firstContactAt, waUnread: L.waUnread, lastWaInAt: L.lastWaInAt,
    reviewAt: L.reviewAt, orgId: L.orgId, createdAt: L.createdAt, lastCallResult: L.lastCallResult,
  }).from(L).where(and(SHOWN, eq(L.assignedTo, userId), ne(L.stage, "closed"))).limit(5000);
}

async function openSession(userId: string, now: Date) {
  const db = await getDb();
  const [s] = await db.select().from(W).where(and(eq(W.userId, userId), ne(W.status, "ended")));
  // yesterday's session ends; what was left is in today's queue again
  if (s && s.day !== istDayKey(now)) { await db.update(W).set({ status: "ended", endedAt: s.lastSeenAt }).where(eq(W.id, s.id)); return null; }
  return s ?? null;
}

export async function closeItem(userId: string, leadId: string, state: "done" | "skipped", reason: string | null, now = new Date()) {
  const db = await getDb();
  const s = await openSession(userId, now);
  if (!s) return;
  await db.update(I).set({ state, reason, closedAt: now }).where(and(eq(I.sessionId, s.id), eq(I.leadId, leadId)));
  await db.update(W).set({ lastSeenAt: now }).where(eq(W.id, s.id));
}

/** Start (or continue) today's work. The same category continues where it stopped; another one starts a new queue. */
export async function startWork(a: Actor, category: string, now = new Date()) {
  needWorker(a);
  const cat: WorkCategory = isWorkCategory(category) ? category : "all";
  const db = await getDb();
  const cur = await openSession(a.userId, now);
  if (cur && cur.category === cat) await db.update(W).set({ status: "active", lastSeenAt: now }).where(eq(W.id, cur.id));
  else {
    if (cur) await db.update(W).set({ status: "ended", endedAt: now }).where(eq(W.id, cur.id));
    await db.insert(W).values({ id: newId("cws"), userId: a.userId, day: istDayKey(now), category: cat, startedAt: now, lastSeenAt: now }).onConflictDoNothing(); // two taps: the first one wins
  }
  return nextWork(a, now);
}

export type WorkNow = {
  session: { id: string; category: string; status: string } | null; leadId: string | null; bucket: string | null; prev: string | null;
  index: number; total: number; done: number; skipped: number; left: number; pct: number;
};
/**
 * The customer on screen: the one that is open, else the highest-priority one that still needs work today. Leads that
 * became due after the start join the queue; leads that no longer need work (done elsewhere, transferred) leave it.
 */
export async function nextWork(a: Actor, now = new Date()): Promise<WorkNow> {
  needWorker(a);
  const db = await getDb();
  const s = await openSession(a.userId, now);
  if (!s) return { session: null, leadId: null, bucket: null, prev: null, index: 0, total: 0, done: 0, skipped: 0, left: 0, pct: 0 };
  const st = await crm2Settings();
  const leads = await myLeads(a.userId);
  const due = orderQueue(leads.filter((l) => inCategory(l, s.category)), st, now);
  const load = () => db.select().from(I).where(eq(I.sessionId, s.id));
  const set = (ids: string[], v: Partial<typeof I.$inferInsert>) => (ids.length ? db.update(I).set(v).where(inArray(I.id, ids)) : null);
  const before = await load();
  const byLead = new Map(before.map((i) => [i.leadId, i]));
  let pos = before.reduce((m, i) => Math.max(m, i.pos), 0);
  const add = due.filter((d) => !byLead.has(d.lead.id)).slice(0, 500).map((d) => ({ id: newId("cwi"), sessionId: s.id, userId: a.userId, leadId: d.lead.id, pos: ++pos, bucket: d.bucket as string }));
  if (add.length) await db.insert(I).values(add).onConflictDoNothing();
  // due again (a re-attempt an hour later, a customer who wrote after it was worked): the same customer comes back
  await set(due.flatMap((d) => {
    const i = byLead.get(d.lead.id);
    const at = d.lead.nextFollowUpAt, after = (t: Date | null) => !!t && !!i?.closedAt && t > i.closedAt;
    const back = i && (i.state === "gone" || (i.state === "done" && (d.bucket === "reply" ? after(d.lead.lastWaInAt) || (after(at) && at! <= now) : after(at))));
    return back ? [i.id] : [];
  }), { state: "pending", closedAt: null });
  const dueIds = new Set(due.map((d) => d.lead.id)), own = new Set(leads.map((l) => l.id));
  let rows = await load();
  const cur0 = rows.find((i) => i.state === "open" && own.has(i.leadId));
  await set(rows.filter((i) => (i.state === "pending" && !dueIds.has(i.leadId)) || (i.state === "open" && i !== cur0)).map((i) => i.id), { state: "gone", closedAt: now });
  rows = await load();
  let cur = rows.find((i) => i.state === "open") ?? null;
  if (!cur) {
    const pending = new Map(rows.filter((i) => i.state === "pending").map((i) => [i.leadId, i]));
    const top = due.find((d) => pending.has(d.lead.id));
    if (top) { cur = { ...pending.get(top.lead.id)!, bucket: top.bucket }; await set([cur.id], { state: "open", openedAt: now, bucket: top.bucket }); }
  }
  await db.update(W).set({ lastSeenAt: now }).where(eq(W.id, s.id));
  rows = rows.filter((i) => i.state !== "gone");
  const done = rows.filter((i) => i.state === "done").length, skipped = rows.filter((i) => i.state === "skipped").length;
  const prev = rows.filter((i) => (i.state === "done" || i.state === "skipped") && i.closedAt && i.leadId !== cur?.leadId).sort((x, y) => +y.closedAt! - +x.closedAt!)[0];
  return {
    session: { id: s.id, category: s.category, status: s.status }, leadId: cur?.leadId ?? null, bucket: cur ? queueLabel(cur.bucket) : null, prev: prev?.leadId ?? null,
    index: cur ? Math.min(rows.length, done + skipped + 1) : rows.length, total: rows.length, done, skipped, left: rows.length - done - skipped, pct: rows.length ? Math.round(((done + skipped) / rows.length) * 100) : 0,
  };
}

export async function skipWork(a: Actor, leadId: string, reason: string, note: string, now = new Date()) {
  needWorker(a);
  const r = SKIP_REASONS.find((x) => x.key === reason);
  if (!r) throw new S360Error("Pick why you skip this customer");
  if (r.key === "other" && note.trim().length < 3) throw new S360Error("Write the reason");
  const l = await leadFor(a, leadId);
  const text = [r.label, note.trim()].filter(Boolean).join(" — ").slice(0, 300);
  const { addActivity } = await import("@/server/crm/leads");
  await addActivity(l.id, "work_skip", `Skipped for later: ${text}`, a.userId, { reason: r.key });
  await closeItem(a.userId, l.id, "skipped", text, now);
  return nextWork(a, now);
}
export async function pauseWork(a: Actor, now = new Date()) {
  const s = await openSession(a.userId, now);
  if (s) await (await getDb()).update(W).set({ status: "paused", lastSeenAt: now }).where(eq(W.id, s.id));
}
/** Skipped customers come back into the running queue. */
export async function returnSkipped(a: Actor, now = new Date()) {
  const s = await openSession(a.userId, now);
  if (s) await (await getDb()).update(I).set({ state: "pending", closedAt: null }).where(and(eq(I.sessionId, s.id), eq(I.state, "skipped")));
  return nextWork(a, now);
}

// ---------------- planner, home, end of day ----------------
const WORKED = ["call", "whatsapp", "wa_out", "note", "follow_up"];
/** Today's plan: every customer is counted once. done = customers worked on today that need nothing more today. */
export async function planner(userId: string, now = new Date(), st?: Crm2Settings) {
  const s = st ?? (await crm2Settings());
  const db = await getDb();
  const A = schema.crmActivities;
  const [leads, worked] = await Promise.all([
    myLeads(userId), db.selectDistinct({ id: A.leadId }).from(A).where(and(eq(A.byUserId, userId), gte(A.createdAt, istDayStart(now)), inArray(A.kind, WORKED))),
  ]);
  const buckets = new Map<QueueKey, number>();
  const open = new Set<string>();
  let nowCount = 0;
  for (const l of leads) {
    const slot = slotOf(l, s, now);
    if (!slot) continue;
    open.add(l.id);
    buckets.set(slot.bucket, (buckets.get(slot.bucket) ?? 0) + 1);
    if (slot.when === "now") nowCount++;
  }
  const done = worked.filter((w) => !open.has(w.id)).length, total = open.size + done;
  return { total, done, left: open.size, now: nowCount, later: open.size - nowCount, pct: total ? Math.round((done / total) * 100) : 0, buckets: s.queue.filter((k) => buckets.get(k)).map((k) => ({ key: k, label: queueLabel(k), n: buckets.get(k)! })) };
}

export async function home(a: Actor & { name: string }, now = new Date()) {
  const s = await crm2Settings();
  const db = await getDb();
  const { listCounts } = await import("./lists");
  const [plan, counts, [tot], sess] = await Promise.all([
    planner(a.userId, now, s), listCounts({ ...a, s360: "executive" }, { s }, now),
    db.select({ all: sql<number>`count(*)::int`, open: sql<number>`count(*) filter (where ${inArray(L.stage, OPEN_STAGES)})::int` }).from(L).where(and(SHOWN, eq(L.assignedTo, a.userId))), openSession(a.userId, now),
  ]);
  return { greeting: greeting(now), name: a.name.trim().split(/\s+/)[0] || a.name, plan, counts, assigned: Number(tot.all), open: Number(tot.open), session: sess ? { category: sess.category, status: sess.status } : null };
}
export type HomeData = Awaited<ReturnType<typeof home>>;

/** End of day. "reported" = logged by the salesperson, "verified" = read from WhatsApp, the portal, wallet and shipments. */
export async function daySummary(a: Actor, userId: string, day: string, now = new Date()) {
  if (userId !== a.userId && !isMgr(a)) throw new S360Error("Only the owner or a sales manager can do this", "forbidden");
  const start = /^\d{4}-\d{2}-\d{2}$/.test(day) ? new Date(`${day}T00:00:00+05:30`) : istDayStart(now);
  const end = new Date(start.getTime() + 86400_000);
  const db = await getDb();
  const A = schema.crmActivities, AS = schema.crmLeadAssignments;
  const mine = and(eq(A.byUserId, userId), gte(A.createdAt, start), lt(A.createdAt, end));
  const { personStats } = await import("@/server/crm-app/stats");
  const nOf = (kind: string) => sql<number>`count(*) filter (where ${A.kind} = ${kind})::int`;
  const [st, [act], [asg], [conv], plan, results, names] = await Promise.all([
    personStats([userId], start, end).then((m) => m.get(userId)!),
    db.select({
      leads: sql<number>`count(distinct ${A.leadId}) filter (where ${inArray(A.kind, WORKED)})::int`, interested: sql<number>`count(distinct ${A.leadId}) filter (where ${A.kind} = 'call' and ${A.meta}->>'result' in ('interested', 'highly_interested', 'link_requested'))::int`,
      waOwn: nOf("whatsapp"), waApi: nOf("wa_out"), fuSet: sql<number>`count(*) filter (where ${A.kind} = 'follow_up' or (${A.kind} = 'call' and ${A.meta}->>'followUp' is not null))::int`, notes: nOf("note"), skipped: sql<number>`count(distinct ${A.leadId}) filter (where ${A.kind} = 'work_skip')::int`,
    }).from(A).where(mine),
    db.select({ n: sql<number>`count(distinct ${AS.leadId})::int` }).from(AS).where(and(eq(AS.toUserId, userId), gte(AS.createdAt, start), lt(AS.createdAt, end))),
    db.select({ n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, eq(L.assignedTo, userId), isNotNull(L.convertedAt), gte(L.convertedAt, start), lt(L.convertedAt, end))),
    planner(userId, now),
    db.select({ r: sql<string>`coalesce(${A.meta}->>'result', ${A.meta}->>'outcome')`, n: sql<number>`count(*)::int` }).from(A).where(and(mine, eq(A.kind, "call"))).groupBy(sql`1`),
    namesOf([userId]),
  ]);
  return {
    day: istDayKey(start), name: names.get(userId) ?? "Staff",
    reported: { assigned: Number(asg.n), processed: Number(act.leads), calls: st.calls, connected: st.connected, whatsapp: Number(act.waOwn), interested: Number(act.interested), notes: Number(act.notes), followupsSet: Number(act.fuSet), followupsDone: st.fuDone, skipped: Number(act.skipped) },
    verified: { whatsapp: Number(act.waApi), accounts: st.accounts, kyc: st.kyc, converted: Number(conv.n), firstShipments: st.firstShipments, rechargePaise: st.rechargePaise },
    pending: plan.left, overdue: plan.buckets.find((b) => b.key === "overdue")?.n ?? 0, results: results.map((r) => ({ label: resultLabel(r.r), n: Number(r.n) })).sort((x, y) => y.n - x.n),
  };
}
export type DaySummary = Awaited<ReturnType<typeof daySummary>>;

// ---------------- follow-ups ----------------
export async function followUps(a: Actor, tab: string, userId?: string, now = new Date()) {
  const who = isMgr(a) ? (userId ? eq(L.assignedTo, userId) : undefined) : eq(L.assignedTo, a.userId);
  const db = await getDb();
  const s = await crm2Settings();
  const t1 = istDayStart(now, 1), t2 = istDayStart(now, 2);
  const alive = and(who, ne(L.stage, "closed"), isNotNull(L.nextFollowUpAt));
  const w = { overdue: lt(L.nextFollowUpAt, now), today: and(gte(L.nextFollowUpAt, now), lt(L.nextFollowUpAt, t1)), tomorrow: and(gte(L.nextFollowUpAt, t1), lt(L.nextFollowUpAt, t2)), upcoming: gte(L.nextFollowUpAt, t2) };
  const n = (c: Parameters<typeof and>[0]) => sql<number>`count(*) filter (where ${c})::int`;
  const [cnt] = await db.select({ overdue: n(w.overdue), today: n(w.today), tomorrow: n(w.tomorrow), upcoming: n(w.upcoming) }).from(L).where(and(SHOWN, alive));
  const counts = { overdue: Number(cnt.overdue), today: Number(cnt.today), tomorrow: Number(cnt.tomorrow), upcoming: Number(cnt.upcoming) };
  if (tab === "completed") {
    const { followups } = await import("@/server/crm-app/accountability");
    const done = await followups(a, "completed", { userId }, now);
    return { tab, counts, rows: [], done: done.rows.slice(0, 200).map((r) => ({ leadId: r.leadId, name: r.lead, at: r.doneAt, due: r.dueAt, delay: r.delay, text: r.outcome, by: r.user })) };
  }
  const key = (tab in w ? tab : "today") as keyof typeof w;
  const rows = await db.select().from(L).where(and(SHOWN, alive, w[key])).orderBy(L.nextFollowUpAt).limit(300);
  const names = await namesOf(rows.map((r) => r.assignedTo));
  const { card } = await import("./flow");
  return { tab: key as string, counts, done: [], rows: rows.map((l) => card(l, s, names, now)) };
}
export type FollowUpData = Awaited<ReturnType<typeof followUps>>;
