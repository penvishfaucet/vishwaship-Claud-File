import "server-only";
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import type { SalesAiDraftMeta, SalesAiSettings } from "@/lib/sales-ai";
import type { Actor } from "@/server/sales360/core";
import { DRAFT_DELAY_MS, DRAFT_KIND, SALES_AI_USER, draftForLead, salesAiSettings, setDraftStatus } from "./agent";

/**
 * AI salesman, automatic mode (owner 2026-12-23: "new leads: the AI answers by itself"). A lead created after the switch
 * was turned on writes on WhatsApp → ~30 s after their last message Claude's reply is sent, the CRM fields are filled and
 * a ready lead rings the owner's bell. Everything else stays as in training mode: a suggestion that waits for staff.
 *
 * Never automatic: older leads, customers with an account, buyers of a recent parcel, closed / converted leads, STOP,
 * a chat staff wrote in during the last 24 hours, another business's automatic answers, and anything Claude marks as
 * not a sales talk (sendNow false). Caps stop two machines from talking to each other.
 */
const A = schema.crmActivities, L = schema.crmLeads;
export const STAFF_QUIET_MS = 24 * 3600_000;
export const CAPS = { leadDay: 15, leadTotal: 40, allDay: 300 };
const BUYER_DAYS = 60;
type Lead = typeof schema.crmLeads.$inferSelect;
const actor: Actor = { userId: SALES_AI_USER, role: "owner", s360: "owner" };

/** Why this lead is not answered automatically; null = the AI may answer. */
export async function whyNotAuto(l: Lead, s: SalesAiSettings, now = new Date()): Promise<string | null> {
  if (s.mode !== "auto" || !s.autoSince) return "not in automatic mode";
  if (l.createdAt < new Date(s.autoSince)) return "older lead";
  if (l.orgId) return "customer with an account";
  if (["closed", "converted", "recharge_pending"].includes(l.stage)) return `lead is ${l.stage}`;
  if (l.waOptOutAt) return "replied STOP";
  if (!l.mobile) return "no mobile";
  const db = await getDb();
  const ten = l.mobile.replace(/\D/g, "").slice(-10);
  const [cust] = await db.select({ id: schema.users.id }).from(schema.users).where(sql`right(regexp_replace(coalesce(${schema.users.mobile}, ''), '\\D', '', 'g'), 10) = ${ten}`).limit(1);
  if (cust) return "customer or staff number";
  const O = schema.orders;
  const [buyer] = await db.select({ id: O.id }).from(O).where(and(gte(O.createdAt, new Date(now.getTime() - BUYER_DAYS * 86400_000)), sql`right(regexp_replace(coalesce(${O.consignee}->>'mobile', ''), '\\D', '', 'g'), 10) = ${ten}`)).limit(1);
  if (buyer) return "buyer of a recent parcel";

  const acts = await db.select({ kind: A.kind, body: A.body, by: A.byUserId, meta: A.meta, at: A.createdAt }).from(A).where(and(eq(A.leadId, l.id), inArray(A.kind, ["wa_in", "wa_out"]))).orderBy(desc(A.createdAt)).limit(120);
  const m = (x: (typeof acts)[number]) => (x.meta as Record<string, unknown>) ?? {};
  // a person took over the chat (a template is only the first hello)
  if (acts.some((x) => x.kind === "wa_out" && x.by && x.by !== SALES_AI_USER && !m(x).template && now.getTime() - x.at.getTime() < STAFF_QUIET_MS)) return "staff are talking";
  const mine = acts.filter((x) => x.kind === "wa_out" && m(x).aiAuto === true);
  if (mine.length >= CAPS.leadTotal) return "message limit for this lead";
  if (mine.filter((x) => now.getTime() - x.at.getTime() < 86400_000).length >= CAPS.leadDay) return "today's message limit for this lead";
  const last = acts.find((x) => x.kind === "wa_in");
  if (last && /^\((unsupported|system)\)$/.test(last.body ?? "")) return "message cannot be read";
  // the same longer text again = the other side is a machine
  if (last?.body && last.body.trim().length > 20 && acts.filter((x) => x.kind === "wa_in" && x.body?.trim() === last.body!.trim()).length > 1) return "same message again, looks automatic";
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(A).where(and(eq(A.kind, "wa_out"), gte(A.createdAt, new Date(now.getTime() - 86400_000)), sql`${A.meta}->>'aiAuto' = 'true'`));
  if (Number(n) >= CAPS.allDay) return "daily limit of automatic messages";
  return null;
}

const leadRow = async (id: string): Promise<Lead | null> => (await (await getDb()).select().from(L).where(eq(L.id, id)))[0] ?? null;

/** The courtesy "we received your message" is left out when the AI is about to answer. */
export async function aiWillAnswer(leadId: string): Promise<boolean> {
  const s = await salesAiSettings();
  if (s.mode !== "auto") return false;
  const l = await leadRow(leadId);
  return !!l && !(await whyNotAuto(l, s)) && (await (await import("@/server/support-agent/ai")).aiReady());
}

/** One bell a day per lead. */
async function askPerson(l: Lead, why: string) {
  const db = await getDb(), T = schema.staffAlerts, href = `/admin/chats/?lead=${l.id}`;
  const [had] = await db.select({ id: T.id }).from(T).where(and(eq(T.kind, "sales_ai_person"), eq(T.href, href), gte(T.createdAt, new Date(Date.now() - 86400_000)))).limit(1);
  if (had) return;
  await (await import("@/server/payments/recharge")).staffAlert("sales_ai_person", `💬 ${l.name}: please answer on WhatsApp yourself — ${why}`, href, "crm.manage");
}

export type WorkResult = "waiting" | "skipped" | "draft" | "sent" | "failed";

/** The queued job: write the next reply, and in automatic mode send it. */
export async function workLead(leadId: string, now = new Date()): Promise<{ result: WorkResult; why?: string }> {
  const s = await salesAiSettings();
  const l = await leadRow(leadId);
  if (!l) return { result: "skipped", why: "no such lead" };
  // they wrote again meanwhile: that message has its own job, which answers everything together
  if (l.lastWaInAt && now.getTime() - l.lastWaInAt.getTime() < DRAFT_DELAY_MS - 5_000) return { result: "waiting" };
  const before = await whyNotAuto(l, s, now);
  let r;
  try { r = await draftForLead(leadId); }
  catch (e) { if (!before) await askPerson(l, "the AI could not write an answer").catch(() => null); throw e; }
  if (!r.ok) return { result: "skipped", why: r.skipped };
  if (before) return { result: "draft", why: before };
  const d = r.draft;
  if (!d.meta.sendNow) {
    if (d.meta.closeReason !== "junk") await askPerson(l, d.meta.summaryHi || "not a sales talk");
    return { result: "draft", why: "Claude left it for a person" };
  }

  // checked again after the thinking time: a new message, STOP or a staff reply in between stops this one
  const fresh = await leadRow(leadId);
  if (!fresh || (fresh.lastWaInAt?.getTime() ?? 0) !== (l.lastWaInAt?.getTime() ?? 0)) return { result: "draft", why: "they wrote again" };
  const still = await whyNotAuto(fresh, await salesAiSettings());
  if (still) return { result: "draft", why: still };
  // one sender per suggestion, also when two jobs run at once
  const db = await getDb();
  const mine = await db.update(A).set({ meta: sql`jsonb_set(${A.meta}, '{status}', '"sending"')` }).where(and(eq(A.id, d.id), eq(A.kind, DRAFT_KIND), sql`${A.meta}->>'status' = 'pending'`)).returning({ id: A.id });
  if (!mine.length) return { result: "skipped", why: "already handled" };

  const { sendSession } = await import("@/server/crm/whatsapp");
  let out: { ok: boolean; message: string };
  try { out = await sendSession(leadId, d.meta.reply, SALES_AI_USER, undefined, { aiAuto: true }); }
  catch (e) { out = { ok: false, message: (e as Error).message.slice(0, 200) }; }
  if (!out.ok) {
    await setDraftStatus(leadId, d.id, "pending", { autoError: out.message });
    await askPerson(fresh, `the AI's message was not sent (${out.message.slice(0, 80)})`);
    return { result: "failed", why: out.message };
  }
  await setDraftStatus(leadId, d.id, "sent", { auto: true });
  try {
    const { applyDraft } = await import("./apply");
    await applyDraft(actor, leadId, d.id, { auto: true, alertOwner: d.meta.handToOwner && !(await alertedToday(leadId)) });
  } catch (e) { console.error("[sales ai apply]", leadId, (e as Error).message); } // the customer has the answer; the CRM fields can be filled by hand
  return { result: "sent" };
}

async function alertedToday(leadId: string) {
  const db = await getDb();
  return (await db.select({ id: A.id }).from(A).where(and(eq(A.leadId, leadId), gte(A.createdAt, new Date(Date.now() - 86400_000)), sql`${A.meta}->>'salesAiHot' = 'true'`)).limit(1)).length > 0;
}
export type { SalesAiDraftMeta };
