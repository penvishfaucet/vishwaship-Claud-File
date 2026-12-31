import "server-only";
import { and, asc, desc, eq, inArray, isNull, lt, notInArray, or, sql, type SQL } from "drizzle-orm";
import { audit } from "@/server/audit";
import type { StaffRole } from "@/server/auth/rbac";
import { getDb, schema } from "@/server/db/client";
import { SUPPORT_BOXES, type SupportBox, type TeamBox, boxByRules, isSupportBox, isTeamBox } from "@/lib/support-boxes";
import { openCalls } from "@/server/owner-promise";
import { ticketStates } from "./state";

/**
 * Support boxes on the server: which box a ticket is in (tickets.box, box_by = rule | ai | staff) and who works each box.
 *  - boxTicket / boxNew: word rules, at once. setBox(…, "ai"): the AI that reads the message. moveTicket: a person, final.
 *  - People of a box (settings key "support_boxes") share its open tickets: a new one goes to whoever has the fewest.
 *  - A salesman has no ticket permission. Given a box he sees and answers only that box and the tickets given to him.
 */
const T = schema.tickets, M = schema.ticketMessages;
const KEY = "support_boxes";
const DONE = ["resolved", "closed"];
export type BoxPeople = Partial<Record<TeamBox, string[]>>;
type Row = typeof T.$inferSelect;

export async function boxPeople(): Promise<BoxPeople> {
  const db = await getDb();
  const [r] = await db.select({ v: schema.pricingSettings.value }).from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY));
  const out: BoxPeople = {};
  for (const [k, v] of Object.entries((r?.v as Record<string, unknown>) ?? {})) if (isTeamBox(k) && Array.isArray(v)) out[k] = v.filter((x): x is string => typeof x === "string");
  return out;
}
export async function activeStaff() {
  const db = await getDb();
  return db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(and(eq(schema.users.kind, "staff"), eq(schema.users.active, true))).orderBy(asc(schema.users.name));
}

/** The person of the box with the fewest open tickets. */
async function pickPerson(ids: string[]): Promise<string | null> {
  if (!ids.length) return null;
  const db = await getDb();
  const live = (await db.select({ id: schema.users.id }).from(schema.users).where(and(inArray(schema.users.id, ids), eq(schema.users.kind, "staff"), eq(schema.users.active, true)))).map((u) => u.id);
  if (!live.length) return null;
  const load = await db.select({ id: T.assignedTo, n: sql<number>`count(*)::int` }).from(T).where(and(inArray(T.assignedTo, live), notInArray(T.status, DONE))).groupBy(T.assignedTo);
  const n = (id: string) => Number(load.find((l) => l.id === id)?.n ?? 0);
  return ids.filter((x) => live.includes(x)).sort((a, b) => n(a) - n(b))[0];
}

/** Put a ticket in a box and give it to that box's team. What a person chose stays, unless a person changes it. */
export async function setBox(ticketId: string, box: SupportBox, by: "rule" | "ai" | "staff"): Promise<boolean> {
  const db = await getDb();
  const [t] = await db.select({ box: T.box, boxBy: T.boxBy, assignedTo: T.assignedTo, status: T.status }).from(T).where(eq(T.id, ticketId));
  if (!t || (by !== "staff" && t.boxBy === "staff") || (by === "rule" && t.box)) return false;
  const all = await boxPeople(), team = all[box] ?? [], old = t.box && isSupportBox(t.box) ? all[t.box] ?? [] : [];
  let who = t.assignedTo;
  if (!DONE.includes(t.status) && t.box !== box && !(who && team.includes(who))) {
    const next = await pickPerson(team);
    // a person given by hand (not of the old box's team) keeps the ticket when the new box has nobody
    who = next ?? (who && old.includes(who) ? null : who);
  }
  const guard = by === "staff" ? undefined : or(isNull(T.boxBy), sql`${T.boxBy} <> 'staff'`);
  const done = await db.update(T).set({ box, boxBy: by, assignedTo: who }).where(and(eq(T.id, ticketId), guard)).returning({ id: T.id });
  return done.length > 0;
}

/** Box by the word rules for one ticket that has none yet. Never throws: a ticket must never fail because of its box. */
export async function boxTicket(ticketId: string) {
  try {
    const db = await getDb();
    const [t] = await db.select().from(T).where(eq(T.id, ticketId));
    if (t && !t.box) await setBox(t.id, await rulesFor(t), "rule");
  } catch (e) { console.error("[support boxes]", (e as Error).message); }
}
async function said(ticketId: string) {
  const rows = await (await getDb()).select({ b: M.body }).from(M).where(and(eq(M.ticketId, ticketId), eq(M.authorKind, "customer"))).orderBy(asc(M.createdAt)).limit(6);
  return rows.map((r) => r.b).join("\n");
}
/**
 * The parcel's status as it was for the customer when they last wrote: "not delivered yet", written two days before the
 * delivery, is a late parcel and not "shows delivered, not received".
 */
async function statusThen(t: Row): Promise<string | null> {
  if (!t.shipmentId) return null;
  const db = await getDb(), S = schema.shipments;
  const [s] = await db.select({ st: S.status, at: S.deliveredAt }).from(S).where(eq(S.id, t.shipmentId));
  if (s?.st !== "delivered" || !s.at) return s?.st ?? null;
  const [m] = await db.select({ at: M.createdAt }).from(M).where(and(eq(M.ticketId, t.id), eq(M.authorKind, "customer"))).orderBy(desc(M.createdAt)).limit(1);
  return m && m.at < s.at ? "in_transit" : s.st;
}
async function rulesFor(t: Row): Promise<SupportBox> {
  return boxByRules({ category: t.category, topic: t.chatTopic, text: `${t.subject}\n${await said(t.id)}`, status: await statusThen(t) });
}
/** Tickets without a box (older ones, or made by another part of the system): open ones first. */
export async function boxNew(a: { orgId?: string; limit?: number } = {}) {
  const db = await getDb();
  const rows = await db.select({ id: T.id }).from(T).where(and(isNull(T.box), a.orgId ? eq(T.orgId, a.orgId) : undefined))
    .orderBy(sql`(${T.status} in ('resolved', 'closed'))`, sql`${T.updatedAt} desc`).limit(a.limit ?? 60);
  for (const r of rows) await boxTicket(r.id);
  return rows.length;
}

/**
 * Every 5 minutes: tickets without a box get one, and open tickets only the word rules have read are read once by the AI
 * (new ones are read by the support agent within seconds; these are the older ones and those from while it was off).
 */
export async function sweepBoxes(limit = 10, now = new Date()) {
  const boxed = await boxNew({ limit: 200 });
  const { getAgentSettings } = await import("@/server/support-agent/agent");
  const { aiReady, chooseBox } = await import("@/server/support-agent/ai");
  if (!(await getAgentSettings()).enabled || !(await aiReady())) return { boxed, read: 0 };
  const db = await getDb();
  const rows = await db.select().from(T).where(and(eq(T.boxBy, "rule"), notInArray(T.status, DONE), lt(T.updatedAt, new Date(now.getTime() - 15 * 60_000)))).orderBy(asc(T.updatedAt)).limit(limit);
  let read = 0;
  for (const t of rows) {
    const text = await said(t.id);
    // nothing written by the customer (opened by our own watch): the rules already know it from the complaint
    const box = text.trim() ? await chooseBox({ subject: t.subject, category: t.category, said: text, status: await statusThen(t) }).catch((e) => {
      console.error("[support boxes] ai", (e as Error).message);
      return /declined|cut off|unreadable|incomplete|no answer/.test((e as Error).message) ? (t.box as SupportBox) : null; // this text cannot be read: the rules' box stays
    }) : (t.box as SupportBox);
    if (!box) break; // Claude is busy or unreachable: the next run goes on
    await setBox(t.id, box, "ai"); read++;
  }
  return { boxed, read };
}

// ------------------------------------------------------------------ who may see what

export type SupportActor = { userId: string; name: string; role: StaffRole; canWrite: boolean; canAssign: boolean; /** null = every ticket; else only these boxes and the tickets given to this person */ only: SupportBox[] | null; /** the open urgent calls, for a person given only some boxes who also works that box */ calls?: string[] };
export async function boxesOf(userId: string): Promise<SupportBox[]> {
  const all = await boxPeople();
  return SUPPORT_BOXES.filter((b) => all[b.key]?.includes(userId)).map((b) => b.key);
}
/** Has this person (without the ticket permission) been given a box or a ticket? */
export async function givenSupport(userId: string) {
  const only = await boxesOf(userId);
  if (only.length || (await boxPeople()).call?.includes(userId)) return only;
  const [t] = await (await getDb()).select({ id: T.id }).from(T).where(and(eq(T.assignedTo, userId), notInArray(T.status, DONE))).limit(1);
  return t ? only : null;
}
/** The open urgent calls of a person given only some boxes; undefined = that box is not his. */
export async function callsOf(userId: string) {
  return (await boxPeople()).call?.includes(userId) ? (await openCalls()).map((c) => c.ticketId) : undefined;
}
/** The tickets this person may see. */
export function scopeOf(a: Pick<SupportActor, "only" | "userId" | "calls">): SQL | undefined {
  if (!a.only) return undefined;
  return or(eq(T.assignedTo, a.userId), a.only.length ? inArray(T.box, a.only) : undefined, a.calls?.length ? inArray(T.id, a.calls) : undefined);
}
export async function maySee(a: SupportActor, ticketId: string) {
  if (!a.only) return true;
  const [t] = await (await getDb()).select({ id: T.id }).from(T).where(and(eq(T.id, ticketId), scopeOf(a)));
  return !!t;
}

// ------------------------------------------------------------------ the boxes page

export type BoxCard = { key: SupportBox; open: number; waiting: number; mine: number; people: Array<{ id: string; name: string }> };
export async function boxOverview(a: SupportActor) {
  await boxNew();
  const db = await getDb();
  const day = new Date(Math.floor((Date.now() + 330 * 60_000) / 86_400_000) * 86_400_000 - 330 * 60_000);
  const [rows, people, staff, calls, [solved]] = await Promise.all([
    db.select({ id: T.id, status: T.status, shipmentId: T.shipmentId, box: T.box, assignedTo: T.assignedTo }).from(T).where(and(notInArray(T.status, DONE), scopeOf(a))),
    boxPeople(), activeStaff(), openCalls(),
    db.select({ n: sql<number>`count(*)::int`, today: sql<number>`(count(*) filter (where ${T.updatedAt} >= ${day.toISOString()}::timestamptz))::int` }).from(T).where(and(inArray(T.status, DONE), scopeOf(a))),
  ]);
  const states = await ticketStates(rows);
  const cards: BoxCard[] = SUPPORT_BOXES.filter((b) => !a.only || a.only.includes(b.key) || rows.some((r) => r.box === b.key)).map((b) => {
    const list = rows.filter((r) => (r.box ?? "other") === b.key);
    return { key: b.key, open: list.length, waiting: list.filter((r) => states.get(r.id) === "pending").length, mine: list.filter((r) => r.assignedTo === a.userId).length,
      people: (people[b.key] ?? []).flatMap((id) => staff.filter((s) => s.id === id)).map((s) => ({ id: s.id, name: s.name })) };
  });
  const mine = calls.filter((c) => rows.some((r) => r.id === c.ticketId));
  const callers = (people.call ?? []).flatMap((id) => staff.filter((s) => s.id === id)).map((s) => ({ id: s.id, name: s.name }));
  return { call: { open: mine.length, since: mine[0]?.since ?? null, people: callers }, solved: { n: Number(solved?.n ?? 0), today: Number(solved?.today ?? 0) }, boxes: cards, total: rows.length, mine: rows.filter((r) => r.assignedTo === a.userId).length, ...(a.canAssign ? { staff } : {}) };
}

/** The owner / a manager chooses who works a box. Its open tickets without a person, or of someone taken off, are shared out. */
export async function saveBoxPeople(box: TeamBox, ids: string[], by: string) {
  const db = await getDb(), staff = await activeStaff();
  const next = [...new Set(ids)].filter((id) => staff.some((s) => s.id === id)).slice(0, 20);
  const before = await db.transaction(async (tx) => {
    await tx.insert(schema.pricingSettings).values({ key: KEY, value: {} }).onConflictDoNothing();
    const [r] = await tx.select({ v: schema.pricingSettings.value }).from(schema.pricingSettings).where(eq(schema.pricingSettings.key, KEY)).for("update");
    const cur = (r?.v as BoxPeople) ?? {};
    await tx.update(schema.pricingSettings).set({ value: { ...cur, [box]: next }, updatedAt: new Date() }).where(eq(schema.pricingSettings.key, KEY));
    return cur[box] ?? [];
  });
  if (box === "call") { // everybody of it sees every call: whoever is free calls
    await audit({ actorUserId: by, actorKind: "staff", action: "support_box.people", targetType: "support_box", targetId: box, details: { before, after: next } });
    return { shared: 0 };
  }
  const gone = before.filter((id) => !next.includes(id));
  const rows = await db.select({ id: T.id }).from(T).where(and(eq(T.box, box), notInArray(T.status, DONE), gone.length ? or(isNull(T.assignedTo), inArray(T.assignedTo, gone)) : isNull(T.assignedTo))).orderBy(asc(T.createdAt));
  for (const t of rows) await db.update(T).set({ assignedTo: await pickPerson(next) }).where(eq(T.id, t.id));
  await audit({ actorUserId: by, actorKind: "staff", action: "support_box.people", targetType: "support_box", targetId: box, details: { before, after: next, tickets: rows.length } });
  return { shared: next.length ? rows.length : 0 };
}

/** A person moves one ticket to another box, or gives it to somebody. */
export async function placeTicket(a: SupportActor, ticketId: string, p: { box?: SupportBox; assignedTo?: string | null }): Promise<string | null> {
  if (!(await maySee(a, ticketId))) return "Ticket not found";
  const db = await getDb();
  if (p.assignedTo !== undefined) {
    if (a.only) return "Only our support team can give a ticket to somebody";
    if (p.assignedTo && !(await activeStaff()).some((s) => s.id === p.assignedTo)) return "Choose a person of the team";
    await db.update(T).set({ assignedTo: p.assignedTo }).where(eq(T.id, ticketId));
  }
  if (p.box) await setBox(ticketId, p.box, "staff");
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "ticket.placed", targetType: "ticket", targetId: ticketId, details: p });
  return null;
}
