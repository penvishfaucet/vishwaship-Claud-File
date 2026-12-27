import "server-only";
import { and, asc, desc, eq, isNull, lt, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { queueOwnerCall } from "@/server/owner-call";
import { newId } from "@/server/util/ids";
import { callDueAt, callTopicLabel, type CallTopic } from "@/lib/pickup-guarantee";

/**
 * "Call me" (owner 2026-12-17; module "call_me"): the customer asks for a phone call instead of writing a ticket. Our
 * team calls within 2 working hours (Mon–Sat, 10 AM – 7 PM); a late one is raised again to the team. Worked in Admin →
 * Call-backs & Pickups.
 */
const C = schema.callbackRequests;

async function alertTeam(title: string) {
  await (await getDb()).insert(schema.staffAlerts).values({ id: newId("sal"), kind: "callback", title: title.slice(0, 200), href: "/admin/callbacks/", perm: "tickets.read" });
}

export async function openCallback(orgId: string) {
  const [r] = await (await getDb()).select().from(C).where(and(eq(C.orgId, orgId), eq(C.status, "open")));
  return r ?? null;
}

/** What the button shows; null when the account does not have it. */
export async function callMeView(orgId: string, userId: string): Promise<{ mobile: string; openDueAt: string | null } | null> {
  if (!(await hasFeature(orgId, "call_me"))) return null;
  const [u] = await (await getDb()).select({ mobile: schema.users.mobile }).from(schema.users).where(eq(schema.users.id, userId));
  const open = await openCallback(orgId);
  return { mobile: (u?.mobile ?? "").replace(/\D/g, "").slice(-10), openDueAt: open?.dueAt.toISOString() ?? null };
}

export async function requestCallback(a: { orgId: string; userId: string; mobile: string; topic: CallTopic; note?: string; orderId?: string }, now = new Date()) {
  if (!(await hasFeature(a.orgId, "call_me"))) return { ok: false as const, message: "Call me is not available on this account" };
  const db = await getDb();
  const have = await openCallback(a.orgId);
  if (have) return { ok: true as const, dueAt: have.dueAt, already: true };
  const [org] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, a.orgId));
  const [u] = await db.select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, a.userId));
  const [order] = a.orderId ? await db.select({ id: schema.orders.id, n: schema.orders.orderNumber }).from(schema.orders).where(and(eq(schema.orders.id, a.orderId), eq(schema.orders.orgId, a.orgId))) : [];
  const dueAt = callDueAt(now);
  const made = await db.insert(C).values({ id: newId("cb"), orgId: a.orgId, userId: a.userId, name: u?.name || org?.name || "Customer", mobile: a.mobile, topic: a.topic, note: a.note?.trim().slice(0, 300) || null, orderId: order?.id ?? null, dueAt }).onConflictDoNothing().returning();
  if (!made.length) { const o = await openCallback(a.orgId); return { ok: true as const, dueAt: o?.dueAt ?? dueAt, already: true }; } // pressed twice
  await audit({ actorUserId: a.userId, actorKind: "customer", orgId: a.orgId, action: "callback.requested", targetType: "callback", targetId: made[0].id, details: { topic: a.topic, orderId: order?.id ?? null } });
  await alertTeam(`Call ${org?.name ?? "customer"}: ${callTopicLabel(a.topic)}${order ? ` (${order.n})` : ""}`);
  await queueOwnerCall({ reason: "callback", callbackId: made[0].id });
  return { ok: true as const, dueAt, already: false };
}

/** Staff: "spoke" closes the request; "no_answer" keeps it open and counts the try. */
export async function workCallback(a: { id: string; staffId: string; action: "spoke" | "no_answer"; result?: string }) {
  const db = await getDb();
  const open = and(eq(C.id, a.id), eq(C.status, "open"));
  const r = a.action === "spoke"
    ? await db.update(C).set({ status: "done", result: a.result?.trim().slice(0, 500) || null, doneBy: a.staffId, doneAt: new Date() }).where(open).returning()
    : await db.update(C).set({ tries: sql`${C.tries} + 1` }).where(open).returning();
  if (r.length) await audit({ actorUserId: a.staffId, actorKind: "staff", orgId: r[0].orgId, action: `callback.${a.action}`, targetType: "callback", targetId: a.id, details: { result: a.result } });
  return r.length > 0;
}

/** Calls past their time: the team is told once more. */
export async function sweepLateCallbacks(now = new Date()) {
  const db = await getDb();
  const late = await db.update(C).set({ lateAlertedAt: now }).where(and(eq(C.status, "open"), lt(C.dueAt, now), isNull(C.lateAlertedAt))).returning();
  for (const c of late) {
    await alertTeam(`LATE: ${c.name} is still waiting for our call (${callTopicLabel(c.topic)})`);
    await queueOwnerCall({ reason: "callback_late", callbackId: c.id });
  }
  return late.length;
}

export async function callbackBoard() {
  const db = await getDb();
  const q = () => db.select({ c: C, customer: schema.orgs.businessName, orderNumber: schema.orders.orderNumber }).from(C)
    .innerJoin(schema.orgs, eq(schema.orgs.id, C.orgId)).leftJoin(schema.orders, eq(schema.orders.id, C.orderId));
  return { open: await q().where(eq(C.status, "open")).orderBy(asc(C.dueAt)), done: await q().where(eq(C.status, "done")).orderBy(desc(C.doneAt)).limit(30) };
}
