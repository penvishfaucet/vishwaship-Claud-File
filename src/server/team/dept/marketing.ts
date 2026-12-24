import "server-only";
import { and, desc, eq, gte, inArray, isNull, sql } from "drizzle-orm";
import { normMobile } from "@/lib/crm";
import { addActivity, createLead } from "@/server/crm/leads";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { onApprovalDecided, requestApproval } from "../approvals";
import { teamAudit } from "../audit";
import { authorize, can, type TeamContext } from "../authz";
import { emitEvent, type Tx } from "../events";
import { FileError, issueFileLink, saveTeamFile } from "../files";
import { appUrl, fmtINR, superAdminIds, tellStaff } from "../hiring/core";
import { deliveryMode } from "../settings";
import { insertCall } from "../work/calls";
import { isDay, istDay, need, WorkError } from "../work/core";
import { pickAssignee } from "../work/tasks";
import { DEP, deptSettings, failFlow, financeApprovers, managerOf, rupeesToPaise, startFlow } from "./core";

/**
 * Marketing workspace: campaign calendar, creative approvals, tracking links, lead intake with de-duplication,
 * budget requests and approved spend, and the handoff of qualified leads to Sales.
 * Money is only requested, approved and recorded here. Nothing is paid, and no ad platform is called.
 */
export type CampaignRow = typeof schema.campaigns.$inferSelect;
export const CHANNELS = [{ key: "meta", label: "Meta (Facebook / Instagram) ads", source: "meta_form", medium: "paid_social" }, { key: "google", label: "Google Ads", source: "google_ads", medium: "cpc" }, { key: "whatsapp", label: "WhatsApp broadcast", source: "whatsapp", medium: "messaging" }, { key: "instagram", label: "Instagram (organic)", source: "instagram", medium: "social" }, { key: "email", label: "Email", source: "email", medium: "email" }, { key: "event", label: "Event or exhibition", source: "event", medium: "offline" }, { key: "referral", label: "Referral programme", source: "referral", medium: "referral" }, { key: "website", label: "Website / SEO", source: "website", medium: "organic" }] as const;
export const CAMPAIGN_STATUSES = ["planned", "live", "paused", "done", "cancelled"] as const;
const MKT = { departmentId: DEP.marketing };
const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50);

/** The tracking link to put in an ad or message. Leads that arrive with it are attributed to the campaign by themselves. */
export const trackingLink = (c: Pick<CampaignRow, "utmSource" | "utmMedium" | "utmCampaign">, path = "/signup/") => `${appUrl()}${path}?utm_source=${encodeURIComponent(c.utmSource)}&utm_medium=${encodeURIComponent(c.utmMedium)}&utm_campaign=${encodeURIComponent(c.utmCampaign)}`;

export async function createCampaign(ctx: TeamContext, a: { name: string; channel: string; objective?: string; startDay: string; endDay?: string; ownerUserId?: string; notes?: string }): Promise<string> {
  authorize(ctx, "campaign", "create", MKT);
  const name = need(a.name, "Give the campaign a name.");
  const ch = CHANNELS.find((c) => c.key === a.channel);
  if (!ch) throw new WorkError("Choose the channel.");
  if (!isDay(a.startDay)) throw new WorkError("Choose the start date.");
  if (a.endDay && (!isDay(a.endDay) || a.endDay < a.startDay)) throw new WorkError("The end date cannot be before the start date.");
  const db = await getDb();
  const id = newId("cmp");
  // the tracking name must be unique; the month keeps two campaigns with the same name apart
  let utm = `${slug(name) || "campaign"}-${a.startDay.slice(0, 7)}`;
  if ((await db.select({ id: schema.campaigns.id }).from(schema.campaigns).where(eq(schema.campaigns.utmCampaign, utm))).length) utm = `${utm}-${id.slice(-4).toLowerCase()}`;
  await db.insert(schema.campaigns).values({ id, name: name.slice(0, 120), channel: ch.key, objective: (a.objective ?? "").slice(0, 300), startDay: a.startDay, endDay: a.endDay || null, ownerUserId: a.ownerUserId || ctx.userId, utmSource: ch.source, utmMedium: ch.medium, utmCampaign: utm, notes: a.notes?.slice(0, 1000) || null, createdBy: ctx.userId });
  await teamAudit({ actorUserId: ctx.userId, action: "campaign.created", targetType: "campaign", targetId: id, after: { name, channel: ch.key, status: "planned" } });
  return id;
}

export async function setCampaignStatus(ctx: TeamContext, id: string, status: string) {
  authorize(ctx, "campaign", "edit", MKT);
  if (!(CAMPAIGN_STATUSES as readonly string[]).includes(status)) throw new WorkError("Choose a status.");
  const db = await getDb();
  const [c] = await db.select().from(schema.campaigns).where(eq(schema.campaigns.id, id));
  if (!c) throw new WorkError("Campaign not found.", "not_found");
  if (status === "live") {
    // a campaign goes live only with at least one approved creative; a paid one also needs an approved budget
    const ok = await db.select({ id: schema.campaignCreatives.id }).from(schema.campaignCreatives).where(and(eq(schema.campaignCreatives.campaignId, id), eq(schema.campaignCreatives.status, "approved")));
    if (!ok.length) throw new WorkError("Get at least one creative approved before the campaign goes live.");
    if (["meta", "google"].includes(c.channel) && c.approvedBudgetPaise <= 0) throw new WorkError("A paid campaign needs an approved budget before it goes live.");
  }
  await db.update(schema.campaigns).set({ status, updatedAt: new Date() }).where(eq(schema.campaigns.id, id));
  await teamAudit({ actorUserId: ctx.userId, action: "campaign.status", targetType: "campaign", targetId: id, before: { status: c.status }, after: { status } });
}

// ------------------------------------------------------------------ creatives

/** A creative (image, video, copy) goes to the Marketing manager for approval. A new upload is a new version and needs a fresh approval. */
export async function submitCreative(ctx: TeamContext, a: { campaignId: string; title: string; link?: string; file?: File | null }): Promise<string> {
  authorize(ctx, "campaign", "create", MKT);
  const title = need(a.title, "Give the creative a name.");
  const link = (a.link ?? "").trim();
  if (link && !/^https:\/\/\S+$/.test(link)) throw new WorkError("Paste the full https:// link to the creative.");
  if (!link && !(a.file && a.file.size)) throw new WorkError("Add a link to the creative or upload the file.");
  const db = await getDb();
  const [c] = await db.select().from(schema.campaigns).where(eq(schema.campaigns.id, a.campaignId));
  if (!c) throw new WorkError("Campaign not found.", "not_found");
  const id = newId("crv");
  let fileId: string | null = null;
  if (a.file && a.file.size) { try { fileId = (await saveTeamFile({ ownerType: "campaign", ownerId: c.id, kind: "creative", file: a.file, uploadedBy: ctx.userId })).id; } catch (e) { if (e instanceof FileError) throw new WorkError(e.message); throw e; } }
  const mgr = await managerOf("marketing");
  const owner = mgr && mgr !== ctx.userId ? mgr : null; // the manager's own creative goes to the Super Admin
  const prev = await db.select({ v: schema.campaignCreatives.version }).from(schema.campaignCreatives).where(and(eq(schema.campaignCreatives.campaignId, c.id), eq(schema.campaignCreatives.title, title)));
  const version = prev.reduce((m, p) => Math.max(m, p.v), 0) + 1;
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.insert(schema.campaignCreatives).values({ id, campaignId: c.id, title: title.slice(0, 160), link: link || null, fileId, version, submittedBy: ctx.userId });
    await requestApproval(tx, { kind: "creative", recordType: "campaign_creative", recordId: id, recordVersion: version, departmentId: DEP.marketing, requestedBy: ctx.userId, ownerUserId: owner, ownerRole: owner ? "department_manager" : "super_admin", title: `Creative: ${title} (${c.name})${version > 1 ? `, version ${version}` : ""}`, summary: link || "File attached" });
  });
  await tellStaff(owner ? [owner] : await superAdminIds(), `creative.submitted:${id}`, { title: `Creative to approve: ${title}`, link: "/team/approvals/", record: { type: "campaign_creative", id } });
  return id;
}
onApprovalDecided("campaign_creative", async (tx, a, decision, ctx, reason) => {
  await tx.update(schema.campaignCreatives).set({ status: decision, decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: reason }).where(and(eq(schema.campaignCreatives.id, a.recordId), eq(schema.campaignCreatives.status, "pending")));
  await emitEvent(tx, { type: "creative.decided", recordType: "campaign_creative", recordId: a.recordId, actorUserId: ctx.userId, payload: { decision } });
});

// ------------------------------------------------------------------ budget and spend

/** Ask for money for a campaign. Finance decides; above the owner limit, the owner decides. Approved money raises the campaign's budget. */
export async function requestBudget(ctx: TeamContext, a: { campaignId: string; amountRupees: string | number; reason: string }): Promise<{ id: string; approver: string }> {
  authorize(ctx, "campaign", "create", MKT);
  const amountPaise = rupeesToPaise(a.amountRupees, "budget");
  const reason = need(a.reason, "Say what the money is for.");
  const db = await getDb();
  const [c] = await db.select().from(schema.campaigns).where(eq(schema.campaigns.id, a.campaignId));
  if (!c) throw new WorkError("Campaign not found.", "not_found");
  const s = await deptSettings();
  const toOwner = amountPaise > s.budgetOwnerAbovePaise;
  const id = newId("bdg");
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.insert(schema.campaignBudgetRequests).values({ id, campaignId: c.id, amountPaise, reason: reason.slice(0, 500), requestedBy: ctx.userId });
    await requestApproval(tx, { kind: "budget", recordType: "campaign_budget", recordId: id, recordVersion: 1, departmentId: DEP.marketing, requestedBy: ctx.userId, amountPaise, ownerRole: toOwner ? "super_admin" : "finance_manager", title: `Budget: ${fmtINR(amountPaise)} for ${c.name}`, summary: reason });
  });
  await tellStaff(toOwner ? await superAdminIds() : await financeApprovers(ctx.userId), `budget.requested:${id}`, { title: `Budget to approve: ${fmtINR(amountPaise)} for ${c.name}`, link: "/team/approvals/", record: { type: "campaign_budget", id } });
  return { id, approver: toOwner ? "the owner" : "Finance" };
}
onApprovalDecided("campaign_budget", async (tx, a, decision, ctx, reason) => {
  const [b] = await tx.select().from(schema.campaignBudgetRequests).where(eq(schema.campaignBudgetRequests.id, a.recordId));
  if (!b || b.status !== "pending") return;
  const won = await tx.update(schema.campaignBudgetRequests).set({ status: decision, decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: reason }).where(and(eq(schema.campaignBudgetRequests.id, b.id), eq(schema.campaignBudgetRequests.status, "pending"))).returning({ id: schema.campaignBudgetRequests.id });
  if (won.length && decision === "approved") await tx.update(schema.campaigns).set({ approvedBudgetPaise: sql`${schema.campaigns.approvedBudgetPaise} + ${b.amountPaise}`, updatedAt: new Date() }).where(eq(schema.campaigns.id, b.campaignId));
  await emitEvent(tx, { type: "budget.decided", recordType: "campaign_budget", recordId: b.id, actorUserId: ctx.userId, payload: { decision } });
});

export async function campaignSpend(campaignId: string): Promise<number> {
  const db = await getDb();
  const [r] = await db.select({ n: sql<string>`coalesce(sum(${schema.campaignSpend.amountPaise}), 0)::text` }).from(schema.campaignSpend).where(eq(schema.campaignSpend.campaignId, campaignId));
  return Number(r?.n ?? 0);
}
/** Record money actually spent. It can never go above what was approved: ask for more budget first. */
export async function recordSpend(ctx: TeamContext, a: { campaignId: string; day: string; amountRupees: string | number; note?: string }) {
  authorize(ctx, "campaign", "edit", MKT);
  const amountPaise = rupeesToPaise(a.amountRupees, "amount spent");
  if (!isDay(a.day) || a.day > istDay(new Date())) throw new WorkError("Choose the day the money was spent (not a future date).");
  const db = await getDb();
  const [c] = await db.select().from(schema.campaigns).where(eq(schema.campaigns.id, a.campaignId));
  if (!c) throw new WorkError("Campaign not found.", "not_found");
  const spent = await campaignSpend(c.id);
  if (spent + amountPaise > c.approvedBudgetPaise) throw new WorkError(`This would take the spend to ${fmtINR(spent + amountPaise)}, above the approved budget of ${fmtINR(c.approvedBudgetPaise)}. Ask for more budget first.`);
  const id = newId("spd");
  await db.insert(schema.campaignSpend).values({ id, campaignId: c.id, day: a.day, amountPaise, note: a.note?.slice(0, 200) || null, recordedBy: ctx.userId });
  await teamAudit({ actorUserId: ctx.userId, action: "campaign.spend", targetType: "campaign", targetId: c.id, details: { day: a.day, amountPaise } });
}

// ------------------------------------------------------------------ lead intake, de-duplication, attribution

export interface IntakeLead { name: string; mobile?: string; email?: string; company?: string; city?: string; volume?: string; utmSource?: string; utmMedium?: string; utmCampaign?: string; source?: string; note?: string }
/**
 * One way in for every lead that Marketing brings: de-duplicated by mobile through the existing CRM (the same person
 * is never two leads), then attributed. First touch wins: a lead that already has a campaign keeps it.
 * A source we do not recognise is stored as "unknown", never guessed.
 */
export async function intakeLead(input: IntakeLead, by: string | null): Promise<{ id: string; duplicate: boolean; campaignId: string | null; sourceKey: string }> {
  const name = (input.name ?? "").trim();
  const mobile = input.mobile ? normMobile(input.mobile) : null;
  if (!name) throw new WorkError("A lead needs a name.");
  if (!mobile && !(input.email ?? "").trim()) throw new WorkError("A lead needs a mobile number or an email.");
  const db = await getDb();
  const sources = await db.select().from(schema.leadSources);
  const [camp] = input.utmCampaign ? await db.select().from(schema.campaigns).where(eq(schema.campaigns.utmCampaign, input.utmCampaign.trim().toLowerCase())) : [];
  const raw = (input.source ?? input.utmSource ?? camp?.utmSource ?? "").trim().toLowerCase();
  const sourceKey = sources.some((s) => s.key === raw && s.active) ? raw : "unknown";
  if (!mobile && input.email) {
    const [dup] = await db.select({ id: schema.crmLeads.id }).from(schema.crmLeads).where(and(eq(schema.crmLeads.email, input.email.trim()), sql`${schema.crmLeads.status} not in ('signed_up','not_interested','lost')`)).limit(1);
    if (dup) { await addActivity(dup.id, "note", `Came in again${camp ? ` from campaign "${camp.name}"` : ""} (${sourceKey})`, by); return { id: dup.id, duplicate: true, campaignId: camp?.id ?? null, sourceKey }; }
  }
  // the existing CRM only knows its own source names; anything else is kept as "manual" there and exactly in source_key here
  const crmSource = ["meta_form", "whatsapp", "instagram", "website", "call", "referral", "manual"].includes(sourceKey) ? sourceKey : "manual";
  const r = await createLead({ name, mobile, email: input.email, company: input.company, city: input.city, volume: input.volume, source: crmSource, campaign: camp?.name ?? null, note: input.note, fromAd: !!camp }, by ?? "system:marketing-intake");
  if (r.existing) await addActivity(r.id, "note", `Came in again${camp ? ` from campaign "${camp.name}"` : ""} (${sourceKey})`, by);
  // first touch wins: fill attribution only where it is still empty
  await db.update(schema.crmLeads).set({ campaignId: camp?.id ?? null, utmSource: input.utmSource?.slice(0, 80) ?? camp?.utmSource ?? null, utmMedium: input.utmMedium?.slice(0, 80) ?? camp?.utmMedium ?? null, utmCampaign: camp?.utmCampaign ?? input.utmCampaign?.slice(0, 120) ?? null, sourceKey })
    .where(and(eq(schema.crmLeads.id, r.id), isNull(schema.crmLeads.sourceKey)));
  return { id: r.id, duplicate: r.existing, campaignId: camp?.id ?? null, sourceKey };
}
/** Marketing adds a lead by hand (an event, a visiting card, a referral). */
export async function addLead(ctx: TeamContext, a: IntakeLead & { campaignId?: string }) {
  authorize(ctx, "campaign", "create", MKT);
  const db = await getDb();
  const [c] = a.campaignId ? await db.select().from(schema.campaigns).where(eq(schema.campaigns.id, a.campaignId)) : [];
  return intakeLead({ ...a, utmCampaign: c?.utmCampaign ?? a.utmCampaign, utmSource: c?.utmSource ?? a.utmSource, utmMedium: c?.utmMedium ?? a.utmMedium, source: a.source || c?.utmSource || "manual" }, ctx.userId);
}
/**
 * The lead integration, mocked until a real one is configured: creates ONE clearly labelled synthetic lead for a campaign
 * so the flow can be tried end to end. Refused in live mode, where leads come from the existing Meta Lead Ads webhook.
 */
export async function simulateIntake(ctx: TeamContext, campaignId: string) {
  authorize(ctx, "campaign", "create", MKT);
  if ((await deliveryMode()) === "live") throw new WorkError("Test leads are switched off in live mode. Real leads arrive from the connected lead forms.");
  const db = await getDb();
  const [c] = await db.select().from(schema.campaigns).where(eq(schema.campaigns.id, campaignId));
  if (!c) throw new WorkError("Campaign not found.", "not_found");
  const n = String(Date.now()).slice(-6);
  return intakeLead({ name: `[SIMULATED] Test lead ${n}`, mobile: `90000${n.slice(-5)}`, company: "Synthetic Traders", city: "Ahmedabad", volume: "50-200 orders a month", utmCampaign: c.utmCampaign, utmSource: c.utmSource, utmMedium: c.utmMedium, note: "Simulated lead from the mock lead integration. Not a real person." }, null);
}
/**
 * Leads that arrived through the existing channels (Meta lead forms, WhatsApp, website) get their source and, where
 * the campaign name matches, their campaign. Anything that cannot be matched stays "unknown". Safe to run again.
 */
export async function attributeLeads(limit = 500): Promise<{ attributed: number; unknown: number }> {
  const db = await getDb();
  const rows = await db.select({ id: schema.crmLeads.id, source: schema.crmLeads.source, campaign: schema.crmLeads.campaign }).from(schema.crmLeads).where(isNull(schema.crmLeads.sourceKey)).limit(limit);
  if (!rows.length) return { attributed: 0, unknown: 0 };
  const sources = new Set((await db.select().from(schema.leadSources)).map((s) => s.key));
  const camps = await db.select().from(schema.campaigns);
  let attributed = 0, unknown = 0;
  for (const l of rows) {
    const key = sources.has(l.source) ? l.source : "unknown";
    const name = (l.campaign ?? "").trim().toLowerCase();
    const c = name ? camps.find((x) => x.name.toLowerCase() === name || x.utmCampaign === name) : undefined;
    await db.update(schema.crmLeads).set({ sourceKey: key, campaignId: c?.id ?? null, utmSource: c?.utmSource ?? null, utmMedium: c?.utmMedium ?? null, utmCampaign: c?.utmCampaign ?? null }).where(and(eq(schema.crmLeads.id, l.id), isNull(schema.crmLeads.sourceKey)));
    if (key === "unknown") unknown++; else attributed++;
  }
  return { attributed, unknown };
}

// ------------------------------------------------------------------ Marketing → Sales handoff

/** Leads Marketing still holds: not yet handed over, or sent back by Sales. */
export async function intakeQueue(ctx: TeamContext) {
  authorize(ctx, "campaign", "view", MKT);
  const db = await getDb();
  const since = new Date(Date.now() - 60 * 86400_000);
  const rows = await db.select().from(schema.crmLeads).where(and(isNull(schema.crmLeads.handedOffAt), gte(schema.crmLeads.createdAt, since), inArray(schema.crmLeads.status, ["new", "contacted", "follow_up", "interested"]))).orderBy(desc(schema.crmLeads.createdAt)).limit(200);
  const back = await db.select().from(schema.deptFlows).where(and(eq(schema.deptFlows.flow, "lead_handoff"), eq(schema.deptFlows.status, "failed")));
  const camps = await db.select({ id: schema.campaigns.id, name: schema.campaigns.name }).from(schema.campaigns);
  return rows.map((l) => ({ id: l.id, name: l.name, mobile: l.mobile, company: l.company, city: l.city, volume: l.volume, sourceKey: l.sourceKey ?? "unknown", campaign: camps.find((c) => c.id === l.campaignId)?.name ?? null, createdAt: l.createdAt, sentBack: back.find((b) => b.recordId === l.id)?.lastError ?? null }));
}

/**
 * Marketing marks a lead as qualified and hands it to Sales. The lead goes to a salesperson (chosen by availability and
 * workload unless one is named), who gets a call to make within the time limit. Handing over twice changes nothing.
 */
export async function handoffLead(ctx: TeamContext, leadId: string, a: { note: string; toUserId?: string }): Promise<{ flowId: string; toUserId: string; restarted: boolean }> {
  authorize(ctx, "campaign", "edit", MKT);
  const note = need(a.note, "Write one line for Sales: why this lead is worth calling.");
  const db = await getDb();
  const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, leadId));
  if (!l) throw new WorkError("Lead not found.", "not_found");
  if (["signed_up", "not_interested", "lost"].includes(l.status)) throw new WorkError("This lead is already closed.");
  if (!l.mobile && !l.email) throw new WorkError("Add a mobile number or email before handing the lead to Sales.");
  const to = a.toUserId || l.assignedTo || (await pickAssignee({ departmentId: DEP.sales })) || (await managerOf("sales"));
  if (!to) throw new WorkError("There is nobody in Sales to give this lead to. Ask the Super Admin to add Sales people.");
  const s = await deptSettings();
  const now = new Date();
  const [camp] = l.campaignId ? await db.select({ name: schema.campaigns.name }).from(schema.campaigns).where(eq(schema.campaigns.id, l.campaignId)) : [];
  const out = await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.update(schema.crmLeads).set({ assignedTo: to, qualifiedAt: l.qualifiedAt ?? now, qualifiedBy: l.qualifiedBy ?? ctx.userId, handedOffAt: now, sourceKey: l.sourceKey ?? "unknown", updatedAt: now }).where(eq(schema.crmLeads.id, l.id));
    const f = await startFlow(tx, { flow: "lead_handoff", recordType: "crm_lead", recordId: l.id, title: `Lead: ${l.name}${l.company ? ` (${l.company})` : ""}`, ownerUserId: to, slaHours: s.leadSlaHours, startedBy: ctx.userId,
      payload: { name: l.name, company: l.company, city: l.city, volume: l.volume, source: l.sourceKey ?? "unknown", campaign: camp?.name ?? null, note } }, now);
    await insertCall(tx, { kind: "prospect", subject: `First call: ${l.name}`, contactName: l.name, assigneeUserId: to, departmentId: DEP.sales, scheduledAt: now, relatedType: "crm_lead", relatedId: l.id, dedupeKey: `lead_handoff:${l.id}:${f.restarted ? Date.now() : 1}`, createdBy: ctx.userId, notes: `From Marketing: ${note}` });
    await tx.insert(schema.crmActivities).values({ id: newId("act"), leadId: l.id, kind: "assign", body: `Handed to Sales by Marketing: ${note}`, byUserId: ctx.userId, meta: { to, flow: "lead_handoff" } });
    return f;
  });
  await tellStaff([to], `lead.handoff:${l.id}:${out.restarted ? Date.now() : 1}`, { title: `New lead from Marketing: ${l.name}. Call within ${s.leadSlaHours} hours`, due: new Date(+now + s.leadSlaHours * 3600_000), link: `/team/sales/?lead=${l.id}`, record: { type: "crm_lead", id: l.id } });
  return { flowId: out.id, toUserId: to, restarted: out.restarted };
}
/** Sales sends a lead back (wrong number, not a business …). Marketing sees the reason, fixes it and can hand it over again. */
export async function sendLeadBack(ctx: TeamContext, leadId: string, reason: string) {
  const db = await getDb();
  const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, leadId));
  if (!l) throw new WorkError("Lead not found.", "not_found");
  authorize(ctx, "lead", "edit", { departmentId: DEP.sales, assignedUserIds: [l.assignedTo] });
  const why = need(reason, "Say what is wrong with the lead, so Marketing can fix it.");
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const f = await failFlow(tx, { flow: "lead_handoff", recordType: "crm_lead", recordId: l.id }, ctx.userId, why);
    if (!f) throw new WorkError("This lead is not waiting with Sales.");
    await tx.update(schema.crmLeads).set({ handedOffAt: null, assignedTo: null, updatedAt: new Date() }).where(eq(schema.crmLeads.id, l.id));
    await tx.update(schema.calls).set({ status: "cancelled", notes: `Lead sent back to Marketing: ${why}`, updatedAt: new Date() }).where(and(eq(schema.calls.relatedType, "crm_lead"), eq(schema.calls.relatedId, l.id), eq(schema.calls.status, "scheduled")));
    await tx.insert(schema.crmActivities).values({ id: newId("act"), leadId: l.id, kind: "note", body: `Sent back to Marketing: ${why}`, byUserId: ctx.userId, meta: { flow: "lead_handoff" } });
  });
  const mgr = await managerOf("marketing");
  await tellStaff([l.qualifiedBy, mgr], `lead.sent_back:${l.id}:${Date.now()}`, { title: `Sales sent a lead back: ${l.name}`, link: "/team/marketing/?tab=leads", record: { type: "crm_lead", id: l.id } });
}

// ------------------------------------------------------------------ lists and KPIs

export async function listCampaigns(ctx: TeamContext, f: { status?: string } = {}) {
  authorize(ctx, "campaign", "view", MKT);
  const db = await getDb();
  const rows = await db.select().from(schema.campaigns).orderBy(desc(schema.campaigns.startDay)).limit(200);
  const spend = await db.select({ c: schema.campaignSpend.campaignId, n: sql<string>`sum(${schema.campaignSpend.amountPaise})::text` }).from(schema.campaignSpend).groupBy(schema.campaignSpend.campaignId);
  const leads = await db.select({ c: schema.crmLeads.campaignId, n: sql<number>`count(*)::int`, q: sql<number>`count(${schema.crmLeads.qualifiedAt})::int`, w: sql<number>`count(*) filter (where ${schema.crmLeads.status} = 'signed_up')::int` }).from(schema.crmLeads).where(sql`${schema.crmLeads.campaignId} is not null`).groupBy(schema.crmLeads.campaignId);
  const creatives = await db.select().from(schema.campaignCreatives).orderBy(desc(schema.campaignCreatives.createdAt)).limit(1000);
  const budgets = await db.select().from(schema.campaignBudgetRequests).orderBy(desc(schema.campaignBudgetRequests.createdAt)).limit(1000);
  return rows.filter((c) => !f.status || f.status === "all" || c.status === f.status).map((c) => {
    const spentPaise = Number(spend.find((s) => s.c === c.id)?.n ?? 0), l = leads.find((x) => x.c === c.id);
    return { ...c, spentPaise, leads: l?.n ?? 0, qualified: l?.q ?? 0, won: l?.w ?? 0, cplPaise: l?.n ? Math.round(spentPaise / l.n) : null, cpqlPaise: l?.q ? Math.round(spentPaise / l.q) : null, link: trackingLink(c),
      creatives: creatives.filter((x) => x.campaignId === c.id), budgets: budgets.filter((x) => x.campaignId === c.id), canEdit: can(ctx, "campaign", "edit", MKT) };
  });
}

/** Cost, leads, qualified leads and cost per lead; plus where leads came from, with "unknown" shown as its own line. */
export async function marketingKpis(ctx: TeamContext, days = 30, now = new Date()) {
  authorize(ctx, "campaign", "view", MKT);
  const db = await getDb();
  const since = new Date(+now - days * 86400_000), sinceDay = istDay(since);
  const [sp] = await db.select({ n: sql<string>`coalesce(sum(${schema.campaignSpend.amountPaise}), 0)::text` }).from(schema.campaignSpend).where(gte(schema.campaignSpend.day, sinceDay));
  const bySource = await db.select({ key: sql<string>`coalesce(${schema.crmLeads.sourceKey}, 'unknown')`, n: sql<number>`count(*)::int`, q: sql<number>`count(${schema.crmLeads.qualifiedAt})::int`, w: sql<number>`count(*) filter (where ${schema.crmLeads.status} = 'signed_up')::int` }).from(schema.crmLeads).where(gte(schema.crmLeads.createdAt, since)).groupBy(sql`coalesce(${schema.crmLeads.sourceKey}, 'unknown')`);
  const labels = new Map((await db.select().from(schema.leadSources)).map((s) => [s.key, s.label]));
  const leads = bySource.reduce((t, r) => t + r.n, 0), qualified = bySource.reduce((t, r) => t + r.q, 0), spentPaise = Number(sp?.n ?? 0);
  const unknown = bySource.find((r) => r.key === "unknown")?.n ?? 0;
  return { days, spentPaise, leads, qualified, cplPaise: leads ? Math.round(spentPaise / leads) : null, cpqlPaise: qualified ? Math.round(spentPaise / qualified) : null, unknown, unknownShare: leads ? Math.round((unknown / leads) * 100) : 0,
    sources: bySource.map((r) => ({ key: r.key, label: labels.get(r.key) ?? r.key, leads: r.n, qualified: r.q, won: r.w })).sort((a, b) => b.leads - a.leads) };
}

/** Open an uploaded creative: Marketing, or the person who decides on it. Recorded. */
export async function creativeFileLink(ctx: TeamContext, id: string): Promise<string> {
  const db = await getDb();
  const [x] = await db.select().from(schema.campaignCreatives).where(eq(schema.campaignCreatives.id, id));
  if (!x) throw new WorkError("Creative not found.", "not_found");
  if (!ctx.isSuperAdmin) authorize(ctx, "campaign", "view", MKT);
  if (!x.fileId) throw new WorkError("No file was uploaded for this creative.");
  return issueFileLink({ fileId: x.fileId, viewerId: ctx.userId, viewerKind: "staff", purpose: "campaign creative" });
}
