import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, lt, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { type Actor, S360Error, isMgr, namesOf, salesPeople } from "@/server/sales360/core";
import { OPEN_STAGES, stageLabel, lostReasonLabel } from "@/lib/sales360";
import { DEMO_STATUSES, MEETING_PLATFORMS, fmtDelay, istDate, istDayRange, periodRange } from "@/lib/crm-app";
import { crmAppSettings, rupees } from "./base";
import { leaderboard, personStats, rate } from "./stats";
import { attendance } from "./employee";
import { commitments, delays, followups } from "./accountability";
import { funnel } from "./control";
import { SHOWN } from "@/server/crm/shown";

/**
 * The 20 admin reports (owner spec §34) as plain tables, so the same data shows on screen and exports to CSV,
 * Excel and PDF. Every row comes from a record; drill-down links open the lead or the employee.
 */
export const REPORTS = [
  { key: "activity", label: "Employee-wise activity" }, { key: "calls", label: "Employee-wise calling" }, { key: "whatsapp", label: "WhatsApp communication" },
  { key: "assignment", label: "Lead assignment" }, { key: "untouched", label: "Untouched leads" }, { key: "overdue", label: "Overdue follow-ups" },
  { key: "first_response", label: "First response time" }, { key: "sla", label: "SLA compliance" }, { key: "meetings", label: "Customer meetings" },
  { key: "demos", label: "Dashboard demos" }, { key: "conversion", label: "Customer conversion" }, { key: "lost", label: "Lost lead analysis" },
  { key: "onboarding", label: "Customer onboarding" }, { key: "recharges", label: "Recharges" }, { key: "commission", label: "Commission" },
  { key: "attendance", label: "Employee attendance" }, { key: "commitments", label: "Customer commitments" }, { key: "campaign", label: "Campaign performance" },
  { key: "comparison", label: "Employee performance comparison" }, { key: "funnel", label: "Sales funnel" }, { key: "missing_summaries", label: "Missing call summaries" },
] as const;

export type Table = { key: string; title: string; period: string; columns: string[]; rows: Array<Array<string | number>>; links?: Array<string | null>; note?: string; chart?: Array<{ label: string; n: number }> };
const fmtT = (d: Date | string | null | undefined) => (d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit" }) : "");
const mins = (m: number | null) => (m == null ? "—" : fmtDelay(m));

export async function report(a: Actor, key: string, q: { period?: string; from?: string; to?: string; userId?: string; source?: string; campaign?: string; connected?: string }, now = new Date()): Promise<Table> {
  const mgr = isMgr(a);
  if (!mgr && !["activity", "calls", "whatsapp", "followups", "recharges", "commission", "attendance", "commitments", "missing_summaries", "overdue", "untouched", "meetings", "funnel", "onboarding"].includes(key)) throw new S360Error("Only managers can open this report", "forbidden");
  const p = periodRange(q.period ?? "today", now, q.from, q.to);
  const db = await getDb();
  const L = schema.crmLeads, A = schema.crmActivities;
  const only = mgr ? (q.userId || undefined) : a.userId;
  const people = (await salesPeople()).filter((x) => !only || x.id === only);
  const ids = people.map((x) => x.id);
  const title = REPORTS.find((r) => r.key === key)?.label ?? "Report";
  const base = { key, title, period: p.label };
  const s = await crmAppSettings();
  const stats = async () => personStats(ids, p.start, p.end, s);
  const leadLink = (id: string) => `/crm/lead/${id}/`;
  switch (key) {
    case "calls": {
      if (q.connected || only) {
        const rows = await db.select({ at: A.createdAt, by: A.byUserId, kind: A.kind, body: A.body, meta: A.meta, leadId: L.id, lead: L.name, company: L.company, no: L.leadNo }).from(A).innerJoin(L, eq(L.id, A.leadId))
          .where(and(inArray(A.kind, ["call"]), gte(A.createdAt, p.start), lt(A.createdAt, p.end), only ? eq(A.byUserId, only) : undefined,
            q.connected ? sql`${A.meta}->>'outcome' in ('info_sent','callback','interested','not_interested')` : undefined)).orderBy(desc(A.createdAt)).limit(2000);
        const names = await namesOf(rows.map((r) => r.by));
        return { ...base, columns: ["Time", "Employee", "Lead", "Attempt", "Result", "Summary", "Next follow-up", "Source"],
          rows: rows.map((r) => { const m = r.meta as Record<string, string>; return [fmtT(r.at), names.get(r.by ?? "") ?? "—", `#VS-${r.no} ${r.company || r.lead}`, m.attempt ?? "", m.result ?? m.outcome ?? "", (m.summary ?? r.body ?? "").slice(0, 200), fmtT(m.followUp), "Staff reported"]; }),
          links: rows.map((r) => leadLink(r.leadId)), note: "Calls are reported by the salesperson after the call (no telephony provider connected), so call length is not available." };
      }
      const st = await stats();
      return { ...base, columns: ["Employee", "Calls", "Connected", "Connect rate", "With summary", "Leads assigned", "Untouched now"],
        rows: people.map((x) => { const v = st.get(x.id)!; return [x.name, v.calls, v.connected, rate(v.connected, v.calls), v.summaries, v.assigned, v.untouched]; }), links: people.map((x) => `/crm/team/${x.id}/?tab=calls`) };
    }
    case "whatsapp": {
      const st = await stats();
      const un = await db.select({ u: L.assignedTo, n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, inArray(L.assignedTo, ids.length ? ids : ["-"]), sql`${L.waUnread} > 0`)).groupBy(L.assignedTo);
      return { ...base, columns: ["Employee", "Messages sent", "Customer replies", "Unanswered now", "Plan messages (Msg 1–5)"],
        rows: await Promise.all(people.map(async (x) => { const v = st.get(x.id)!; const [w] = await db.select({ n: sql<number>`coalesce(sum(${L.waSteps}), 0)::int` }).from(L).where(and(SHOWN, eq(L.assignedTo, x.id))); return [x.name, v.wa, v.replies, Number(un.find((u) => u.u === x.id)?.n ?? 0), Number(w.n)]; })),
        links: people.map((x) => `/crm/team/${x.id}/?tab=whatsapp`), note: "Cloud API messages are verified by WhatsApp; messages sent from the salesperson's own WhatsApp are counted when the salesperson marks them sent." };
    }
    case "assignment": {
      const rows = await db.select({ x: schema.crmLeadAssignments, lead: L.name, company: L.company, no: L.leadNo }).from(schema.crmLeadAssignments).innerJoin(L, eq(L.id, schema.crmLeadAssignments.leadId))
        .where(and(gte(schema.crmLeadAssignments.createdAt, p.start), lt(schema.crmLeadAssignments.createdAt, p.end), only ? eq(schema.crmLeadAssignments.toUserId, only) : undefined)).orderBy(desc(schema.crmLeadAssignments.createdAt)).limit(3000);
      const names = await namesOf(rows.flatMap((r) => [r.x.toUserId, r.x.fromUserId, r.x.byUserId]));
      return { ...base, columns: ["Time", "Lead", "From", "To", "By", "Mode", "Reason"],
        rows: rows.map((r) => [fmtT(r.x.createdAt), `#VS-${r.no} ${r.company || r.lead}`, names.get(r.x.fromUserId ?? "") ?? "—", names.get(r.x.toUserId ?? "") ?? "Unassigned", names.get(r.x.byUserId ?? "") ?? "System", r.x.mode, r.x.reason ?? ""]),
        links: rows.map((r) => leadLink(r.x.leadId)) };
    }
    case "untouched": case "overdue": {
      const d = await delays(a, { userId: only, action: key === "untouched" ? "first_call" : "followup", limit: 3000 }, now);
      return { ...base, period: "Now", columns: ["Lead", "Employee", "Pending action", "Assigned", "Due", "Delay (business hours)", "Earlier delays", "Level", "Explanation"],
        rows: d.items.map((x) => [`#VS-${x.leadNo} ${x.lead}`, x.user, x.action, fmtT(x.assignedAt), fmtT(x.dueAt), x.delay, x.previousDelays, `L${x.level}`, x.exception ?? x.explanation ?? ""]), links: d.items.map((x) => leadLink(x.leadId)) };
    }
    case "first_response": case "sla": {
      const st = await stats();
      return { ...base, columns: key === "sla" ? ["Employee", "Leads assigned", "Contacted within SLA", "SLA compliance", "Average first response", "Overdue follow-ups now", "Unanswered replies"] : ["Employee", "Leads assigned", "Contacted", "Average first response", "Median first response"],
        rows: people.map((x) => { const v = st.get(x.id)!; return key === "sla" ? [x.name, v.slaDue, v.slaOk, rate(v.slaOk, v.slaDue), mins(v.avgFirstResponse), v.fuOverdueNow, 0] : [x.name, v.assigned, v.contactedNew, mins(v.avgFirstResponse), mins(v.medianFirstResponse)]; }),
        links: people.map((x) => `/crm/team/${x.id}/`), note: `Timed in business hours (${s.workStart}–${s.workEnd}). SLA = first call within ${s.slaFirstCall} min of assignment.` };
    }
    case "meetings": case "demos": {
      const E = schema.crmEvents;
      const rows = await db.select({ e: E, lead: L.name, company: L.company }).from(E).leftJoin(L, eq(L.id, E.leadId))
        .where(and(gte(E.startsAt, p.start), lt(E.startsAt, p.end), key === "demos" ? eq(E.kind, "demo") : inArray(E.kind, ["meeting", "demo", "visit"]), only ? eq(E.userId, only) : undefined)).orderBy(desc(E.startsAt)).limit(2000);
      const names = await namesOf(rows.map((r) => r.e.userId));
      const t: Table = { ...base, columns: ["When", "Employee", "Customer", "Type", "Platform", "Purpose", "Status", "Length", "Verified by"],
        rows: rows.map((r) => [fmtT(r.e.startsAt), names.get(r.e.userId) ?? "—", r.company || r.lead || "", r.e.kind, MEETING_PLATFORMS.find((m) => m.key === r.e.platform)?.label ?? "", r.e.purpose ?? "", r.e.status,
          r.e.actualStartAt && r.e.actualEndAt ? `${Math.round((r.e.actualEndAt.getTime() - r.e.actualStartAt.getTime()) / 60_000)} min` : "", r.e.verifiedBy === "provider" ? "Provider" : "Staff reported"]),
        links: rows.map((r) => (r.e.leadId ? leadLink(r.e.leadId) : null)) };
      if (key === "demos") {
        const ds = await db.select({ s: L.demoStatus, n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, only ? eq(L.assignedTo, only) : undefined)).groupBy(L.demoStatus);
        const n = (k: string) => Number(ds.find((x) => x.s === k)?.n ?? 0);
        const done = n("completed");
        const [conv] = await db.select({ n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, eq(L.demoStatus, "completed"), eq(L.stage, "converted"), only ? eq(L.assignedTo, only) : undefined));
        t.chart = DEMO_STATUSES.map((x) => ({ label: x.label, n: n(x.key) }));
        t.note = `Offered ${n("offered") + n("interested") + n("scheduled") + done + n("declined")} · accepted ${n("interested") + n("scheduled") + done} · scheduled ${n("scheduled")} · completed ${done} · pending ${n("pending") + n("reschedule")} · declined ${n("declined")} · demo-to-conversion ${rate(Number(conv.n), done)}. Demos are optional — a declined demo never lowers a score.`;
      }
      return t;
    }
    case "conversion": case "lost": {
      const w = key === "conversion" ? and(eq(L.stage, "converted"), gte(L.convertedAt, p.start), lt(L.convertedAt, p.end)) : and(eq(L.stage, "closed"), gte(L.stageChangedAt, p.start), lt(L.stageChangedAt, p.end));
      const rows = await db.select().from(L).where(and(SHOWN, w, only ? eq(L.assignedTo, only) : undefined)).orderBy(desc(L.updatedAt)).limit(3000);
      const names = await namesOf(rows.map((r) => r.assignedTo));
      const t: Table = { ...base, columns: key === "conversion" ? ["Converted", "Lead", "Employee", "Source", "Campaign", "First recharge", "Days to convert"] : ["Closed", "Lead", "Employee", "Reason", "Calls", "Messages", "Source"],
        rows: rows.map((l) => key === "conversion"
          ? [fmtT(l.convertedAt), `#VS-${l.leadNo} ${l.company || l.name}`, names.get(l.assignedTo ?? "") ?? "—", l.source, l.campaign ?? "", rupees(Number(l.firstRechargePaise ?? 0)), l.convertedAt ? Math.round((l.convertedAt.getTime() - l.createdAt.getTime()) / 86400_000) : ""]
          : [fmtT(l.stageChangedAt), `#VS-${l.leadNo} ${l.company || l.name}`, names.get(l.assignedTo ?? "") ?? "—", lostReasonLabel(l.lostReason), l.callAttempts, l.waSteps, l.source]),
        links: rows.map((l) => leadLink(l.id)) };
      if (key === "lost") { const by = new Map<string, number>(); rows.forEach((l) => by.set(lostReasonLabel(l.lostReason), (by.get(lostReasonLabel(l.lostReason)) ?? 0) + 1)); t.chart = [...by].map(([label, n]) => ({ label, n })).sort((x, y) => y.n - x.n); }
      return t;
    }
    case "onboarding": {
      const rows = await db.execute(sql`select l.id, l.lead_no, coalesce(l.company, l.name) as lead, l.assigned_to, o.business_name, o.created_at as registered, o.kyc_status,
          (select min(coalesce(r.paid_at, r.created_at)) from recharges r where r.org_id = o.id and r.status = 'credited' and r.method <> 'demo') as recharge,
          (select min(s.created_at) from shipments s where s.org_id = o.id and s.status not in ('cancelled','booking_failed')) as ship,
          (select count(*)::int from shipments s where s.org_id = o.id and s.status not in ('cancelled','booking_failed')) as ships
        from crm_leads l join orgs o on o.id = l.org_id
        where o.created_at >= ${p.start} and o.created_at < ${p.end} ${only ? sql`and l.assigned_to = ${only}` : sql``} order by o.created_at desc limit 2000`);
      const r = rows.rows as Array<Record<string, string | number | null>>;
      const names = await namesOf(r.map((x) => String(x.assigned_to ?? "")));
      return { ...base, columns: ["Registered", "Customer", "Employee", "KYC", "First recharge", "First shipment", "Shipments"],
        rows: r.map((x) => [fmtT(x.registered as string), `#VS-${x.lead_no} ${x.business_name ?? x.lead}`, names.get(String(x.assigned_to ?? "")) ?? "—", String(x.kyc_status), fmtT(x.recharge as string) || "Pending", fmtT(x.ship as string) || "Pending", Number(x.ships ?? 0)]),
        links: r.map((x) => leadLink(String(x.id))) };
    }
    case "recharges": {
      const rows = await db.execute(sql`select r.id, r.amount_paise, r.method, coalesce(r.paid_at, r.created_at) as at, r.request_number, r.utr, o.business_name, l.id as lead_id, l.lead_no, l.assigned_to,
          (r.id = (select r2.id from recharges r2 where r2.org_id = r.org_id and r2.status = 'credited' and r2.method <> 'demo' order by coalesce(r2.paid_at, r2.created_at) limit 1)) as first
        from recharges r join orgs o on o.id = r.org_id join crm_leads l on l.org_id = r.org_id
        where r.status = 'credited' and r.method <> 'demo' and coalesce(r.paid_at, r.created_at) >= ${p.start} and coalesce(r.paid_at, r.created_at) < ${p.end} ${only ? sql`and l.assigned_to = ${only}` : sql``}
        order by at desc limit 3000`);
      const r = rows.rows as Array<Record<string, string | number | boolean | null>>;
      const names = await namesOf(r.map((x) => String(x.assigned_to ?? "")));
      const total = r.reduce((x, y) => x + Number(y.amount_paise), 0), first = r.filter((x) => x.first).reduce((x, y) => x + Number(y.amount_paise), 0);
      return { ...base, columns: ["Date", "Customer", "Employee", "Amount", "First / repeat", "Method", "Reference"],
        rows: r.map((x) => [fmtT(x.at as string), `#VS-${x.lead_no} ${x.business_name}`, names.get(String(x.assigned_to ?? "")) ?? "—", rupees(Number(x.amount_paise)), x.first ? "First" : "Repeat", String(x.method), String(x.request_number ?? x.utr ?? "")]),
        links: r.map((x) => leadLink(String(x.lead_id))), note: `${r.length} recharges · total ${rupees(total)} · first ${rupees(first)} · repeat ${rupees(total - first)}. Only credited (verified) recharges.` };
    }
    case "commission": {
      const C = schema.salesCommissions;
      const rows = await db.select({ c: C, org: schema.orgs.businessName }).from(C).leftJoin(schema.orgs, eq(schema.orgs.id, C.orgId))
        .where(and(gte(C.earnedAt, p.start), lt(C.earnedAt, p.end), only ? eq(C.userId, only) : (ids.length ? inArray(C.userId, ids) : undefined))).orderBy(desc(C.earnedAt)).limit(5000);
      const names = await namesOf(rows.map((r) => r.c.userId));
      const earned = rows.filter((r) => r.c.status === "earned").reduce((x, y) => x + Number(y.c.amountPaise), 0);
      const payouts = await db.select({ status: schema.salesPayouts.status, paise: sql<number>`coalesce(sum(${schema.salesPayouts.amountPaise}), 0)::bigint` }).from(schema.salesPayouts)
        .where(only ? eq(schema.salesPayouts.userId, only) : undefined).groupBy(schema.salesPayouts.status);
      const pay = (k: string) => rupees(Number(payouts.find((x) => x.status === k)?.paise ?? 0));
      return { ...base, columns: ["Date", "Employee", "Customer", "Kind", "Basis", "Rate", "Amount", "Status"],
        rows: rows.map((r) => [fmtT(r.c.earnedAt), names.get(r.c.userId) ?? "—", r.org ?? r.c.orgId, r.c.kind === "share" ? "Delivered shipment" : "Bonus", rupees(Number(r.c.basisPaise)), `${(r.c.bps / 100).toFixed(2)}%`, rupees(Number(r.c.amountPaise)), r.c.status === "void" ? `Reversed: ${r.c.voidReason ?? ""}` : "Earned"]),
        note: `Earned ${rupees(earned)} in the period. Payouts (all time): requested ${pay("requested")} · paid ${pay("paid")} · rejected ${pay("rejected")}. Commission rules are the existing Sales360 rules (unchanged).` };
    }
    case "attendance": {
      const from = istDate(p.start), to = istDate(new Date(p.end.getTime() - 1));
      const r = await attendance(a, from, to, only);
      return { ...base, columns: ["Day", "Employee", "Status", "Scheduled", "First sign-in", "Last seen", "Logout", "Session", "Active CRM time", "Break", "Meetings", "Unaccounted", "Calls"],
        rows: r.rows.map((x) => [x.day, x.name, x.status, x.scheduled, fmtT(x.firstLogin), fmtT(x.lastSeen), fmtT(x.lastLogout), mins(x.sessionMinutes), mins(x.activeMinutes), mins(x.breakMinutes), mins(x.meetingMinutes), mins(x.unaccounted), x.calls]),
        note: "CRM engagement only: work done outside the CRM (field visits, phone work not logged) is not visible here. Overlapping call / meeting / CRM time is not counted twice." };
    }
    case "commitments": {
      const r = await commitments(a, { userId: only });
      return { ...base, period: "All", columns: ["Due", "Employee", "Customer", "Promise", "Status", "Done at", "Delay reason"],
        rows: r.map((x) => [fmtT(x.dueAt), x.user, `#VS-${x.leadNo} ${x.lead}`, x.details, x.overdue ? "Overdue" : x.status, fmtT(x.doneAt), x.delayReason ?? ""]), links: r.map((x) => leadLink(x.leadId)) };
    }
    case "campaign": {
      const rows = await db.select({
        c: sql<string>`coalesce(${L.campaign}, ${L.source})`, n: sql<number>`count(*)::int`, contacted: sql<number>`count(*) filter (where ${L.firstContactAt} is not null)::int`,
        qualified: sql<number>`count(*) filter (where ${L.stage} in ('potential','follow_up','interested','recharge_pending','converted'))::int`,
        accounts: sql<number>`count(*) filter (where ${L.orgId} is not null)::int`, converted: sql<number>`count(*) filter (where ${L.stage} = 'converted')::int`,
        junk: sql<number>`count(*) filter (where ${L.stage} = 'closed' and ${L.lostReason} in ('junk','invalid'))::int`, first: sql<number>`coalesce(sum(${L.firstRechargePaise}), 0)::bigint`,
        campaignId: sql<string | null>`max(${L.metaCampaignId})`,
      }).from(L).where(and(SHOWN, gte(L.createdAt, p.start), lt(L.createdAt, p.end), only ? eq(L.assignedTo, only) : undefined)).groupBy(sql`1`).orderBy(sql`2 desc`).limit(200);
      const spend = await db.select({ id: schema.metaCampaignSpend.campaignId, paise: sql<number>`coalesce(sum(${schema.metaCampaignSpend.spendPaise}), 0)::bigint` }).from(schema.metaCampaignSpend)
        .where(and(gte(schema.metaCampaignSpend.day, istDate(p.start)), sql`${schema.metaCampaignSpend.day} <= ${istDate(new Date(p.end.getTime() - 1))}`)).groupBy(schema.metaCampaignSpend.campaignId);
      return { ...base, columns: ["Campaign / source", "Leads", "Contacted", "Qualified", "Accounts", "Converted", "Junk", "First recharges", "Ad spend (+18% GST)", "Cost per lead", "Cost per conversion"],
        rows: rows.map((r) => { const sp = Number(spend.find((x) => x.id === r.campaignId)?.paise ?? 0) * 1.18; return [r.c, r.n, r.contacted, r.qualified, r.accounts, r.converted, r.junk, rupees(Number(r.first)), sp ? rupees(sp) : "—", sp && r.n ? rupees(sp / r.n) : "—", sp && r.converted ? rupees(sp / r.converted) : "—"]; }),
        chart: rows.slice(0, 8).map((r) => ({ label: r.c, n: Number(r.n) })) };
    }
    case "comparison": case "activity": {
      const lb = (await leaderboard(p.start, p.end)).filter((x) => !only || x.id === only);
      return { ...base, columns: key === "comparison"
        ? ["Rank", "Employee", "Score", "Conversions", "Follow-ups on time", "SLA", "Connected calls", "Replies", "Accounts", "Recharges", "Commission", "Strong", "Improve"]
        : ["Employee", "Active CRM time", "Leads assigned", "Leads worked", "Calls", "Connected", "WhatsApp", "Notes", "Follow-ups done", "Meetings done", "Conversions"],
        rows: lb.map((x) => key === "comparison"
          ? [x.rank, x.name, x.score ?? "—", x.stats.conversions, rate(x.stats.fuDone - x.stats.fuLate, x.stats.fuDone + x.stats.fuOverdueNow), rate(x.stats.slaOk, x.stats.slaDue), x.stats.connected, x.stats.replies, x.stats.accounts, x.stats.rechargeCount, rupees(x.stats.commissionPaise), x.strong.join(", "), x.improve.join(", ")]
          : [x.name, mins(x.stats.activeMinutes), x.stats.assigned, x.stats.contactedNew, x.stats.calls, x.stats.connected, x.stats.wa, x.stats.notes, x.stats.fuDone, x.stats.meetingsDone, x.stats.conversions]),
        links: lb.map((x) => `/crm/team/${x.id}/`), note: key === "comparison" ? "Scores support coaching and review; they are not automatic disciplinary decisions. Areas without data are left out, not counted as zero." : undefined };
    }
    case "funnel": {
      const f = await funnel(a, q.period ?? "month", now, q.from, q.to);
      return { ...base, columns: ["Step", "Leads", "% of received"], rows: f.steps.map((s2) => [s2.label, s2.n, s2.pct == null ? "—" : `${s2.pct}%`]), chart: f.steps.map((s2) => ({ label: s2.label, n: s2.n })),
        note: `Closed in period: ${f.lost} (${f.lostBy.map((x) => `${lostReasonLabel(x.reason)} ${x.n}`).join(", ") || "none"})` };
    }
    case "missing_summaries": {
      const { missingCallSummaries } = await import("./accountability");
      const r = await missingCallSummaries(a, { userId: only, limit: 1000 }, now);
      return { ...base, period: "Last 7 days", columns: ["Time", "Employee", "Lead", "Problem"], rows: r.map((x) => [fmtT(x.at), x.user, `#VS-${x.no} ${x.lead}`, x.why]), links: r.map((x) => leadLink(x.leadId)) };
    }
    case "followups": {
      const r = await followups(a, "completed", { userId: only }, now);
      return { ...base, columns: ["Lead", "Employee", "First due", "Due", "Done", "Delay", "Moved"], rows: r.rows.map((x) => [`#VS-${x.leadNo} ${x.lead}`, x.user, fmtT(x.originalAt), fmtT(x.dueAt), fmtT(x.doneAt), x.delay, x.reschedules]), links: r.rows.map((x) => leadLink(x.leadId)) };
    }
    default: throw new S360Error("Unknown report", "not_found");
  }
}

// ---------------- automatic daily report ----------------
export async function dailyReport(a: Actor, day: string, userId?: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) day = istDate();
  const mgr = isMgr(a);
  const only = mgr ? userId || undefined : a.userId;
  const people = (await salesPeople()).filter((p) => !only || p.id === only);
  const ids = people.map((p) => p.id);
  const { start, end } = istDayRange(day);
  const s = await crmAppSettings();
  const st = await personStats(ids, start, end, s);
  const db = await getDb();
  const L = schema.crmLeads;
  const tomorrow = istDayRange(istDate(new Date(end.getTime() + 3600_000)));
  const tmr = ids.length ? await db.select({ u: L.assignedTo, n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, inArray(L.assignedTo, ids), inArray(L.stage, OPEN_STAGES), gte(L.nextFollowUpAt, tomorrow.start), lt(L.nextFollowUpAt, tomorrow.end))).groupBy(L.assignedTo) : [];
  const notes = ids.length ? await db.select().from(schema.crmRemarks).where(and(eq(schema.crmRemarks.about, `daily:${day}`), inArray(schema.crmRemarks.userId, ids))) : [];
  const brk = ids.length ? await db.select().from(schema.crmStatusLog).where(and(inArray(schema.crmStatusLog.userId, ids), gte(sql`coalesce(${schema.crmStatusLog.endedAt}, now())`, start), lt(schema.crmStatusLog.startedAt, end))) : [];
  const rows = people.map((p) => {
    const x = st.get(p.id)!;
    const b = brk.filter((l) => l.userId === p.id && (l.status === "break" || l.status === "away")).reduce((m, l) => m + Math.max(0, Math.min((l.endedAt ?? new Date()).getTime(), end.getTime()) - Math.max(l.startedAt.getTime(), start.getTime())) / 60_000, 0);
    return { id: p.id, name: p.name, stats: x, breakMinutes: Math.round(b), tomorrow: Number(tmr.find((t) => t.u === p.id)?.n ?? 0), note: notes.find((n) => n.userId === p.id)?.instruction ?? null };
  });
  const sum = (k: keyof (typeof rows)[number]["stats"]) => rows.reduce((m, r) => m + (Number(r.stats[k]) || 0), 0);
  const team = { calls: sum("calls"), connected: sum("connected"), wa: sum("wa"), replies: sum("replies"), fuDone: sum("fuDone"), fuMissed: sum("fuMissed"), fuOverdue: sum("fuOverdueNow"), meetings: sum("meetingsDone"), demos: sum("demosDone"),
    accounts: sum("accounts"), kyc: sum("kyc"), ships: sum("firstShipments"), recharges: sum("rechargeCount"), rechargePaise: sum("rechargePaise"), commission: sum("commissionPaise"), conversions: sum("conversions"), assigned: sum("assigned"), untouched: sum("untouched") };
  return { day, rows, team };
}

/** The salesperson adds context to his own daily report (kept with the report; the numbers themselves cannot be edited). */
export async function saveDailyNote(a: Actor, day: string, text: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new S360Error("Bad day");
  const db = await getDb();
  const about = `daily:${day}`;
  const [old] = await db.select().from(schema.crmRemarks).where(and(eq(schema.crmRemarks.about, about), eq(schema.crmRemarks.userId, a.userId)));
  if (old) await db.update(schema.crmRemarks).set({ instruction: text.slice(0, 2000), respondedAt: new Date() }).where(eq(schema.crmRemarks.id, old.id));
  else await db.insert(schema.crmRemarks).values({ id: newId("crk"), about, userId: a.userId, instruction: text.slice(0, 2000), status: "closed", createdBy: a.userId });
}

/** At the configured IST hour: tell managers the team report is ready and each salesperson his own (once a day). */
export async function sweepDailyReport(now = new Date()) {
  const s = await crmAppSettings();
  if (!s.dailyReportHour) return;
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  if (ist.getUTCHours() !== s.dailyReportHour || ist.getUTCMinutes() > 10) return;
  const day = istDate(now);
  if (!s.workDays.includes(ist.getUTCDay()) || s.holidays.includes(day)) return;
  const { notify } = await import("./notify");
  const people = await salesPeople();
  const owner: Actor = { userId: "system", role: "owner", s360: "owner" };
  const r = await dailyReport(owner, day);
  const mgrs = people.filter((p) => p.isManager).map((p) => p.id);
  await notify(mgrs, "instruction", `Daily sales report — ${day}`, `Calls ${r.team.calls} (connected ${r.team.connected}) · WhatsApp ${r.team.wa} · conversions ${r.team.conversions} · recharges ${rupees(r.team.rechargePaise)}`, `/crm/daily/?day=${day}`, `daily-team:${day}`);
  for (const row of r.rows) if (!row.stats.firstLogin && !row.stats.calls) continue; else await notify([row.id], "instruction", "Your daily report is ready", `Calls ${row.stats.calls} · follow-ups done ${row.stats.fuDone} · tomorrow ${row.tomorrow} follow-ups. Add a note if needed.`, `/crm/daily/?day=${day}`, `daily-own:${day}`);
}
void ne; void isNotNull; void stageLabel;
