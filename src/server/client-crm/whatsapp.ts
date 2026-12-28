import "server-only";
import { and, desc, eq, sql } from "drizzle-orm";
import { type CrmWaTemplate, type WaValue, adReferral, approvedTemplates, e164, fillVars, graph, messageText, metaError, renderBody, templatePayload, windowOpen } from "@/server/crm/whatsapp";
import { getDb, schema } from "@/server/db/client";
import { hasFeature } from "@/server/features";
import { hmacSha256Hex, safeEqual } from "@/server/security/crypto";
import { newId, randomToken } from "@/server/util/ids";
import { normMobile } from "@/lib/crm";
import { CRM_MODULE, type CrmActor } from "./actor";
import { type Connection, connection, idOk, saveConnection, secretOf, tokenOk } from "./connections";
import { CrmError, activity, createLead, isMgr, leadFor, needMgr, needOwner } from "./core";

/**
 * The account's own WhatsApp Business number (Meta Cloud API, the customer's own Meta app and token) inside its CRM.
 * Without it the CRM still opens WhatsApp on the salesman's phone. Vishwaship's number and token are never used here:
 * every call gets the account's own keys.
 */
const X = schema.ccrmMessages, L = schema.ccrmLeads, C = schema.ccrmConnections;
type Secret = { accessToken: string; appSecret: string; phoneNumberId: string; wabaId: string; verifyToken: string };

export async function connectWhatsApp(a: CrmActor, v: { phoneNumberId: string; wabaId: string; token: string; appSecret: string }) {
  needOwner(a);
  const phoneNumberId = idOk(v.phoneNumberId, "Phone number ID"), wabaId = idOk(v.wabaId, "WhatsApp Business Account ID"), accessToken = tokenOk(v.token), appSecret = v.appSecret.trim();
  if (!/^[a-f0-9]{32}$/i.test(appSecret)) throw new CrmError("App secret: 32 letters and digits from Meta → your app → App settings → Basic");
  const cfg = { accessToken, phoneNumberId, wabaId };
  // the number must belong to that WhatsApp account and be readable with this token
  const r = await graph<{ data?: Array<{ id: string; display_phone_number?: string; verified_name?: string }> }>(cfg, `${wabaId}/phone_numbers?fields=id,display_phone_number,verified_name&limit=100`);
  if (!r.ok) throw new CrmError(metaError(r.j, r.status));
  const n = r.j.data?.find((x) => x.id === phoneNumberId);
  if (!n) throw new CrmError("This phone number ID is not in that WhatsApp Business Account. Check both numbers in Meta → WhatsApp → API setup.");
  const sub = await graph<{ success?: boolean }>(cfg, `${wabaId}/subscribed_apps`, { method: "POST" }).catch(() => null);
  const old = await connection(a.orgId, "whatsapp");
  const verifyToken = old?.externalId === phoneNumberId ? secretOf<Secret>(old).verifyToken : randomToken(16);
  await saveConnection(a, "whatsapp", { externalId: phoneNumberId, name: [n.display_phone_number, n.verified_name].filter(Boolean).join(" · ") || phoneNumberId, secret: { ...cfg, appSecret, verifyToken } satisfies Secret, config: { subscribed: !!sub?.ok } });
  return n.display_phone_number ?? phoneNumberId;
}
const cfgOf = async (orgId: string) => { const c = await connection(orgId, "whatsapp"); return c ? secretOf<Secret>(c) : null; };
const need = async (orgId: string) => { const c = await cfgOf(orgId); if (!c) throw new CrmError("Connect your WhatsApp number first (CRM → Connections)"); return c; };
/** For the owner's setup page only: where Meta must send the messages. */
export async function webhookSetup(a: CrmActor) {
  needOwner(a);
  const c = await connection(a.orgId, "whatsapp");
  return c ? { path: `/api/webhooks/client-whatsapp/${c.webhookKey}/`, verifyToken: secretOf<Secret>(c).verifyToken } : null;
}

/** Approved templates that need no photo or video. */
export async function templates(a: CrmActor): Promise<CrmWaTemplate[]> {
  const r = await approvedTemplates(await need(a.orgId));
  if (!r.ok) throw new CrmError(r.message);
  return r.templates.filter((t) => t.header === "NONE" || t.header === "TEXT");
}
async function post(cfg: Secret, payload: unknown) {
  const r = await graph<{ messages?: Array<{ id: string }> }>(cfg, `${cfg.phoneNumberId}/messages`, { method: "POST", body: payload });
  const id = r.j.messages?.[0]?.id;
  if (!r.ok || !id) throw new CrmError(metaError(r.j, r.status));
  return id;
}
/** To a lead: free text within 24 hours of their last message, or an approved template at any time. */
export async function send(a: CrmActor, leadId: string, v: { text?: string; template?: string }) {
  const l = await leadFor(a, leadId), cfg = await need(a.orgId);
  if (!l.mobile) throw new CrmError("This lead has no mobile number");
  let body: string, id: string;
  if (v.template) {
    if (l.waOptOutAt) throw new CrmError("This person wrote STOP: no template messages to them");
    const t = (await templates(a)).find((x) => x.name === v.template);
    if (!t) throw new CrmError("This template is not approved on your WhatsApp account");
    const values = fillVars(t, l);
    body = renderBody(t.body, t.vars, values);
    id = await post(cfg, templatePayload(e164(l.mobile), t, values));
  } else {
    body = (v.text ?? "").trim().slice(0, 4096);
    if (!body) throw new CrmError("Type a message");
    if (!windowOpen(l.lastWaInAt)) throw new CrmError("WhatsApp allows free text only within 24 hours of their last message. Send an approved template, or open the chat on your phone.");
    id = await post(cfg, { messaging_product: "whatsapp", to: e164(l.mobile), type: "text", text: { body, preview_url: true } });
  }
  const db = await getDb();
  await db.insert(X).values({ id: newId("ccm"), orgId: a.orgId, leadId: l.id, mobile: l.mobile, direction: "out", body, waMsgId: id, status: "sent", byUserId: a.userId }).onConflictDoNothing();
  await db.update(L).set({ waUnread: 0 }).where(and(eq(L.id, l.id), eq(L.orgId, a.orgId)));
  await activity(a.orgId, l.id, "wa_out", body, a.userId);
}
/** A lead's chat, oldest first. Opening it marks it read. */
export async function chat(a: CrmActor, leadId: string) {
  const l = await leadFor(a, leadId), db = await getDb();
  const rows = await db.select().from(X).where(and(eq(X.orgId, a.orgId), eq(X.leadId, l.id))).orderBy(desc(X.createdAt)).limit(100);
  if (l.waUnread) await db.update(L).set({ waUnread: 0 }).where(and(eq(L.id, l.id), eq(L.orgId, a.orgId)));
  return { rows: rows.reverse(), open: windowOpen(l.lastWaInAt) };
}
/** Leads with new WhatsApp messages, and (managers) people who wrote but are not leads. */
export async function inbox(a: CrmActor) {
  const db = await getDb();
  const mine = isMgr(a) ? eq(L.orgId, a.orgId) : and(eq(L.orgId, a.orgId), eq(L.assignedTo, a.userId));
  const leads = await db.select({ id: L.id, name: L.name, mobile: L.mobile, unread: L.waUnread, at: L.lastWaInAt }).from(L).where(and(mine, sql`${L.lastWaInAt} is not null`)).orderBy(desc(L.lastWaInAt)).limit(100);
  if (!isMgr(a)) return { leads, others: [] };
  const { rows } = await db.execute(sql`select distinct on (mobile) mobile, name, body, created_at from ccrm_messages where org_id = ${a.orgId} and lead_id is null order by mobile, created_at desc limit 200`);
  const others = (rows as Array<{ mobile: string; name: string | null; body: string; created_at: string | Date }>).map((r) => ({ mobile: r.mobile, name: r.name ?? "", body: r.body.slice(0, 200), at: new Date(r.created_at) })).sort((x, y) => +y.at - +x.at).slice(0, 100);
  return { leads, others };
}
/** Someone who only wrote on WhatsApp becomes a lead, with what they wrote so far. */
export async function chatToLead(a: CrmActor, mobile: string) {
  needMgr(a);
  const db = await getDb(), where = and(eq(X.orgId, a.orgId), eq(X.mobile, mobile), sql`${X.leadId} is null`);
  const [m] = await db.select().from(X).where(where).orderBy(desc(X.createdAt)).limit(1);
  if (!m) throw new CrmError("Chat not found", "not_found");
  const r = await createLead(a.orgId, { name: m.name || mobile, mobile, source: "whatsapp", campaign: "WhatsApp message", note: m.body }, a.userId);
  await db.update(X).set({ leadId: r.id }).where(where);
  await db.update(L).set({ lastWaInAt: m.createdAt }).where(and(eq(L.id, r.id), eq(L.orgId, a.orgId)));
  return r.id;
}

// ---------------- webhook of the customer's own Meta app ----------------
export async function byWebhookKey(key: string): Promise<{ c: Connection; s: Secret } | null> {
  if (!/^[\w-]{16,80}$/.test(key)) return null;
  const [c] = await (await getDb()).select().from(C).where(and(eq(C.webhookKey, key), eq(C.kind, "whatsapp")));
  return c && (await hasFeature(c.orgId, CRM_MODULE)) ? { c, s: secretOf<Secret>(c) } : null;
}
export const signed = (s: Secret, raw: string, header: string | null) => { const sig = (header ?? "").replace(/^sha256=/, ""); return !!sig && safeEqual(sig, hmacSha256Hex(s.appSecret, raw)); };
const RANK: Record<string, number> = { sent: 1, delivered: 2, read: 3, failed: 4 };
export async function receive(c: Connection, body: { entry?: Array<{ changes?: Array<{ value?: WaValue }> }> }) {
  const db = await getDb(), orgId = c.orgId;
  let n = 0;
  await db.update(C).set({ lastEventAt: new Date() }).where(eq(C.id, c.id));
  for (const e of body.entry ?? []) for (const ch of e.changes ?? []) {
    const v = ch.value;
    if (!v || v.metadata?.phone_number_id !== c.externalId) continue; // only the connected number
    for (const s of v.statuses ?? []) {
      const rank = RANK[s.status ?? ""];
      if (!s.id || !rank) continue;
      await db.update(X).set({ status: s.status, ...(s.status === "failed" ? { error: (s.errors?.[0]?.title ?? s.errors?.[0]?.message ?? "Not delivered").slice(0, 200) } : {}) })
        .where(and(eq(X.orgId, orgId), eq(X.waMsgId, s.id), sql`(case ${X.status} when 'sent' then 1 when 'delivered' then 2 when 'read' then 3 when 'failed' then 4 else 0 end) < ${rank}`));
    }
    for (const m of v.messages ?? []) {
      if (!m.from || !m.id || m.type === "reaction") continue;
      const [seen] = await db.select({ id: X.id }).from(X).where(and(eq(X.orgId, orgId), eq(X.waMsgId, m.id)));
      if (seen) continue;
      const mobile = normMobile(m.from), name = v.contacts?.find((x) => x.wa_id === m.from)?.profile?.name?.slice(0, 120) ?? null, text = messageText(m).slice(0, 4096), ad = adReferral(m);
      // an ad brought them: a lead by itself. Anyone else is only a chat, until a manager makes them a lead.
      const leadId = ad?.fromAd ? (await createLead(orgId, { name: name ?? mobile, mobile, source: "whatsapp", campaign: ad.campaign, adName: ad.adName }, null)).id
        : (await db.select({ id: L.id }).from(L).where(and(eq(L.orgId, orgId), eq(L.mobile, mobile))).orderBy(desc(L.createdAt)).limit(1))[0]?.id ?? null;
      const [added] = await db.insert(X).values({ id: newId("ccm"), orgId, leadId, mobile, name, direction: "in", body: text, waMsgId: m.id }).onConflictDoNothing().returning({ id: X.id });
      if (!added) continue;
      n++;
      if (!leadId) continue;
      const stop = /^\s*(stop|unsubscribe|बंद|बंद करें)\s*[.!]?\s*$/i.test(text);
      await db.update(L).set({ lastWaInAt: new Date(), waUnread: sql`${L.waUnread} + 1`, ...(stop ? { waOptOutAt: new Date() } : {}) }).where(and(eq(L.id, leadId), eq(L.orgId, orgId)));
      await activity(orgId, leadId, "wa_in", text, null);
    }
  }
  return n;
}
