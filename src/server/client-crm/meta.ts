import "server-only";
import { and, eq } from "drizzle-orm";
import { fromMetaLead, type MetaLead } from "@/server/crm/leads";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { enqueue } from "@/server/jobs/runner";
import { safeFetch } from "@/server/security/safe-fetch";
import { metaAppConfigured, metaAuthUrl } from "@/server/store/meta-connect";
import { CRM_MODULE, type CrmActor } from "./actor";
import { type Connection, connection, idOk, noteResult, saveConnection, secretOf, tokenOk } from "./connections";
import { CrmError, createLead, needOwner } from "./core";

/**
 * Leads of a customer account's own Meta (Facebook / Instagram) lead forms → its own CRM. Two ways to connect:
 *  - token: Page ID + a permanent token from the customer's OWN Meta app. Needs nothing from Vishwaship's app; the
 *    forms are read every 5 minutes.
 *  - facebook: "Connect with Facebook" on Vishwaship's app (META_APP_ID / META_APP_SECRET). Leads arrive at once by
 *    webhook too. Meta lets people WITHOUT a role on the app use it only after Business Verification + App Review.
 */
const HOSTS = ["graph.facebook.com"];
const GRAPH = `https://graph.facebook.com/${process.env.META_GRAPH_VERSION || "v23.0"}`;
export const LEAD_SCOPES = ["pages_show_list", "pages_read_engagement", "pages_manage_metadata", "pages_manage_ads", "ads_management", "leads_retrieval", "business_management"];
const FIELDS = "id,created_time,field_data,ad_id,ad_name,adset_id,adset_name,campaign_id,campaign_name,form_id,platform,is_organic";
type Secret = { token: string };

async function read<T>(url: string, token: string, method = "GET"): Promise<T> {
  const r = await safeFetch(url, { method, allowedHosts: HOSTS, timeoutMs: 20_000, headers: { authorization: `Bearer ${token}` } });
  const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!r.ok || j.error) throw new Error(`Meta: ${j.error?.message ?? `HTTP ${r.status}`}`.slice(0, 250));
  return j;
}
const graph = <T,>(path: string, token: string, method?: string) => read<T>(`${GRAPH}/${path}`, token, method);
/** Meta's "next page" address carries the token; it goes in the header instead. */
const next = (u: string) => { const x = new URL(u); x.searchParams.delete("access_token"); return x.toString(); };

/** The Page's name, its own token, and proof that its lead forms can be read. */
async function checkPage(pageId: string, token: string) {
  const p = await graph<{ name?: string; access_token?: string }>(`${pageId}?fields=name,access_token`, token);
  const pageToken = p.access_token || token;
  const forms = await graph<{ data?: Array<{ id: string; name?: string }> }>(`${pageId}/leadgen_forms?fields=id,name&limit=50`, pageToken);
  return { name: p.name ?? pageId, pageToken, forms: (forms.data ?? []).length };
}
/** A token that ends within days would stop the leads silently: refused, with the reason. */
async function permanent(token: string) {
  const d = await graph<{ data?: { expires_at?: number } }>(`debug_token?input_token=${encodeURIComponent(token)}`, token).catch(() => null);
  const at = d?.data?.expires_at ?? 0;
  if (at && at * 1000 < Date.now() + 7 * 86400_000) throw new CrmError("This is a temporary token and it will stop working soon. Make a permanent one: Meta Business settings → Users → System users → Generate token → Expiration: Never.");
}
export async function connectMetaToken(a: CrmActor, v: { pageId: string; token: string }) {
  needOwner(a);
  const pageId = idOk(v.pageId, "Page ID"), token = tokenOk(v.token);
  await permanent(token);
  const p = await checkPage(pageId, token).catch((e) => { throw new CrmError((e as Error).message); });
  await saveConnection(a, "meta", { externalId: pageId, name: p.name, secret: { token: p.pageToken } satisfies Secret, config: { via: "token", forms: p.forms } });
  await pollNow(a);
  return { name: p.name, forms: p.forms };
}

// ---------------- Connect with Facebook ----------------
export const facebookReady = metaAppConfigured;
const redirectUri = () => `${(process.env.APP_URL ?? (process.env.NODE_ENV === "production" ? "https://vishwaship.in" : "http://localhost:3000")).replace(/\/$/, "")}/api/portal/crm/meta/callback/`;
export const facebookUrl = (a: CrmActor) => { needOwner(a); return metaAuthUrl(a.orgId, { redirect: redirectUri(), scopes: LEAD_SCOPES }); };
type LoginPage = { id: string; name: string; token: string };
/** Back from Facebook: the person's Pages are kept (encrypted) until one is chosen. */
export async function finishFacebook(a: CrmActor, code: string): Promise<number> {
  needOwner(a);
  const ask = async (q: Record<string, string>) => {
    const r = await safeFetch(`${GRAPH}/oauth/access_token?${new URLSearchParams({ client_id: process.env.META_APP_ID!, client_secret: process.env.META_APP_SECRET!, ...q })}`, { allowedHosts: HOSTS, timeoutMs: 20_000 });
    return ((await r.json().catch(() => ({}))) as { access_token?: string }).access_token;
  };
  const short = await ask({ redirect_uri: redirectUri(), code });
  if (!short) throw new CrmError("Facebook did not complete the login. Please try again.");
  const long = (await ask({ grant_type: "fb_exchange_token", fb_exchange_token: short })) ?? short;
  const r = await graph<{ data?: Array<{ id: string; name: string; access_token?: string }> }>("me/accounts?fields=id,name,access_token&limit=100", long).catch((e) => { throw new CrmError((e as Error).message); });
  const pages: LoginPage[] = (r.data ?? []).filter((p) => p.access_token).map((p) => ({ id: p.id, name: p.name, token: p.access_token! }));
  if (!pages.length) throw new CrmError("No Facebook Page was shared. Press Connect again and tick your Page.");
  await saveConnection(a, "meta_login", { externalId: "login", name: "login", secret: pages, config: { pages: pages.map((p) => ({ id: p.id, name: p.name })) } });
  return pages.length;
}
export async function choosePage(a: CrmActor, pageId: string) {
  needOwner(a);
  const login = await connection(a.orgId, "meta_login");
  const page = login && secretOf<LoginPage[]>(login).find((p) => p.id === pageId);
  if (!page) throw new CrmError("Connect Facebook again, then choose your Page");
  const p = await checkPage(page.id, page.token).catch((e) => { throw new CrmError((e as Error).message); });
  // leads at once; without it they still come with the 5-minute check
  const live = await graph<{ success?: boolean }>(`${page.id}/subscribed_apps?subscribed_fields=leadgen`, p.pageToken, "POST").then((x) => x.success !== false, () => false);
  await saveConnection(a, "meta", { externalId: page.id, name: p.name, secret: { token: p.pageToken } satisfies Secret, config: { via: "facebook", forms: p.forms, live } });
  await (await getDb()).delete(schema.ccrmConnections).where(and(eq(schema.ccrmConnections.orgId, a.orgId), eq(schema.ccrmConnections.kind, "meta_login")));
  await pollNow(a);
  return { name: p.name, forms: p.forms };
}

// ---------------- leads in ----------------
const C = schema.ccrmConnections;
async function active(id: string): Promise<Connection | null> {
  const [c] = await (await getDb()).select().from(C).where(and(eq(C.id, id), eq(C.kind, "meta")));
  return c && (await hasFeature(c.orgId, CRM_MODULE)) ? c : null;
}
async function ingest(orgId: string, l: MetaLead) {
  const n = fromMetaLead(l);
  return createLead(orgId, { name: n.name, mobile: n.mobile, email: n.email, city: n.city, company: n.company, interest: n.interest, answers: n.answers, source: "meta_form", campaign: n.campaign, adName: n.adName, formName: l.form_name, metaLeadId: l.id }, null);
}
/** Every form of the Page: leads since the last check (first time: 30 days). Errors are kept for the owner to see. */
export async function pollConnection(id: string): Promise<number> {
  const c = await active(id);
  if (!c) return 0;
  const { token } = secretOf<Secret>(c), cfg = c.config as { polledAt?: number };
  const started = Math.floor(Date.now() / 1000), since = cfg.polledAt ? cfg.polledAt - 3600 : started - 30 * 86400;
  let n = 0;
  try {
    const filter = encodeURIComponent(JSON.stringify([{ field: "time_created", operator: "GREATER_THAN", value: since }]));
    let forms = await graph<{ data?: Array<{ id: string; name?: string }>; paging?: { next?: string } }>(`${c.externalId}/leadgen_forms?fields=id,name&limit=100`, token), count = 0;
    for (let fp = 0; fp < 5; fp++) {
      for (const f of forms.data ?? []) {
        count++;
        let page = await graph<{ data?: MetaLead[]; paging?: { next?: string } }>(`${f.id}/leads?fields=${FIELDS}&filtering=${filter}&limit=100`, token);
        for (let lp = 0; lp < 20; lp++) {
          for (const l of page.data ?? []) if (!(await ingest(c.orgId, { ...l, form_name: f.name })).existing) n++;
          if (!page.paging?.next) break;
          page = await read(next(page.paging.next), token);
        }
      }
      if (!forms.paging?.next) break;
      forms = await read(next(forms.paging.next), token);
    }
    await noteResult(c.id, null, { ...(c.config as object), polledAt: started, forms: count });
  } catch (e) { await noteResult(c.id, (e as Error).message); }
  return n;
}
export async function pollNow(a: CrmActor) {
  const c = await connection(a.orgId, "meta");
  if (!c) throw new CrmError("Connect your Facebook Page first");
  await enqueue("clientcrm.poll", { connectionId: c.id }, { dedupeKey: `clientcrm.poll:${c.id}:now:${Math.floor(Date.now() / 30_000)}` });
}
/** Every 5 minutes, for each connected account. */
export async function schedulePolls(slot: number) {
  for (const c of await (await getDb()).select({ id: C.id }).from(C).where(eq(C.kind, "meta"))) await enqueue("clientcrm.poll", { connectionId: c.id }, { dedupeKey: `clientcrm.poll:${c.id}:${slot}` });
}
/** Webhook of Vishwaship's app: a new lead on a Page some account connected with Facebook. */
export async function queueClientLead(pageId: string, leadId: string): Promise<number> {
  if (!/^\d{5,25}$/.test(pageId) || !/^\d{5,25}$/.test(leadId)) return 0;
  const rows = await (await getDb()).select({ id: C.id }).from(C).where(and(eq(C.kind, "meta"), eq(C.externalId, pageId)));
  for (const c of rows) await enqueue("clientcrm.lead", { connectionId: c.id, leadId }, { dedupeKey: `clientcrm.lead:${c.id}:${leadId}` });
  return rows.length;
}
export async function deliverClientLead(connectionId: string, leadId: string) {
  const c = await active(connectionId);
  if (!c) return;
  const { token } = secretOf<Secret>(c);
  const l = await graph<MetaLead>(`${leadId}?fields=${FIELDS}`, token);
  const form = l.form_id ? await graph<{ name?: string }>(`${l.form_id}?fields=name`, token).catch(() => null) : null;
  await ingest(c.orgId, { ...l, form_name: form?.name });
  await (await getDb()).update(C).set({ lastEventAt: new Date(), lastOkAt: new Date(), lastError: null }).where(eq(C.id, c.id));
}
