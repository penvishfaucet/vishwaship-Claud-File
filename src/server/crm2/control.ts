import "server-only";
import { and, eq, gte, inArray, isNotNull, lt, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { type Actor, S360Error, isMgr, namesOf, salesPeople } from "@/server/sales360/core";
import { CONNECTED_OUTCOMES, SOURCE_LABEL } from "@/lib/crm";
import { periodRange } from "@/lib/crm-app";
import { BUSINESS_TYPES } from "@/lib/sales360-class";
import { OPEN_STAGES } from "@/lib/sales360";
import { istDayKey, istDayStart, lifeLabel } from "@/lib/crm2";
import { listCounts } from "./lists";
import { crm2Settings } from "./settings";
import { syncHealth } from "./sync";
import { SHOWN } from "@/server/crm/shown";

/** Sales control (owner and managers): what needs attention, who is working, and the conversion funnel. Counts come from records only. */
const L = schema.crmLeads;
const needMgr = (a: Actor) => { if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can open this", "forbidden"); };
const list = (k: string) => `/admin/sales360/leads/?list=${k}`;
export type Alert = { key: string; label: string; hint: string; n: number; href: string; tone: "red" | "orange" };

export async function control(a: Actor, now = new Date()) {
  needMgr(a);
  const s = await crm2Settings();
  const db = await getDb();
  const A = schema.crmActivities, P = schema.staffPresence;
  const today = istDayStart(now);
  const people = await salesPeople();
  const ids = people.map((p) => p.id);
  const none = ids.length ? ids : [""];
  const connected = sql.join(CONNECTED_OUTCOMES.map((o) => sql`${o}`), sql`, `);
  const nOf = (kind: string) => sql<number>`count(*) filter (where ${A.kind} = ${kind})::int`;
  const [counts, own, acts, pres, sess, health, reps] = await Promise.all([
    listCounts(a, { s }, now),
    db.select({
      u: L.assignedTo, open: sql<number>`count(*) filter (where ${inArray(L.stage, OPEN_STAGES)})::int`, fresh: sql<number>`count(*) filter (where ${L.life} = 'new')::int`,
      overdue: sql<number>`count(*) filter (where ${L.stage} <> 'closed' and ${L.nextFollowUpAt} < ${now})::int`, recharged: sql<number>`count(*) filter (where ${L.stage} = 'converted')::int`,
      booked: sql<number>`count(*) filter (where ${L.firstShipmentAt} is not null)::int`, conv: sql<number>`count(*) filter (where ${L.convertedAt} >= ${today})::int`,
      first: sql<number>`count(*) filter (where ${L.life} = 'first_booking')::int`,
    }).from(L).where(and(SHOWN, inArray(L.assignedTo, none))).groupBy(L.assignedTo),
    db.select({
      u: A.byUserId, leads: sql<number>`count(distinct ${A.leadId}) filter (where ${A.kind} in ('call', 'whatsapp', 'wa_out', 'note', 'follow_up'))::int`, calls: nOf("call"), wa: sql<number>`count(*) filter (where ${A.kind} in ('whatsapp', 'wa_out'))::int`,
      connected: sql<number>`count(*) filter (where ${A.kind} = 'call' and ${A.meta}->>'outcome' in (${connected}))::int`, skips: nOf("work_skip"),
    }).from(A).where(and(inArray(A.byUserId, none), gte(A.createdAt, today))).groupBy(A.byUserId),
    db.select().from(P).where(and(inArray(P.userId, none), eq(P.day, istDayKey(now)))),
    db.select().from(schema.crmWorkSessions).where(and(inArray(schema.crmWorkSessions.userId, none), eq(schema.crmWorkSessions.day, istDayKey(now)))),
    syncHealth(), db.select({ u: schema.salesReps.userId, team: schema.salesReps.team }).from(schema.salesReps),
  ]);
  const rows = people.map((p) => {
    const o = own.find((x) => x.u === p.id), t = acts.find((x) => x.u === p.id), pr = pres.find((x) => x.userId === p.id), w = sess.filter((x) => x.userId === p.id).sort((x, y) => +y.startedAt - +x.startedAt)[0];
    const n = (v: unknown) => Number(v ?? 0);
    return {
      id: p.id, name: p.name, isManager: p.isManager, team: reps.find((r) => r.u === p.id)?.team ?? "", assigned: n(o?.open), fresh: n(o?.fresh), overdue: n(o?.overdue), recharged: n(o?.recharged), booked: n(o?.booked), firstBooking: n(o?.first), convertedToday: n(o?.conv),
      processed: n(t?.leads), calls: n(t?.calls), connected: n(t?.connected), whatsapp: n(t?.wa), skips: n(t?.skips),
      login: pr?.firstSeenAt ?? null, seen: pr?.lastSeenAt ?? null, logout: pr?.lastLogoutAt ?? null, activeMin: pr?.activeMinutes ?? 0, work: w ? w.status : "not_started",
    };
  }).filter((r) => !r.isManager || r.assigned || r.processed || r.recharged);
  const al = s.alerts;
  const hrs = (h: number) => (h % 24 === 0 && h >= 24 ? `${h / 24} day${h > 24 ? "s" : ""}` : `${h} h`);
  const alerts: Alert[] = ([
    ["late_unassigned", "Leads without a salesperson", `Waiting more than ${al.unassignedMinutes} min`, "red"], ["left_staff", "Leads of people who left", "Their login is switched off: transfer these leads", "red"],
    ["late_first", "First response overdue", "Nobody has called or messaged", "red"], ["overdue", "Follow-ups overdue", "Their time has passed", "red"], ["no_next", "No next action", "Open leads without a planned step", "orange"],
    ["review", "Cold leads to review", `${s.maxAttempts} or more calls in a row not answered`, "orange"], ["late_kyc", "Registered, KYC not done", `More than ${hrs(al.kycHours)}`, "orange"],
    ["late_recharge", "KYC approved, no recharge", `More than ${hrs(al.rechargeHours)}`, "orange"], ["late_booking", "Recharged, first booking pending", `More than ${hrs(al.bookingHours)}`, "red"], ["inactive", "Customers who stopped shipping", `No shipment for ${s.inactiveDays} days`, "orange"],
  ] as const).map(([key, label, hint, tone]) => ({ key, label, hint, n: counts[key] ?? 0, href: list(key), tone }));
  for (const r of rows) {
    if (r.skips > al.skipsPerDay) alerts.push({ key: `skip:${r.id}`, label: `${r.name} skipped ${r.skips} customers today`, hint: "Read the reasons on the timeline", n: r.skips, href: `/admin/sales360/crm/timeline/?user=${r.id}`, tone: "orange" });
    if (r.overdue > al.overduePerPerson) alerts.push({ key: `late:${r.id}`, label: `${r.name} has ${r.overdue} overdue follow-ups`, hint: "Talk to the person or transfer leads", n: r.overdue, href: `${list("overdue")}&owner=${r.id}`, tone: "red" });
  }
  // never ran yet (just updated) is not an alarm; an old or failed run is
  const stopped = !!health.okAt && now.getTime() - Date.parse(health.okAt) > 30 * 60_000;
  if (stopped || health.error) alerts.unshift({ key: "sync", label: "Customer status update has stopped", hint: "KYC, recharge and booking steps may be old. Tell the technical team", n: 1, href: "/admin/sales360/control/", tone: "red" });
  const cards = ([["unassigned", "Unassigned"], ["new", "New, not contacted"], ["potential", "Potential"], ["account_pending", lifeLabel("account_pending", s.labels)], ["kyc_pending", "KYC pending"], ["kyc_review", lifeLabel("kyc_review", s.labels)],
    ["recharge_pending", lifeLabel("recharge_pending", s.labels)], ["first_booking", lifeLabel("first_booking", s.labels)], ["active", "Active customers"]] as const).map(([key, label]) => ({ key, label, n: counts[key] ?? 0, href: list(key) }));
  return { cards, alerts: alerts.filter((x) => x.n > 0), rows, syncAt: health.okAt };
}
export type ControlData = Awaited<ReturnType<typeof control>>;

// ---------------- funnel ----------------
export const FUNNEL_BY = [{ key: "all", label: "Total" }, { key: "person", label: "Salesperson" }, { key: "team", label: "Team" }, { key: "source", label: "Source" }, { key: "campaign", label: "Campaign" }, { key: "business", label: "Business type" }] as const;
export const FUNNEL_STEPS = ["Total", "Assigned", "Contacted", "Interested", "Accounts", "KYC approved", "First recharge", "First shipment", "Active"] as const;
/** Leads received in the period and how far each has come until today. Executives see their own leads only. */
export async function funnelBy(a: Actor, by: string, period: string, from?: string, to?: string, now = new Date()) {
  if (a.s360 === "finance" && by === "person") by = "all";
  const key = FUNNEL_BY.some((x) => x.key === by) ? by : "all";
  const p = periodRange(period, now, from, to);
  const R = schema.salesReps;
  const group = { all: sql<string>`'all'`, person: sql<string>`coalesce(${L.assignedTo}, '')`, team: sql<string>`coalesce(${R.team}, '')`, source: sql<string>`${L.source}`, campaign: sql<string>`coalesce(${L.campaign}, '')`, business: sql<string>`coalesce(${L.businessType}, '')` }[key as "all"];
  const n = (c: ReturnType<typeof sql>) => sql<number>`count(*) filter (where ${c})::int`;
  const kyc = sql`exists (select 1 from orgs o where o.id = ${L.orgId} and o.kyc_status = 'approved')`;
  const db = await getDb();
  const rows = await db.select({
    g: group, total: sql<number>`count(*)::int`, assigned: n(sql`${L.assignedTo} is not null`), contacted: n(sql`${L.firstContactAt} is not null`),
    interested: n(sql`(${L.stage} in ('potential', 'interested', 'recharge_pending', 'converted') or ${L.orgId} is not null or ${L.signupLinkAt} is not null)`), accounts: n(sql`${L.orgId} is not null`), kyc: n(kyc),
    recharge: n(sql`${L.convertedAt} is not null`), shipment: n(sql`${L.firstShipmentAt} is not null`), active: n(sql`${L.life} in ('active', 'reactivated')`),
  }).from(L).leftJoin(R, eq(R.userId, L.assignedTo)).where(and(SHOWN, a.s360 === "executive" ? eq(L.assignedTo, a.userId) : undefined, gte(L.createdAt, p.start), lt(L.createdAt, p.end))).groupBy(sql`1`).orderBy(sql`2 desc`).limit(200);
  const names = key === "person" ? await namesOf(rows.map((r) => r.g)) : new Map<string, string>();
  const label = (g: string) => key === "all" ? "All leads" : key === "person" ? (g ? names.get(g) ?? "Staff" : "Unassigned") : key === "source" ? SOURCE_LABEL[g] ?? g : key === "business" ? BUSINESS_TYPES.find((b) => b.key === g)?.label ?? "Not known" : g || (key === "team" ? "No team" : "No campaign");
  return { by: key, period: p.label, steps: [...FUNNEL_STEPS], rows: rows.map((r) => ({ label: label(r.g), v: [r.total, r.assigned, r.contacted, r.interested, r.accounts, r.kyc, r.recharge, r.shipment, r.active].map(Number) })) };
}
export type FunnelData = Awaited<ReturnType<typeof funnelBy>>;

/** Team name of a salesperson, for reports. */
export async function setTeam(a: Actor, userId: string, team: string) {
  needMgr(a);
  if (!(await salesPeople()).some((p) => p.id === userId)) throw new S360Error("Staff member not found", "not_found");
  const db = await getDb();
  const t = team.trim().slice(0, 40) || null;
  await db.insert(schema.salesReps).values({ userId, team: t }).onConflictDoUpdate({ target: schema.salesReps.userId, set: { team: t, updatedAt: new Date() } });
}
/** Salespeople whose login is off but who still own open leads or customers (Sales team page). */
export async function leftStaff(a: Actor) {
  needMgr(a);
  const db = await getDb();
  const U = schema.users;
  const r = await db.select({ id: U.id, name: U.name, n: sql<number>`count(*)::int` }).from(L).innerJoin(U, eq(U.id, L.assignedTo)).where(and(SHOWN, isNotNull(L.assignedTo), eq(U.active, false), sql`${L.stage} <> 'closed'`)).groupBy(U.id, U.name);
  return r.map((x) => ({ ...x, n: Number(x.n) }));
}
