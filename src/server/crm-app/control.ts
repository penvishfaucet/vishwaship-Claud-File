import "server-only";
import { type SQL, and, eq, gte, inArray, isNotNull, isNull, lt, lte, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { type Actor, isMgr } from "@/server/sales360/core";
import { OPEN_STAGES } from "@/lib/sales360";
import { CONNECTED_OUTCOMES } from "@/lib/crm";
import { pct, periodRange } from "@/lib/crm-app";
import { liveTeam } from "./presence";
import { rupees } from "./base";
import { SHOWN } from "@/server/crm/shown";

/**
 * Admin Sales Control Centre: every number is counted from the records (leads, timeline, customer accounts,
 * KYC, recharges, shipments, commission lines) and each card opens the list it was counted from.
 * Executives get the same cards for their own leads only.
 */
export type Card = { key: string; label: string; value: string; n: number; href: string; tone?: "warn" | "good" | "info"; hint?: string };

/** Extra lead filters the app adds on top of Sales360's views (all server-side). */
export const APP_FILTERS = ["untouched", "assigned_today", "unanswered", "pending_fu", "overdue_fu", "hot", "converted_period", "accounts_period", "kyc_pending", "first_ship_pending", "high_volume"] as const;
export type AppFilter = (typeof APP_FILTERS)[number];

export function appFilterWhere(x: string | undefined, now = new Date(), period?: { start: Date; end: Date }): SQL | undefined {
  const L = schema.crmLeads;
  const open = inArray(L.stage, OPEN_STAGES);
  const today = new Date(Math.floor((now.getTime() + 5.5 * 3600_000) / 86400_000) * 86400_000 - 5.5 * 3600_000);
  const p = period ?? { start: today, end: new Date(today.getTime() + 86400_000) };
  switch (x) {
    case "untouched": return and(open, isNotNull(L.assignedTo), isNull(L.firstContactAt));
    case "assigned_today": return and(isNotNull(L.assignedTo), gte(L.assignedAt, today));
    case "unanswered": return and(sql`${L.waUnread} > 0`, ne(L.stage, "closed"));
    case "pending_fu": return and(open, isNotNull(L.nextFollowUpAt), sql`${L.nextFollowUpAt} > ${now}`);
    case "overdue_fu": return and(open, isNotNull(L.nextFollowUpAt), lte(L.nextFollowUpAt, now));
    case "hot": return and(open, eq(L.quality, "hot"));
    case "high_volume": return and(open, sql`coalesce(${L.monthlyShipments}, 0) >= 300`);
    case "converted_period": return and(eq(L.stage, "converted"), gte(L.convertedAt, p.start), lt(L.convertedAt, p.end));
    case "accounts_period": return and(isNotNull(L.orgId), sql`exists (select 1 from orgs o where o.id = ${L.orgId} and o.created_at >= ${p.start} and o.created_at < ${p.end})`);
    case "kyc_pending": return and(isNotNull(L.orgId), ne(L.stage, "closed"), sql`exists (select 1 from orgs o where o.id = ${L.orgId} and o.kyc_status <> 'approved')`);
    case "first_ship_pending": return and(isNotNull(L.orgId), ne(L.stage, "closed"), sql`exists (select 1 from orgs o where o.id = ${L.orgId} and o.kyc_status = 'approved')`,
      sql`not exists (select 1 from shipments s where s.org_id = ${L.orgId} and s.status not in ('cancelled', 'booking_failed'))`);
    default: return undefined;
  }
}

export async function controlCentre(a: Actor, periodKey = "today", now = new Date(), from?: string, to?: string) {
  const db = await getDb();
  const L = schema.crmLeads, A = schema.crmActivities;
  const mgr = isMgr(a);
  const scope = mgr ? undefined : eq(L.assignedTo, a.userId);
  const byMe = mgr ? undefined : eq(A.byUserId, a.userId);
  const p = periodRange(periodKey, now, from, to);
  const count = async (w: SQL | undefined) => Number((await db.select({ n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, scope, w)))[0].n);
  const inP = (col: Parameters<typeof gte>[0]) => and(gte(col, p.start), lt(col, p.end));
  const qs = `period=${periodKey}${from && to ? `&from=${from}&to=${to}` : ""}`;

  const [total, fresh, unassigned, untouched, assignedToday, pendingFu, overdueFu, unanswered, hot] = await Promise.all([
    count(undefined), count(eq(L.stage, "new")), mgr ? count(and(isNull(L.assignedTo), inArray(L.stage, OPEN_STAGES))) : Promise.resolve(0),
    count(appFilterWhere("untouched", now)), count(appFilterWhere("assigned_today", now)), count(appFilterWhere("pending_fu", now)),
    count(appFilterWhere("overdue_fu", now)), count(appFilterWhere("unanswered", now)), count(appFilterWhere("hot", now)),
  ]);
  const [acts] = await db.select({
    calls: sql<number>`count(*) filter (where ${A.kind} = 'call')::int`,
    connected: sql<number>`count(*) filter (where ${A.kind} = 'call' and ${A.meta}->>'outcome' in (${sql.join(CONNECTED_OUTCOMES.map((o) => sql`${o}`), sql`, `)}))::int`,
    wa: sql<number>`count(*) filter (where ${A.kind} in ('whatsapp', 'wa_out'))::int`,
    replies: sql<number>`count(*) filter (where ${A.kind} = 'wa_in')::int`,
  }).from(A).where(and(inP(A.createdAt), byMe, mgr ? undefined : sql`${A.leadId} in (select id from crm_leads where assigned_to = ${a.userId})`));
  const E = schema.crmEvents;
  const [demos] = await db.select({ n: sql<number>`count(*)::int` }).from(E).where(and(eq(E.kind, "demo"), eq(E.status, "done"), inP(sql`coalesce(${E.actualEndAt}, ${E.updatedAt})`), mgr ? undefined : eq(E.userId, a.userId)));
  // customer journey of CRM leads (accounts, KYC, first shipment, recharges) in the period
  const leadOrgs = and(scope, isNotNull(L.orgId));
  const [journey] = await db.select({
    accounts: sql<number>`count(*) filter (where o.created_at >= ${p.start} and o.created_at < ${p.end})::int`,
    kyc: sql<number>`count(*) filter (where o.kyc_status = 'approved' and exists (select 1 from kyc_documents k where k.org_id = o.id and k.status = 'approved' and k.reviewed_at >= ${p.start} and k.reviewed_at < ${p.end}))::int`,
    firstShip: sql<number>`count(*) filter (where (select min(s.created_at) from shipments s where s.org_id = o.id and s.status not in ('cancelled', 'booking_failed')) >= ${p.start} and (select min(s.created_at) from shipments s where s.org_id = o.id and s.status not in ('cancelled', 'booking_failed')) < ${p.end})::int`,
  }).from(L).innerJoin(sql`orgs o`, sql`o.id = ${L.orgId}`).where(and(SHOWN, leadOrgs));
  const R = schema.recharges;
  const [rech] = await db.select({ n: sql<number>`count(*)::int`, paise: sql<number>`coalesce(sum(${R.amountPaise}), 0)::bigint` }).from(R)
    .where(and(eq(R.status, "credited"), ne(R.method, "demo"), inP(sql`coalesce(${R.paidAt}, ${R.createdAt})`),
      sql`${R.orgId} in (select org_id from crm_leads where org_id is not null ${mgr ? sql`` : sql`and assigned_to = ${a.userId}`})`));
  const C = schema.salesCommissions;
  const [comm] = await db.select({ paise: sql<number>`coalesce(sum(${C.amountPaise}), 0)::bigint` }).from(C).where(and(eq(C.status, "earned"), inP(C.earnedAt), mgr ? undefined : eq(C.userId, a.userId)));
  const converted = await count(appFilterWhere("converted_period", now, p));
  const assignedInP = await count(and(isNotNull(L.assignedTo), inP(L.assignedAt)));
  const conv = pct(converted, assignedInP);

  const leads: Card[] = [
    { key: "total", label: "Total leads", n: total, value: total.toLocaleString("en-IN"), href: "/crm/leads/?view=all" },
    { key: "new", label: "New leads", n: fresh, value: String(fresh), href: "/crm/leads/?view=new", tone: "info" },
    ...(mgr ? [{ key: "unassigned", label: "Unassigned", n: unassigned, value: String(unassigned), href: "/crm/leads/?view=unassigned", tone: unassigned ? "warn" : undefined } as Card] : []),
    { key: "untouched", label: "Untouched", n: untouched, value: String(untouched), href: "/crm/leads/?x=untouched", tone: untouched ? "warn" : undefined, hint: "Assigned, never called or messaged" },
    { key: "assigned_today", label: "Assigned today", n: assignedToday, value: String(assignedToday), href: "/crm/leads/?x=assigned_today" },
    { key: "pending_fu", label: "Pending follow-ups", n: pendingFu, value: String(pendingFu), href: "/crm/followups/?tab=upcoming" },
    { key: "overdue_fu", label: "Overdue follow-ups", n: overdueFu, value: String(overdueFu), href: "/crm/followups/?tab=overdue", tone: overdueFu ? "warn" : undefined },
    { key: "unanswered", label: "Unanswered WhatsApp", n: unanswered, value: String(unanswered), href: "/crm/leads/?x=unanswered", tone: unanswered ? "warn" : undefined },
    { key: "hot", label: "Hot leads", n: hot, value: String(hot), href: "/crm/leads/?x=hot" },
  ];
  const work: Card[] = [
    { key: "calls", label: "Calls logged", n: acts.calls, value: String(acts.calls), href: `/crm/reports/calls/?${qs}` },
    { key: "connected", label: "Connected calls", n: acts.connected, value: String(acts.connected), href: `/crm/reports/calls/?${qs}&connected=1`, tone: "good" },
    { key: "wa", label: "WhatsApp messages", n: acts.wa, value: String(acts.wa), href: `/crm/reports/whatsapp/?${qs}` },
    { key: "replies", label: "Customer replies", n: acts.replies, value: String(acts.replies), href: `/crm/reports/whatsapp/?${qs}` },
    { key: "demos", label: "Demos completed", n: Number(demos.n), value: String(demos.n), href: `/crm/meetings/?status=done&${qs}` },
    { key: "accounts", label: "Accounts created", n: Number(journey?.accounts ?? 0), value: String(journey?.accounts ?? 0), href: `/crm/leads/?x=accounts_period&${qs}`, tone: "good" },
    { key: "kyc", label: "KYC completed", n: Number(journey?.kyc ?? 0), value: String(journey?.kyc ?? 0), href: `/crm/reports/onboarding/?${qs}` },
    { key: "first_ship", label: "First shipments", n: Number(journey?.firstShip ?? 0), value: String(journey?.firstShip ?? 0), href: `/crm/reports/onboarding/?${qs}` },
    { key: "recharges", label: "Customer recharges", n: Number(rech.n), value: `${rech.n} · ${rupees(Number(rech.paise))}`, href: `/crm/reports/recharges/?${qs}`, tone: "good" },
    { key: "commission", label: "Commission earned", n: Number(comm.paise), value: rupees(Number(comm.paise)), href: `/crm/reports/commission/?${qs}` },
    { key: "converted", label: "Conversions", n: converted, value: String(converted), href: `/crm/leads/?x=converted_period&${qs}`, tone: "good" },
    { key: "conv_rate", label: "Conversion rate", n: conv ?? 0, value: conv == null ? "—" : `${conv}%`, href: `/crm/reports/funnel/?${qs}`, hint: "Converted ÷ leads assigned in the period" },
  ];
  let team: Card[] = [];
  if (mgr) {
    const { rows } = await liveTeam(a, now);
    const c = (f: (r: (typeof rows)[number]) => boolean) => rows.filter(f).length;
    const t = (key: string, label: string, n: number, f: string, tone?: Card["tone"]): Card => ({ key, label, n, value: String(n), href: `/crm/team/?f=${f}`, tone });
    team = [
      t("employees", "Sales employees", rows.length, "all"),
      t("online", "Online", c((r) => r.online), "online", "good"),
      t("offline", "Offline", c((r) => !r.online), "offline"),
      t("available", "Available", c((r) => r.state === "available" || r.state === "online"), "available"),
      t("on_call", "On calls", c((r) => r.state === "on_call"), "on_call"),
      t("meeting", "In meetings / demos", c((r) => r.state === "meeting" || r.state === "demo"), "meeting"),
      t("break", "On break", c((r) => r.state === "break" || r.state === "away"), "break"),
      t("leave", "On leave", c((r) => r.state === "leave"), "leave"),
      t("inactive", "No CRM activity", c((r) => r.inactive), "inactive", c((r) => r.inactive) ? "warn" : undefined),
    ];
  }
  return { period: { key: periodKey, label: p.label, start: p.start, end: p.end }, team, leads, work };
}

/** Funnel for the period: leads created → assigned → contacted → interested → account → KYC → recharge → first shipment. */
export async function funnel(a: Actor, periodKey = "month", now = new Date(), from?: string, to?: string) {
  const db = await getDb();
  const L = schema.crmLeads;
  const p = periodRange(periodKey, now, from, to);
  const scope = isMgr(a) ? undefined : eq(L.assignedTo, a.userId);
  const [r] = await db.select({
    leads: sql<number>`count(*)::int`,
    assigned: sql<number>`count(*) filter (where ${L.assignedTo} is not null)::int`,
    contacted: sql<number>`count(*) filter (where ${L.firstContactAt} is not null)::int`,
    interested: sql<number>`count(*) filter (where ${L.stage} in ('interested', 'recharge_pending', 'converted'))::int`,
    account: sql<number>`count(*) filter (where ${L.orgId} is not null)::int`,
    kyc: sql<number>`count(*) filter (where exists (select 1 from orgs o where o.id = ${L.orgId} and o.kyc_status = 'approved'))::int`,
    recharge: sql<number>`count(*) filter (where ${L.stage} = 'converted')::int`,
    shipment: sql<number>`count(*) filter (where exists (select 1 from shipments s where s.org_id = ${L.orgId} and s.status not in ('cancelled', 'booking_failed')))::int`,
    lost: sql<number>`count(*) filter (where ${L.stage} = 'closed')::int`,
  }).from(L).where(and(SHOWN, scope, gte(L.createdAt, p.start), lt(L.createdAt, p.end)));
  const steps = [
    ["Leads received", r.leads], ["Assigned", r.assigned], ["First contact", r.contacted], ["Interested", r.interested], ["Account created", r.account],
    ["KYC approved", r.kyc], ["Wallet recharge (converted)", r.recharge], ["First shipment", r.shipment],
  ].map(([label, n]) => ({ label: String(label), n: Number(n), pct: pct(Number(n), Number(r.leads)) }));
  const lostBy = await db.select({ reason: L.lostReason, n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, scope, eq(L.stage, "closed"), gte(L.createdAt, p.start), lt(L.createdAt, p.end))).groupBy(L.lostReason);
  return { period: p.label, steps, lost: Number(r.lost), lostBy: lostBy.map((x) => ({ reason: x.reason ?? "unknown", n: Number(x.n) })).sort((x, y) => y.n - x.n) };
}
