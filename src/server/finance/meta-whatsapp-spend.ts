import "server-only";
import { and, eq, gte, lte } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { activeService, serviceRow } from "@/server/integrations/services";
import { safeFetch } from "@/server/security/safe-fetch";
import { newId } from "@/server/util/ids";
import { META_GST_BPS, WHATSAPP_CATEGORY } from "./expenses";

/**
 * What Meta bills Vishwaship for WhatsApp messages → Profit & Loss (owner 2026-12-07: "WhatsApp ke kharche P&L me nahi
 * ja rahe; GST alag maintain hona chahiye").
 *
 * Every 6 hours the WhatsApp Business Account's cost per day is read from Meta's pricing analytics and stored as business
 * expenses with source "meta_wa": the bill before tax, and Meta's 18% GST on it kept apart. The last 7 days (first run: 30)
 * are replaced each time, because Meta finalises a day's cost later — a day is never counted twice. The GST is input
 * credit (lowers GST payable) only when the owner says the GSTIN is on the WhatsApp billing (Admin → API Keys & Services →
 * Meta WhatsApp → "yes"); otherwise it is a cost. Every message the business number sends is counted — buyer updates, COD,
 * CRM, onboarding and offers — so the per-message provider rate in P&L must stay ₹0 or it would be counted twice.
 */

const GRAPH = "https://graph.facebook.com/v21.0";

const istDay = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
export const waGst = (paise: number) => Math.round((paise * META_GST_BPS) / 10_000);

type Point = { start?: number; end?: number; cost?: number; volume?: number; pricing_category?: string };

/** Cost per IST day (paise) and the message categories behind it, from Meta's data points. */
export function waCostByDay(points: Point[]): Map<string, { paise: number; detail: Map<string, number> }> {
  const out = new Map<string, { paise: number; detail: Map<string, number> }>();
  for (const p of points) {
    const paise = Math.round(Number(p.cost ?? 0) * 100);
    if (!(paise > 0) || typeof p.start !== "number") continue;
    const day = istDay(new Date(p.start * 1000));
    const d = out.get(day) ?? { paise: 0, detail: new Map<string, number>() };
    d.paise += paise;
    const cat = (p.pricing_category ?? "OTHER").toLowerCase().replace(/_/g, " ");
    d.detail.set(cat, (d.detail.get(cat) ?? 0) + Number(p.volume ?? 0));
    out.set(day, d);
  }
  return out;
}

/** Read the WhatsApp cost per day and replace the synced window. Returns the days stored, or null when not connected. */
export async function syncWhatsappSpend(now = new Date()): Promise<{ days: number; costPaise: number } | null> {
  const v = await activeService("meta_whatsapp");
  if (!v?.wabaId || !v.accessToken) return null;
  const r = await serviceRow("meta_whatsapp");
  const cfg = (r.configPublic as Record<string, unknown> | null) ?? {};
  const db = await getDb();
  try {
    const sinceDay = istDay(new Date(now.getTime() - (typeof cfg.waSpendSyncedAt === "number" ? 7 : 30) * 86400_000)), untilDay = istDay(now);
    const start = Math.floor(new Date(`${sinceDay}T00:00:00+05:30`).getTime() / 1000), end = Math.floor(now.getTime() / 1000);
    const fields = `currency,pricing_analytics.start(${start}).end(${end}).granularity(DAILY).dimensions(${encodeURIComponent('["PRICING_CATEGORY"]')})`;
    const x = await safeFetch(`${GRAPH}/${encodeURIComponent(v.wabaId)}?fields=${fields}&access_token=${encodeURIComponent(v.accessToken)}`, { allowedHosts: ["graph.facebook.com"], timeoutMs: 20_000 });
    const j = (await x.json().catch(() => ({}))) as { currency?: string; pricing_analytics?: { data?: Array<{ data_points?: Point[] }> }; error?: { message?: string } };
    if (!x.ok || j.error) throw new Error(`Meta: ${j.error?.message ?? `HTTP ${x.status}`}`.slice(0, 300));
    if (j.currency && j.currency !== "INR") throw new Error(`The WhatsApp account bills in ${j.currency}, not INR`);
    const byDay = waCostByDay((j.pricing_analytics?.data ?? []).flatMap((d) => d.data_points ?? []));
    const credit = v.gstCredit === "yes";
    let days = 0, costPaise = 0;
    const t = schema.businessExpenses;
    await db.transaction(async (tx) => {
      await tx.delete(t).where(and(eq(t.source, "meta_wa"), gte(t.spentOn, new Date(`${sinceDay}T00:00:00+05:30`)), lte(t.spentOn, new Date(`${untilDay}T23:59:59.999+05:30`))));
      for (const [day, d] of byDay) {
        if (day < sinceDay || day > untilDay) continue;
        const detail = [...d.detail].map(([c, n]) => `${n} ${c}`).join(", ");
        await tx.insert(t).values({ id: newId("exp"), category: WHATSAPP_CATEGORY, spentOn: new Date(`${day}T12:00:00+05:30`), amountPaise: d.paise, gstPaise: waGst(d.paise), gstCredit: credit,
          source: "meta_wa", note: `WhatsApp bill from Meta${detail ? ` — ${detail}` : ""}`.slice(0, 200), createdBy: null });
        days++; costPaise += d.paise;
      }
    });
    await db.update(schema.providerAccounts).set({ configPublic: { ...cfg, waSpendSyncedAt: Math.floor(now.getTime() / 1000), waSpendError: null } }).where(eq(schema.providerAccounts.id, r.id));
    return { days, costPaise };
  } catch (e) {
    await db.update(schema.providerAccounts).set({ configPublic: { ...cfg, waSpendError: (e as Error).message.slice(0, 300) } }).where(eq(schema.providerAccounts.id, r.id));
    throw e;
  }
}

/** WhatsApp bill connection as Profit & Loss shows it. */
export async function whatsappSpendStatus(): Promise<{ on: boolean; gstCredit: boolean; syncedAt: Date | null; error: string | null }> {
  const v = await activeService("meta_whatsapp");
  if (!v?.wabaId) return { on: false, gstCredit: false, syncedAt: null, error: null };
  const r = await serviceRow("meta_whatsapp");
  const cfg = (r.configPublic as { waSpendSyncedAt?: number; waSpendError?: string | null } | null) ?? {};
  return { on: true, gstCredit: v.gstCredit === "yes", syncedAt: typeof cfg.waSpendSyncedAt === "number" ? new Date(cfg.waSpendSyncedAt * 1000) : null, error: cfg.waSpendError ?? null };
}
