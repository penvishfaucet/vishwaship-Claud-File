import "server-only";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";
import { getLead } from "@/server/crm/leads";
import { newId } from "@/server/util/ids";
import { audit } from "@/server/audit";
import { SALES_AI_DEFAULTS, SALES_AI_SETTING, cleanSalesAiSettings, type SalesAiDraftMeta, type SalesAiSettings } from "@/lib/sales-ai";
import { stageLabel } from "@/lib/sales360";
import { MODEL } from "@/server/support-agent/ai";
import { SalesAiError, writeNextMessage } from "./brain";

/**
 * AI salesman, phase 1 ("training mode", owner 2026-12-13): when a lead writes on WhatsApp, Claude drafts the next
 * reply and the CRM fields; the draft is saved on the lead's timeline as kind "ai_draft" and shown in the Sales360
 * inbox and lead page. Staff send it (as is or edited), apply the suggested step / tag, or dismiss it.
 * Nothing goes to the customer without a person clicking Send, except in automatic mode (auto.ts).
 */

export const DRAFT_KIND = "ai_draft";
/** Wait this long after a message before drafting, so several quick messages get one answer (like a person reads them). */
export const DRAFT_DELAY_MS = 30_000;
/** Who the AI's own messages and CRM changes are recorded as. */
export const SALES_AI_USER = "system:sales_ai";

export async function salesAiSettings(): Promise<SalesAiSettings> {
  return cleanSalesAiSettings((await getSetting<Partial<SalesAiSettings>>(SALES_AI_SETTING, {})).value, SALES_AI_DEFAULTS);
}
export async function saveSalesAiSettings(v: Partial<SalesAiSettings>, by: string) {
  const cur = await salesAiSettings();
  const next = cleanSalesAiSettings({ mode: v.mode, persona: v.persona, knowledge: v.knowledge }, cur);
  // "new leads" = from the moment the switch is turned on; saving again does not move it
  next.autoSince = next.mode !== "auto" ? null : cur.mode === "auto" && cur.autoSince ? cur.autoSince : new Date().toISOString();
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: SALES_AI_SETTING, value: next }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: next, updatedAt: new Date() } });
  await audit({ actorUserId: by, actorKind: "staff", action: "sales_ai.settings", details: { mode: next.mode, persona: next.persona, autoSince: next.autoSince } });
  return next;
}

/** Called by the WhatsApp webhook for every new message from a lead: queue one draft ~30 s later (no-op when off). */
export async function queueDraft(leadId: string) {
  if ((await salesAiSettings()).mode === "off") return;
  if (!(await (await import("@/server/support-agent/ai")).aiReady())) return; // no Claude key yet: nothing to queue
  const { enqueue } = await import("@/server/jobs/runner");
  const at = Date.now() + DRAFT_DELAY_MS;
  await enqueue("sales.ai_draft", { leadId }, { dedupeKey: `sales.ai_draft:${leadId}:${Math.floor(at / 1000)}`, runAt: new Date(at) });
}

const istText = (d: Date) => d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", hour12: true });

type Lead = NonNullable<Awaited<ReturnType<typeof getLead>>>;
export function leadFactsText(l: Lead): string {
  const answers = ((l.answers as Array<{ q: string; a: string }>) ?? []).map((x) => `${x.q}: ${x.a}`);
  const rows: Array<[string, unknown]> = [
    ["Name", l.name], ["Business / company", l.company], ["City", l.city], ["Came from", [l.source, l.campaign, l.adName].filter(Boolean).join(" · ")],
    ["Business type", l.businessType], ["Sells on", l.sellChannel ?? l.salesChannel], ["Shipping type", l.segment], ["COD", l.codNeed],
    ["Monthly orders", l.monthlyShipments], ["Volume (form)", l.volume], ["Interest", l.interest], ["Current courier", l.currentCourier],
    ["Current CRM step", stageLabel(l.stage)], ["Tag", l.quality], ["Has a Vishwaship account", l.orgId ? "yes" : "no"],
  ];
  return [...rows.filter(([, v]) => v !== null && v !== undefined && v !== "").map(([k, v]) => `${k}: ${String(v).slice(0, 200)}`), ...answers.map((a) => `Form: ${a.slice(0, 200)}`)].join("\n");
}

/** The last ~40 WhatsApp messages (and staff notes / call notes) as a plain transcript, oldest first. */
async function transcript(leadId: string, persona: string): Promise<{ text: string; lastInAt: Date | null; lastOut: { at: Date; byUser: boolean } | null }> {
  const db = await getDb();
  const A = schema.crmActivities;
  const rows = (await db.select({ kind: A.kind, body: A.body, by: A.byUserId, at: A.createdAt, meta: A.meta }).from(A)
    .where(and(eq(A.leadId, leadId), inArray(A.kind, ["wa_in", "wa_out", "call", "note", "form"]))).orderBy(desc(A.createdAt)).limit(40)).reverse();
  let lastInAt: Date | null = null, lastOut: { at: Date; byUser: boolean } | null = null;
  const lines = rows.map((r) => {
    const m = (r.meta as Record<string, unknown>) ?? {};
    if (r.kind === "wa_in") lastInAt = r.at;
    if (r.kind === "wa_out" && m.autoReply !== true) lastOut = { at: r.at, byUser: !!r.by && r.by !== SALES_AI_USER };
    const who = r.kind === "wa_in" ? "Customer" : r.kind === "wa_out" ? (m.autoReply ? "Vishwaship (automatic reply)" : `Vishwaship (${persona})`) : r.kind === "call" ? "Call note by staff" : r.kind === "form" ? "Lead form" : "Staff note";
    return `[${istText(r.at)}] ${who}: ${(r.body ?? "").replace(/^🤖\s*/, "").slice(0, 1200)}`;
  });
  return { text: lines.join("\n"), lastInAt, lastOut };
}

export type DraftRow = { id: string; at: Date; meta: SalesAiDraftMeta };

export async function latestDraft(leadId: string): Promise<DraftRow | null> {
  const db = await getDb();
  const A = schema.crmActivities;
  const [r] = await db.select({ id: A.id, at: A.createdAt, meta: A.meta }).from(A).where(and(eq(A.leadId, leadId), eq(A.kind, DRAFT_KIND))).orderBy(desc(A.createdAt)).limit(1);
  return r ? { id: r.id, at: r.at, meta: r.meta as SalesAiDraftMeta } : null;
}

/**
 * Draft the next reply for one lead. Automatic runs (job) skip when nothing new came in since the last draft, when
 * staff already answered the latest message, or when the lead replied STOP; `force` (the "New suggestion" button)
 * always drafts, also for a lead that has not written yet (a first message).
 */
export async function draftForLead(leadId: string, opts: { force?: boolean } = {}): Promise<{ ok: true; draft: DraftRow } | { ok: false; skipped: string }> {
  const s = await salesAiSettings();
  if (s.mode === "off" && !opts.force) return { ok: false, skipped: "AI salesman is off" };
  const l = await getLead(leadId);
  if (!l) return { ok: false, skipped: "No such lead" };
  const t = await transcript(l.id, s.persona);
  if (!opts.force) {
    if (!t.lastInAt) return { ok: false, skipped: "The lead has not written yet" };
    if (l.waOptOutAt && l.waOptOutAt >= t.lastInAt) return { ok: false, skipped: "The lead replied STOP" };
    if (t.lastOut?.byUser && t.lastOut.at > t.lastInAt) return { ok: false, skipped: "Staff already answered" };
    const prev = await latestDraft(l.id);
    if (prev && new Date(prev.meta.forInboundAt).getTime() >= t.lastInAt.getTime()) return { ok: false, skipped: "Already drafted" };
  }
  const out = await writeNextMessage({ persona: s.persona, knowledge: s.knowledge, leadFacts: leadFactsText(l), chat: t.text, nowIst: istText(new Date()) });
  const meta: SalesAiDraftMeta = { ...out.draft, forInboundAt: (t.lastInAt ?? new Date(0)).toISOString(), model: MODEL, inputTokens: out.inputTokens, outputTokens: out.outputTokens, status: "pending" };
  // inserted directly: a suggestion is not activity with the lead (last activity / SLA stay as they are)
  const db = await getDb();
  await db.insert(schema.crmActivities).values({ id: newId("cra"), leadId: l.id, kind: DRAFT_KIND, body: out.draft.reply, meta: meta as unknown as Record<string, unknown>, byUserId: null });
  const d = await latestDraft(l.id);
  return { ok: true, draft: d! };
}

/** Mark a draft sent / dismissed / applied (status is kept on the timeline entry). */
export async function setDraftStatus(leadId: string, draftId: string, status: SalesAiDraftMeta["status"], extra: Record<string, unknown> = {}) {
  const db = await getDb();
  const A = schema.crmActivities;
  const [r] = await db.select({ meta: A.meta }).from(A).where(and(eq(A.id, draftId), eq(A.leadId, leadId), eq(A.kind, DRAFT_KIND)));
  if (!r) throw new SalesAiError("That AI suggestion was not found");
  await db.update(A).set({ meta: { ...(r.meta as Record<string, unknown>), ...extra, status } }).where(eq(A.id, draftId));
}

/** Total tokens and rupee estimate of AI drafts since a date (for the settings page). Opus 5.5: $4 / $20 per million. */
export async function draftUsage(since: Date) {
  const db = await getDb();
  const A = schema.crmActivities;
  const [r] = await db.select({
    n: sql<number>`count(*)::int`,
    leads: sql<number>`count(distinct ${A.leadId})::int`,
    inTok: sql<number>`coalesce(sum((${A.meta}->>'inputTokens')::bigint), 0)::bigint`,
    outTok: sql<number>`coalesce(sum((${A.meta}->>'outputTokens')::bigint), 0)::bigint`,
    sent: sql<number>`count(*) filter (where ${A.meta}->>'status' = 'sent')::int`,
  }).from(A).where(and(eq(A.kind, DRAFT_KIND), sql`${A.createdAt} >= ${since}`));
  const usd = (Number(r.inTok) * 4 + Number(r.outTok) * 20) / 1e6;
  return { drafts: Number(r.n), leads: Number(r.leads), sent: Number(r.sent), rupees: Math.round(usd * 88) };
}

/** The drafts of many leads (for the inbox list badge). */
export async function pendingDraftLeads(leadIds: string[]): Promise<Set<string>> {
  if (!leadIds.length) return new Set();
  const db = await getDb();
  const A = schema.crmActivities;
  const rows = await db.selectDistinctOn([A.leadId], { leadId: A.leadId, meta: A.meta }).from(A)
    .where(and(inArray(A.leadId, leadIds), eq(A.kind, DRAFT_KIND))).orderBy(A.leadId, desc(A.createdAt));
  return new Set(rows.filter((r) => (r.meta as SalesAiDraftMeta)?.status === "pending").map((r) => r.leadId));
}

export { SalesAiError };

/** The latest suggestion as the Sales360 card shows it. */
export function draftView(d: DraftRow | null) {
  if (!d) return null;
  const m = d.meta;
  const details = [m.segment ? m.segment.toUpperCase() : "", m.codNeed ? `COD: ${m.codNeed}` : "", m.monthlyShipments ? `${m.monthlyShipments}/month` : "", m.city, m.company].filter(Boolean).join(" · ");
  return { id: d.id, at: d.at.toISOString(), reply: m.reply, language: m.language, status: m.status, stageLabel: stageLabel(m.stage), closeReason: m.closeReason, quality: m.quality,
    handToOwner: m.handToOwner, summaryHi: m.summaryHi, followUpHours: m.followUpHours, details, forPerson: m.sendNow === false };
}
