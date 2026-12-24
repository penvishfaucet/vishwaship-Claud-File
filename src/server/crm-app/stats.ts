import "server-only";
import { and, eq, gte, inArray, lt, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { salesPeople } from "@/server/sales360/core";
import { OPEN_STAGES } from "@/lib/sales360";
import { CONNECTED_OUTCOMES } from "@/lib/crm";
import { type CrmAppSettings, businessMinutes, pct, scoreTotal } from "@/lib/crm-app";
import { crmAppSettings } from "./base";
import { SHOWN } from "@/server/crm/shown";

/**
 * Per-person numbers for any period, counted from records only. Used by the employee 360° overview, the daily report,
 * the scorecard, the comparison report and the leaderboard. Phone call length is not known (no telephony provider
 * connected), so it is reported as unavailable — never estimated.
 */
export type PersonStats = {
  userId: string;
  // portfolio now
  owned: number; open: number; untouched: number; hot: number; warm: number; cold: number; converted: number; lost: number; contacted: number;
  // period
  assigned: number; contactedNew: number; calls: number; connected: number; wa: number; replies: number; notes: number; summaries: number;
  fuDone: number; fuLate: number; fuAvgDelay: number | null; fuOverdueNow: number; fuMissed: number;
  avgFirstResponse: number | null; medianFirstResponse: number | null; slaOk: number; slaDue: number;
  meetings: number; meetingsDone: number; demosDone: number; demosOffered: number;
  accounts: number; kyc: number; firstShipments: number; rechargeCount: number; rechargePaise: number; firstRechargePaise: number; conversions: number;
  commissionPaise: number; activeMinutes: number; firstLogin: Date | null; lastSeen: Date | null; commitmentsOpen: number; commitmentsLate: number;
};

export async function personStats(userIds: string[], start: Date, end: Date, s?: CrmAppSettings): Promise<Map<string, PersonStats>> {
  const out = new Map<string, PersonStats>();
  if (!userIds.length) return out;
  s = s ?? (await crmAppSettings());
  const db = await getDb();
  const L = schema.crmLeads, A = schema.crmActivities, E = schema.crmEvents;
  const inP = (c: Parameters<typeof gte>[0]) => and(gte(c, start), lt(c, end));
  const connectedList = sql.join(CONNECTED_OUTCOMES.map((o) => sql`${o}`), sql`, `);
  const [port, acts, replies, asg, meets, journey, rech, comm, pres, commits] = await Promise.all([
    db.select({
      u: L.assignedTo, owned: sql<number>`count(*)::int`,
      open: sql<number>`count(*) filter (where ${inArray(L.stage, OPEN_STAGES)})::int`,
      untouched: sql<number>`count(*) filter (where ${inArray(L.stage, OPEN_STAGES)} and ${L.firstContactAt} is null)::int`,
      hot: sql<number>`count(*) filter (where ${inArray(L.stage, OPEN_STAGES)} and ${L.quality} = 'hot')::int`,
      warm: sql<number>`count(*) filter (where ${inArray(L.stage, OPEN_STAGES)} and ${L.quality} in ('warm', 'potential'))::int`,
      cold: sql<number>`count(*) filter (where ${inArray(L.stage, OPEN_STAGES)} and ${L.quality} = 'cold')::int`,
      converted: sql<number>`count(*) filter (where ${L.stage} = 'converted')::int`,
      lost: sql<number>`count(*) filter (where ${L.stage} = 'closed')::int`,
      contacted: sql<number>`count(*) filter (where ${L.firstContactAt} is not null)::int`,
      fuOverdue: sql<number>`count(*) filter (where ${inArray(L.stage, OPEN_STAGES)} and ${L.nextFollowUpAt} <= now())::int`,
      conversions: sql<number>`count(*) filter (where ${L.stage} = 'converted' and ${L.convertedAt} >= ${start} and ${L.convertedAt} < ${end})::int`,
      firstRech: sql<number>`coalesce(sum(${L.firstRechargePaise}) filter (where ${L.stage} = 'converted' and ${L.convertedAt} >= ${start} and ${L.convertedAt} < ${end}), 0)::bigint`,
    }).from(L).where(and(SHOWN, inArray(L.assignedTo, userIds))).groupBy(L.assignedTo),
    db.select({
      u: A.byUserId,
      calls: sql<number>`count(*) filter (where ${A.kind} = 'call')::int`,
      connected: sql<number>`count(*) filter (where ${A.kind} = 'call' and ${A.meta}->>'outcome' in (${connectedList}))::int`,
      summaries: sql<number>`count(*) filter (where ${A.kind} = 'call' and ${A.meta}->>'outcome' in (${connectedList}) and (length(coalesce(${A.meta}->>'summary', '')) >= 10 or length(coalesce(${A.body}, '')) >= 30))::int`,
      wa: sql<number>`count(*) filter (where ${A.kind} in ('whatsapp', 'wa_out'))::int`,
      notes: sql<number>`count(*) filter (where ${A.kind} = 'note')::int`,
      fuDone: sql<number>`count(*) filter (where ${A.kind} = 'call' and ${A.meta}->>'fuDue' is not null)::int`,
      fuDues: sql<string>`string_agg(case when ${A.kind} = 'call' and ${A.meta}->>'fuDue' is not null then (${A.meta}->>'fuDue') || '|' || to_char(${A.createdAt} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') end, ',')`,
      demosOffered: sql<number>`count(*) filter (where ${A.kind} = 'demo_status' and ${A.meta}->>'to' = 'offered')::int`,
    }).from(A).where(and(inArray(A.byUserId, userIds), inP(A.createdAt))).groupBy(A.byUserId),
    db.select({ u: L.assignedTo, n: sql<number>`count(*)::int` }).from(A).innerJoin(L, eq(L.id, A.leadId)).where(and(eq(A.kind, "wa_in"), inArray(L.assignedTo, userIds), inP(A.createdAt))).groupBy(L.assignedTo),
    db.select({ u: schema.crmLeadAssignments.toUserId, leadId: schema.crmLeadAssignments.leadId, at: schema.crmLeadAssignments.createdAt, first: L.firstContactAt })
      .from(schema.crmLeadAssignments).innerJoin(L, eq(L.id, schema.crmLeadAssignments.leadId))
      .where(and(inArray(schema.crmLeadAssignments.toUserId, userIds), inP(schema.crmLeadAssignments.createdAt))).limit(50000),
    db.select({
      u: E.userId, n: sql<number>`count(*)::int`, done: sql<number>`count(*) filter (where ${E.status} = 'done')::int`,
      demos: sql<number>`count(*) filter (where ${E.status} = 'done' and ${E.kind} = 'demo')::int`,
    }).from(E).where(and(inArray(E.userId, userIds), inP(E.startsAt))).groupBy(E.userId),
    db.execute(sql`select l.assigned_to as u,
        count(*) filter (where o.created_at >= ${start} and o.created_at < ${end})::int as accounts,
        count(*) filter (where exists (select 1 from kyc_documents k where k.org_id = o.id and k.status = 'approved' and k.reviewed_at >= ${start} and k.reviewed_at < ${end}))::int as kyc,
        count(*) filter (where (select min(s.created_at) from shipments s where s.org_id = o.id and s.status not in ('cancelled','booking_failed')) >= ${start}
                           and (select min(s.created_at) from shipments s where s.org_id = o.id and s.status not in ('cancelled','booking_failed')) < ${end})::int as ships
      from crm_leads l join orgs o on o.id = l.org_id where l.assigned_to in (${sql.join(userIds.map((u) => sql`${u}`), sql`, `)}) group by l.assigned_to`),
    db.select({ u: L.assignedTo, n: sql<number>`count(*)::int`, paise: sql<number>`coalesce(sum(${schema.recharges.amountPaise}), 0)::bigint` })
      .from(schema.recharges).innerJoin(L, eq(L.orgId, schema.recharges.orgId))
      .where(and(inArray(L.assignedTo, userIds), eq(schema.recharges.status, "credited"), ne(schema.recharges.method, "demo"), inP(sql`coalesce(${schema.recharges.paidAt}, ${schema.recharges.createdAt})`))).groupBy(L.assignedTo),
    db.select({ u: schema.salesCommissions.userId, paise: sql<number>`coalesce(sum(${schema.salesCommissions.amountPaise}), 0)::bigint` }).from(schema.salesCommissions)
      .where(and(inArray(schema.salesCommissions.userId, userIds), eq(schema.salesCommissions.status, "earned"), inP(schema.salesCommissions.earnedAt))).groupBy(schema.salesCommissions.userId),
    db.select({ u: schema.staffPresence.userId, min: sql<number>`coalesce(sum(${schema.staffPresence.activeMinutes}), 0)::int`, first: sql<Date | null>`min(${schema.staffPresence.firstSeenAt})`, last: sql<Date | null>`max(${schema.staffPresence.lastSeenAt})` })
      .from(schema.staffPresence).where(and(inArray(schema.staffPresence.userId, userIds), inP(schema.staffPresence.firstSeenAt))).groupBy(schema.staffPresence.userId),
    db.select({ u: schema.crmCommitments.userId, open: sql<number>`count(*) filter (where ${schema.crmCommitments.status} = 'open')::int`, late: sql<number>`count(*) filter (where ${schema.crmCommitments.status} = 'open' and ${schema.crmCommitments.dueAt} < now())::int` })
      .from(schema.crmCommitments).where(inArray(schema.crmCommitments.userId, userIds)).groupBy(schema.crmCommitments.userId),
  ]);
  const jr = journey.rows as Array<{ u: string; accounts: number; kyc: number; ships: number }>;
  for (const u of userIds) {
    const p = port.find((x) => x.u === u), a = acts.find((x) => x.u === u), m = meets.find((x) => x.u === u), j = jr.find((x) => x.u === u);
    const mine = asg.filter((x) => x.u === u);
    // first response = assignment → first call / message, in business minutes; only for leads first contacted after this assignment
    const fr = mine.filter((x) => x.first && x.first >= x.at).map((x) => businessMinutes(x.at, x.first!, s)).sort((x, y) => x - y);
    const slaDue = mine.length, slaOk = fr.filter((x) => x <= s.slaFirstCall).length;
    const delays = (a?.fuDues ?? "").split(",").filter(Boolean).map((pair) => { const [due, at] = pair.split("|"); return businessMinutes(new Date(due), new Date(at), s); });
    const late = delays.filter((d) => d > 15);
    out.set(u, {
      userId: u,
      owned: Number(p?.owned ?? 0), open: Number(p?.open ?? 0), untouched: Number(p?.untouched ?? 0), hot: Number(p?.hot ?? 0), warm: Number(p?.warm ?? 0), cold: Number(p?.cold ?? 0),
      converted: Number(p?.converted ?? 0), lost: Number(p?.lost ?? 0), contacted: Number(p?.contacted ?? 0),
      assigned: mine.length, contactedNew: fr.length, calls: Number(a?.calls ?? 0), connected: Number(a?.connected ?? 0), wa: Number(a?.wa ?? 0),
      replies: Number(replies.find((x) => x.u === u)?.n ?? 0), notes: Number(a?.notes ?? 0), summaries: Number(a?.summaries ?? 0),
      fuDone: delays.length, fuLate: late.length, fuAvgDelay: late.length ? Math.round(late.reduce((x, y) => x + y, 0) / late.length) : null,
      fuOverdueNow: Number(p?.fuOverdue ?? 0), fuMissed: delays.filter((d) => d > 120).length,
      avgFirstResponse: fr.length ? Math.round(fr.reduce((x, y) => x + y, 0) / fr.length) : null, medianFirstResponse: fr.length ? fr[Math.floor(fr.length / 2)] : null,
      slaOk, slaDue, meetings: Number(m?.n ?? 0), meetingsDone: Number(m?.done ?? 0), demosDone: Number(m?.demos ?? 0), demosOffered: Number(a?.demosOffered ?? 0),
      accounts: Number(j?.accounts ?? 0), kyc: Number(j?.kyc ?? 0), firstShipments: Number(j?.ships ?? 0),
      rechargeCount: Number(rech.find((x) => x.u === u)?.n ?? 0), rechargePaise: Number(rech.find((x) => x.u === u)?.paise ?? 0), firstRechargePaise: Number(p?.firstRech ?? 0),
      conversions: Number(p?.conversions ?? 0), commissionPaise: Number(comm.find((x) => x.u === u)?.paise ?? 0),
      activeMinutes: Number(pres.find((x) => x.u === u)?.min ?? 0), firstLogin: pres.find((x) => x.u === u)?.first ? new Date(pres.find((x) => x.u === u)!.first!) : null,
      lastSeen: pres.find((x) => x.u === u)?.last ? new Date(pres.find((x) => x.u === u)!.last!) : null,
      commitmentsOpen: Number(commits.find((x) => x.u === u)?.open ?? 0), commitmentsLate: Number(commits.find((x) => x.u === u)?.late ?? 0),
    });
  }
  return out;
}

/**
 * Scorecard (weights from CRM settings). Each area 0–100 from the period's records; an area with nothing to measure
 * (e.g. no leads assigned) is left out instead of counting as zero. Calls / messages alone never raise the score:
 * "meaningful contact" is connected calls with a summary + customer replies per lead worked.
 */
export function scorecard(x: PersonStats, s: CrmAppSettings) {
  const parts = {
    conversion: x.assigned + x.open > 0 ? Math.min(100, (x.conversions / Math.max(1, Math.round((x.assigned || x.open) * 0.1))) * 100) : null,
    followups: x.fuDone + x.fuOverdueNow > 0 ? (100 * (x.fuDone - x.fuLate)) / (x.fuDone + x.fuOverdueNow) : null,
    sla: x.slaDue > 0 ? (100 * x.slaOk) / x.slaDue : null,
    contact: x.calls + x.wa > 0 ? Math.min(100, (100 * (x.connected + x.replies)) / Math.max(1, x.calls * 0.4 + x.wa * 0.3)) : null,
    onboarding: x.open > 0 || x.accounts > 0 ? Math.min(100, (x.accounts + x.kyc + x.firstShipments) * 20) : null,
    recharge: x.conversions + x.rechargeCount > 0 ? Math.min(100, x.rechargeCount * 25) : x.open > 0 ? 0 : null,
    quality: x.connected > 0 ? (100 * x.summaries) / x.connected : null,
    docs: x.calls > 0 ? Math.min(100, (100 * (x.summaries + x.notes)) / x.calls) : null,
  };
  const r = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v == null ? null : Math.round(v)])) as Record<keyof typeof parts, number | null>;
  const total = scoreTotal(r, s.weights);
  const named = Object.entries(r).filter(([, v]) => v != null) as Array<[string, number]>;
  return { parts: r, total, strong: named.filter(([, v]) => v >= 75).map(([k]) => k), improve: named.filter(([, v]) => v < 50).map(([k]) => k) };
}

/** Leaderboard (period) for everyone with CRM access. */
export async function leaderboard(start: Date, end: Date) {
  const s = await crmAppSettings();
  const people = await salesPeople();
  const st = await personStats(people.map((p) => p.id), start, end, s);
  return people.map((p) => { const x = st.get(p.id)!; const sc = scorecard(x, s); return { id: p.id, name: p.name, isManager: p.isManager, stats: x, score: sc.total, parts: sc.parts, strong: sc.strong, improve: sc.improve }; })
    .sort((a, b) => (b.score ?? -1) - (a.score ?? -1) || b.stats.conversions - a.stats.conversions)
    .map((r, i) => ({ ...r, rank: i + 1 }));
}

export const rate = (n: number, d: number) => { const v = pct(n, d); return v == null ? "—" : `${v}%`; };
