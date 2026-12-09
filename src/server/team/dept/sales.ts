import "server-only";
import { and, desc, eq, gte, inArray, isNotNull, lte, or, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { onApprovalDecided, requestApproval } from "../approvals";
import { teamAudit } from "../audit";
import { authorize, can, listScope, type TeamContext } from "../authz";
import { emitEvent, type Tx } from "../events";
import { nextCounter, superAdminIds, tellStaff } from "../hiring/core";
import { insertCall } from "../work/calls";
import { isDay, istAt, istDay, need, WorkError } from "../work/core";
import { acceptFlow, completeFlow, DEP, deptSettings, failFlow, financeApprovers, startFlow } from "./core";

/**
 * Sales workspace, on top of the existing CRM (the same leads, nothing copied): logistics discovery, the call queue,
 * quotes, rate exceptions, lost reasons and the handoff of a won account to client onboarding.
 * Sales never changes a price here: a lower margin is only ever REQUESTED, and a named person approves it.
 */
export type LeadRow = typeof schema.crmLeads.$inferSelect;
export const SEGMENTS = [{ key: "b2c", label: "B2C (parcels to buyers)" }, { key: "b2b", label: "B2B (cargo to businesses)" }, { key: "both", label: "Both" }] as const;
export const COD_NEEDS = [{ key: "none", label: "No COD" }, { key: "some", label: "Some COD" }, { key: "mostly", label: "Mostly COD" }] as const;
export const LOST_REASONS = [{ key: "price", label: "Price too high" }, { key: "competitor", label: "Chose another company" }, { key: "no_need", label: "No need right now" }, { key: "serviceability", label: "We do not serve their pincodes" }, { key: "no_response", label: "Stopped responding" }, { key: "not_a_fit", label: "Not a fit (volume or product)" }, { key: "other", label: "Other" }] as const;
const OPEN = ["new", "contacted", "follow_up", "interested"];
const leadFacts = (l: Pick<LeadRow, "assignedTo">) => ({ departmentId: DEP.sales, assignedUserIds: [l.assignedTo] });
const bpsText = (b: number) => `${(b / 100).toFixed(b % 100 ? 1 : 0)}%`;

async function leadFor(ctx: TeamContext, id: string, action: "view" | "edit" = "edit"): Promise<LeadRow> {
  const db = await getDb();
  const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id));
  if (!l) throw new WorkError("Lead not found.", "not_found");
  authorize(ctx, "lead", action, leadFacts(l));
  return l;
}

/** Leads the person may see: all for a Sales manager, only their own for a salesperson. */
export async function listLeads(ctx: TeamContext, f: { view?: string; q?: string } = {}) {
  authorize(ctx, "lead", "view");
  const sc = listScope(ctx, "lead");
  const wide = sc.all || sc.departmentIds.includes(DEP.sales);
  const db = await getDb();
  const view = f.view ?? "open";
  const st = view === "won" ? eq(schema.crmLeads.status, "signed_up") : view === "lost" ? inArray(schema.crmLeads.status, ["lost", "not_interested"]) : view === "all" ? undefined : inArray(schema.crmLeads.status, OPEN);
  const rows = await db.select().from(schema.crmLeads).where(and(st, wide ? isNotNull(schema.crmLeads.handedOffAt) : eq(schema.crmLeads.assignedTo, ctx.userId))).orderBy(desc(schema.crmLeads.updatedAt)).limit(300);
  const q = (f.q ?? "").trim().toLowerCase();
  const names = new Map((await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(eq(schema.users.kind, "staff"))).map((u) => [u.id, u.name]));
  const flows = await db.select().from(schema.deptFlows).where(and(eq(schema.deptFlows.flow, "lead_handoff"), inArray(schema.deptFlows.status, ["open", "accepted"])));
  const now = new Date();
  return rows.filter((l) => !q || `${l.name} ${l.company ?? ""} ${l.mobile ?? ""} ${l.city ?? ""}`.toLowerCase().includes(q)).map((l) => {
    const fl = flows.find((x) => x.recordId === l.id);
    return { ...l, owner: l.assignedTo ? names.get(l.assignedTo) ?? "—" : "Nobody yet", waiting: fl?.status === "open", callBy: fl?.status === "open" ? fl.slaDueAt : null, late: fl?.status === "open" && !!fl.slaDueAt && fl.slaDueAt < now, discoveryDone: !!(l.segment && l.monthlyShipments != null && l.lanes) };
  });
}

export async function getLead(ctx: TeamContext, id: string) {
  const l = await leadFor(ctx, id, "view");
  const db = await getDb();
  const quotes = await db.select().from(schema.salesQuotes).where(eq(schema.salesQuotes.leadId, id)).orderBy(desc(schema.salesQuotes.createdAt));
  const exceptions = await db.select().from(schema.rateExceptions).where(eq(schema.rateExceptions.leadId, id)).orderBy(desc(schema.rateExceptions.createdAt));
  const calls = await db.select().from(schema.calls).where(and(eq(schema.calls.relatedType, "crm_lead"), eq(schema.calls.relatedId, id))).orderBy(desc(schema.calls.scheduledAt)).limit(20);
  const [handoff] = await db.select().from(schema.accountHandoffs).where(eq(schema.accountHandoffs.leadId, id));
  const [flow] = await db.select().from(schema.deptFlows).where(and(eq(schema.deptFlows.flow, "lead_handoff"), eq(schema.deptFlows.recordId, id)));
  return { lead: l, quotes, exceptions, calls, handoff: handoff ?? null, flow: flow ?? null, canEdit: can(ctx, "lead", "edit", leadFacts(l)) };
}

/** Logistics discovery: what the business ships, where, how much, how heavy, and how much is COD. */
export async function saveDiscovery(ctx: TeamContext, id: string, a: { segment: string; lanes: string; monthlyShipments: string; avgWeightKg: string; codNeed: string; currentCourier?: string }) {
  const l = await leadFor(ctx, id);
  if (!SEGMENTS.some((s) => s.key === a.segment)) throw new WorkError("Choose B2C, B2B or both.");
  if (!COD_NEEDS.some((s) => s.key === a.codNeed)) throw new WorkError("Choose how much of their shipping is COD.");
  const lanes = need(a.lanes, "Write the main routes, for example: Surat to Delhi, Mumbai, Bengaluru.");
  const monthly = Math.round(Number(a.monthlyShipments));
  if (!isFinite(monthly) || monthly < 0 || monthly > 5_000_000) throw new WorkError("Enter how many shipments they send in a month.");
  const kg = Number(a.avgWeightKg);
  if (!isFinite(kg) || kg <= 0 || kg > 5000) throw new WorkError("Enter the usual weight of one shipment in kg.");
  const db = await getDb();
  await db.update(schema.crmLeads).set({ segment: a.segment, lanes: lanes.slice(0, 500), monthlyShipments: monthly, avgWeightGrams: Math.round(kg * 1000), codNeed: a.codNeed, currentCourier: a.currentCourier?.trim().slice(0, 120) || l.currentCourier, updatedAt: new Date() }).where(eq(schema.crmLeads.id, id));
  await db.insert(schema.crmActivities).values({ id: newId("act"), leadId: id, kind: "note", body: `Discovery saved: ${a.segment.toUpperCase()}, ${monthly} shipments a month, about ${kg} kg, COD: ${a.codNeed}. Routes: ${lanes.slice(0, 200)}`, byUserId: ctx.userId });
}

/** The salesperson takes the lead from Marketing (first contact made). Completing the first call does the same by itself. */
export async function acceptLead(ctx: TeamContext, id: string) {
  const l = await leadFor(ctx, id);
  const db = await getDb();
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const f = await acceptFlow(tx, { flow: "lead_handoff", recordType: "crm_lead", recordId: id }, ctx.userId);
    if (!f) throw new WorkError("This lead is not waiting to be accepted.");
    if (l.status === "new") await tx.update(schema.crmLeads).set({ status: "contacted", connectedAt: l.connectedAt ?? new Date(), lastActivityAt: new Date(), updatedAt: new Date() }).where(eq(schema.crmLeads.id, id));
    await tx.insert(schema.crmActivities).values({ id: newId("act"), leadId: id, kind: "note", body: "Sales accepted the lead from Marketing", byUserId: ctx.userId });
  });
}

/** Put a call on the salesperson's queue (it shows on My Day and under Calls). */
export async function scheduleLeadCall(ctx: TeamContext, id: string, a: { day: string; time?: string; subject?: string }) {
  const l = await leadFor(ctx, id);
  if (!isDay(a.day)) throw new WorkError("Choose the day of the call.");
  const [h, m] = (a.time && /^\d{2}:\d{2}$/.test(a.time) ? a.time : "11:00").split(":").map(Number);
  const at = istAt(a.day, h, m);
  const db = await getDb();
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await insertCall(tx, { kind: "prospect", subject: (a.subject || `Follow-up: ${l.name}`).slice(0, 200), contactName: l.name, assigneeUserId: l.assignedTo ?? ctx.userId, departmentId: DEP.sales, scheduledAt: at, relatedType: "crm_lead", relatedId: id, createdBy: ctx.userId });
    await tx.update(schema.crmLeads).set({ nextFollowUpAt: at, status: l.status === "new" || l.status === "contacted" ? "follow_up" : l.status, updatedAt: new Date() }).where(eq(schema.crmLeads.id, id));
  });
}

export async function markLost(ctx: TeamContext, id: string, a: { reason: string; note?: string }) {
  const l = await leadFor(ctx, id);
  const r = LOST_REASONS.find((x) => x.key === a.reason);
  if (!r) throw new WorkError("Choose why the lead was lost.");
  if (a.reason === "other" && !(a.note ?? "").trim()) throw new WorkError("Write a short note for “Other”.");
  if (l.status === "signed_up") throw new WorkError("This lead already became a customer.");
  const db = await getDb();
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    await tx.update(schema.crmLeads).set({ status: "lost", lostReason: a.reason, nextFollowUpAt: null, lastNote: a.note?.slice(0, 300) || r.label, lastActivityAt: new Date(), updatedAt: new Date() }).where(eq(schema.crmLeads.id, id));
    await tx.update(schema.calls).set({ status: "cancelled", notes: `Lead lost: ${r.label}`, updatedAt: new Date() }).where(and(eq(schema.calls.relatedType, "crm_lead"), eq(schema.calls.relatedId, id), eq(schema.calls.status, "scheduled")));
    await tx.update(schema.salesQuotes).set({ status: "lost", lostReason: a.reason, closedAt: new Date() }).where(and(eq(schema.salesQuotes.leadId, id), inArray(schema.salesQuotes.status, ["draft", "sent"])));
    await completeFlow(tx, { flow: "lead_handoff", recordType: "crm_lead", recordId: id }, ctx.userId);
    await tx.insert(schema.crmActivities).values({ id: newId("act"), leadId: id, kind: "status", body: `Lost: ${r.label}${a.note ? `. ${a.note.slice(0, 300)}` : ""}`, byUserId: ctx.userId, meta: { lostReason: a.reason } });
  });
}

// ------------------------------------------------------------------ quotes and rate exceptions

/**
 * A quote is the offer Sales makes in words, with the margin it is based on. At the standard margin it can be sent
 * straight away. Below the standard margin it can be sent only after a rate exception for THAT margin is approved.
 */
export async function createQuote(ctx: TeamContext, a: { leadId: string; title: string; offerText: string; markupPercent?: string; validUntil?: string }): Promise<{ id: string; needsException: boolean }> {
  const l = await leadFor(ctx, a.leadId);
  authorize(ctx, "quote", "create", leadFacts(l));
  const title = need(a.title, "Give the quote a title.");
  const offerText = need(a.offerText, "Write what you are offering.");
  const s = await deptSettings();
  const markupBps = a.markupPercent?.trim() ? Math.round(Number(a.markupPercent) * 100) : s.standardMarkupBps;
  if (!isFinite(markupBps) || markupBps < 0 || markupBps > 10000) throw new WorkError("Enter the margin as a percentage, for example 25.");
  if (a.validUntil && (!isDay(a.validUntil) || a.validUntil < istDay(new Date()))) throw new WorkError("The quote cannot already be expired.");
  const db = await getDb();
  const id = newId("qt");
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    const n = await nextCounter(tx, "sales_quote");
    await tx.insert(schema.salesQuotes).values({ id, number: `Q-${String(n).padStart(5, "0")}`, leadId: l.id, title: title.slice(0, 160), offerText: offerText.slice(0, 4000), markupBps, validUntil: a.validUntil || null, createdBy: ctx.userId });
    await tx.insert(schema.crmActivities).values({ id: newId("act"), leadId: l.id, kind: "note", body: `Quote drafted: ${title.slice(0, 120)}`, byUserId: ctx.userId });
  });
  return { id, needsException: markupBps < s.standardMarkupBps };
}

/** Ask for a lower margin. Finance decides; below the floor, the owner decides. A changed request needs a fresh approval. */
export async function requestRateException(ctx: TeamContext, a: { leadId: string; quoteId?: string; requestedPercent: string; expectedMonthlyShipments: string; reason: string }): Promise<{ id: string; approver: string }> {
  const l = await leadFor(ctx, a.leadId);
  authorize(ctx, "rate_exception", "create", leadFacts(l));
  const s = await deptSettings();
  const requested = Math.round(Number(a.requestedPercent) * 100);
  if (!isFinite(requested) || requested < 0 || requested > 10000) throw new WorkError("Enter the margin you are asking for as a percentage, for example 18.");
  if (requested >= s.standardMarkupBps) throw new WorkError(`${bpsText(requested)} is not below the standard ${bpsText(s.standardMarkupBps)}, so no approval is needed.`);
  const monthly = Math.round(Number(a.expectedMonthlyShipments));
  if (!isFinite(monthly) || monthly <= 0) throw new WorkError("Enter the shipments you expect from this client in a month.");
  const reason = need(a.reason, "Say why this client should get a lower margin.");
  const db = await getDb();
  const [q] = a.quoteId ? await db.select().from(schema.salesQuotes).where(and(eq(schema.salesQuotes.id, a.quoteId), eq(schema.salesQuotes.leadId, l.id))) : [];
  const prior = await db.select().from(schema.rateExceptions).where(eq(schema.rateExceptions.leadId, l.id));
  const version = prior.reduce((m, p) => Math.max(m, p.version), 0) + 1;
  const toOwner = requested < s.ownerRateFloorBps;
  const id = newId("rex");
  const title = `Rate exception: ${l.company || l.name}, ${bpsText(requested)} instead of ${bpsText(s.standardMarkupBps)}`;
  await db.transaction(async (txx) => {
    const tx = txx as unknown as Tx;
    // an older request that is still waiting is replaced by this one (the approval engine cancels its approval the same way)
    await tx.update(schema.rateExceptions).set({ status: "cancelled", decisionNote: "Replaced by a newer request" }).where(and(eq(schema.rateExceptions.leadId, l.id), eq(schema.rateExceptions.status, "pending")));
    await tx.update(schema.approvals).set({ status: "cancelled", reason: "Superseded: a newer request was made", decidedAt: new Date() }).where(and(eq(schema.approvals.recordType, "rate_exception"), inArray(schema.approvals.recordId, prior.map((p) => p.id).concat("-")), eq(schema.approvals.status, "pending")));
    await tx.insert(schema.rateExceptions).values({ id, leadId: l.id, orgId: l.orgId, quoteId: q?.id ?? null, standardMarkupBps: s.standardMarkupBps, requestedMarkupBps: requested, expectedMonthlyShipments: monthly, reason: reason.slice(0, 1000), version, requestedBy: ctx.userId });
    if (q) await tx.update(schema.salesQuotes).set({ rateExceptionId: id, markupBps: requested }).where(eq(schema.salesQuotes.id, q.id));
    await requestApproval(tx, { kind: "rate_exception", recordType: "rate_exception", recordId: id, recordVersion: version, departmentId: DEP.sales, requestedBy: ctx.userId, ownerRole: toOwner ? "super_admin" : "finance_manager", title, summary: `${reason}\nExpected: ${monthly} shipments a month.${toOwner ? `\nBelow the floor of ${bpsText(s.ownerRateFloorBps)}: the owner decides.` : ""}` });
    await startFlow(tx, { flow: "rate_exception", recordType: "rate_exception", recordId: id, title, ownerRole: toOwner ? "super_admin" : "finance_manager", slaHours: s.rateExceptionSlaHours, startedBy: ctx.userId, payload: { lead: l.company || l.name, standardBps: s.standardMarkupBps, requestedBps: requested, expectedMonthlyShipments: monthly, reason } });
  });
  await tellStaff(toOwner ? await superAdminIds() : await financeApprovers(ctx.userId), `rate_exception.requested:${id}`, { title: `Rate exception to decide: ${l.company || l.name}`, link: "/team/approvals/", record: { type: "rate_exception", id } });
  return { id, approver: toOwner ? "the owner" : "Finance" };
}
onApprovalDecided("rate_exception", async (tx, a, decision, ctx, reason) => {
  const [r] = await tx.select().from(schema.rateExceptions).where(eq(schema.rateExceptions.id, a.recordId));
  if (!r || r.status !== "pending") return;
  if (r.requestedBy === ctx.userId) throw new WorkError("You cannot approve your own rate exception.");
  await tx.update(schema.rateExceptions).set({ status: decision, decidedBy: ctx.userId, decidedAt: new Date(), decisionNote: reason }).where(and(eq(schema.rateExceptions.id, r.id), eq(schema.rateExceptions.status, "pending")));
  const key = { flow: "rate_exception" as const, recordType: "rate_exception", recordId: r.id };
  // "changes requested" is the retry path: it goes back to Sales, who send a new version
  if (decision === "changes_requested") await failFlow(tx, key, ctx.userId, reason ?? "Changes requested"); else await completeFlow(tx, key, ctx.userId);
  await emitEvent(tx, { type: "rate_exception.decided", recordType: "rate_exception", recordId: r.id, actorUserId: ctx.userId, payload: { decision, requestedBy: r.requestedBy } });
});
/** Tell the salesperson the decision. An approved exception does NOT change any price by itself: the owner's pricing screen stays the only place prices change. */
export async function tellRateDecision(id: string): Promise<{ told: number }> {
  const db = await getDb();
  const [r] = await db.select().from(schema.rateExceptions).where(eq(schema.rateExceptions.id, id));
  if (!r || r.status === "pending") return { told: 0 };
  const label = r.status === "approved" ? "approved" : r.status === "changes_requested" ? "sent back for changes" : "not approved";
  await tellStaff([r.requestedBy], `rate_exception.decided:${id}`, { title: `Your rate exception was ${label}${r.decisionNote ? `: ${r.decisionNote}` : ""}`, link: r.leadId ? `/team/sales/?lead=${r.leadId}` : "/team/sales/", record: { type: "rate_exception", id } });
  if (r.status === "approved") await tellStaff(await superAdminIds(), `rate_exception.apply:${id}`, { title: `Approved rate exception to set in Pricing: ${bpsText(r.requestedMarkupBps)} margin${r.orgId ? "" : " (once the client signs up)"}`, link: "/team/sales/?tab=exceptions", record: { type: "rate_exception", id } });
  return { told: 1 };
}

/** Mark a quote as sent to the client. The salesperson sends it themselves; the portal sends nothing to the client. */
export async function sendQuote(ctx: TeamContext, id: string) {
  const db = await getDb();
  const [q] = await db.select().from(schema.salesQuotes).where(eq(schema.salesQuotes.id, id));
  if (!q) throw new WorkError("Quote not found.", "not_found");
  const l = await leadFor(ctx, q.leadId);
  authorize(ctx, "quote", "send", leadFacts(l));
  if (q.status !== "draft") throw new WorkError("This quote was already sent or closed.");
  const s = await deptSettings();
  if ((q.markupBps ?? s.standardMarkupBps) < s.standardMarkupBps) {
    const [ex] = q.rateExceptionId ? await db.select().from(schema.rateExceptions).where(eq(schema.rateExceptions.id, q.rateExceptionId)) : [];
    if (!ex || ex.status !== "approved" || ex.requestedMarkupBps !== q.markupBps) throw new WorkError(`This quote is below the standard margin of ${bpsText(s.standardMarkupBps)}. It can be sent after its rate exception is approved.`);
  }
  await db.update(schema.salesQuotes).set({ status: "sent", sentAt: new Date() }).where(and(eq(schema.salesQuotes.id, id), eq(schema.salesQuotes.status, "draft")));
  await db.update(schema.crmLeads).set({ status: l.status === "new" || l.status === "contacted" || l.status === "follow_up" ? "interested" : l.status, lastActivityAt: new Date(), updatedAt: new Date() }).where(eq(schema.crmLeads.id, l.id));
  await db.insert(schema.crmActivities).values({ id: newId("act"), leadId: l.id, kind: "note", body: `Quote ${q.number} marked as sent`, byUserId: ctx.userId });
  await teamAudit({ actorUserId: ctx.userId, action: "quote.sent", targetType: "sales_quote", targetId: id, before: { status: "draft" }, after: { status: "sent" }, details: { markupBps: q.markupBps } });
}
export async function closeQuote(ctx: TeamContext, id: string, a: { outcome: string; lostReason?: string }) {
  const db = await getDb();
  const [q] = await db.select().from(schema.salesQuotes).where(eq(schema.salesQuotes.id, id));
  if (!q) throw new WorkError("Quote not found.", "not_found");
  const l = await leadFor(ctx, q.leadId);
  authorize(ctx, "quote", "edit", leadFacts(l));
  if (q.status !== "sent") throw new WorkError("Only a sent quote can be marked accepted or lost.");
  if (a.outcome !== "accepted" && a.outcome !== "lost") throw new WorkError("Choose accepted or lost.");
  if (a.outcome === "lost" && !LOST_REASONS.some((r) => r.key === a.lostReason)) throw new WorkError("Choose why the quote was lost.");
  await db.update(schema.salesQuotes).set({ status: a.outcome, lostReason: a.outcome === "lost" ? a.lostReason! : null, closedAt: new Date() }).where(and(eq(schema.salesQuotes.id, id), eq(schema.salesQuotes.status, "sent")));
  await db.insert(schema.crmActivities).values({ id: newId("act"), leadId: l.id, kind: "note", body: `Quote ${q.number} ${a.outcome}`, byUserId: ctx.userId });
}

// ------------------------------------------------------------------ won account → client onboarding

/**
 * Hand a won account to client onboarding. The discovery answers and Sales's note travel with it. If the client has
 * already signed up, the note is put on their account at once (the client sees it on their Get-started card, Phase 3);
 * otherwise it waits and is linked by itself when they sign up.
 */
export async function handoffWon(ctx: TeamContext, leadId: string, a: { summary: string }): Promise<{ id: string; linked: boolean }> {
  const l = await leadFor(ctx, leadId);
  const summary = need(a.summary, "Write what was agreed and what the client needs first.");
  if (["lost", "not_interested"].includes(l.status)) throw new WorkError("This lead was marked lost.");
  if (!l.segment || l.monthlyShipments == null) throw new WorkError("Fill in the discovery details first, so the onboarding team knows what the client ships.");
  const db = await getDb();
  const id = newId("aho");
  const discovery = { segment: l.segment, lanes: l.lanes, monthlyShipments: l.monthlyShipments, avgWeightGrams: l.avgWeightGrams, codNeed: l.codNeed, currentCourier: l.currentCourier };
  const r = await db.insert(schema.accountHandoffs).values({ id, leadId: l.id, orgId: l.orgId, salesUserId: l.assignedTo ?? ctx.userId, summary: summary.slice(0, 1000), discovery, createdBy: ctx.userId })
    .onConflictDoUpdate({ target: schema.accountHandoffs.leadId, set: { summary: summary.slice(0, 1000), discovery, salesUserId: l.assignedTo ?? ctx.userId } }).returning({ id: schema.accountHandoffs.id });
  await db.insert(schema.crmActivities).values({ id: newId("act"), leadId: l.id, kind: "note", body: `Handed to client onboarding: ${summary.slice(0, 300)}`, byUserId: ctx.userId });
  await teamAudit({ actorUserId: ctx.userId, action: "account.handoff", targetType: "crm_lead", targetId: l.id, details: { handoffId: r[0].id, hasAccount: !!l.orgId } });
  const linked = (await linkHandoffs()).linked > 0 && !!l.orgId;
  return { id: r[0].id, linked };
}
/** Put waiting handoff notes on the client's account once the lead has one. Safe to run again. */
export async function linkHandoffs(): Promise<{ linked: number }> {
  const db = await getDb();
  const open = await db.select({ h: schema.accountHandoffs, orgId: schema.crmLeads.orgId }).from(schema.accountHandoffs).innerJoin(schema.crmLeads, eq(schema.crmLeads.id, schema.accountHandoffs.leadId)).where(eq(schema.accountHandoffs.status, "open"));
  let linked = 0;
  for (const { h, orgId } of open) {
    if (!orgId) continue;
    const d = h.discovery as { segment?: string; monthlyShipments?: number; lanes?: string; codNeed?: string };
    const note = `${h.summary}${d.monthlyShipments != null ? ` (About ${d.monthlyShipments} shipments a month, ${String(d.segment ?? "").toUpperCase()}, COD: ${d.codNeed ?? "not said"}.)` : ""}`;
    try {
      const { recordHandoff } = await import("@/server/portal/daily");
      await recordHandoff({ orgId, staffUserId: h.createdBy ?? h.salesUserId ?? "system", salesUserId: h.salesUserId, note });
      await db.update(schema.accountHandoffs).set({ status: "linked", orgId, linkedAt: new Date() }).where(and(eq(schema.accountHandoffs.id, h.id), eq(schema.accountHandoffs.status, "open")));
      linked++;
    } catch (e) { console.error("[handoff link]", (e as Error).message); }
  }
  return { linked };
}

// ------------------------------------------------------------------ reminders and KPIs

/** Assigned leads whose follow-up time has passed. */
export async function dueFollowUps(now: Date) {
  const db = await getDb();
  return db.select({ id: schema.crmLeads.id, name: schema.crmLeads.name, assignedTo: schema.crmLeads.assignedTo, at: schema.crmLeads.nextFollowUpAt }).from(schema.crmLeads)
    .where(and(isNotNull(schema.crmLeads.assignedTo), isNotNull(schema.crmLeads.handedOffAt), lte(schema.crmLeads.nextFollowUpAt, now), inArray(schema.crmLeads.status, OPEN))).limit(200);
}
export async function remindFollowUp(leadId: string, day: string): Promise<{ told: number }> {
  const db = await getDb();
  const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, leadId));
  if (!l?.assignedTo || !OPEN.includes(l.status)) return { told: 0 };
  await tellStaff([l.assignedTo], `lead.follow_up:${leadId}:${day}`, { title: `Follow up today: ${l.name}`, due: l.nextFollowUpAt, link: `/team/sales/?lead=${leadId}`, record: { type: "crm_lead", id: leadId } });
  return { told: 1 };
}

const pct = (a: number, b: number) => (b ? Math.round((a / b) * 100) : null);
/** Speed to lead, quote conversion, the open pipeline, and customers activated (signed up AND shipped). */
export async function salesKpis(ctx: TeamContext, days = 30, now = new Date()) {
  authorize(ctx, "lead", "view");
  const sc = listScope(ctx, "lead");
  const wide = sc.all || sc.departmentIds.includes(DEP.sales);
  const db = await getDb();
  const since = new Date(+now - days * 86400_000);
  const mine = wide ? undefined : eq(schema.crmLeads.assignedTo, ctx.userId);
  const leads = await db.select().from(schema.crmLeads).where(and(mine, or(gte(schema.crmLeads.createdAt, since), inArray(schema.crmLeads.status, OPEN)))).limit(5000);
  const handed = leads.filter((l) => l.handedOffAt && l.handedOffAt >= since);
  const mins = handed.flatMap((l) => (l.connectedAt && l.connectedAt >= l.handedOffAt! ? [Math.round((+l.connectedAt - +l.handedOffAt!) / 60000)] : []));
  const quotes = await db.select({ q: schema.salesQuotes, a: schema.crmLeads.assignedTo }).from(schema.salesQuotes).innerJoin(schema.crmLeads, eq(schema.crmLeads.id, schema.salesQuotes.leadId)).where(gte(schema.salesQuotes.createdAt, since));
  const myQ = quotes.filter((x) => wide || x.a === ctx.userId).map((x) => x.q);
  const closed = myQ.filter((q) => ["accepted", "lost"].includes(q.status));
  const won = leads.filter((l) => l.status === "signed_up" && l.updatedAt >= since);
  const orgIds = won.map((l) => l.orgId).filter((o): o is string => !!o);
  const shipped = orgIds.length ? await db.select({ o: schema.shipments.orgId }).from(schema.shipments).where(inArray(schema.shipments.orgId, orgIds)).groupBy(schema.shipments.orgId) : [];
  const lost = leads.filter((l) => l.status === "lost" && l.updatedAt >= since);
  return { days, speedToLeadMinutes: mins.length ? Math.round(mins.reduce((t, m) => t + m, 0) / mins.length) : null, contacted: mins.length, handedOver: handed.length,
    quotesSent: myQ.filter((q) => q.status !== "draft").length, quoteConversion: pct(myQ.filter((q) => q.status === "accepted").length, closed.length),
    pipeline: OPEN.map((s) => ({ status: s, n: leads.filter((l) => l.status === s).length })), pipelineShipments: leads.filter((l) => OPEN.includes(l.status)).reduce((t, l) => t + (l.monthlyShipments ?? 0), 0),
    signedUp: won.length, activated: shipped.length, lost: lost.length, lostReasons: LOST_REASONS.map((r) => ({ ...r, n: lost.filter((l) => l.lostReason === r.key).length })).filter((r) => r.n) };
}

export async function listRateExceptions(ctx: TeamContext) {
  authorize(ctx, "rate_exception", "view");
  const sc = listScope(ctx, "rate_exception");
  const db = await getDb();
  const rows = await db.select({ r: schema.rateExceptions, lead: schema.crmLeads.name, company: schema.crmLeads.company, assignedTo: schema.crmLeads.assignedTo }).from(schema.rateExceptions).leftJoin(schema.crmLeads, eq(schema.crmLeads.id, schema.rateExceptions.leadId)).orderBy(desc(schema.rateExceptions.createdAt)).limit(200);
  return rows.filter((x) => sc.all || sc.departmentIds.includes(DEP.sales) || x.r.requestedBy === ctx.userId || x.assignedTo === ctx.userId).map((x) => ({ ...x.r, who: x.company || x.lead || "—" }));
}


/** The call queue: scheduled prospect calls (the person's own; the whole team's for a Sales manager), soonest first. */
export async function callQueue(ctx: TeamContext) {
  authorize(ctx, "lead", "view");
  const sc = listScope(ctx, "lead");
  const wide = sc.all || sc.departmentIds.includes(DEP.sales);
  const db = await getDb();
  const rows = await db.select({ c: schema.calls, name: schema.users.name }).from(schema.calls).leftJoin(schema.users, eq(schema.users.id, schema.calls.assigneeUserId))
    .where(and(eq(schema.calls.relatedType, "crm_lead"), eq(schema.calls.status, "scheduled"), wide ? undefined : eq(schema.calls.assigneeUserId, ctx.userId))).orderBy(schema.calls.scheduledAt).limit(100);
  const now = new Date();
  return rows.map(({ c, name }) => ({ id: c.id, leadId: c.relatedId, subject: c.subject, contactName: c.contactName, scheduledAt: c.scheduledAt, assignee: name ?? "—", late: c.scheduledAt < now }));
}
