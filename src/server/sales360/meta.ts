import "server-only";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { CRM_FIELDS, META_MAPPING_SETTING, type MetaMapping, guessField, isCrmField } from "@/lib/sales360-meta";
import { WON_STAGES } from "@/lib/sales360";
import { type Actor, S360Error, isMgr } from "./core";

/**
 * Sales360 → Meta ads (phase 2): connection state, campaign / form results counted from the CRM's own leads,
 * the ingestion log and the form field mapping. Ad spend and cost per conversion are NOT shown here yet (phase 6
 * joins the Meta Ads spend); nothing is estimated.
 */
const monthStartIst = (now = new Date()) => new Date(`${new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 7)}-01T00:00:00+05:30`);
const QUALIFIED = ["qualified", "requirement", "quotation", "negotiation", "signup_sent", ...WON_STAGES];

export async function metaStatus() {
  const { serviceRow, activeService } = await import("@/server/integrations/services");
  const row = await serviceRow("meta_leads").catch(() => null);
  const active = await activeService("meta_leads").catch(() => null);
  const cfg = (row?.configPublic as Record<string, unknown> | null) ?? {};
  const polled = typeof cfg.leadsPolledAt === "number" ? new Date(cfg.leadsPolledAt * 1000) : null;
  return { configured: !!row, on: !!active, webhook: !!active?.appSecret && !!active?.verifyToken, pageId: active?.pageId ?? null, lastPoll: polled, lastSuccessAt: row?.lastSuccessAt ?? null };
}

export async function metaCounts(now = new Date()) {
  const db = await getDb();
  const E = schema.metaLeadEvents;
  const since = monthStartIst(now);
  const rows = await db.select({ status: E.status, n: sql<number>`count(*)::int` }).from(E).where(gte(E.receivedAt, since)).groupBy(E.status);
  const n = (s: string[]) => rows.filter((r) => s.includes(r.status)).reduce((t, r) => t + Number(r.n), 0);
  const L = schema.crmLeads;
  const [q] = await db.select({
    leads: sql<number>`count(*)::int`,
    qualified: sql<number>`count(*) filter (where ${inArray(L.stage, QUALIFIED)})::int`,
    converted: sql<number>`count(*) filter (where ${eq(L.stage, "converted")})::int`,
  }).from(L).where(and(eq(L.source, "meta_form"), gte(L.createdAt, since)));
  return { received: n(["queued", "created", "merged", "duplicate", "failed", "dead"]), created: n(["created"]), merged: n(["merged", "duplicate"]), failed: n(["failed", "dead"]), queued: n(["queued"]),
    leads: Number(q.leads), qualified: Number(q.qualified), converted: Number(q.converted) };
}

/** Per campaign (or per form): leads, qualified, customers, converted, junk — from the leads themselves. */
export async function metaBreakdown(by: "campaign" | "form", days = 90, now = new Date()) {
  const db = await getDb();
  const L = schema.crmLeads;
  const key = by === "campaign" ? sql<string>`coalesce(${L.campaign}, 'Unknown campaign')` : sql<string>`coalesce(${L.metaFormName}, ${L.metaFormId}, 'Unknown form')`;
  const id = by === "campaign" ? sql<string | null>`max(${L.metaCampaignId})` : sql<string | null>`max(${L.metaFormId})`;
  const rows = await db.select({
    name: key, id,
    leads: sql<number>`count(*)::int`,
    qualified: sql<number>`count(*) filter (where ${inArray(L.stage, QUALIFIED)})::int`,
    won: sql<number>`count(*) filter (where ${inArray(L.stage, WON_STAGES)})::int`,
    converted: sql<number>`count(*) filter (where ${eq(L.stage, "converted")})::int`,
    junk: sql<number>`count(*) filter (where ${eq(L.quality, "junk")} or ${L.lostReason} = 'invalid')::int`,
    avgScore: sql<number>`coalesce(round(avg(${L.score})), 0)::int`,
  }).from(L).where(and(eq(L.source, "meta_form"), gte(L.createdAt, new Date(now.getTime() - days * 86400_000)))).groupBy(key).orderBy(desc(sql`count(*)`)).limit(50);
  return rows.map((r) => ({ ...r, leads: Number(r.leads), qualified: Number(r.qualified), won: Number(r.won), converted: Number(r.converted), junk: Number(r.junk), avgScore: Number(r.avgScore) }));
}

export async function recentEvents(limit = 40) {
  const db = await getDb();
  return db.select().from(schema.metaLeadEvents).orderBy(desc(schema.metaLeadEvents.updatedAt)).limit(limit);
}

/** Every question key seen on recent forms with how often, the saved mapping and the built-in guess. */
export async function mappingRows() {
  const db = await getDb();
  const { getSetting } = await import("@/server/quotes/service");
  const saved = (await getSetting<MetaMapping | null>(META_MAPPING_SETTING, null)).value ?? {};
  const evs = await db.select({ f: schema.metaLeadEvents.fieldNames }).from(schema.metaLeadEvents).orderBy(desc(schema.metaLeadEvents.receivedAt)).limit(500);
  const seen = new Map<string, number>();
  for (const e of evs) for (const k of (e.f as string[]) ?? []) seen.set(k, (seen.get(k) ?? 0) + 1);
  for (const k of Object.keys(saved)) if (!seen.has(k)) seen.set(k, 0);
  return { total: evs.length, rows: [...seen.entries()].sort((a, b) => b[1] - a[1]).map(([key, count]) => ({ key, count, saved: saved[key] ?? null, guess: guessField(key) })) };
}

export async function saveMapping(a: Actor, input: Record<string, string>) {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can change the field mapping", "forbidden");
  const value: MetaMapping = {};
  for (const [k, v] of Object.entries(input).slice(0, 80)) {
    if (!/^[\w\-?.]{1,80}$/u.test(k)) throw new S360Error(`Question key not allowed: ${k.slice(0, 40)}`);
    if (!isCrmField(v)) throw new S360Error(`Unknown CRM field for ${k}`);
    if (v !== guessField(k)) value[k] = v; // store only what differs from the built-in guess
  }
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: META_MAPPING_SETTING, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.meta_mapping", targetType: "setting", targetId: META_MAPPING_SETTING, details: value });
  return Object.keys(value).length;
}

export async function syncNow(a: Actor) {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can do this", "forbidden");
  const st = await metaStatus();
  if (!st.on) throw new S360Error("Meta Lead Ads is not connected yet — set it up in API Keys & Services first");
  const { enqueue } = await import("@/server/jobs/runner");
  await enqueue("metaleads.poll", {}, { dedupeKey: `metaleads.poll:manual:${Math.floor(Date.now() / 60_000)}` });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.meta_sync", targetType: "service", targetId: "meta_leads" });
}

export async function retryFailedLeads(a: Actor) {
  if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can do this", "forbidden");
  const { retryFailed } = await import("@/server/marketing/meta-leads");
  const n = await retryFailed();
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.meta_retry", targetType: "service", targetId: "meta_leads", details: { count: n } });
  return n;
}

export const CRM_FIELD_OPTIONS = CRM_FIELDS.map((f) => ({ key: f.key, label: f.label }));
