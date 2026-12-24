import "server-only";
import { and, asc, desc, eq, gt, ilike, inArray, isNotNull, or, sql, type SQL } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { getSetting } from "@/server/quotes/service";
import { type Actor, isMgr, leadFor, leadWhere, namesOf } from "./core";

/**
 * Sales360 → WhatsApp inbox (design p.8): every lead's WhatsApp on the business number in one shared list, the chat
 * and the lead beside it. Built on the CRM WhatsApp (Cloud API) that already stores messages on the lead timeline;
 * executives see their own leads' chats only.
 */
export const INBOX_TABS = [
  { key: "reply", label: "Needs reply" },
  { key: "unread", label: "Unread" },
  { key: "all", label: "All chats" },
  { key: "optout", label: "Sent STOP" },
] as const;
export type InboxTab = (typeof INBOX_TABS)[number]["key"];

export async function listInbox(a: Actor, tab: string, q = "") {
  const db = await getDb();
  const L = schema.crmLeads;
  const c: Array<SQL | undefined> = [leadWhere(a, {}, new Date(), { chats: true }), or(isNotNull(L.lastWaInAt), isNotNull(L.lastWaOutAt))];
  if (tab === "unread") c.push(gt(L.waUnread, 0));
  if (tab === "reply") c.push(isNotNull(L.lastWaInAt), sql`${L.lastWaInAt} > coalesce(${L.lastWaOutAt}, 'epoch'::timestamptz)`);
  if (tab === "optout") c.push(isNotNull(L.waOptOutAt));
  const s = q.trim().slice(0, 80);
  if (s) {
    const digits = s.replace(/\D/g, "");
    c.push(or(ilike(L.name, `%${s}%`), ilike(L.company, `%${s}%`), ...(digits.length >= 4 ? [ilike(L.mobile, `%${digits}%`)] : [])));
  }
  const rows = await db.select({ id: L.id, leadNo: L.leadNo, name: L.name, company: L.company, mobile: L.mobile, stage: L.stage, assignedTo: L.assignedTo, waUnread: L.waUnread,
    lastWaInAt: L.lastWaInAt, lastWaOutAt: L.lastWaOutAt, waOptOutAt: L.waOptOutAt })
    .from(L).where(and(...c)).orderBy(desc(sql`greatest(coalesce(${L.lastWaInAt}, 'epoch'::timestamptz), coalesce(${L.lastWaOutAt}, 'epoch'::timestamptz))`)).limit(100);
  const ids = rows.map((r) => r.id);
  const A = schema.crmActivities;
  const last = ids.length ? await db.selectDistinctOn([A.leadId], { leadId: A.leadId, body: A.body, kind: A.kind, meta: A.meta }).from(A)
    .where(and(inArray(A.leadId, ids), inArray(A.kind, ["wa_in", "wa_out"]), sql`coalesce(${A.meta}->>'autoReply', 'false') <> 'true'`)).orderBy(A.leadId, desc(A.createdAt)) : [];
  const names = await namesOf(rows.map((r) => r.assignedTo));
  return rows.map((r) => {
    const m = last.find((x) => x.leadId === r.id);
    const at = [r.lastWaInAt, r.lastWaOutAt].filter(Boolean).sort((x, y) => y!.getTime() - x!.getTime())[0] ?? null;
    return { ...r, at, owner: r.assignedTo ? names.get(r.assignedTo) ?? "Staff" : null, preview: m ? `${m.kind === "wa_out" ? "You: " : ""}${m.body ?? ""}`.slice(0, 90) : "",
      lastText: (m?.body ?? "").slice(0, 120), lastOut: m?.kind === "wa_out", lastStatus: m?.kind === "wa_out" ? (((m.meta as Record<string, unknown>) ?? {}).status as string | undefined) ?? null : null,
      needsReply: !!r.lastWaInAt && (!r.lastWaOutAt || r.lastWaInAt > r.lastWaOutAt) };
  });
}

export async function inboxCounts(a: Actor) {
  const db = await getDb();
  const L = schema.crmLeads;
  const [r] = await db.select({
    unread: sql<number>`count(*) filter (where ${L.waUnread} > 0)::int`,
    reply: sql<number>`count(*) filter (where ${L.lastWaInAt} is not null and ${L.lastWaInAt} > coalesce(${L.lastWaOutAt}, 'epoch'::timestamptz))::int`,
  }).from(L).where(and(leadWhere(a, {}, new Date(), { chats: true }), or(isNotNull(L.lastWaInAt), isNotNull(L.lastWaOutAt))));
  return { unread: Number(r.unread), reply: Number(r.reply) };
}

/** The chat with one lead, its approved templates and the 24-hour window — same data as the old CRM lead page. */
export async function chatFor(a: Actor, leadId: string) {
  const l = await leadFor(a, leadId);
  const db = await getDb();
  const { approvedTemplates, crmWaConfig, MEDIA_SETTING, WA_WINDOW_MS, windowOpen, markSeen } = await import("@/server/crm/whatsapp");
  const A = schema.crmActivities;
  const acts = await db.select().from(A).where(and(eq(A.leadId, l.id), inArray(A.kind, ["wa_in", "wa_out", "whatsapp"]))).orderBy(asc(A.createdAt)).limit(300);
  const names = await namesOf(acts.map((x) => x.byUserId));
  const wa = await crmWaConfig();
  const tl = wa && l.mobile ? await approvedTemplates(wa).catch((e: Error) => ({ ok: false as const, message: e.message })) : null;
  const media = wa ? (await getSetting<Record<string, { url: string }>>(MEDIA_SETTING, {})).value : {};
  if (l.waUnread > 0 && a.s360 !== "finance") await markSeen(l.id);
  return {
    lead: l, connected: !!wa,
    templates: tl?.ok ? tl.templates.map((t) => ({ name: t.name, language: t.language, header: t.header, body: t.body, vars: t.vars, buttons: t.buttons, mediaUrl: media[t.name]?.url ?? "" })) : [],
    templatesError: tl && !tl.ok ? tl.message : undefined,
    windowOpen: windowOpen(l.lastWaInAt), windowEndsAt: l.lastWaInAt ? new Date(l.lastWaInAt.getTime() + WA_WINDOW_MS).toISOString() : null,
    chat: acts.map((x) => {
      const m = (x.meta as Record<string, unknown>) ?? {};
      return { id: x.id, dir: (x.kind === "wa_in" ? "in" : x.kind === "wa_out" ? "out" : "manual") as "in" | "out" | "manual", text: x.body ?? "", at: x.createdAt.toISOString(),
        status: (m.status as string) ?? null, error: (m.error as string) ?? null, mediaType: (m.mediaType as string) ?? null, mediaUrl: (m.mediaUrl as string) ?? null,
        by: m.aiAuto ? "AI" : x.byUserId ? names.get(x.byUserId) ?? "Staff" : m.automation ? "Automation" : null };
    }),
  };
}

/** Send from the inbox: same Cloud API send as the old CRM, behind Sales360's who-may-see rules. */
export async function sendFromInbox(a: Actor, leadId: string, op: { template?: string; text?: string; mediaUrl?: string; mediaType?: "" | "image" | "video" }) {
  if (a.s360 === "finance") throw new (await import("./core")).S360Error("Finance cannot message leads", "forbidden");
  const l = await leadFor(a, leadId);
  const { sendSession, sendTemplate } = await import("@/server/crm/whatsapp");
  return op.template
    ? sendTemplate(l.id, op.template, a.userId, op.mediaUrl || undefined)
    : sendSession(l.id, op.text ?? "", a.userId, op.mediaType && op.mediaUrl ? { type: op.mediaType, url: op.mediaUrl.trim() } : undefined);
}

export const canManageAuto = (a: Actor) => isMgr(a);
