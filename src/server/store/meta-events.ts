import "server-only";
import { createHash } from "node:crypto";
import { and, desc, eq, gte, sql } from "drizzle-orm";
import { z } from "zod";
import { getDb, schema } from "@/server/db/client";
import { enqueue } from "@/server/jobs/runner";
import { decryptJson } from "@/server/security/crypto";
import { safeFetch } from "@/server/security/safe-fetch";
import { newId } from "@/server/util/ids";
import { GRAPH, marketing } from "./marketing";
import { featureConfig, featureOn } from "./features";

/**
 * Storefront events beyond Purchase. The browser pixel fires each event with an event id; the same event (same id) is
 * also sent from our server through the Conversions API, so Meta counts it once even when the browser blocks the pixel.
 * Purchase is NOT sent here: it is sent only by the order flow (store.conversion) after payment / the COD milestone, so
 * a cancelled or duplicate checkout never becomes a purchase.
 *
 * Every event also adds one to the store's daily funnel (counts only, no buyer data) for Marketing Analytics, whether
 * or not Meta is connected. Server sends happen only with the buyer's marketing consent.
 */

export const FUNNEL_EVENTS = ["ViewContent", "Search", "AddToCart", "AddToWishlist", "InitiateCheckout", "AddPaymentInfo"] as const;
export type FunnelEvent = (typeof FUNNEL_EVENTS)[number];

export const EventInput = z.object({
  name: z.enum(FUNNEL_EVENTS),
  eventId: z.string().regex(/^[A-Za-z0-9_.:-]{8,80}$/),
  value: z.number().min(0).max(1e8).optional(),
  contentIds: z.array(z.string().max(64)).max(30).default([]),
  contents: z.array(z.object({ id: z.string().max(64), quantity: z.number().int().min(1).max(100), item_price: z.number().min(0).max(1e8) })).max(30).default([]),
  search: z.string().max(100).optional(),
  url: z.string().max(500).optional(),
  fbp: z.string().max(200).optional(),
  fbc: z.string().max(300).optional(),
  consent: z.string().max(40).default(""),
});
export type EventInput = z.infer<typeof EventInput>;

const istDay = (d = new Date()) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);

/** Record one storefront event: funnel count always; a Conversions API send when the store has it on and the buyer agreed. */
export async function recordEvent(store: { id: string; orgId: string }, e: EventInput, client: { ip: string; ua: string }) {
  const db = await getDb();
  await db.insert(schema.storeFunnelDaily).values({ storeId: store.id, day: istDay(), event: e.name, n: 1 })
    .onConflictDoUpdate({ target: [schema.storeFunnelDaily.storeId, schema.storeFunnelDaily.day, schema.storeFunnelDaily.event], set: { n: sql`${schema.storeFunnelDaily.n} + 1` } });
  if (!e.consent.includes("marketing")) return { queued: false };
  const m = await marketing(store.orgId);
  if (!m.meta?.tokenEnc || !m.meta.check?.ok) return { queued: false };
  if (!featureOn(await featureConfig(), "meta_events", store.id)) return { queued: false };
  const payload = { ...e, ip: client.ip, ua: client.ua.slice(0, 400), at: Math.floor(Date.now() / 1000) };
  const ins = await db.insert(schema.storeMetaEvents).values({ id: newId("sme"), storeId: store.id, orgId: store.orgId, eventName: e.name, eventId: e.eventId, payload })
    .onConflictDoNothing().returning({ id: schema.storeMetaEvents.id });
  if (!ins.length) return { queued: false }; // same event id twice (reload / double click): sent once
  await enqueue("store.meta.event", { id: ins[0].id }, { dedupeKey: `store.meta.event:${ins[0].id}` });
  return { queued: true };
}

let fetcher: (url: string, init: RequestInit & { timeoutMs?: number; allowedHosts?: string[] }) => Promise<Response> = safeFetch;
export const __setEventsFetch = (f: typeof fetcher) => { fetcher = f; };

export async function sendMetaEvent(id: string): Promise<{ ok: boolean; retry: boolean; message: string }> {
  const db = await getDb();
  const [ev] = await db.select().from(schema.storeMetaEvents).where(eq(schema.storeMetaEvents.id, id));
  if (!ev || ev.status !== "pending") return { ok: true, retry: false, message: "nothing to do" };
  const done = async (status: "sent" | "failed" | "skipped", reason: string | null) => {
    await db.update(schema.storeMetaEvents).set({ status, reason, sentAt: status === "sent" ? new Date() : null, attempts: sql`${schema.storeMetaEvents.attempts} + 1` }).where(eq(schema.storeMetaEvents.id, id));
    return { ok: status === "sent", retry: false, message: status };
  };
  // events older than 7 days are refused by Meta
  if (Date.now() - ev.createdAt.getTime() > 6 * 86400_000) return done("skipped", "Too old for Meta");
  const m = await marketing(ev.orgId);
  if (!m.meta?.tokenEnc) return done("skipped", "Meta token removed");
  const p = ev.payload as EventInput & { ip: string; ua: string; at: number };
  const user: Record<string, unknown> = { client_ip_address: p.ip, client_user_agent: p.ua, ...(p.fbp ? { fbp: p.fbp } : {}), ...(p.fbc ? { fbc: p.fbc } : {}) };
  const custom: Record<string, unknown> = { currency: "INR", content_type: "product" };
  if (p.value !== undefined) custom.value = p.value;
  if (p.contentIds.length) custom.content_ids = p.contentIds;
  if (p.contents.length) { custom.contents = p.contents; custom.num_items = p.contents.reduce((n, c) => n + c.quantity, 0); }
  if (p.search) custom.search_string = p.search;
  const body = {
    data: [{ event_name: ev.eventName, event_time: p.at, event_id: ev.eventId, action_source: "website", ...(p.url && /^https?:\/\//.test(p.url) ? { event_source_url: p.url } : {}), user_data: user, custom_data: custom }],
    ...(m.meta.testEventCode ? { test_event_code: m.meta.testEventCode } : {}),
  };
  let res: Response;
  try {
    res = await fetcher(`${GRAPH()}/${m.meta.pixelId}/events?access_token=${encodeURIComponent(decryptJson<string>(m.meta.tokenEnc))}`, {
      method: "POST", timeoutMs: 15_000, allowedHosts: ["graph.facebook.com"], headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
  } catch (e) {
    await db.update(schema.storeMetaEvents).set({ attempts: sql`${schema.storeMetaEvents.attempts} + 1`, reason: (e as Error).message.slice(0, 200) }).where(eq(schema.storeMetaEvents.id, id));
    return { ok: false, retry: true, message: "network" };
  }
  if (res.ok) return done("sent", null);
  const text = (await res.text().catch(() => "")).slice(0, 200);
  if (res.status >= 500 || res.status === 429) {
    await db.update(schema.storeMetaEvents).set({ attempts: sql`${schema.storeMetaEvents.attempts} + 1`, reason: `${res.status} ${text}` }).where(eq(schema.storeMetaEvents.id, id));
    return { ok: false, retry: true, message: String(res.status) };
  }
  return done("failed", `${res.status} ${text}`);
}

/** Diagnostics for Marketing → Conversion API: what was sent in the last 7 days (browser events + purchases). */
export async function eventDiagnostics(storeId: string, orgId: string) {
  const db = await getDb();
  const since = new Date(Date.now() - 7 * 86400_000);
  const ev = await db.select({ name: schema.storeMetaEvents.eventName, status: schema.storeMetaEvents.status, n: sql<number>`count(*)::int` })
    .from(schema.storeMetaEvents).where(and(eq(schema.storeMetaEvents.storeId, storeId), gte(schema.storeMetaEvents.createdAt, since)))
    .groupBy(schema.storeMetaEvents.eventName, schema.storeMetaEvents.status);
  const pur = await db.select({ status: schema.storeConversions.status, n: sql<number>`count(*)::int` }).from(schema.storeConversions)
    .where(and(eq(schema.storeConversions.orgId, orgId), eq(schema.storeConversions.platform, "meta"), gte(schema.storeConversions.createdAt, since))).groupBy(schema.storeConversions.status);
  const lastErrors = await db.select({ name: schema.storeMetaEvents.eventName, reason: schema.storeMetaEvents.reason, at: schema.storeMetaEvents.createdAt }).from(schema.storeMetaEvents)
    .where(and(eq(schema.storeMetaEvents.storeId, storeId), eq(schema.storeMetaEvents.status, "failed"))).orderBy(desc(schema.storeMetaEvents.createdAt)).limit(5);
  const purErrors = await db.select({ reason: schema.storeConversions.reason, at: schema.storeConversions.createdAt }).from(schema.storeConversions)
    .where(and(eq(schema.storeConversions.orgId, orgId), eq(schema.storeConversions.platform, "meta"), eq(schema.storeConversions.status, "failed"))).orderBy(desc(schema.storeConversions.createdAt)).limit(5);
  const rows = [...new Set(ev.map((e) => e.name))].map((name) => ({ name, sent: ev.find((e) => e.name === name && e.status === "sent")?.n ?? 0, failed: ev.find((e) => e.name === name && e.status === "failed")?.n ?? 0, waiting: ev.find((e) => e.name === name && e.status === "pending")?.n ?? 0 }));
  rows.push({ name: "Purchase", sent: pur.find((p) => p.status === "sent")?.n ?? 0, failed: pur.find((p) => p.status === "failed")?.n ?? 0, waiting: pur.find((p) => p.status === "pending")?.n ?? 0 });
  return { rows, errors: [...lastErrors.map((e) => ({ name: e.name, reason: e.reason, at: e.at.toISOString() })), ...purErrors.map((e) => ({ name: "Purchase", reason: e.reason, at: e.at.toISOString() }))].slice(0, 8) };
}

/** Funnel counts for a date range (IST days, inclusive). */
export async function funnel(storeId: string, from: string, to: string) {
  const db = await getDb();
  const rows = await db.select({ event: schema.storeFunnelDaily.event, n: sql<number>`sum(${schema.storeFunnelDaily.n})::int` }).from(schema.storeFunnelDaily)
    .where(and(eq(schema.storeFunnelDaily.storeId, storeId), sql`${schema.storeFunnelDaily.day} >= ${from}`, sql`${schema.storeFunnelDaily.day} <= ${to}`)).groupBy(schema.storeFunnelDaily.event);
  return Object.fromEntries(FUNNEL_EVENTS.map((k) => [k, rows.find((r) => r.event === k)?.n ?? 0])) as Record<FunnelEvent, number>;
}

/** Short random event id (browser and server share it). */
export const newEventId = () => createHash("sha1").update(`${Date.now()}:${Math.random()}`).digest("hex").slice(0, 20);

/** Store funnel for Marketing → Analytics: Vishwaship's own counts (every visit, with or without ad-tracking consent) and real orders. */
export async function funnelReport(storeId: string, from: string, to: string) {
  const db = await getDb();
  const counts = await funnel(storeId, from, to);
  const [o] = await db.select({ n: sql<number>`count(*)::int`, paise: sql<number>`coalesce(sum(${schema.storeOrders.totalPaise}),0)::bigint` }).from(schema.storeOrders)
    .where(and(eq(schema.storeOrders.storeId, storeId), eq(schema.storeOrders.status, "placed"),
      sql`(${schema.storeOrders.createdAt} + interval '330 minutes')::date >= ${from}::date`, sql`(${schema.storeOrders.createdAt} + interval '330 minutes')::date <= ${to}::date`));
  return { ...counts, orders: o?.n ?? 0, revenuePaise: Number(o?.paise ?? 0) };
}
