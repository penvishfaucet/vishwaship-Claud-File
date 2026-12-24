import "server-only";
import { and, desc, eq, gte, inArray, lt, lte, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { ROLE_PERMISSIONS, can, type StaffRole } from "@/server/auth/rbac";
import { CLOSED_STATUSES, CONNECTED_OUTCOMES, callOutcome } from "@/lib/crm";
import { SHOWN } from "@/server/crm/shown";

/**
 * Team Live (owner 2026-12-06): "I want to see my salesmen live — who is online, and if someone is not, call them;
 * how many calls, follow-ups, who they talked to and what was said."
 * The admin panel sends a heartbeat every minute while it is on screen (presence below). Everything else comes from the
 * CRM timeline (calls, WhatsApp, notes) that salesmen already fill in from "Aaj ka kaam".
 */
const IST = 5.5 * 3600_000;
export const istDay = (d = new Date()) => new Date(d.getTime() + IST).toISOString().slice(0, 10);
export const dayBounds = (day: string) => {
  const start = new Date(new Date(`${day}T00:00:00Z`).getTime() - IST);
  return { start, end: new Date(start.getTime() + 86400_000) };
};

export type Presence = "online" | "on_call" | "idle" | "offline";
export const PRESENCE_LABEL: Record<Presence, string> = { online: "🟢 Online", on_call: "📞 Call pe", idle: "🟡 Screen khula, kaam nahi", offline: "🔴 Offline" };

/**
 * Online: worked on the panel in the last 3 minutes. Call pe: logged a call in the last 15 minutes (the phone app hides
 * the browser during a call). Idle: panel open but no mouse / keyboard for 10+ minutes. Else offline.
 */
export function presenceOf(p: { lastSeenAt: Date | null; lastActiveAt: Date | null; lastCallAt?: Date | null }, now = new Date()): Presence {
  const ago = (d: Date | null | undefined) => (d ? now.getTime() - d.getTime() : Infinity);
  if (ago(p.lastActiveAt) <= 3 * 60_000) return "online";
  if (ago(p.lastCallAt) <= 15 * 60_000) return "on_call";
  if (ago(p.lastSeenAt) <= 3 * 60_000) return "idle";
  return "offline";
}

/** One heartbeat (every ~60 s while the panel is on screen). A minute counts as worked when the person was active. */
export async function recordHeartbeat(userId: string, a: { path: string; active: boolean }, now = new Date()) {
  const db = await getDb();
  const P = schema.staffPresence;
  const day = istDay(now);
  const path = a.path.slice(0, 200);
  await db.insert(P).values({ userId, day, firstSeenAt: now, lastSeenAt: now, lastActiveAt: a.active ? now : null, activeMinutes: a.active ? 1 : 0, lastPath: path })
    .onConflictDoUpdate({
      target: [P.userId, P.day],
      set: {
        lastSeenAt: now, lastPath: path,
        ...(a.active ? {
          lastActiveAt: now,
          // one minute per ~minute of work (several open tabs must not count twice)
          activeMinutes: sql`${P.activeMinutes} + case when ${P.lastActiveAt} is null or ${P.lastActiveAt} <= ${new Date(now.getTime() - 50_000)} then 1 else 0 end`,
        } : {}),
      },
    });
}

export const fmtMinutes = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`);

/** Staff who work CRM leads (everyone whose role has crm.read), with their mobile for the owner's Call button. */
async function crmStaff() {
  const db = await getDb();
  const roles = (Object.keys(ROLE_PERMISSIONS) as StaffRole[]).filter((r) => can(r, "crm.read"));
  return db.select({ id: schema.users.id, name: schema.users.name, mobile: schema.users.mobile, role: schema.users.staffRole }).from(schema.users)
    .where(and(eq(schema.users.kind, "staff"), eq(schema.users.active, true), inArray(schema.users.staffRole, roles)));
}

export type TeamRow = Awaited<ReturnType<typeof teamDay>>[number];

/** Everything the owner's Team Live page shows, for one IST day. */
export async function teamDay(day: string, now = new Date()) {
  const db = await getDb();
  const { start, end } = dayBounds(day);
  const staff = await crmStaff();
  if (!staff.length) return [];
  const ids = staff.map((s) => s.id);
  const A = schema.crmActivities, L = schema.crmLeads, P = schema.staffPresence;
  const pres = await db.select().from(P).where(and(eq(P.day, day), inArray(P.userId, ids)));
  const acts = await db.select({ by: A.byUserId, kind: A.kind, body: A.body, meta: A.meta, at: A.createdAt, leadId: A.leadId, lead: L.name, mobile: L.mobile })
    .from(A).innerJoin(L, eq(L.id, A.leadId))
    .where(and(inArray(A.byUserId, ids), gte(A.createdAt, start), lt(A.createdAt, end))).orderBy(desc(A.createdAt)).limit(3000);
  const open = await db.select({
    who: L.assignedTo,
    total: sql<number>`count(*)::int`,
    overdue: sql<number>`count(*) filter (where ${L.nextFollowUpAt} <= ${now})::int`,
    untouched: sql<number>`count(*) filter (where ${L.callAttempts} = 0 and ${L.status} = 'new' and ${L.nextFollowUpAt} is null)::int`,
  }).from(L).where(and(SHOWN, inArray(L.assignedTo, ids), notInArray(L.status, [...CLOSED_STATUSES]))).groupBy(L.assignedTo);
  const won = await db.select({ who: L.assignedTo, n: sql<number>`count(*)::int` }).from(L)
    .where(and(SHOWN, inArray(L.assignedTo, ids), eq(L.status, "signed_up"), gte(L.updatedAt, start), lte(L.updatedAt, end))).groupBy(L.assignedTo);

  return staff.map((s) => {
    const p = pres.find((x) => x.userId === s.id);
    const mine = acts.filter((a) => a.by === s.id);
    const calls = mine.filter((a) => a.kind === "call");
    const outcome = (a: (typeof mine)[number]) => String((a.meta as { outcome?: string } | null)?.outcome ?? "");
    const o = open.find((x) => x.who === s.id);
    const lastCallAt = calls[0]?.at ?? null;
    return {
      id: s.id, name: s.name, mobile: s.mobile, role: s.role,
      presence: day === istDay(now) ? presenceOf({ lastSeenAt: p?.lastSeenAt ?? null, lastActiveAt: p?.lastActiveAt ?? null, lastCallAt }, now) : ("offline" as Presence),
      firstSeenAt: p?.firstSeenAt ?? null, lastSeenAt: p?.lastSeenAt ?? null, activeMinutes: p?.activeMinutes ?? 0, lastPath: p?.lastPath ?? null,
      lastWorkAt: [p?.lastActiveAt, mine[0]?.at].filter(Boolean).sort((a, b) => b!.getTime() - a!.getTime())[0] ?? null,
      calls: calls.length,
      connected: calls.filter((a) => CONNECTED_OUTCOMES.includes(outcome(a))).length,
      interested: calls.filter((a) => outcome(a) === "interested").length,
      whatsapp: mine.filter((a) => a.kind === "whatsapp" || a.kind === "wa_out").length,
      notes: mine.filter((a) => a.kind === "note").length,
      leadsTouched: new Set(mine.map((a) => a.leadId)).size,
      openLeads: o?.total ?? 0, overdue: o?.overdue ?? 0, untouched: o?.untouched ?? 0,
      signedUp: won.find((x) => x.who === s.id)?.n ?? 0,
      timeline: mine.slice(0, 150).map((a) => ({
        at: a.at, leadId: a.leadId, lead: a.lead, mobile: a.mobile, kind: a.kind,
        what: a.kind === "call" ? `📞 ${callOutcome(outcome(a))?.label ?? "Call"}` : a.kind === "whatsapp" || a.kind === "wa_out" ? "💬 WhatsApp" : a.kind === "note" ? "📝 Note" : a.kind === "status" ? "🔁 Status" : a.kind === "follow_up" ? "⏰ Follow-up set" : a.kind === "assign" ? "👤 Assigned" : a.kind,
        body: (a.body ?? "").slice(0, 300),
      })),
    };
  }).sort((a, b) => ORDER[a.presence] - ORDER[b.presence] || b.calls - a.calls);
}
const ORDER: Record<Presence, number> = { online: 0, on_call: 1, idle: 2, offline: 3 };

/** The salesman's own line on "Aaj ka kaam": shown so they know the owner sees their work. */
export async function myPresenceToday(userId: string) {
  const db = await getDb();
  const [p] = await db.select().from(schema.staffPresence).where(and(eq(schema.staffPresence.userId, userId), eq(schema.staffPresence.day, istDay())));
  return { activeMinutes: p?.activeMinutes ?? 0, firstSeenAt: p?.firstSeenAt ?? null };
}
