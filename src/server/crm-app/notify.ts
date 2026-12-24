import "server-only";
import { and, desc, eq, gt, gte, inArray, isNull, lt, lte, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { type Actor, namesOf, salesPeople } from "@/server/sales360/core";
import { OPEN_STAGES } from "@/lib/sales360";
import { type NotifyCategory, isNotifyCategory, inBusinessHours } from "@/lib/crm-app";
import { crmAppSettings, rupees } from "./base";
import { SHOWN } from "@/server/crm/shown";

/**
 * CRM app notifications: one row per person in crm_notifications (the bell), sent as a push notification to the
 * person's signed-in CRM app / browser. The push tag is "crm:<category>:<id>": the Android app shows each category on
 * its own notification channel (own sound), and the open app plays the category's sound.
 * dedupe_key makes every notification idempotent (a sweep that runs twice never notifies twice).
 */
export async function notify(userIds: string[], category: NotifyCategory, title: string, body: string, href: string, dedupeKey: string) {
  const db = await getDb();
  const want = [...new Set(userIds.filter(Boolean))];
  const made: Array<{ id: string; userId: string }> = [];
  for (const userId of want) {
    const id = newId("cnt");
    const r = await db.insert(schema.crmNotifications).values({ id, userId, category, title: title.slice(0, 120), body: body.slice(0, 300), href: href.slice(0, 300), dedupeKey: `${dedupeKey}:${userId}`.slice(0, 200) })
      .onConflictDoNothing().returning({ id: schema.crmNotifications.id });
    if (r.length) made.push({ id, userId });
  }
  if (made.length) await pushOut(made.map((m) => m.userId), { title, body, url: href, tag: `crm:${category}:${made[0].id}` }, made.map((m) => m.id)).catch((e) => console.error("[crm push]", (e as Error).message));
  return made.length;
}

async function pushOut(userIds: string[], msg: { title: string; body: string; url: string; tag: string }, ids: string[]) {
  const db = await getDb();
  const { sendToSubscriptions } = await import("@/server/push/web-push");
  const w = schema.webPushSubscriptions;
  const subs = await db.select({ id: w.id, userId: w.userId, endpoint: w.endpoint, p256dh: w.p256dh, auth: w.auth }).from(w)
    .innerJoin(schema.sessions, eq(schema.sessions.id, w.sessionId)).innerJoin(schema.users, eq(schema.users.id, w.userId))
    .where(and(eq(w.kind, "staff"), inArray(w.userId, userIds), isNull(w.revokedAt), isNull(schema.sessions.revokedAt), gt(schema.sessions.expiresAt, new Date()), eq(schema.users.active, true)));
  if (subs.length) await sendToSubscriptions(subs, msg);
  await db.update(schema.crmNotifications).set({ pushedAt: new Date() }).where(inArray(schema.crmNotifications.id, ids));
}

export async function bell(a: Actor, opts: { category?: string; unread?: boolean; limit?: number } = {}) {
  const db = await getDb();
  const N = schema.crmNotifications;
  const rows = await db.select().from(N).where(and(eq(N.userId, a.userId), opts.category && isNotifyCategory(opts.category) ? eq(N.category, opts.category) : undefined, opts.unread ? isNull(N.readAt) : undefined))
    .orderBy(desc(N.createdAt)).limit(Math.min(200, opts.limit ?? 60));
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(N).where(and(eq(N.userId, a.userId), isNull(N.readAt)));
  return { rows, unread: Number(n) };
}
export async function unreadCount(userId: string) {
  const db = await getDb();
  const N = schema.crmNotifications;
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(N).where(and(eq(N.userId, userId), isNull(N.readAt)));
  return Number(n);
}
export async function markRead(a: Actor, id: string | "all") {
  const db = await getDb();
  const N = schema.crmNotifications;
  await db.update(N).set({ readAt: new Date() }).where(and(eq(N.userId, a.userId), isNull(N.readAt), id === "all" ? undefined : eq(N.id, id)));
}

async function managers() {
  return (await salesPeople()).filter((p) => p.isManager).map((p) => p.id);
}
async function owners() {
  const db = await getDb();
  return (await db.select({ id: schema.users.id }).from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.active, true), eq(schema.users.staffRole, "owner")))).map((u) => u.id);
}

/**
 * Every minute (job worker): turns new CRM records into notifications. Windows overlap (15 min look-back) and the
 * dedupe keys stop repeats. High volume is grouped: more than 3 of a kind for one person = one summary.
 */
export async function sweepNotifications(now = new Date()) {
  const db = await getDb();
  const L = schema.crmLeads, A = schema.crmActivities;
  const since = new Date(now.getTime() - 15 * 60_000);
  const st = await crmAppSettings();
  const mgrs = await managers();
  const slot = Math.floor(now.getTime() / (10 * 60_000));
  let sent = 0;

  // 1. new leads → managers (grouped)
  const fresh = await db.select({ id: L.id, name: L.name, company: L.company, no: L.leadNo, source: L.source, assignedTo: L.assignedTo }).from(L).where(and(SHOWN, gte(L.createdAt, since))).orderBy(desc(L.createdAt)).limit(200);
  const unassignedFresh = fresh.filter((l) => !l.assignedTo);
  if (unassignedFresh.length > 3) sent += await notify(mgrs, "new_lead", `${unassignedFresh.length} new leads waiting`, "Assign them to a salesperson", "/crm/leads/?view=unassigned", `newlead-batch:${slot}`);
  else for (const l of unassignedFresh) sent += await notify(mgrs, "new_lead", "New lead", `#VS-${l.no} ${l.company || l.name} (${l.source})`, `/crm/lead/${l.id}/`, `newlead:${l.id}`);

  // 2. assignments → the new owner (grouped per person)
  const asg = await db.select({ id: schema.crmLeadAssignments.id, to: schema.crmLeadAssignments.toUserId, by: schema.crmLeadAssignments.byUserId, leadId: schema.crmLeadAssignments.leadId })
    .from(schema.crmLeadAssignments).where(gte(schema.crmLeadAssignments.createdAt, since)).limit(20000);
  const perUser = new Map<string, typeof asg>();
  for (const x of asg) if (x.to && x.to !== x.by) perUser.set(x.to, [...(perUser.get(x.to) ?? []), x]);
  for (const [u, list] of perUser) {
    if (list.length > 3) sent += await notify([u], "assigned", `${list.length} leads assigned to you`, "Open Start My Work to begin", "/crm/work/", `assign-batch:${u}:${slot}`);
    else for (const x of list) {
      const [l] = await db.select({ name: L.name, company: L.company, no: L.leadNo }).from(L).where(eq(L.id, x.leadId));
      sent += await notify([u], "assigned", "New lead assigned to you", `#VS-${l?.no} ${l?.company || l?.name}`, `/crm/lead/${x.leadId}/`, `assign:${x.id}`);
    }
  }

  // 3. incoming WhatsApp → the owner of the lead (managers when nobody owns it)
  const wa = await db.select({ id: A.id, leadId: A.leadId, body: A.body, owner: L.assignedTo, name: L.name, company: L.company }).from(A).innerJoin(L, eq(L.id, A.leadId))
    .where(and(eq(A.kind, "wa_in"), gte(A.createdAt, since))).orderBy(desc(A.createdAt)).limit(300);
  for (const m of wa) sent += await notify(m.owner ? [m.owner] : mgrs, "whatsapp", `WhatsApp: ${m.company || m.name}`, (m.body ?? "New message").slice(0, 140), `/crm/chat/${m.leadId}/`, `wa:${m.id}`);

  // 4. follow-ups: reminder 10 min before, overdue at +15 min (owner), manager at escManagerMin, owner at escAdminMin
  const soon = await db.select({ id: L.id, at: L.nextFollowUpAt, owner: L.assignedTo, name: L.name, company: L.company, no: L.leadNo }).from(L)
    .where(and(SHOWN, inArray(L.stage, OPEN_STAGES), gte(L.nextFollowUpAt, now), lte(L.nextFollowUpAt, new Date(now.getTime() + 10 * 60_000)))).limit(500);
  for (const l of soon) if (l.owner) sent += await notify([l.owner], "followup", "Follow-up in 10 minutes", `#VS-${l.no} ${l.company || l.name}`, `/crm/lead/${l.id}/`, `fu-soon:${l.id}:${l.at!.getTime()}`);
  if (inBusinessHours(now, st)) {
    const late = await db.select({ id: L.id, at: L.nextFollowUpAt, owner: L.assignedTo, name: L.name, company: L.company, no: L.leadNo, q: L.quality }).from(L)
      .where(and(SHOWN, inArray(L.stage, OPEN_STAGES), lte(L.nextFollowUpAt, new Date(now.getTime() - 15 * 60_000)), gte(L.nextFollowUpAt, new Date(now.getTime() - 7 * 86400_000)))).limit(2000);
    const names = await namesOf(late.map((l) => l.owner));
    const ownerIds = await owners();
    const lvl2: typeof late = [], lvl3: typeof late = [];
    for (const l of late) {
      const min = (now.getTime() - l.at!.getTime()) / 60_000;
      if (l.owner) sent += await notify([l.owner], "overdue", "Follow-up overdue", `#VS-${l.no} ${l.company || l.name}`, `/crm/lead/${l.id}/`, `fu-late:${l.id}:${l.at!.getTime()}`);
      if (min >= st.escAdminMin || (l.q === "hot" && min >= st.escManagerMin)) lvl3.push(l);
      else if (min >= st.escManagerMin) lvl2.push(l);
    }
    const esc = async (who: string[], list: typeof late, level: number) => {
      if (!list.length) return 0;
      const key = `esc${level}:${list.map((l) => `${l.id}${l.at!.getTime()}`).sort().join(",").slice(0, 120)}`;
      const lines = list.slice(0, 3).map((l) => `#VS-${l.no} ${l.company || l.name} (${l.owner ? names.get(l.owner) : "no owner"})`).join(", ");
      return notify(who, "escalation", `${list.length} follow-up${list.length > 1 ? "s" : ""} overdue — level ${level}`, lines, "/crm/negligence/?action=followup", `${key}:${Math.floor(now.getTime() / 3600_000)}`);
    };
    sent += await esc(mgrs, lvl2, 2);
    sent += await esc([...new Set([...mgrs, ...ownerIds])], lvl3, 3);
  }

  // 5. meetings 15 min ahead
  const E = schema.crmEvents;
  const meets = await db.select().from(E).where(and(eq(E.status, "planned"), gte(E.startsAt, now), lte(E.startsAt, new Date(now.getTime() + 15 * 60_000)))).limit(200);
  for (const m of meets) sent += await notify([m.userId], "meeting", "Meeting in 15 minutes", m.title, m.leadId ? `/crm/lead/${m.leadId}/` : "/crm/meetings/", `meet:${m.id}:${m.startsAt.getTime()}`);

  // 6. commitments 30 min ahead / overdue
  const C = schema.crmCommitments;
  const due = await db.select().from(C).where(and(eq(C.status, "open"), lte(C.dueAt, new Date(now.getTime() + 30 * 60_000)), gte(C.dueAt, new Date(now.getTime() - 86400_000)))).limit(500);
  for (const c of due) {
    const over = c.dueAt <= now;
    sent += await notify([c.userId], over ? "overdue" : "followup", over ? "Promise to customer is overdue" : "Promise due in 30 minutes", c.details, `/crm/lead/${c.leadId}/`, `commit:${c.id}:${over ? "late" : "soon"}`);
  }

  // 7. recharges and conversions of CRM leads → the owner of the lead + managers
  const R = schema.recharges;
  const rech = await db.select({ id: R.id, paise: R.amountPaise, orgId: R.orgId, leadId: L.id, owner: L.assignedTo, name: L.name, company: L.company }).from(R)
    .innerJoin(L, eq(L.orgId, R.orgId)).where(and(eq(R.status, "credited"), ne(R.method, "demo"), gte(R.updatedAt, since))).limit(300);
  for (const r of rech) sent += await notify([...(r.owner ? [r.owner] : []), ...mgrs], "recharge", `Recharge ${rupees(Number(r.paise))}`, `${r.company || r.name} recharged the wallet`, `/crm/lead/${r.leadId}/`, `rech:${r.id}`);
  const conv = await db.select({ id: L.id, owner: L.assignedTo, name: L.name, company: L.company, paise: L.firstRechargePaise }).from(L).where(and(SHOWN, eq(L.stage, "converted"), gte(L.stageChangedAt, since))).limit(200);
  for (const c of conv) sent += await notify([...(c.owner ? [c.owner] : []), ...mgrs], "conversion", "Customer converted 🎉", `${c.company || c.name} — first recharge ${rupees(Number(c.paise ?? 0))} · Next action: help with the first shipment booking`, `/crm/lead/${c.id}/`, `conv:${c.id}`);

  // 8. old read notifications: keep 60 days
  if (now.getUTCMinutes() === 7) await db.delete(schema.crmNotifications).where(and(lt(schema.crmNotifications.createdAt, new Date(now.getTime() - 60 * 86400_000))));
  return sent;
}
