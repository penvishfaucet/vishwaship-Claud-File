import "server-only";
import { and, asc, eq, gte, inArray, isNotNull, isNull, lt, lte, type SQL } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { type EventKind, EVENT_KINDS, REMINDER_MIN, isEventKind, weekStartIst } from "@/lib/sales360-quote";
import { OPEN_STAGES } from "@/lib/sales360";
import { type Actor, S360Error, isMgr, leadFor, namesOf, salesPeople } from "./core";
import { SHOWN } from "@/server/crm/shown";

/**
 * Sales360 → Calendar (design p.9): a week of calls, meetings, demos and visits (crm_events) plus every lead's next
 * follow-up (crm_leads.next_follow_up_at, set from the lead workspace). Each person gets an email 30 minutes before
 * their own planned event. Executives see and plan their own; managers see the team and can plan for anyone.
 */
export async function scheduleEvent(a: Actor, input: { leadId?: string | null; kind: string; title?: string; startsAt: Date; minutes?: number; userId?: string | null; note?: string }) {
  if (a.s360 === "finance") throw new S360Error("Finance cannot plan sales events", "forbidden");
  if (!isEventKind(input.kind)) throw new S360Error("Pick call, meeting, demo or visit");
  if (isNaN(input.startsAt.getTime())) throw new S360Error("Pick the date and time");
  if (input.startsAt.getTime() < Date.now() - 3600_000) throw new S360Error("That time has already passed");
  const owner = input.userId && input.userId !== a.userId ? input.userId : a.userId;
  if (owner !== a.userId) {
    if (!isMgr(a)) throw new S360Error("You can plan only your own calendar", "forbidden");
    if (!(await salesPeople()).some((p) => p.id === owner)) throw new S360Error("Pick a staff member with CRM access");
  }
  const lead = input.leadId ? await leadFor(a, input.leadId) : null;
  const minutes = Math.max(5, Math.min(8 * 60, Math.round(input.minutes ?? 30)));
  const kindLabel = EVENT_KINDS.find((k) => k.key === input.kind)!.label;
  const title = (input.title?.trim() || `${kindLabel}${lead ? ` — ${lead.company || lead.name}` : ""}`).slice(0, 120);
  const db = await getDb();
  const id = newId("cev");
  await db.insert(schema.crmEvents).values({ id, leadId: lead?.id ?? null, userId: owner, kind: input.kind, title, startsAt: input.startsAt, endsAt: new Date(input.startsAt.getTime() + minutes * 60_000), note: input.note?.trim().slice(0, 1000) || null, createdBy: a.userId });
  if (lead) {
    const { istShort } = await import("@/lib/crm");
    await db.insert(schema.crmActivities).values({ id: newId("cra"), leadId: lead.id, kind: "note", body: `${kindLabel} planned for ${istShort(input.startsAt)} IST: ${title}`, byUserId: a.userId, meta: { event: id } });
  }
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.event_create", targetType: "crm_event", targetId: id, details: { leadId: lead?.id ?? null, kind: input.kind, owner, startsAt: input.startsAt.toISOString() } });
  return id;
}

export async function setEventStatus(a: Actor, id: string, status: "done" | "cancelled") {
  const db = await getDb();
  const [e] = await db.select().from(schema.crmEvents).where(eq(schema.crmEvents.id, id));
  if (!e || (e.userId !== a.userId && !isMgr(a))) throw new S360Error("Event not found", "not_found");
  if (e.status !== "planned") throw new S360Error("Already closed", "conflict");
  await db.update(schema.crmEvents).set({ status, updatedAt: new Date() }).where(eq(schema.crmEvents.id, id));
  if (e.leadId) await db.insert(schema.crmActivities).values({ id: newId("cra"), leadId: e.leadId, kind: "note", body: `${e.title} — ${status === "done" ? "done" : "cancelled"}`, byUserId: a.userId, meta: { event: id } });
}

export type CalItem = { id: string; kind: EventKind | "followup"; title: string; at: Date; end: Date | null; status: string; leadId: string | null; userId: string | null; who: string; late: boolean };

/** One week (Monday IST) for the caller (or one person / everyone for managers). */
export async function week(a: Actor, startIso?: string, person?: string, now = new Date()) {
  const start = weekStartIst(startIso ?? now);
  const end = new Date(start.getTime() + 7 * 86400_000);
  const who = isMgr(a) ? (person && person !== "all" ? person : null) : a.userId;
  const db = await getDb();
  const E = schema.crmEvents, L = schema.crmLeads;
  const ce: Array<SQL | undefined> = [gte(E.startsAt, start), lt(E.startsAt, end), inArray(E.status, ["planned", "done"])];
  if (who) ce.push(eq(E.userId, who));
  const events = await db.select().from(E).where(and(...ce)).orderBy(asc(E.startsAt));
  const cl: Array<SQL | undefined> = [isNotNull(L.nextFollowUpAt), gte(L.nextFollowUpAt, start), lt(L.nextFollowUpAt, end), inArray(L.stage, OPEN_STAGES)];
  if (who) cl.push(eq(L.assignedTo, who));
  const fus = await db.select({ id: L.id, name: L.name, company: L.company, at: L.nextFollowUpAt, owner: L.assignedTo }).from(L).where(and(SHOWN, ...cl)).orderBy(asc(L.nextFollowUpAt)).limit(500);
  const names = await namesOf([...events.map((e) => e.userId), ...fus.map((f) => f.owner)]);
  const items: CalItem[] = [
    ...events.map((e) => ({ id: e.id, kind: e.kind as EventKind, title: e.title, at: e.startsAt, end: e.endsAt, status: e.status, leadId: e.leadId, userId: e.userId, who: names.get(e.userId) ?? "", late: e.status === "planned" && e.startsAt < now })),
    ...fus.map((f) => ({ id: `fu-${f.id}`, kind: "followup" as const, title: `Follow-up — ${f.company || f.name}`, at: f.at!, end: null, status: "planned", leadId: f.id, userId: f.owner, who: f.owner ? names.get(f.owner) ?? "" : "Unassigned", late: f.at! < now })),
  ].sort((x, y) => x.at.getTime() - y.at.getTime());
  return { start, end, items };
}

/** Every 5 minutes: planned events starting in the next 30 minutes → one email to their person. */
export async function sweepReminders(now = new Date()) {
  const db = await getDb();
  const E = schema.crmEvents;
  const due = await db.select().from(E).where(and(eq(E.status, "planned"), isNull(E.remindedAt), gte(E.startsAt, now), lte(E.startsAt, new Date(now.getTime() + REMINDER_MIN * 60_000)))).limit(200);
  if (!due.length) return 0;
  const people = await salesPeople();
  const { sendEmail } = await import("@/server/email/service");
  const { istShort } = await import("@/lib/crm");
  const base = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
  let n = 0;
  for (const e of due) {
    const claimed = await db.update(E).set({ remindedAt: now }).where(and(eq(E.id, e.id), isNull(E.remindedAt))).returning({ id: E.id });
    if (!claimed.length) continue;
    const p = people.find((x) => x.id === e.userId);
    if (!p?.email) continue;
    await sendEmail({ event: "crm_lead_alert", to: p.email, toKind: "client", dedupeKey: `s360-event:${e.id}`,
      vars: { staff_name: p.name.split(" ")[0] || "there", count: "1", lead_list: `Starting ${istShort(e.startsAt)} IST: ${e.title}${e.note ? `\n${e.note}` : ""}`, link: e.leadId ? `${base}/admin/sales360/lead/${e.leadId}/` : `${base}/admin/sales360/calendar/` } }).catch(() => null);
    n++;
  }
  return n;
}
