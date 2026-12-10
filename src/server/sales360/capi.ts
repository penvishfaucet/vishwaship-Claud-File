import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { activeService, serviceRow } from "@/server/integrations/services";
import { safeFetch } from "@/server/security/safe-fetch";
import { newId } from "@/server/util/ids";
import { type Stage, WON_STAGES } from "@/lib/sales360";

/**
 * Sales360 phase 6 — Meta both ways.
 * 1) Conversions API for CRM (Admin → API Keys & Services → "Meta Conversions API (CRM)"): when a Meta lead becomes
 *    Qualified or a Converted customer, Meta is told so it can find more leads like it. Only Meta's own lead ID and the
 *    event name are sent — no name, phone, email, KYC or money. Each event once per lead; Meta accepts events up to
 *    7 days old, so older stage changes are left alone. OFF until the service is saved and switched on.
 * 2) Ad spend per campaign per day (the "Meta Ads spend" service's token), for cost per lead / qualified / customer.
 */
const GRAPH = "https://graph.facebook.com/v21.0";
export const CAPI_EVENTS = [
  { key: "qualified", name: "Qualified lead", stages: ["qualified", "requirement", "quotation", "negotiation", "signup_sent", ...WON_STAGES] as Stage[] },
  { key: "converted", name: "Converted customer", stages: ["converted"] as Stage[] },
] as const;
const WINDOW_MS = 7 * 86400_000;

/** Pure: the Meta payload for one CRM event (lead_id only). */
export function capiPayload(metaLeadId: string, eventName: string, at: Date, testCode?: string) {
  return {
    data: [{ action_source: "system_generated", event_name: eventName, event_time: Math.floor(at.getTime() / 1000),
      user_data: { lead_id: metaLeadId }, custom_data: { event_source: "crm", lead_event_source: "Vishwaship Sales360" } }],
    ...(testCode ? { test_event_code: testCode } : {}),
  };
}

/** Every 5 minutes: due CRM events → Meta. Returns counts; does nothing while the service is off. */
export async function sweepCapi(now = new Date()) {
  const v = await activeService("meta_capi");
  if (!v) return { sent: 0, failed: 0, off: true };
  const db = await getDb();
  const L = schema.crmLeads, C = schema.metaCapiEvents;
  let sent = 0, failed = 0;
  for (const ev of CAPI_EVENTS) {
    const due = await db.select({ id: L.id, metaLeadId: L.metaLeadId, at: L.stageChangedAt }).from(L)
      .where(and(isNotNull(L.metaLeadId), inArray(L.stage, ev.stages), gte(L.stageChangedAt, new Date(now.getTime() - WINDOW_MS)),
        sql`not exists (select 1 from ${C} where ${C.leadId} = ${L.id} and ${C.event} = ${ev.key} and (${C.status} = 'sent' or ${C.attempts} >= 5))`)).limit(100);
    for (const l of due) {
      let error: string | null = null;
      try {
        const r = await safeFetch(`${GRAPH}/${encodeURIComponent(v.datasetId)}/events?access_token=${encodeURIComponent(v.accessToken)}`, {
          method: "POST", allowedHosts: ["graph.facebook.com"], timeoutMs: 15_000, headers: { "content-type": "application/json" },
          body: JSON.stringify(capiPayload(l.metaLeadId!, ev.name, l.at ?? now, v.testEventCode || undefined)),
        });
        const j = (await r.json().catch(() => ({}))) as { events_received?: number; error?: { message?: string } };
        if (!r.ok || j.error || !j.events_received) error = `Meta: ${j.error?.message ?? `HTTP ${r.status}`}`.slice(0, 300);
      } catch (e) { error = (e as Error).message.slice(0, 300); }
      await db.insert(C).values({ id: newId("cpe"), leadId: l.id, event: ev.key, status: error ? "failed" : "sent", error })
        .onConflictDoUpdate({ target: [C.leadId, C.event], set: { status: error ? "failed" : "sent", error, attempts: sql`${C.attempts} + 1`, updatedAt: now } });
      if (error) failed++; else sent++;
    }
  }
  return { sent, failed, off: false };
}

export async function capiStatus() {
  const db = await getDb();
  const C = schema.metaCapiEvents;
  const row = await serviceRow("meta_capi").catch(() => null);
  const on = !!(await activeService("meta_capi").catch(() => null));
  const counts = await db.select({ event: C.event, status: C.status, n: sql<number>`count(*)::int` }).from(C).groupBy(C.event, C.status);
  const lastError = (await db.select({ error: C.error, at: C.updatedAt }).from(C).where(eq(C.status, "failed")).orderBy(desc(C.updatedAt)).limit(1))[0] ?? null;
  return { configured: !!row?.secretsEnc, on, counts: counts.map((c) => ({ ...c, n: Number(c.n) })), lastError };
}

/** Every 6 hours (with the account spend): spend per campaign per day; the last 7 days are replaced (first run 90). */
export async function syncCampaignSpend(now = new Date()) {
  const v = await activeService("meta_ads");
  if (!v) return null;
  const db = await getDb();
  const S = schema.metaCampaignSpend;
  const [any] = await db.select({ id: S.id }).from(S).limit(1);
  const day = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  const since = day(new Date(now.getTime() - (any ? 7 : 90) * 86400_000)), until = day(now);
  type Row = { spend?: string; date_start?: string; campaign_id?: string; campaign_name?: string; account_currency?: string };
  const range = encodeURIComponent(JSON.stringify({ since, until }));
  let url = `${GRAPH}/act_${encodeURIComponent(v.adAccountId)}/insights?level=campaign&fields=campaign_id,campaign_name,spend,account_currency&time_increment=1&time_range=${range}&limit=500&access_token=${encodeURIComponent(v.accessToken)}`;
  const got: Row[] = [];
  for (let i = 0; i < 20 && url; i++) {
    const r = await safeFetch(url, { allowedHosts: ["graph.facebook.com"], timeoutMs: 20_000 });
    const j = (await r.json().catch(() => ({}))) as { data?: Row[]; paging?: { next?: string }; error?: { message?: string } };
    if (!r.ok || j.error) throw new Error(`Meta: ${j.error?.message ?? `HTTP ${r.status}`}`.slice(0, 300));
    got.push(...(j.data ?? []));
    url = j.paging?.next ?? "";
  }
  if (got.some((x) => x.account_currency && x.account_currency !== "INR")) throw new Error("The ad account does not bill in INR");
  await db.transaction(async (tx) => {
    await tx.delete(S).where(and(gte(S.day, since), sql`${S.day} <= ${until}`));
    for (const x of got) {
      const paise = Math.round(Number(x.spend ?? 0) * 100);
      if (!(paise > 0) || !x.campaign_id || !/^\d{4}-\d{2}-\d{2}$/.test(x.date_start ?? "")) continue;
      await tx.insert(S).values({ id: newId("mcs"), day: x.date_start!, campaignId: x.campaign_id, campaignName: (x.campaign_name ?? "").slice(0, 200), spendPaise: paise })
        .onConflictDoUpdate({ target: [S.day, S.campaignId], set: { spendPaise: paise, campaignName: (x.campaign_name ?? "").slice(0, 200), updatedAt: now } });
    }
  });
  return got.length;
}
