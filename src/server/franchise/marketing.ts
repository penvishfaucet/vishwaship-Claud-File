import "server-only";
import { and, desc, eq, gte, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { decrypt, encrypt } from "@/server/security/crypto";
import { safeFetch } from "@/server/security/safe-fetch";
import type { PnlRange } from "@/server/finance/pnl";
import { FranchiseError } from "./service";
import type { FrContext } from "./team";

/**
 * Franchise marketing (owner 2026-11-29).
 *  - Campaigns: each gets a tracked signup link /r/<code>/?c=<slug> (+ UTM tags and a QR). The click is remembered
 *    for 30 days in this browser; the last campaign clicked wins (last-click attribution). Signups without a campaign
 *    are shown as "Direct / referral link".
 *  - Leads: added by hand, from the franchise's own Meta lead form, or matched when the person signs up. One lead per
 *    franchise + mobile (a duplicate merges). An existing customer never changes owner because of a lead or an ad link.
 *  - Funnel: Lead → Signup → KYC approved → First shipment → Repeat (2+ shipments), per campaign, with spend.
 *  - Meta Lead Ads: the franchise connects its own Facebook Page (Page ID + access token, stored encrypted, never
 *    shown again); its lead forms are read every 10 minutes into its Leads. Only that franchise sees them.
 */
export const CHANNELS = { meta: "Facebook / Instagram ads", google: "Google ads", whatsapp: "WhatsApp", instagram: "Instagram (organic)", offline: "Offline (poster, visit, event)", other: "Other" } as const;
export type Channel = keyof typeof CHANNELS;
export const LEAD_STATUS = { new: "New", contacted: "Contacted", interested: "Interested", signed_up: "Signed up", lost: "Not interested" } as const;
export type LeadStatus = keyof typeof LEAD_STATUS;
export const CAMPAIGN_COOKIE = "vs_ref_c";

const tenDigits = (m: string | null | undefined) => { const d = String(m ?? "").replace(/\D/g, "").replace(/^(91|0)(?=\d{10}$)/, ""); return /^[6-9]\d{9}$/.test(d) ? d : null; };
export const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "campaign";
export const validSlug = (s: string | null | undefined) => (s && /^[a-z0-9-]{1,40}$/.test(s) ? s : null);

/** The tracked link for a campaign (UTM tags for analytics tools; ?c= is what Vishwaship uses). */
export const campaignLink = (base: string, code: string, c: { slug: string; channel: string }) =>
  `${base}/r/${code}/?c=${encodeURIComponent(c.slug)}&utm_source=${encodeURIComponent(c.channel)}&utm_medium=franchise&utm_campaign=${encodeURIComponent(c.slug)}`;

// ---------------- campaigns ----------------
export const CampaignInput = z.object({ name: z.string().trim().min(2, "Name the campaign").max(60), channel: z.enum(Object.keys(CHANNELS) as [Channel, ...Channel[]]) });

export async function createCampaign(ctx: FrContext, input: z.input<typeof CampaignInput>) {
  if (ctx.franchise.status !== "active") throw new FranchiseError("Campaigns can be added only while the franchise is active");
  const c = CampaignInput.parse(input);
  const db = await getDb();
  const taken = new Set((await db.select({ slug: schema.franchiseCampaigns.slug }).from(schema.franchiseCampaigns).where(eq(schema.franchiseCampaigns.franchiseId, ctx.franchise.id))).map((r) => r.slug));
  if (taken.size >= 100) throw new FranchiseError("Up to 100 campaigns per franchise. Archive old ones first.");
  let slug = slugify(c.name);
  for (let i = 2; taken.has(slug); i++) slug = `${slugify(c.name).slice(0, 26)}-${i}`;
  const id = newId("fcm");
  await db.insert(schema.franchiseCampaigns).values({ id, franchiseId: ctx.franchise.id, slug, name: c.name, channel: c.channel });
  await audit({ actorUserId: ctx.franchise.userId, actorKind: "franchise", action: "franchise.campaign_add", targetType: "franchise", targetId: ctx.franchise.id, details: { id, slug, channel: c.channel } });
  return { id, slug };
}

export async function archiveCampaign(ctx: FrContext, id: string) {
  const db = await getDb();
  const r = await db.update(schema.franchiseCampaigns).set({ archivedAt: new Date() }).where(and(eq(schema.franchiseCampaigns.id, id), eq(schema.franchiseCampaigns.franchiseId, ctx.franchise.id))).returning({ id: schema.franchiseCampaigns.id });
  if (!r.length) throw new FranchiseError("Campaign not found");
}

export async function campaignsOf(franchiseId: string, includeArchived = false) {
  const db = await getDb();
  return db.select().from(schema.franchiseCampaigns).where(and(eq(schema.franchiseCampaigns.franchiseId, franchiseId), includeArchived ? undefined : isNull(schema.franchiseCampaigns.archivedAt))).orderBy(desc(schema.franchiseCampaigns.createdAt));
}

/** Campaign by slug, only if it belongs to this franchise (used by the signup link). */
export async function campaignBySlug(franchiseId: string, slug: string | null | undefined) {
  const s = validSlug(slug);
  if (!s) return null;
  const db = await getDb();
  const [c] = await db.select().from(schema.franchiseCampaigns).where(and(eq(schema.franchiseCampaigns.franchiseId, franchiseId), eq(schema.franchiseCampaigns.slug, s)));
  return c ?? null;
}

// ---------------- leads ----------------
export const LeadInput = z.object({
  name: z.string().trim().min(2, "Enter the name").max(80),
  mobile: z.string().trim().max(20).optional().transform((v) => (v ? tenDigits(v) ?? "bad" : null)).refine((v) => v !== "bad", "Enter a 10-digit mobile number"),
  email: z.string().trim().toLowerCase().max(160).optional().transform((v) => v || null).refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v), "Enter a valid email"),
  city: z.string().trim().max(60).optional().transform((v) => v || null),
  campaignId: z.string().max(40).optional().transform((v) => v || null),
  notes: z.string().trim().max(500).optional().transform((v) => v ?? ""),
}).refine((v) => v.mobile || v.email, "Enter a mobile number or email");

/** Customer account behind a mobile / email, if any (to link a lead or keep ownership as it is). */
async function customerOrgOf(mobile: string | null, email: string | null) {
  if (!mobile && !email) return null;
  const db = await getDb();
  const [u] = await db.select({ orgId: schema.users.orgId }).from(schema.users)
    .where(and(eq(schema.users.kind, "customer"), or(mobile ? eq(schema.users.mobile, mobile) : sql`false`, email ? eq(schema.users.email, email) : sql`false`))).limit(1);
  if (!u?.orgId) return null;
  const [o] = await db.select({ id: schema.orgs.id, franchiseId: schema.orgs.franchiseId }).from(schema.orgs).where(eq(schema.orgs.id, u.orgId));
  return o ?? null;
}

/**
 * Add a lead (or merge it into the one with the same mobile). A person who is already this franchise's customer is
 * marked Signed up; one who is with Vishwaship directly or another franchise is noted, and ownership does not change.
 */
export async function addLead(franchiseId: string, input: z.input<typeof LeadInput>, source: "manual" | "meta_form" | "signup", by: string | null, metaLeadId?: string) {
  const l = LeadInput.parse(input);
  const db = await getDb();
  if (l.campaignId) {
    const [c] = await db.select({ id: schema.franchiseCampaigns.id }).from(schema.franchiseCampaigns).where(and(eq(schema.franchiseCampaigns.id, l.campaignId), eq(schema.franchiseCampaigns.franchiseId, franchiseId)));
    if (!c) throw new FranchiseError("Campaign not found");
  }
  if (metaLeadId) {
    const [seen] = await db.select({ id: schema.franchiseLeads.id }).from(schema.franchiseLeads).where(eq(schema.franchiseLeads.metaLeadId, metaLeadId));
    if (seen) return { id: seen.id, duplicate: true };
  }
  const org = await customerOrgOf(l.mobile, l.email);
  const mine = org?.franchiseId === franchiseId;
  const elsewhere = org && !mine ? "Already a Vishwaship customer (not yours); ownership stays as it is." : "";
  if (l.mobile) {
    const [dup] = await db.select().from(schema.franchiseLeads).where(and(eq(schema.franchiseLeads.franchiseId, franchiseId), eq(schema.franchiseLeads.mobile, l.mobile)));
    if (dup) {
      const note = [dup.notes, l.notes, source === "meta_form" ? "Filled the lead form again." : ""].filter(Boolean).join("\n").slice(-2000);
      await db.update(schema.franchiseLeads).set({ notes: note, campaignId: dup.campaignId ?? l.campaignId, email: dup.email ?? l.email, updatedAt: new Date() }).where(eq(schema.franchiseLeads.id, dup.id));
      return { id: dup.id, duplicate: true };
    }
  }
  const id = newId("fld");
  await db.insert(schema.franchiseLeads).values({
    id, franchiseId, campaignId: l.campaignId, name: l.name, mobile: l.mobile, email: l.email, city: l.city, source, metaLeadId: metaLeadId ?? null,
    status: mine ? "signed_up" : "new", orgId: mine ? org!.id : null, notes: [l.notes, elsewhere].filter(Boolean).join("\n"), assignedUserId: by,
  }).onConflictDoNothing();
  return { id, duplicate: false };
}

export const LeadUpdate = z.object({
  status: z.enum(Object.keys(LEAD_STATUS) as [LeadStatus, ...LeadStatus[]]),
  notes: z.string().trim().max(2000).default(""),
  followUpOn: z.string().optional().transform((v) => (v && /^\d{4}-\d{2}-\d{2}$/.test(v) ? new Date(`${v}T10:00:00+05:30`) : null)),
});
export async function updateLead(ctx: FrContext, id: string, input: z.input<typeof LeadUpdate>) {
  const u = LeadUpdate.parse(input);
  const db = await getDb();
  const [l] = await db.select().from(schema.franchiseLeads).where(and(eq(schema.franchiseLeads.id, id), eq(schema.franchiseLeads.franchiseId, ctx.franchise.id)));
  if (!l) throw new FranchiseError("Lead not found");
  // "Signed up" is set by the system when the account is created through this franchise, never by hand
  const status = u.status === "signed_up" && !l.orgId ? l.status : l.orgId ? "signed_up" : u.status;
  await db.update(schema.franchiseLeads).set({ status, notes: u.notes, followUpOn: u.followUpOn, updatedAt: new Date() }).where(eq(schema.franchiseLeads.id, l.id));
}

export async function leadsOf(franchiseId: string, f: { status?: string; due?: boolean; q?: string } = {}) {
  const db = await getDb();
  const q = (f.q ?? "").trim().toLowerCase();
  return db.select({ l: schema.franchiseLeads, campaign: schema.franchiseCampaigns.name }).from(schema.franchiseLeads)
    .leftJoin(schema.franchiseCampaigns, eq(schema.franchiseCampaigns.id, schema.franchiseLeads.campaignId))
    .where(and(eq(schema.franchiseLeads.franchiseId, franchiseId),
      f.status && f.status in LEAD_STATUS ? eq(schema.franchiseLeads.status, f.status) : undefined,
      f.due ? and(lte(schema.franchiseLeads.followUpOn, new Date()), inArray(schema.franchiseLeads.status, ["new", "contacted", "interested"])) : undefined,
      q ? sql`(lower(${schema.franchiseLeads.name}) like ${`%${q}%`} or ${schema.franchiseLeads.mobile} like ${`%${q.replace(/\D/g, "") || "~"}%`} or lower(coalesce(${schema.franchiseLeads.email}, '')) like ${`%${q}%`})` : undefined))
    .orderBy(desc(schema.franchiseLeads.updatedAt)).limit(500);
}

/** A customer just signed up through this franchise: link the matching lead (or add one), with the campaign. */
export async function leadSignedUp(franchiseId: string, orgId: string, campaignId: string | null) {
  const db = await getDb();
  const [u] = await db.select({ name: schema.users.name, mobile: schema.users.mobile, email: schema.users.email }).from(schema.users)
    .where(and(eq(schema.users.orgId, orgId), eq(schema.users.kind, "customer"))).limit(1);
  if (!u) return;
  const mobile = tenDigits(u.mobile), email = u.email?.toLowerCase() ?? null;
  const [l] = await db.select().from(schema.franchiseLeads).where(and(eq(schema.franchiseLeads.franchiseId, franchiseId), isNull(schema.franchiseLeads.orgId),
    or(mobile ? eq(schema.franchiseLeads.mobile, mobile) : sql`false`, email ? eq(schema.franchiseLeads.email, email) : sql`false`))).limit(1);
  if (l) await db.update(schema.franchiseLeads).set({ orgId, status: "signed_up", campaignId: l.campaignId ?? campaignId, updatedAt: new Date() }).where(eq(schema.franchiseLeads.id, l.id));
  else await db.insert(schema.franchiseLeads).values({ id: newId("fld"), franchiseId, campaignId, name: u.name || "Customer", mobile, email, source: "signup", status: "signed_up", orgId }).onConflictDoNothing();
}

// ---------------- funnel and campaign report ----------------
export type FunnelRow = { key: string; name: string; channel: string | null; leads: number; signups: number; kyc: number; firstShipment: number; repeat: number; spendPaise: number; revenuePaise: number; marginPaise: number };

/**
 * Funnel for a period (leads by created date, signups by link date). Shipment stages count any shipment of those
 * signups up to today. Revenue / margin = customer freight and the franchise's margin on their shipments in the period.
 */
export async function funnel(franchiseId: string, range: PnlRange) {
  const db = await getDb();
  const within = (col: Parameters<typeof gte>[0]) => (range ? and(gte(col, range.from), lte(col, range.to)) : undefined);
  const [camps, leads, orgs, spend] = await Promise.all([
    campaignsOf(franchiseId, true),
    db.select({ c: schema.franchiseLeads.campaignId, n: sql<number>`count(*)::int` }).from(schema.franchiseLeads).where(and(eq(schema.franchiseLeads.franchiseId, franchiseId), within(schema.franchiseLeads.createdAt))).groupBy(schema.franchiseLeads.campaignId),
    db.select({ id: schema.orgs.id, c: schema.orgs.franchiseCampaignId, kyc: schema.orgs.kycStatus }).from(schema.orgs).where(and(eq(schema.orgs.franchiseId, franchiseId), within(schema.orgs.franchiseLinkedAt))),
    db.select({ c: schema.franchiseExpenses.campaignId, amt: sql<number>`coalesce(sum(${schema.franchiseExpenses.amountPaise}), 0)::bigint` }).from(schema.franchiseExpenses)
      .where(and(eq(schema.franchiseExpenses.franchiseId, franchiseId), isNull(schema.franchiseExpenses.deletedAt), sql`${schema.franchiseExpenses.campaignId} is not null`, within(schema.franchiseExpenses.spentOn))).groupBy(schema.franchiseExpenses.campaignId),
  ]);
  const ids = orgs.map((o) => o.id);
  const ships = ids.length ? await db.select({ orgId: schema.shipments.orgId, n: sql<number>`count(*)::int` }).from(schema.shipments)
    .where(and(inArray(schema.shipments.orgId, ids), eq(schema.shipments.bookingStatus, "confirmed"), ne(schema.shipments.status, "cancelled"))).groupBy(schema.shipments.orgId) : [];
  const { shipmentPnl } = await import("./pnl");
  const pnl = ids.length ? (await shipmentPnl({ range, franchiseId })).filter((s) => s.franchiseId === franchiseId) : [];
  const row = (key: string, name: string, channel: string | null, match: (c: string | null) => boolean): FunnelRow => {
    const os = orgs.filter((o) => match(o.c));
    const set = new Set(os.map((o) => o.id));
    const n = (id: string) => ships.find((s) => s.orgId === id)?.n ?? 0;
    const mine = pnl.filter((s) => set.has(s.orgId));
    return {
      key, name, channel, leads: leads.filter((l) => match(l.c)).reduce((s, l) => s + l.n, 0), signups: os.length, kyc: os.filter((o) => o.kyc === "approved").length,
      firstShipment: os.filter((o) => n(o.id) >= 1).length, repeat: os.filter((o) => n(o.id) >= 2).length,
      spendPaise: spend.filter((x) => match(x.c)).reduce((s, x) => s + Number(x.amt), 0),
      revenuePaise: mine.reduce((s, x) => s + x.revenuePaise, 0), marginPaise: mine.reduce((s, x) => s + x.franchiseMarginPaise, 0),
    };
  };
  const rows = camps.map((c) => row(c.id, c.name, c.channel, (x) => x === c.id));
  const none = row("none", "Direct / referral link (no campaign)", null, (x) => x == null || !camps.some((c) => c.id === x));
  const all = row("all", "All", null, () => true);
  return { rows, none, all };
}

/** Cost per step, or null when there is nothing to divide by. */
export const costPer = (spend: number, n: number) => (n > 0 && spend > 0 ? Math.round(spend / n) : null);

// ---------------- the franchise's own Meta lead forms ----------------
const GRAPH = "https://graph.facebook.com/v21.0";
const graph = async <T,>(path: string, token: string): Promise<T> => {
  const url = path.startsWith("https://") ? path : `${GRAPH}/${path}${path.includes("?") ? "&" : "?"}access_token=${encodeURIComponent(token)}`;
  const r = await safeFetch(url, { allowedHosts: ["graph.facebook.com"], timeoutMs: 20_000 });
  const j = (await r.json().catch(() => ({}))) as T & { error?: { message?: string } };
  if (!r.ok || j.error) throw new Error(`Meta: ${j.error?.message ?? `HTTP ${r.status}`}`.slice(0, 300));
  return j;
};
async function pageTokenFor(pageId: string, token: string) {
  const j = await graph<{ name?: string; access_token?: string }>(`${encodeURIComponent(pageId)}?fields=name,access_token`, token);
  return { token: j.access_token || token, name: j.name ?? pageId };
}

/** Connect (or replace) the franchise's Facebook Page: checks the Page and its lead forms can be read, then stores the token encrypted. */
export async function connectMeta(ctx: FrContext, pageIdIn: string, tokenIn: string) {
  if (!ctx.owner) throw new FranchiseError("Only the franchise owner can connect Facebook");
  const pageId = pageIdIn.trim(), token = tokenIn.trim();
  if (!/^\d{5,25}$/.test(pageId)) throw new FranchiseError("Enter the numeric Facebook Page ID");
  if (token.length < 20 || token.length > 1000 || /\s/.test(token)) throw new FranchiseError("Paste the full access token");
  let name: string, forms: number;
  try {
    const p = await pageTokenFor(pageId, token);
    name = p.name;
    forms = (await graph<{ data: unknown[] }>(`${encodeURIComponent(pageId)}/leadgen_forms?fields=id&limit=50`, p.token)).data.length;
  } catch (e) { throw new FranchiseError(`Could not read this Page's lead forms. ${(e as Error).message}`); }
  const db = await getDb();
  await db.update(schema.franchises).set({ metaPageId: pageId, metaTokenEnc: encrypt(token), metaPageName: name, metaError: null, metaPolledAt: null, updatedAt: new Date() }).where(eq(schema.franchises.id, ctx.franchise.id));
  await audit({ actorUserId: ctx.franchise.userId, actorKind: "franchise", action: "franchise.meta_connect", targetType: "franchise", targetId: ctx.franchise.id, details: { pageId, pageName: name, forms } });
  return { name, forms };
}

export async function disconnectMeta(actorUserId: string, franchiseId: string, by: "franchise" | "staff") {
  const db = await getDb();
  await db.update(schema.franchises).set({ metaPageId: null, metaTokenEnc: null, metaPageName: null, metaError: null, updatedAt: new Date() }).where(eq(schema.franchises.id, franchiseId));
  await audit({ actorUserId, actorKind: by, action: "franchise.meta_disconnect", targetType: "franchise", targetId: franchiseId });
}

type MetaLead = { id: string; created_time?: string; campaign_name?: string; field_data?: Array<{ name: string; values?: string[] }> };
/** Every 10 minutes: new leads from each connected franchise Page's lead forms (first run: last 30 days). */
export async function pollFranchiseMeta(now = new Date()) {
  const db = await getDb();
  const frs = await db.select().from(schema.franchises).where(and(eq(schema.franchises.status, "active"), sql`${schema.franchises.metaPageId} is not null`, sql`${schema.franchises.metaTokenEnc} is not null`));
  let total = 0;
  for (const f of frs) {
    const since = Math.floor(((f.metaPolledAt?.getTime() ?? now.getTime() - 30 * 86400_000) - 3600_000) / 1000);
    try {
      const { token } = await pageTokenFor(f.metaPageId!, decrypt(f.metaTokenEnc!));
      const camps = await campaignsOf(f.id, true);
      const filter = encodeURIComponent(JSON.stringify([{ field: "time_created", operator: "GREATER_THAN", value: since }]));
      const forms = await graph<{ data: Array<{ id: string }> }>(`${encodeURIComponent(f.metaPageId!)}/leadgen_forms?fields=id&limit=100`, token);
      for (const form of forms.data ?? []) {
        let page = await graph<{ data: MetaLead[]; paging?: { next?: string } }>(`${form.id}/leads?fields=id,created_time,campaign_name,field_data&filtering=${filter}&limit=100`, token);
        for (let i = 0; i < 10; i++) {
          for (const l of page.data ?? []) {
            const v = (k: RegExp) => (l.field_data ?? []).find((x) => k.test(x.name.toLowerCase()))?.values?.join(" ").trim() ?? "";
            const name = [v(/^(full_name|name|first_name)$/), v(/^last_name$/)].filter(Boolean).join(" ") || "Facebook lead";
            const camp = camps.find((c) => l.campaign_name && c.name.toLowerCase() === l.campaign_name.toLowerCase());
            try {
              await addLead(f.id, { name, mobile: v(/phone|mobile|whatsapp/) || undefined, email: v(/^email$/) || undefined, city: v(/^city$/) || undefined, campaignId: camp?.id, notes: l.campaign_name ? `Meta campaign: ${l.campaign_name}` : "" }, "meta_form", null, l.id);
              total++;
            } catch { /* a lead without a usable mobile or email is skipped */ }
          }
          if (!page.paging?.next) break;
          page = await graph<typeof page>(page.paging.next, token);
        }
      }
      await db.update(schema.franchises).set({ metaPolledAt: now, metaError: null }).where(eq(schema.franchises.id, f.id));
    } catch (e) {
      await db.update(schema.franchises).set({ metaError: (e as Error).message.slice(0, 300) }).where(eq(schema.franchises.id, f.id));
    }
  }
  return total;
}

/** Admin: marketing per franchise for the period (leads, signups, first shippers, ad spend). */
export async function networkMarketing(range: PnlRange) {
  const db = await getDb();
  const frs = await db.select({ id: schema.franchises.id }).from(schema.franchises);
  const out = new Map<string, FunnelRow>();
  for (const f of frs) out.set(f.id, (await funnel(f.id, range)).all);
  return out;
}

// ---------------- Meta Ads spend (the franchise's own ad account) ----------------
/**
 * Connect the franchise's Meta ad account (act_…). Uses the same encrypted token as the lead form (it needs the
 * ads_read permission too). Spend is read per campaign per day and lands in the franchise's expenses (source "meta",
 * category ads), matched to a franchise campaign of the same name — so cost per lead / shipping customer is automatic.
 */
export async function connectMetaAds(ctx: FrContext, adAccountIn: string) {
  if (!ctx.owner) throw new FranchiseError("Only the franchise owner can connect the ad account");
  if (!ctx.franchise.metaTokenEnc) throw new FranchiseError("Connect your Facebook Page first (the same token is used)");
  const id = adAccountIn.trim().replace(/^act_/, "");
  if (!/^\d{5,25}$/.test(id)) throw new FranchiseError("Enter the numeric ad account ID (Ads Manager → account ID)");
  let name = "", currency = "";
  try {
    const j = await graph<{ name?: string; currency?: string }>(`act_${id}?fields=name,currency`, decrypt(ctx.franchise.metaTokenEnc));
    name = j.name ?? id; currency = j.currency ?? "";
  } catch (e) { throw new FranchiseError(`Could not read this ad account. Give the token the ads_read permission. ${(e as Error).message}`); }
  if (currency && currency !== "INR") throw new FranchiseError(`This ad account is in ${currency}. Only INR ad accounts can be added.`);
  const db = await getDb();
  await db.update(schema.franchises).set({ metaAdAccountId: id, metaAdsSyncedAt: null, updatedAt: new Date() }).where(eq(schema.franchises.id, ctx.franchise.id));
  await audit({ actorUserId: ctx.franchise.userId, actorKind: "franchise", action: "franchise.meta_ads_connect", targetType: "franchise", targetId: ctx.franchise.id, details: { adAccount: id, name } });
  return name;
}

/** Does this campaign already get its spend from Meta (then hand-entered ad spend for it would count twice)? */
export async function campaignHasMetaSpend(campaignId: string) {
  const db = await getDb();
  const [r] = await db.select({ id: schema.franchiseExpenses.id }).from(schema.franchiseExpenses)
    .where(and(eq(schema.franchiseExpenses.campaignId, campaignId), eq(schema.franchiseExpenses.source, "meta"), isNull(schema.franchiseExpenses.deletedAt))).limit(1);
  return !!r;
}

/**
 * Every 6 hours: the last 7 days (first run: 30) of spend per campaign per day for each connected ad account.
 * The synced days are replaced (Meta finalises spend a day or two later), so a day is never counted twice.
 */
export async function syncMetaAdSpend(now = new Date()) {
  const db = await getDb();
  const frs = await db.select().from(schema.franchises).where(and(eq(schema.franchises.status, "active"), sql`${schema.franchises.metaAdAccountId} is not null`, sql`${schema.franchises.metaTokenEnc} is not null`));
  const day = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10);
  let rows = 0;
  for (const f of frs) {
    try {
      const since = day(new Date(now.getTime() - (f.metaAdsSyncedAt ? 7 : 30) * 86400_000)), until = day(now);
      const token = decrypt(f.metaTokenEnc!);
      const camps = await campaignsOf(f.id, true);
      const range = encodeURIComponent(JSON.stringify({ since, until }));
      type Row = { campaign_name?: string; spend?: string; date_start?: string };
      let page = await graph<{ data: Row[]; paging?: { next?: string } }>(`act_${f.metaAdAccountId}/insights?level=campaign&fields=campaign_name,spend&time_increment=1&time_range=${range}&limit=500`, token);
      const got: Row[] = [];
      for (let i = 0; i < 20; i++) { got.push(...(page.data ?? [])); if (!page.paging?.next) break; page = await graph<typeof page>(page.paging.next, token); }
      await db.transaction(async (tx) => {
        // replace the synced window
        await tx.delete(schema.franchiseExpenses).where(and(eq(schema.franchiseExpenses.franchiseId, f.id), eq(schema.franchiseExpenses.source, "meta"),
          gte(schema.franchiseExpenses.spentOn, new Date(`${since}T00:00:00+05:30`)), lte(schema.franchiseExpenses.spentOn, new Date(`${until}T23:59:59+05:30`))));
        for (const r of got) {
          const paise = Math.round(Number(r.spend ?? 0) * 100);
          if (!(paise > 0) || !r.date_start) continue;
          const camp = camps.find((c) => r.campaign_name && c.name.toLowerCase() === r.campaign_name.toLowerCase());
          await tx.insert(schema.franchiseExpenses).values({ id: newId("fex"), franchiseId: f.id, category: "ads", spentOn: new Date(`${r.date_start}T12:00:00+05:30`), amountPaise: paise,
            note: `Meta: ${(r.campaign_name ?? "").slice(0, 150)}`, source: "meta", campaignId: camp?.id ?? null, createdBy: null });
          rows++;
        }
      });
      await db.update(schema.franchises).set({ metaAdsSyncedAt: now, metaError: null }).where(eq(schema.franchises.id, f.id));
    } catch (e) {
      await db.update(schema.franchises).set({ metaError: `Ads: ${(e as Error).message}`.slice(0, 300) }).where(eq(schema.franchises.id, f.id));
    }
  }
  return rows;
}
