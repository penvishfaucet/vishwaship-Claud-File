import "server-only";
import { and, eq, gte, inArray, lt, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { can, listScope, type TeamContext } from "../authz";

/**
 * Hiring Dashboard numbers. Counting rules (also printed under each tile and in docs/portal/phase-1-report.md):
 *  - Every number counts only records in the departments the viewer may see.
 *  - "Open positions"      = openings minus people joined, summed over vacancies that are open or paused.
 *  - "Active candidates"   = applications not yet finished (not joined, rejected or withdrawn).
 *  - "New this week"       = applications received in the last 7 days.
 *  - "Interviews this week"= interviews scheduled or moved, starting in the next 7 days.
 *  - "Offers waiting"      = offers sent and not yet answered; "Offers to approve" = offers submitted for approval.
 *  - "Documents to check"  = uploaded joining documents waiting for HR.
 *  - "Joining soon"        = people with a signed offer who are not active yet.
 *  - "Time to hire"        = average days from application to joining, for people who joined in the last 90 days.
 *  - Stage funnel          = current stage of each application (one application is counted once).
 */
const STAGES = ["received", "screening", "shortlisted", "info_requested", "on_hold", "interviewing", "selected", "rejected", "withdrawn"];
const FINISHED = ["rejected", "withdrawn"];

export async function hiringDashboard(ctx: TeamContext) {
  const scope = listScope(ctx, "hiring");
  const db = await getDb();
  const deps = scope.all ? null : scope.departmentIds;
  const empty = !scope.all && !scope.departmentIds.length;
  const inDep = <T extends { departmentId: unknown }>(t: T) => (deps ? inArray(t.departmentId as never, deps.length ? deps : ["-"]) : undefined);
  const now = new Date(), weekAgo = new Date(+now - 7 * 86_400_000), weekAhead = new Date(+now + 7 * 86_400_000);

  const vac = empty ? [] : await db.select().from(schema.vacancies).where(and(inArray(schema.vacancies.status, ["open", "paused"]), inDep(schema.vacancies)));
  const apps = empty ? [] : await db.select({ id: schema.applications.id, status: schema.applications.status, departmentId: schema.applications.departmentId, createdAt: schema.applications.createdAt }).from(schema.applications).where(inDep(schema.applications));
  const interviews = empty ? [] : await db.select({ id: schema.interviews.id }).from(schema.interviews).where(and(inArray(schema.interviews.status, ["scheduled", "rescheduled"]), gte(schema.interviews.startsAt, now), lt(schema.interviews.startsAt, weekAhead), inDep(schema.interviews)));
  const offers = empty ? [] : await db.select({ status: schema.offers.status, n: sql<number>`count(*)::int` }).from(schema.offers).where(inDep(schema.offers)).groupBy(schema.offers.status);
  const appIds = apps.map((a) => a.id);
  const kyc = appIds.length ? await db.select({ n: sql<number>`count(*)::int` }).from(schema.kycSubmissions).where(and(eq(schema.kycSubmissions.status, "submitted"), inArray(schema.kycSubmissions.applicationId, appIds))) : [{ n: 0 }];
  const signed = appIds.length ? await db.select({ applicationId: schema.signatures.applicationId }).from(schema.signatures).where(and(eq(schema.signatures.status, "signed"), inArray(schema.signatures.applicationId, appIds))) : [];
  const emps = appIds.length ? await db.select().from(schema.employees).where(inArray(schema.employees.applicationId, appIds)) : [];
  const activeApps = new Set(emps.filter((e) => e.status === "active").map((e) => e.applicationId));
  const joiningSoon = signed.filter((s) => !activeApps.has(s.applicationId) && !emps.some((e) => e.applicationId === s.applicationId && e.status === "no_show")).length;
  const recent = emps.filter((e) => e.status === "active" && e.joinedAt && +e.joinedAt > +now - 90 * 86_400_000);
  const days = recent.map((e) => { const a = apps.find((x) => x.id === e.applicationId); return a ? (+e.joinedAt! - +a.createdAt) / 86_400_000 : null; }).filter((d): d is number => d != null);

  const isOpen = (s: string, id?: string) => !FINISHED.includes(s) && !(id && activeApps.has(id));
  const byStage = new Map<string, number>();
  for (const a of apps) byStage.set(a.status, (byStage.get(a.status) ?? 0) + 1);
  const depRows = await db.select().from(schema.departments);
  const byDepartment = depRows.filter((d) => !deps || deps.includes(d.id)).map((d) => ({ id: d.id, name: d.name,
    open: vac.filter((v) => v.departmentId === d.id).reduce((n, v) => n + Math.max(0, v.openings - v.filled), 0), active: apps.filter((a) => a.departmentId === d.id && isOpen(a.status, a.id)).length }));
  const offerN = (s: string) => offers.find((o) => o.status === s)?.n ?? 0;
  return {
    canSeeOffers: can(ctx, "offer", "view"),
    tiles: {
      openPositions: vac.reduce((n, v) => n + Math.max(0, v.openings - v.filled), 0),
      activeCandidates: apps.filter((a) => isOpen(a.status, a.id)).length,
      newThisWeek: apps.filter((a) => a.createdAt >= weekAgo).length,
      interviewsThisWeek: interviews.length,
      offersWaiting: offerN("sent"), offersToApprove: offerN("pending_approval"),
      documentsToCheck: kyc[0]?.n ?? 0, joiningSoon,
      timeToHireDays: days.length ? Math.round(days.reduce((a, b) => a + b, 0) / days.length) : null,
    },
    funnel: STAGES.filter((s) => byStage.has(s)).map((s) => ({ status: s, n: byStage.get(s)! })),
    byDepartment,
  };
}
