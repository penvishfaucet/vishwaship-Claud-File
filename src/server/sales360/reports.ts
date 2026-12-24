import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, lt, sql, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { activeService } from "@/server/integrations/services";
import { type Stage, QUALIFIED_STAGES, WON_STAGES, lostReasonLabel } from "@/lib/sales360";
import { BUSINESS_TYPES, SELL_CHANNELS, businessLabel, channelLabel, shipLabel } from "@/lib/sales360-class";
import { SOURCE_LABEL } from "@/lib/crm";
import { type Actor, namesOf } from "./core";
import { SHOWN } from "@/server/crm/shown";

/**
 * Sales360 → Reports (phase 6). Leads received in a date range (IST) and how far they got — by source, owner,
 * campaign (with Meta spend where synced) and lost reason. Executives get their own leads only; finance gets totals
 * and money, no names of leads. Spend: Meta's per-campaign spend + 18% GST unless the GST is claimed as credit.
 */
const QUALIFIED: Stage[] = QUALIFIED_STAGES;
/** Interested or further (account created / KYC / recharge pending / converted). */
const QUOTED: Stage[] = ["interested", "recharge_pending", "converted"];

export function range(fromIso?: string, toIso?: string, now = new Date()) {
  const ok = (s?: string) => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
  const today = new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const from = ok(fromIso) ? fromIso! : `${today.slice(0, 7)}-01`;
  const to = ok(toIso) && toIso! >= from ? toIso! : today;
  return { from, to, start: new Date(`${from}T00:00:00+05:30`), end: new Date(new Date(`${to}T00:00:00+05:30`).getTime() + 86400_000) };
}

const L = schema.crmLeads;
const measures = {
  leads: sql<number>`count(*)::int`,
  contacted: sql<number>`count(*) filter (where ${L.firstContactAt} is not null)::int`,
  qualified: sql<number>`count(*) filter (where ${inArray(L.stage, QUALIFIED)})::int`,
  quoted: sql<number>`count(*) filter (where ${inArray(L.stage, QUOTED)})::int`,
  won: sql<number>`count(*) filter (where ${inArray(L.stage, WON_STAGES)})::int`,
  converted: sql<number>`count(*) filter (where ${eq(L.stage, "converted")})::int`,
  lost: sql<number>`count(*) filter (where ${eq(L.stage, "closed")})::int`,
  junk: sql<number>`count(*) filter (where ${eq(L.stage, "closed")} and ${L.lostReason} = 'junk')::int`,
  /** All verified (credited, non-demo) recharges of the converted customers. */
  rechargePaise: sql<number>`coalesce(sum((select sum(r.amount_paise) from recharges r where r.org_id = ${L.orgId} and r.status = 'credited' and r.method <> 'demo')) filter (where ${eq(L.stage, "converted")}), 0)::bigint`,
  slaMissed: sql<number>`count(*) filter (where ${L.slaEscalatedAt} is not null)::int`,
  avgFirstMin: sql<number>`coalesce(round(avg(extract(epoch from (${L.firstContactAt} - coalesce(${L.assignedAt}, ${L.createdAt}))) / 60) filter (where ${L.firstContactAt} is not null)), 0)::int`,
};
type M = { [K in keyof typeof measures]: number };
const numify = <T extends Record<string, unknown>>(r: T) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === "string" && /^-?\d+$/.test(v) ? Number(v) : v])) as T;

export type DayRow = { day: string; campaign: string; n: number; qualified: number; converted: number; junk: number };
/** Rows per day and campaign → one entry per day (newest first) with its campaigns, biggest first. */
export function perDay(rows: DayRow[]) {
  const out = new Map<string, { day: string; leads: number; qualified: number; converted: number; junk: number; campaigns: Array<{ name: string; n: number }> }>();
  for (const x of rows) {
    const d = out.get(x.day) ?? { day: x.day, leads: 0, qualified: 0, converted: 0, junk: 0, campaigns: [] };
    d.leads += Number(x.n); d.qualified += Number(x.qualified); d.converted += Number(x.converted); d.junk += Number(x.junk);
    d.campaigns.push({ name: x.campaign, n: Number(x.n) });
    out.set(x.day, d);
  }
  return [...out.values()];
}

export async function report(a: Actor, fromIso?: string, toIso?: string) {
  const r = range(fromIso, toIso);
  const db = await getDb();
  const where: Array<SQL | undefined> = [gte(L.createdAt, r.start), lt(L.createdAt, r.end)];
  if (a.s360 === "executive") where.push(eq(L.assignedTo, a.userId));
  const w = and(...where);
  const [total] = await db.select(measures).from(L).where(and(SHOWN, w));
  const bySource = await db.select({ key: L.source, ...measures }).from(L).where(and(SHOWN, w)).groupBy(L.source).orderBy(desc(sql`count(*)`));
  const byOwner = await db.select({ key: L.assignedTo, ...measures }).from(L).where(and(SHOWN, w)).groupBy(L.assignedTo).orderBy(desc(sql`count(*)`));
  const byCampaign = await db.select({ key: sql<string>`coalesce(${L.campaign}, 'No campaign')`, campaignId: sql<string | null>`max(${L.metaCampaignId})`, ...measures }).from(L)
    .where(and(SHOWN, w, isNotNull(L.campaign))).groupBy(sql`coalesce(${L.campaign}, 'No campaign')`).orderBy(desc(sql`count(*)`)).limit(50);
  // one row per IST day and campaign (owner 2026-12-19: "date wise, how many leads are coming")
  const istDay = sql<string>`to_char(${L.createdAt} at time zone 'Asia/Kolkata', 'YYYY-MM-DD')`;
  const dayRows = await db.select({ day: istDay, campaign: sql<string>`coalesce(${L.campaign}, 'No campaign')`, n: measures.leads, qualified: measures.qualified, converted: measures.converted, junk: measures.junk }).from(L)
    .where(and(SHOWN, w)).groupBy(sql`1`, sql`2`).orderBy(sql`1 desc`, desc(sql`count(*)`));
  const lost = await db.select({ key: L.lostReason, n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, w, eq(L.stage, "closed"))).groupBy(L.lostReason).orderBy(desc(sql`count(*)`));
  // the two classification layers (owner 2026-12-11): business type / selling channel, and shipping type
  const byBiz = await db.select({ key: L.businessType, ...measures }).from(L).where(and(SHOWN, w)).groupBy(L.businessType);
  const byChannel = await db.select({ key: L.sellChannel, ...measures }).from(L).where(and(SHOWN, w)).groupBy(L.sellChannel);
  const byShip = await db.select({ key: L.segment, ...measures }).from(L).where(and(SHOWN, w)).groupBy(L.segment);
  const order = (keys: string[]) => (x: { key: string | null }) => { const i = keys.indexOf(x.key ?? ""); return i < 0 ? 99 : i; };
  const cat = <T extends { key: string | null }>(rows: T[], keys: string[], label: (k: string | null) => string) =>
    [...rows].sort((p, q) => order(keys)(p) - order(keys)(q)).map((x) => ({ ...(numify(x) as unknown as M), key: x.key, label: label(x.key) || "Not specified" }));
  // spend per campaign in the same days (Meta per-campaign sync); GST added unless claimed as input credit
  const S = schema.metaCampaignSpend;
  const spend = await db.select({ id: S.campaignId, name: sql<string>`max(${S.campaignName})`, paise: sql<number>`sum(${S.spendPaise})::bigint` }).from(S)
    .where(and(gte(S.day, r.from), sql`${S.day} <= ${r.to}`)).groupBy(S.campaignId);
  const ads = await activeService("meta_ads").catch(() => null);
  const gst = ads?.gstCredit === "yes" ? 0 : 1800;
  const cost = (p: number) => Math.round(p + (p * gst) / 10_000);
  const names = await namesOf(byOwner.map((o) => o.key));
  const camps = byCampaign.map((c) => {
    const s = spend.find((x) => (c.campaignId && x.id === c.campaignId) || x.name === c.key);
    const m = numify(c) as M & { key: string; campaignId: string | null };
    const costPaise = s ? cost(Number(s.paise)) : null;
    return { ...m, costPaise, perLead: costPaise && m.leads ? Math.round(costPaise / m.leads) : null, perQualified: costPaise && m.qualified ? Math.round(costPaise / m.qualified) : null, perConverted: costPaise && m.converted ? Math.round(costPaise / m.converted) : null };
  });
  const spendTotal = spend.reduce((t, s) => t + cost(Number(s.paise)), 0);
  return {
    range: r, total: numify(total) as M, gstIncluded: gst > 0, spendSynced: spend.length > 0, spendTotal,
    bySource: bySource.map((x) => ({ ...(numify(x) as M), key: x.key, label: SOURCE_LABEL[x.key] ?? x.key })),
    byOwner: a.s360 === "finance" ? [] : byOwner.map((x) => ({ ...(numify(x) as M), key: x.key, label: x.key ? names.get(x.key) ?? "Staff" : "Unassigned" })),
    byCampaign: camps,
    byDay: perDay(dayRows),
    byBusiness: cat(byBiz, BUSINESS_TYPES.map((b) => b.key), businessLabel),
    byChannel: cat(byChannel, SELL_CHANNELS.map((c) => c.key), channelLabel),
    byShip: cat(byShip, ["b2b", "b2c", "both", "other"], (k) => (k ? shipLabel(k) : "")),
    lost: lost.map((x) => ({ key: x.key, label: lostReasonLabel(x.key) || "Not given", n: Number(x.n) })),
  };
}

export const rate = (n: number, d: number) => (d ? `${Math.round((n / d) * 1000) / 10}%` : "—");
