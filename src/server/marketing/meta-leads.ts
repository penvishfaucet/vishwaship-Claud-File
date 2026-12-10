import "server-only";
import { eq, inArray, sql } from "drizzle-orm";
import { newId } from "@/server/util/ids";
import { getDb, schema } from "@/server/db/client";
import { type MetaLead, ingestMetaLead } from "@/server/crm/leads";
import { activeService, serviceRow } from "@/server/integrations/services";
import { enqueue } from "@/server/jobs/runner";
import { safeFetch } from "@/server/security/safe-fetch";

/**
 * Meta Lead Ads (Instant Form) leads → Admin → CRM Leads.
 *
 * Two ways a lead arrives, both ending in one job per lead (dedupe key metalead:<id>; the lead table is unique by
 * Meta lead ID too, so a lead is stored once):
 *  - instantly: Meta calls /api/webhooks/meta-leads (Page subscribed to "leadgen")
 *  - safety net: every 5 minutes the forms of the Page are read for leads newer than the last poll
 * Configured in Admin → API Keys & Services → Meta Lead Ads.
 */

const GRAPH = "https://graph.facebook.com/v21.0";
export const META_LEADS_HOSTS = ["graph.facebook.com"];
const LEAD_FIELDS = "id,created_time,field_data,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,platform,is_organic";

const call = (url: string) => safeFetch(url, { allowedHosts: META_LEADS_HOSTS, timeoutMs: 20_000 });

async function getJson<T>(url: string): Promise<T> {
  const x = await call(url);
  const j = (await x.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!x.ok || j.error) throw new Error(`Meta: ${j.error?.message ?? `HTTP ${x.status}`}`.slice(0, 300));
  return j;
}
const graph = <T,>(path: string, token: string) => getJson<T>(`${GRAPH}/${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`);

/** The saved token may be a system-user / user token or already a Page token: a Page token for the Page either way. */
export async function pageToken(v: Record<string, string>): Promise<{ token: string; pageName: string }> {
  const j = await graph<{ name?: string; access_token?: string }>(`${encodeURIComponent(v.pageId)}?fields=name,access_token`, v.accessToken);
  return { token: j.access_token || v.accessToken, pageName: j.name ?? v.pageId };
}

/** Sales360 ingestion log: one row per Meta lead ID (how it came, what happened, how often it was seen). */
async function logEvent(metaLeadId: string, patch: Partial<typeof schema.metaLeadEvents.$inferInsert>, bumpSeen = false) {
  const db = await getDb();
  await db.insert(schema.metaLeadEvents).values({ id: newId("mle"), metaLeadId, ...patch })
    .onConflictDoUpdate({ target: schema.metaLeadEvents.metaLeadId, set: { ...patch, ...(bumpSeen ? { seenCount: sql`${schema.metaLeadEvents.seenCount} + 1` } : {}), updatedAt: new Date() } });
}

/** One lead → one job (stored once, retried with back-off when Meta is down). */
export async function queueLead(leadId: string, lead?: MetaLead, via: "webhook" | "poll" | "retry" = lead ? "poll" : "webhook") {
  if (!/^\d{5,25}$/.test(leadId)) return;
  const db = await getDb();
  const [ev] = await db.select({ status: schema.metaLeadEvents.status }).from(schema.metaLeadEvents).where(eq(schema.metaLeadEvents.metaLeadId, leadId));
  if (ev && ["created", "merged", "duplicate"].includes(ev.status) && via !== "retry") { await logEvent(leadId, {}, true); return; } // already in the CRM: just count it
  if (ev) await logEvent(leadId, { status: "queued", ...(via === "retry" ? { via } : {}) }, true); else await logEvent(leadId, { via, status: "queued", formId: lead?.form_id ?? null });
  await enqueue("metaleads.lead", lead ? { leadId, lead } : { leadId }, { dedupeKey: via === "retry" ? `metalead:${leadId}:retry:${Math.floor(Date.now() / 60_000)}` : `metalead:${leadId}` });
}

const formNames = new Map<string, string>();
/** The form's name for attribution, read once per form (best effort: a lead is never held back for it). */
async function formName(formId: string | undefined, token: string | null): Promise<string | undefined> {
  if (!formId) return undefined;
  if (formNames.has(formId)) return formNames.get(formId);
  if (!token) return undefined;
  try { const f = await graph<{ name?: string }>(`${encodeURIComponent(formId)}?fields=name`, token); if (f.name) formNames.set(formId, f.name); return f.name; } catch { return undefined; }
}

/** Job: read the lead (when only its ID came from the webhook) and add it to CRM Leads. Every outcome is logged. */
export async function deliverLead(p: { leadId: string; lead?: MetaLead }) {
  const db = await getDb();
  await db.update(schema.metaLeadEvents).set({ attempts: sql`${schema.metaLeadEvents.attempts} + 1`, updatedAt: new Date() }).where(eq(schema.metaLeadEvents.metaLeadId, p.leadId));
  try {
    let lead = p.lead;
    const v = await activeService("meta_leads");
    const token = v ? (await pageToken(v).catch(() => null))?.token ?? null : null;
    if (!lead) {
      if (!v) throw new Error("Meta Lead Ads service is OFF");
      if (!token) throw new Error("Meta: could not get the Page token");
      lead = await graph<MetaLead>(`${p.leadId}?fields=${LEAD_FIELDS}`, token);
    }
    lead = { ...lead, form_name: lead.form_name ?? (await formName(lead.form_id, token)) };
    const r = await ingestMetaLead(lead);
    await logEvent(p.leadId, { status: r.created ? "created" : r.merged ? "merged" : "duplicate", leadId: r.id, formId: lead.form_id ?? null, fieldNames: (lead.field_data ?? []).map((f) => f.name).slice(0, 40), error: null });
    return r;
  } catch (e) {
    await logEvent(p.leadId, { status: "failed", error: (e as Error).message.slice(0, 300) });
    throw e;
  }
}

/** The job gave up after its retries: shown as "dead" with the last error; Retry failed sends it again. */
export async function markLeadDead(leadId: string, error: string) {
  await logEvent(leadId, { status: "dead", error: error.slice(0, 300) });
}

/** Sales360 → Meta ads → Retry failed: every failed / dead lead ID is queued again. */
export async function retryFailed(): Promise<number> {
  const db = await getDb();
  const rows = await db.select({ id: schema.metaLeadEvents.metaLeadId }).from(schema.metaLeadEvents).where(inArray(schema.metaLeadEvents.status, ["failed", "dead"])).limit(500);
  for (const r of rows) await queueLead(r.id, undefined, "retry");
  return rows.length;
}

const OVERLAP_SEC = 3600;

/** Every 5 minutes: leads of every form of the Page created since the last poll (first run: the last 30 days). */
export async function pollLeads(): Promise<number> {
  const v = await activeService("meta_leads");
  if (!v) return 0;
  const r = await serviceRow("meta_leads");
  const cfg = (r.configPublic as Record<string, unknown> | null) ?? {};
  const startedAt = Math.floor(Date.now() / 1000);
  const since = typeof cfg.leadsPolledAt === "number" ? cfg.leadsPolledAt - OVERLAP_SEC : startedAt - 30 * 86400;
  const { token } = await pageToken(v);
  const filter = encodeURIComponent(JSON.stringify([{ field: "time_created", operator: "GREATER_THAN", value: since }]));
  let n = 0;
  let forms = await graph<{ data: Array<{ id: string }>; paging?: { next?: string } }>(`${encodeURIComponent(v.pageId)}/leadgen_forms?fields=id&limit=100`, token);
  for (let fp = 0; fp < 5; fp++) {
    for (const f of forms.data ?? []) {
      let leads = await graph<{ data: MetaLead[]; paging?: { next?: string } }>(`${f.id}/leads?fields=${LEAD_FIELDS}&filtering=${filter}&limit=100`, token);
      for (let lp = 0; lp < 10; lp++) {
        for (const l of leads.data ?? []) { await queueLead(l.id, l, "poll"); n++; }
        if (!leads.paging?.next) break;
        leads = await getJson<typeof leads>(leads.paging.next);
      }
    }
    if (!forms.paging?.next) break;
    forms = await getJson<typeof forms>(forms.paging.next);
  }
  const db = await getDb();
  await db.update(schema.providerAccounts).set({ configPublic: { ...cfg, leadsPolledAt: startedAt }, lastSuccessAt: new Date() }).where(eq(schema.providerAccounts.id, r.id));
  return n;
}

/** Admin "Test connection": the Page token works and the lead forms can be read. */
export async function testMetaLeads(v: Record<string, string>): Promise<{ ok: true; message: string }> {
  const { token, pageName } = await pageToken(v);
  const forms = await graph<{ data: Array<{ id: string; name?: string }> }>(`${encodeURIComponent(v.pageId)}/leadgen_forms?fields=id,name&limit=50`, token);
  const names = forms.data.map((f) => f.name).filter(Boolean).slice(0, 5).join(", ");
  return { ok: true, message: `Connected: Page “${pageName}”, ${forms.data.length} lead form(s)${names ? ` (${names})` : ""}. Leads will appear in CRM Leads.` };
}
