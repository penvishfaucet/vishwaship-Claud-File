import "server-only";
import { and, eq, gte, lte } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { activeService, serviceRow } from "@/server/integrations/services";
import { safeFetch } from "@/server/security/safe-fetch";
import { newId } from "@/server/util/ids";
import { META_ADS_CATEGORY, META_GST_BPS } from "./expenses";

/**
 * Vishwaship's own Meta (Facebook / Instagram) ad spend → Profit & Loss.
 *
 * Every 6 hours the ad account's spend per day is read from the Insights API and stored as business expenses with
 * source "meta": the last 7 days (first run: 30) are replaced each time, because Meta finalises a day's spend later,
 * so a day is never counted twice. The API reports spend before tax; GST is 18% of the spend, as Meta India bills it.
 * Configured in Admin → API Keys & Services → Meta Ads spend.
 */

const GRAPH = "https://graph.facebook.com/v21.0";

async function graph<T>(path: string, token: string): Promise<T> {
  const url = path.startsWith("https://") ? path : `${GRAPH}/${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`;
  const x = await safeFetch(url, { allowedHosts: ["graph.facebook.com"], timeoutMs: 20_000 });
  const j = (await x.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!x.ok || j.error) throw new Error(`Meta: ${j.error?.message ?? `HTTP ${x.status}`}`.slice(0, 300));
  return j;
}

const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
export const metaGst = (spendPaise: number) => Math.round((spendPaise * META_GST_BPS) / 10_000);

/** Admin "Test connection": the token can read the ad account, and it bills in rupees. */
export async function testMetaAds(v: Record<string, string>): Promise<{ ok: boolean; message: string }> {
  const a = await graph<{ name?: string; currency?: string; amount_spent?: string }>(`act_${v.adAccountId}?fields=name,currency,amount_spent`, v.accessToken);
  if (a.currency && a.currency !== "INR") return { ok: false, message: `This ad account bills in ${a.currency}, not INR — its spend cannot be added to Profit & Loss` };
  await graph(`act_${v.adAccountId}/insights?level=account&fields=spend&date_preset=last_7d`, v.accessToken);
  return { ok: true, message: `Connected: ${a.name ?? `act_${v.adAccountId}`} (INR) — spend can be read` };
}

/** Read the spend per day and replace the synced window. Returns the days stored, or null when the service is OFF. */
export async function syncMetaAds(now = new Date()): Promise<{ days: number; spendPaise: number } | null> {
  const v = await activeService("meta_ads");
  if (!v) return null;
  const r = await serviceRow("meta_ads");
  const cfg = (r.configPublic as Record<string, unknown> | null) ?? {};
  const db = await getDb();
  try {
    const since = istDay(new Date(now.getTime() - (typeof cfg.adsSyncedAt === "number" ? 7 : 30) * 86400_000)), until = istDay(now);
    const range = encodeURIComponent(JSON.stringify({ since, until }));
    type Row = { spend?: string; date_start?: string; account_currency?: string };
    let page = await graph<{ data: Row[]; paging?: { next?: string } }>(`act_${v.adAccountId}/insights?level=account&fields=spend,account_currency&time_increment=1&time_range=${range}&limit=500`, v.accessToken);
    const got: Row[] = [];
    for (let i = 0; i < 10; i++) { got.push(...(page.data ?? [])); if (!page.paging?.next) break; page = await graph<typeof page>(page.paging.next, v.accessToken); }
    if (got.some((x) => x.account_currency && x.account_currency !== "INR")) throw new Error("The ad account does not bill in INR");
    let days = 0, spendPaise = 0;
    const t = schema.businessExpenses;
    await db.transaction(async (tx) => {
      await tx.delete(t).where(and(eq(t.source, "meta"), gte(t.spentOn, new Date(`${since}T00:00:00+05:30`)), lte(t.spentOn, new Date(`${until}T23:59:59.999+05:30`))));
      for (const x of got) {
        const paise = Math.round(Number(x.spend ?? 0) * 100);
        if (!(paise > 0) || !x.date_start || !/^\d{4}-\d{2}-\d{2}$/.test(x.date_start)) continue;
        await tx.insert(t).values({ id: newId("exp"), category: META_ADS_CATEGORY, spentOn: new Date(`${x.date_start}T12:00:00+05:30`), amountPaise: paise, gstPaise: metaGst(paise), source: "meta", note: `From Meta ad account act_${v.adAccountId}`, createdBy: null });
        days++; spendPaise += paise;
      }
    });
    await db.update(schema.providerAccounts).set({ configPublic: { ...cfg, adsSyncedAt: Math.floor(now.getTime() / 1000), adsError: null }, lastSuccessAt: now }).where(eq(schema.providerAccounts.id, r.id));
    return { days, spendPaise };
  } catch (e) {
    await db.update(schema.providerAccounts).set({ configPublic: { ...cfg, adsError: (e as Error).message.slice(0, 300) } }).where(eq(schema.providerAccounts.id, r.id));
    throw e;
  }
}
