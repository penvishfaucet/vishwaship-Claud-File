import "server-only";
import { type SQL, and, asc, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { type Actor, S360Error, isMgr, leadFor, namesOf, salesPeople } from "@/server/sales360/core";
import { OPEN_STAGES } from "@/lib/sales360";
import { COMMITMENT_KINDS, type CrmAppSettings, businessMinutes, delayBucket, fmtDelay } from "@/lib/crm-app";
import { crmAppSettings, needAdmin } from "./base";
import { notify } from "./notify";
import { SHOWN } from "@/server/crm/shown";

/**
 * Lead negligence & follow-up monitoring, the admin's "Needs your attention", remarks and customer commitments.
 * Delays are counted in BUSINESS minutes (working hours / days / holidays from CRM settings), and always against the
 * person who owned the lead at the time — a reassigned lead's old delays stay with the old owner (assignment history).
 */
export type DelayItem = {
  leadId: string; leadNo: number; lead: string; mobile: string | null; userId: string | null; user: string; action: string; actionKey: string;
  assignedAt: Date | null; dueAt: Date; delayMin: number; delay: string; bucket: string; previousDelays: number; level: 1 | 2 | 3 | 4;
  exception: string | null; explanation: string | null;
};

function levelOf(min: number, s: CrmAppSettings): 1 | 2 | 3 | 4 {
  if (min >= s.escReassignHours * 60) return 4;
  if (min >= s.escAdminMin) return 3;
  if (min >= s.escManagerMin) return 2;
  return 1;
}

/** Every delayed action on open leads (own leads for an executive). */
export async function delays(a: Actor, opts: { userId?: string; action?: string; bucket?: string; limit?: number } = {}, now = new Date()) {
  const s = await crmAppSettings();
  const db = await getDb();
  const L = schema.crmLeads;
  const scope = isMgr(a) ? (opts.userId ? eq(L.assignedTo, opts.userId) : undefined) : eq(L.assignedTo, a.userId);
  const rows = await db.select().from(L).where(and(SHOWN, scope, inArray(L.stage, OPEN_STAGES), or(
    and(isNotNull(L.assignedTo), isNull(L.firstContactAt)),
    and(isNotNull(L.assignedTo), isNull(L.firstMessagedAt)),
    lte(L.nextFollowUpAt, now),
    sql`${L.waUnread} > 0`,
    inArray(L.demoStatus, ["interested", "pending", "reschedule"]),
    and(eq(L.stage, "interested"), isNull(L.orgId)),
    isNotNull(L.orgId),
  ))).orderBy(asc(L.assignedAt)).limit(5000);
  const ids = rows.map((r) => r.id);
  const missed = ids.length ? await db.select({ lead: schema.crmActivities.leadId, n: sql<number>`count(*)::int` }).from(schema.crmActivities)
    .where(and(inArray(schema.crmActivities.leadId, ids), eq(schema.crmActivities.kind, "status"), sql`${schema.crmActivities.meta}->>'sla' = 'missed'`)).groupBy(schema.crmActivities.leadId) : [];
  const orgIds = rows.map((r) => r.orgId).filter(Boolean) as string[];
  const orgs = orgIds.length ? await db.execute(sql`select o.id, o.kyc_status, o.created_at,
      exists (select 1 from shipments s where s.org_id = o.id and s.status not in ('cancelled', 'booking_failed')) as shipped,
      (select max(k.reviewed_at) from kyc_documents k where k.org_id = o.id and k.status = 'approved') as kyc_at
    from orgs o where o.id in (${sql.join(orgIds.map((x) => sql`${x}`), sql`, `)})`) : { rows: [] };
  const orgMap = new Map((orgs.rows as Array<{ id: string; kyc_status: string; created_at: string; shipped: boolean; kyc_at: string | null }>).map((o) => [o.id, o]));
  const answers = ids.length ? await db.select({ lead: schema.crmRemarks.leadId, response: schema.crmRemarks.response }).from(schema.crmRemarks)
    .where(and(inArray(schema.crmRemarks.leadId, ids), isNotNull(schema.crmRemarks.response))).orderBy(desc(schema.crmRemarks.respondedAt)) : [];
  const leaveIds = new Set((await db.select({ u: schema.staffPresence.userId }).from(schema.staffPresence)
    .where(and(eq(schema.staffPresence.workStatus, "leave"), gte(schema.staffPresence.workStatusAt, new Date(now.getTime() - 86400_000))))).map((x) => x.u));
  const names = await namesOf(rows.map((r) => r.assignedTo));
  const out: DelayItem[] = [];
  const add = (l: (typeof rows)[number], actionKey: string, action: string, due: Date, exception: string | null = null) => {
    if (due >= now) return;
    const delayMin = businessMinutes(due, now, s);
    if (delayMin <= 0) return;
    out.push({
      leadId: l.id, leadNo: l.leadNo, lead: l.company || l.name, mobile: l.mobile, userId: l.assignedTo, user: l.assignedTo ? names.get(l.assignedTo) ?? "—" : "Unassigned",
      action, actionKey, assignedAt: l.assignedAt, dueAt: due, delayMin, delay: fmtDelay(delayMin), bucket: delayBucket(delayMin),
      previousDelays: Number(missed.find((m) => m.lead === l.id)?.n ?? 0) + l.fuReschedules, level: levelOf(delayMin, s),
      exception: exception ?? (l.assignedTo && leaveIds.has(l.assignedTo) ? "Employee on leave" : null),
      explanation: answers.find((x) => x.lead === l.id)?.response ?? null,
    });
  };
  for (const l of rows) {
    const asg = l.assignedAt ?? l.createdAt;
    if (l.assignedTo && !l.firstContactAt) add(l, "first_call", "First call pending", new Date(asg.getTime() + s.slaFirstCall * 60_000));
    if (l.assignedTo && !l.firstMessagedAt) add(l, "first_wa", "First WhatsApp pending", new Date(asg.getTime() + s.slaFirstWhatsapp * 60_000));
    if (l.nextFollowUpAt && l.nextFollowUpAt <= now) add(l, "followup", l.lastCallOutcome === "callback" ? "Requested callback pending" : "Follow-up overdue", l.nextFollowUpAt);
    if (l.waUnread > 0 && l.lastWaInAt && (!l.lastWaOutAt || l.lastWaOutAt < l.lastWaInAt)) add(l, "reply", "Customer reply unanswered", new Date(l.lastWaInAt.getTime() + s.slaReply * 60_000));
    if (["interested", "pending", "reschedule"].includes(l.demoStatus)) add(l, "demo", "Dashboard demo pending", new Date((l.stageChangedAt ?? asg).getTime() + 24 * 3600_000));
    if (l.stage === "interested" && !l.orgId) add(l, "registration", "Registration help pending", new Date((l.stageChangedAt ?? asg).getTime() + 24 * 3600_000));
    const o = l.orgId ? orgMap.get(l.orgId) : null;
    if (o && o.kyc_status !== "approved") add(l, "kyc", "KYC help pending", new Date(new Date(o.created_at).getTime() + 24 * 3600_000), o.kyc_status === "pending" ? "KYC submitted — waiting for Vishwaship review" : null);
    if (o && o.kyc_status === "approved" && !o.shipped) add(l, "first_shipment", "First shipment help pending", new Date(new Date(o.kyc_at ?? o.created_at).getTime() + 48 * 3600_000));
  }
  // commitments
  const C = schema.crmCommitments;
  const comm = await db.select({ c: C, l: L }).from(C).innerJoin(L, eq(L.id, C.leadId))
    .where(and(eq(C.status, "open"), lt(C.dueAt, now), isMgr(a) ? (opts.userId ? eq(C.userId, opts.userId) : undefined) : eq(C.userId, a.userId))).limit(1000);
  const cn = await namesOf(comm.map((x) => x.c.userId));
  for (const { c, l } of comm) {
    const delayMin = businessMinutes(c.dueAt, now, s);
    if (delayMin <= 0) continue;
    out.push({ leadId: l.id, leadNo: l.leadNo, lead: l.company || l.name, mobile: l.mobile, userId: c.userId, user: cn.get(c.userId) ?? "—",
      action: `Promise pending: ${COMMITMENT_KINDS.find((k) => k.key === c.kind)?.label ?? c.details}`, actionKey: "commitment", assignedAt: c.createdAt, dueAt: c.dueAt,
      delayMin, delay: fmtDelay(delayMin), bucket: delayBucket(delayMin), previousDelays: 0, level: levelOf(delayMin, s), exception: null, explanation: c.delayReason });
  }
  const f = out.filter((x) => (!opts.action || x.actionKey === opts.action) && (!opts.bucket || x.bucket === opts.bucket)).sort((x, y) => y.delayMin - x.delayMin);
  const buckets: Record<string, number> = {};
  for (const x of out) buckets[x.bucket] = (buckets[x.bucket] ?? 0) + 1;
  const actions: Record<string, number> = {};
  for (const x of out) actions[x.actionKey] = (actions[x.actionKey] ?? 0) + 1;
  return { items: f.slice(0, opts.limit ?? 300), total: f.length, buckets, actions };
}

// ---------------- follow-ups ----------------
export const FU_TABS = [
  { key: "today", label: "Today" }, { key: "overdue", label: "Overdue" }, { key: "upcoming", label: "Upcoming" },
  { key: "completed", label: "Completed" }, { key: "missed", label: "Missed" }, { key: "rescheduled", label: "Rescheduled" },
] as const;

/** Follow-ups by tab. Completed / missed come from the timeline (calls logged with the follow-up they answered). */
export async function followups(a: Actor, tab: string, opts: { userId?: string } = {}, now = new Date()) {
  const db = await getDb();
  const L = schema.crmLeads, A = schema.crmActivities;
  const s = await crmAppSettings();
  const owner = isMgr(a) ? (opts.userId ? eq(L.assignedTo, opts.userId) : undefined) : eq(L.assignedTo, a.userId);
  const sod = new Date(Math.floor((now.getTime() + 5.5 * 3600_000) / 86400_000) * 86400_000 - 5.5 * 3600_000);
  const eod = new Date(sod.getTime() + 86400_000);
  if (tab === "completed" || tab === "missed") {
    const since = new Date(now.getTime() - 14 * 86400_000);
    const rows = await db.select({ a: A, l: L }).from(A).innerJoin(L, eq(L.id, A.leadId))
      .where(and(eq(A.kind, "call"), gte(A.createdAt, since), sql`${A.meta}->>'fuDue' is not null`, isMgr(a) ? (opts.userId ? eq(A.byUserId, opts.userId) : undefined) : eq(A.byUserId, a.userId)))
      .orderBy(desc(A.createdAt)).limit(400);
    const names = await namesOf(rows.map((r) => r.a.byUserId));
    const list = rows.map(({ a: x, l }) => {
      const m = x.meta as { fuDue?: string; fuFirst?: string; fuMoves?: number; outcome?: string };
      const due = new Date(m.fuDue!);
      const late = businessMinutes(due, x.createdAt, s);
      return { leadId: l.id, leadNo: l.leadNo, lead: l.company || l.name, mobile: l.mobile, user: names.get(x.byUserId ?? "") ?? "—", originalAt: m.fuFirst ? new Date(m.fuFirst) : due, dueAt: due,
        doneAt: x.createdAt, delayMin: late, delay: late > 0 ? fmtDelay(late) : "On time", reschedules: Number(m.fuMoves ?? 0), outcome: x.body ?? "", missed: late > 120 };
    });
    return { tab, rows: tab === "missed" ? list.filter((r) => r.missed) : list };
  }
  const w: SQL | undefined =
    tab === "overdue" ? lte(L.nextFollowUpAt, now)
      : tab === "upcoming" ? gte(L.nextFollowUpAt, eod)
        : tab === "rescheduled" ? and(isNotNull(L.nextFollowUpAt), sql`${L.fuReschedules} > 0`)
          : and(gte(L.nextFollowUpAt, now), lt(L.nextFollowUpAt, eod));
  const rows = await db.select().from(L).where(and(SHOWN, owner, inArray(L.stage, OPEN_STAGES), isNotNull(L.nextFollowUpAt), w))
    .orderBy(tab === "rescheduled" ? desc(L.fuReschedules) : asc(L.nextFollowUpAt)).limit(500);
  const names = await namesOf(rows.map((r) => r.assignedTo));
  return {
    tab, rows: rows.map((l) => {
      const late = l.nextFollowUpAt! <= now ? businessMinutes(l.nextFollowUpAt!, now, s) : 0;
      return { leadId: l.id, leadNo: l.leadNo, lead: l.company || l.name, mobile: l.mobile, user: l.assignedTo ? names.get(l.assignedTo) ?? "—" : "Unassigned",
        originalAt: l.fuFirstDueAt ?? l.nextFollowUpAt!, dueAt: l.nextFollowUpAt!, doneAt: null as Date | null, delayMin: late, delay: late ? fmtDelay(late) : "", reschedules: l.fuReschedules,
        outcome: l.lastNote ?? "", missed: false, flagged: l.fuReschedules >= s.rescheduleFlag, quality: l.quality, stage: l.stage };
    }),
  };
}

// ---------------- commitments ----------------
export async function addCommitment(a: Actor, leadId: string, kind: string, details: string, dueAt: Date) {
  const l = await leadFor(a, leadId);
  if (!COMMITMENT_KINDS.some((k) => k.key === kind)) throw new S360Error("Pick what you promised");
  if (isNaN(dueAt.getTime()) || dueAt.getTime() < Date.now() - 5 * 60_000) throw new S360Error("Pick a time in the future");
  const db = await getDb();
  const id = newId("ccm");
  const owner = l.assignedTo ?? a.userId;
  const text = (details.trim() || COMMITMENT_KINDS.find((k) => k.key === kind)!.label).slice(0, 500);
  await db.insert(schema.crmCommitments).values({ id, leadId: l.id, userId: owner, kind, details: text, dueAt, createdBy: a.userId });
  const { addActivity } = await import("@/server/crm/leads");
  const { istShort } = await import("@/lib/crm");
  await addActivity(l.id, "note", `Promise to customer: ${text} — by ${istShort(dueAt)} IST`, a.userId, { commitment: id });
  return id;
}
export async function closeCommitment(a: Actor, id: string, status: "done" | "cancelled", reason?: string | null) {
  const db = await getDb();
  const [c] = await db.select().from(schema.crmCommitments).where(eq(schema.crmCommitments.id, id));
  if (!c || (c.userId !== a.userId && !isMgr(a))) throw new S360Error("Not found", "not_found");
  if (c.status !== "open") throw new S360Error("Already closed", "conflict");
  const now = new Date();
  await db.update(schema.crmCommitments).set({ status, doneAt: now, delayReason: c.dueAt < now ? (reason?.slice(0, 300) || c.delayReason) : c.delayReason }).where(eq(schema.crmCommitments.id, id));
  const { addActivity } = await import("@/server/crm/leads");
  await addActivity(c.leadId, "note", `Promise ${status === "done" ? "kept" : "cancelled"}: ${c.details}${c.dueAt < now ? ` (late${reason ? ` — ${reason}` : ""})` : ""}`, a.userId, { commitment: id });
}
export async function commitments(a: Actor, opts: { userId?: string; leadId?: string; open?: boolean } = {}) {
  const db = await getDb();
  const C = schema.crmCommitments, L = schema.crmLeads;
  const rows = await db.select({ c: C, lead: L.name, company: L.company, no: L.leadNo }).from(C).innerJoin(L, eq(L.id, C.leadId))
    .where(and(isMgr(a) ? (opts.userId ? eq(C.userId, opts.userId) : undefined) : eq(C.userId, a.userId), opts.leadId ? eq(C.leadId, opts.leadId) : undefined, opts.open ? eq(C.status, "open") : undefined))
    .orderBy(asc(C.status), asc(C.dueAt)).limit(300);
  const names = await namesOf(rows.map((r) => r.c.userId));
  const now = Date.now();
  return rows.map((r) => ({ ...r.c, lead: r.company || r.lead, leadNo: r.no, user: names.get(r.c.userId) ?? "—", overdue: r.c.status === "open" && r.c.dueAt.getTime() < now }));
}

// ---------------- admin remarks ----------------
export async function addRemark(a: Actor, input: { userId: string; leadId?: string | null; about: string; instruction: string; priority: string; dueAt?: Date | null }) {
  needAdmin(a);
  if (!(await salesPeople()).some((p) => p.id === input.userId)) throw new S360Error("Pick an employee");
  if (input.instruction.trim().length < 3) throw new S360Error("Write the instruction");
  if (input.leadId) await leadFor(a, input.leadId);
  const db = await getDb();
  const id = newId("crk");
  const priority = ["low", "normal", "high", "urgent"].includes(input.priority) ? input.priority : "normal";
  await db.insert(schema.crmRemarks).values({ id, userId: input.userId, leadId: input.leadId || null, about: input.about.slice(0, 30) || "employee", instruction: input.instruction.trim().slice(0, 2000), priority, dueAt: input.dueAt ?? null, createdBy: a.userId });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "crm_app.remark", targetType: "user", targetId: input.userId, details: { id, leadId: input.leadId ?? null, priority } });
  await notify([input.userId], "instruction", priority === "urgent" ? "Urgent instruction from admin" : "Instruction from admin", input.instruction.trim().slice(0, 140), `/crm/remarks/`, `remark:${id}`);
  return id;
}
export async function answerRemark(a: Actor, id: string, response: string) {
  const db = await getDb();
  const [r] = await db.select().from(schema.crmRemarks).where(eq(schema.crmRemarks.id, id));
  if (!r || r.userId !== a.userId) throw new S360Error("Not found", "not_found");
  if (r.status === "closed") throw new S360Error("Already closed by admin", "conflict");
  if (response.trim().length < 2) throw new S360Error("Write your answer");
  await db.update(schema.crmRemarks).set({ response: response.trim().slice(0, 2000), respondedAt: new Date(), status: "answered" }).where(eq(schema.crmRemarks.id, id));
  await notify([r.createdBy], "instruction", "Employee answered your remark", response.trim().slice(0, 140), `/crm/remarks/`, `remark-ans:${id}:${Date.now()}`);
}
export async function closeRemark(a: Actor, id: string) {
  needAdmin(a);
  const db = await getDb();
  await db.update(schema.crmRemarks).set({ status: "closed", reviewedBy: a.userId, reviewedAt: new Date() }).where(eq(schema.crmRemarks.id, id));
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "crm_app.remark_close", targetType: "crm_remark", targetId: id });
}
export async function remarks(a: Actor, opts: { userId?: string; leadId?: string; open?: boolean } = {}) {
  const db = await getDb();
  const R = schema.crmRemarks;
  const rows = await db.select().from(R).where(and(isMgr(a) ? (opts.userId ? eq(R.userId, opts.userId) : undefined) : eq(R.userId, a.userId), opts.leadId ? eq(R.leadId, opts.leadId) : undefined, opts.open ? ne(R.status, "closed") : undefined, sql`${R.about} not like ${"daily:%"}`))
    .orderBy(desc(R.createdAt)).limit(300);
  const names = await namesOf([...rows.map((r) => r.userId), ...rows.map((r) => r.createdBy)]);
  const leadIds = rows.map((r) => r.leadId).filter(Boolean) as string[];
  const leads = leadIds.length ? await db.select({ id: schema.crmLeads.id, name: schema.crmLeads.name, company: schema.crmLeads.company, no: schema.crmLeads.leadNo }).from(schema.crmLeads).where(inArray(schema.crmLeads.id, leadIds)) : [];
  return rows.map((r) => { const l = leads.find((x) => x.id === r.leadId); return { ...r, user: names.get(r.userId) ?? "—", by: names.get(r.createdBy) ?? "—", lead: l ? `#VS-${l.no} ${l.company || l.name}` : null }; });
}

// ---------------- needs your attention ----------------
export async function attention(a: Actor, now = new Date()) {
  needAdmin(a);
  const db = await getDb();
  const L = schema.crmLeads, A = schema.crmActivities;
  const s = await crmAppSettings();
  const d = await delays(a, { limit: 2000 }, now);
  const count = async (w: SQL | undefined) => Number((await db.select({ n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, w)))[0].n);
  const [unassigned, hotNoReply, repeated] = await Promise.all([
    count(and(isNull(L.assignedTo), inArray(L.stage, OPEN_STAGES))),
    count(and(inArray(L.stage, OPEN_STAGES), eq(L.quality, "hot"), or(isNull(L.firstContactAt), sql`${L.waUnread} > 0`, lte(L.nextFollowUpAt, now)))),
    count(and(inArray(L.stage, OPEN_STAGES), sql`${L.fuReschedules} >= ${s.rescheduleFlag}`)),
  ]);
  const missingSummaries = await missingCallSummaries(a, { limit: 500 }, now);
  const E = schema.crmEvents;
  const [missedMeet] = await db.select({ n: sql<number>`count(*)::int` }).from(E).where(and(eq(E.status, "planned"), lt(sql`coalesce(${E.endsAt}, ${E.startsAt})`, new Date(now.getTime() - 30 * 60_000))));
  const [openRemarks] = await db.select({ n: sql<number>`count(*)::int` }).from(schema.crmRemarks).where(eq(schema.crmRemarks.status, "answered"));
  const byUser = new Map<string, number>();
  for (const x of d.items) if (x.actionKey === "followup" && x.userId) byUser.set(x.userId, (byUser.get(x.userId) ?? 0) + 1);
  const names = await namesOf([...byUser.keys()]);
  const n = (k: string) => d.items.filter((x) => x.actionKey === k).length;
  void A;
  return {
    items: [
      { key: "unassigned", label: "Unassigned leads", n: unassigned, href: "/crm/leads/?view=unassigned", tone: "warn" },
      { key: "hot", label: "Hot leads without response", n: hotNoReply, href: "/crm/leads/?x=hot", tone: "warn" },
      { key: "untouched", label: "Leads untouched after assignment", n: n("first_call"), href: "/crm/negligence/?action=first_call" },
      { key: "followup", label: "Overdue follow-ups", n: n("followup"), href: "/crm/negligence/?action=followup" },
      { key: "reply", label: "Unanswered customer messages", n: n("reply"), href: "/crm/negligence/?action=reply" },
      { key: "summaries", label: "Missing call summaries", n: missingSummaries.length, href: "/crm/reports/missing-summaries/" },
      { key: "meetings", label: "Missed / not closed meetings", n: Number(missedMeet.n), href: "/crm/meetings/?status=missed" },
      { key: "commitments", label: "Pending customer promises", n: n("commitment"), href: "/crm/negligence/?action=commitment" },
      { key: "kyc", label: "Customers with KYC pending", n: n("kyc"), href: "/crm/negligence/?action=kyc" },
      { key: "first_shipment", label: "First shipment pending", n: n("first_shipment"), href: "/crm/negligence/?action=first_shipment" },
      { key: "repeated", label: "Repeatedly moved follow-ups", n: repeated, href: "/crm/followups/?tab=rescheduled" },
      { key: "answers", label: "Employee answers to review", n: Number(openRemarks.n), href: "/crm/remarks/" },
    ],
    employeesOverdue: [...byUser.entries()].map(([id, c]) => ({ id, name: names.get(id) ?? "—", overdue: c })).sort((x, y) => y.overdue - x.overdue),
    top: d.items.filter((x) => x.level >= 2).slice(0, 25),
  };
}

/** Calls without a report: dialer opened with no call logged within 60 min, or a connected call with almost no notes. */
export async function missingCallSummaries(a: Actor, opts: { userId?: string; limit?: number } = {}, now = new Date()) {
  const db = await getDb();
  const A = schema.crmActivities, L = schema.crmLeads;
  const since = new Date(now.getTime() - 7 * 86400_000);
  const who = isMgr(a) ? (opts.userId ? eq(A.byUserId, opts.userId) : undefined) : eq(A.byUserId, a.userId);
  const rows = await db.select({ id: A.id, at: A.createdAt, by: A.byUserId, kind: A.kind, body: A.body, leadId: L.id, lead: L.name, company: L.company, no: L.leadNo }).from(A).innerJoin(L, eq(L.id, A.leadId))
    .where(and(who, gte(A.createdAt, since), lte(A.createdAt, new Date(now.getTime() - 15 * 60_000)), or(
      and(eq(A.kind, "call_dial"), sql`not exists (select 1 from crm_activities c where c.lead_id = ${A.leadId} and c.by_user_id = ${A.byUserId} and c.kind = 'call' and c.created_at >= ${A.createdAt} and c.created_at <= ${A.createdAt} + interval '60 minutes')`),
      and(eq(A.kind, "call"), sql`${A.meta}->>'outcome' in ('info_sent', 'callback', 'interested')`, sql`length(coalesce(${A.meta}->>'summary', '')) < 10`, sql`length(coalesce(${A.body}, '')) < 30`),
    ))).orderBy(desc(A.createdAt)).limit(opts.limit ?? 200);
  const names = await namesOf(rows.map((r) => r.by));
  return rows.map((r) => ({ ...r, user: names.get(r.by ?? "") ?? "—", lead: r.company || r.lead, why: r.kind === "call_dial" ? "Dialer opened, no call report" : "Connected call without a summary" }));
}
void isNotNull;
