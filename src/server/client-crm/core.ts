import "server-only";
import { type SQL, and, asc, desc, eq, getTableColumns, gte, ilike, inArray, isNull, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { nextAttemptAt, normMobile } from "@/lib/crm";
import { CLIENT_BOXES, CLIENT_CALL_RESULTS, type ClientMessage, DEFAULT_MESSAGES, clientBoxLabel, isClientBox } from "@/lib/client-crm";
import { isQuality, presetTime } from "@/lib/sales360";
import { UNANSWERED } from "@/lib/sales360-calls";
import { type BoxKey, SUB_BOXES, canMoveTo, nth } from "@/lib/simple-crm";
import type { CrmActor } from "./actor";

/**
 * Client CRM rules (owner 2026-12-29). The same behaviour as Admin's Simple CRM (server/sales360/simple.ts), on the
 * account's own tables. EVERY query starts with own(a) or scope(a): the account of the login, and for a salesman only
 * the leads given to them. Nothing here reads or writes crm_leads.
 */
export class CrmError extends Error { constructor(msg: string, public code: "forbidden" | "not_found" | "validation_error" = "validation_error") { super(msg); } }
export type ClientLead = typeof schema.ccrmLeads.$inferSelect;
const L = schema.ccrmLeads, A = schema.ccrmActivities, M = schema.ccrmMembers, S = schema.ccrmSettings, U = schema.users;
type Db = Awaited<ReturnType<typeof getDb>>;
type Tx = Pick<Db, "select" | "insert" | "update" | "delete" | "execute">;

export const isMgr = (a: CrmActor) => a.role !== "executive";
export const needMgr = (a: CrmActor) => { if (!isMgr(a)) throw new CrmError("Only the owner or a sales manager can do this", "forbidden"); };
export const needOwner = (a: CrmActor) => { if (a.role !== "owner") throw new CrmError("Only the account owner can do this", "forbidden"); };
/** What this person may see. */
export const scope = (a: CrmActor): SQL => (isMgr(a) ? eq(L.orgId, a.orgId) : and(eq(L.orgId, a.orgId), eq(L.assignedTo, a.userId))!);
export const log = (a: CrmActor, action: string, targetId: string, details: Record<string, unknown> = {}) =>
  audit({ actorUserId: a.viaStaff ?? a.userId, actorKind: a.viaStaff ? "staff" : "customer", orgId: a.orgId, action: `client_crm.${action}`, targetType: "client_crm", targetId, details: { ...details, ...(a.role === "owner" ? {} : { crmRole: a.role }) } });

export async function leadFor(a: CrmActor, id: string): Promise<ClientLead> {
  const [l] = await (await getDb()).select().from(L).where(and(eq(L.id, id), scope(a)));
  if (!l) throw new CrmError("Lead not found", "not_found");
  return l;
}
const set = async (a: CrmActor, id: string, v: Partial<typeof L.$inferInsert>) => { await (await getDb()).update(L).set({ ...v, updatedAt: new Date() }).where(and(eq(L.id, id), eq(L.orgId, a.orgId))); };

const TALK = ["note", "call", "form"];
export async function activity(orgId: string, leadId: string, kind: string, body: string | null, by: string | null, meta: Record<string, unknown> = {}, tx?: Tx) {
  const db = tx ?? (await getDb());
  await db.insert(A).values({ id: newId("cca"), orgId, leadId, kind, body, meta, byUserId: by });
  await db.update(L).set({ lastActivityAt: new Date(), updatedAt: new Date(), ...(TALK.includes(kind) && body ? { lastNote: body.slice(0, 300) } : {}) }).where(and(eq(L.id, leadId), eq(L.orgId, orgId)));
}

// ---------------- people ----------------
export type Person = { id: string; name: string; role: "owner" | "manager" | "executive"; getsLeads: boolean; open: number };
/** Everybody a lead can be given to: the account's own login(s) and its active staff. */
export async function people(orgId: string): Promise<Person[]> {
  const db = await getDb();
  const [own, staff, load] = await Promise.all([
    db.select({ id: U.id, name: U.name }).from(U).where(and(eq(U.kind, "customer"), eq(U.orgId, orgId), eq(U.active, true))).orderBy(asc(U.createdAt)),
    db.select({ id: U.id, name: U.name, role: M.role, getsLeads: M.getsLeads }).from(M).innerJoin(U, eq(U.id, M.userId)).where(and(eq(M.orgId, orgId), eq(M.active, true))).orderBy(asc(M.createdAt)),
    db.select({ id: L.assignedTo, n: sql<number>`count(*)::int` }).from(L).where(and(eq(L.orgId, orgId), inArray(L.stage, ["new", "follow_up", "potential"]))).groupBy(L.assignedTo),
  ]);
  const open = new Map(load.map((r) => [r.id, Number(r.n)]));
  return [...own.map((u) => ({ ...u, role: "owner" as const, getsLeads: false })), ...staff.map((u) => ({ ...u, role: u.role === "manager" ? "manager" as const : "executive" as const }))].map((u) => ({ ...u, open: open.get(u.id) ?? 0 }));
}
/** Names of this account's people only, former staff too. */
export async function namesOf(orgId: string): Promise<Map<string, string>> {
  const db = await getDb();
  const rows = await db.select({ id: U.id, name: U.name }).from(U).leftJoin(M, eq(M.userId, U.id)).where(or(and(eq(U.kind, "customer"), eq(U.orgId, orgId)), eq(M.orgId, orgId)));
  return new Map(rows.map((r) => [r.id, r.name]));
}

// ---------------- settings ----------------
export async function settings(orgId: string) {
  const [s] = await (await getDb()).select().from(S).where(eq(S.orgId, orgId));
  const saved = Array.isArray(s?.messages) ? (s.messages as ClientMessage[]) : null;
  return { autoAssign: s?.autoAssign ?? false, messages: saved?.length ? saved : DEFAULT_MESSAGES };
}
export async function saveSettings(a: CrmActor, v: { autoAssign?: boolean; messages?: ClientMessage[] }) {
  needMgr(a);
  const row = { ...(v.autoAssign === undefined ? {} : { autoAssign: v.autoAssign }), ...(v.messages ? { messages: v.messages } : {}), updatedAt: new Date() };
  await (await getDb()).insert(S).values({ orgId: a.orgId, ...row }).onConflictDoUpdate({ target: S.orgId, set: row });
  await log(a, "settings", a.orgId, { autoAssign: v.autoAssign, messages: v.messages?.length });
}

// ---------------- new leads ----------------
export type NewClientLead = {
  name: string; mobile?: string | null; email?: string | null; city?: string | null; company?: string | null; interest?: string | null; source?: string; campaign?: string | null; adName?: string | null; formName?: string | null;
  answers?: Array<{ q: string; a: string }>; note?: string | null; assignedTo?: string | null; /** Meta's lead ID: stored once per account, however often it arrives. */ metaLeadId?: string | null;
};
const cut = (s: string | null | undefined, n: number) => s?.trim().slice(0, n) || null;

/**
 * Adds a lead, or finds the one this person already has (same mobile): an open lead gets "Enquired again", a closed one
 * opens again as a new lead. One at a time per account (advisory lock), so two notices of one lead never make two.
 */
export async function createLead(orgId: string, input: NewClientLead, by: string | null): Promise<{ id: string; existing: boolean }> {
  const db = await getDb();
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ccrm:${orgId}`}))`);
    const T = schema.ccrmMetaLeads;
    if (input.metaLeadId) {
      const [seen] = await tx.select({ leadId: T.leadId }).from(T).where(and(eq(T.orgId, orgId), eq(T.metaLeadId, input.metaLeadId)));
      if (seen) return { id: seen.leadId, existing: true };
    }
    const mobile = input.mobile ? normMobile(input.mobile).slice(0, 15) || null : null;
    const source = input.source ?? "manual";
    const where = [input.campaign, input.formName].filter(Boolean).join(" · ");
    const [same] = mobile ? await tx.select().from(L).where(and(eq(L.orgId, orgId), eq(L.mobile, mobile))).orderBy(desc(L.createdAt)).limit(1) : [];
    let id = same?.id ?? newId("cl", 12);
    if (same) {
      await activity(orgId, id, "status", `Enquired again${where ? ` (${where})` : ""}`, by, { source }, tx);
      if (same.stage === "closed") await tx.update(L).set({ stage: "new", closeReason: null, callAttempts: 0, lastCallAt: null, lastCallOutcome: null, nextFollowUpAt: null }).where(and(eq(L.id, id), eq(L.orgId, orgId)));
      if (input.answers?.length) await activity(orgId, id, "form", input.answers.map((x) => `${x.q}: ${x.a}`).join("\n").slice(0, 2000), null, {}, tx);
    } else {
      const [{ no }] = await tx.insert(S).values({ orgId, lastLeadNo: 1 }).onConflictDoUpdate({ target: S.orgId, set: { lastLeadNo: sql`${S.lastLeadNo} + 1` } }).returning({ no: S.lastLeadNo });
      const to = input.assignedTo ?? (by ? null : await autoOwner(orgId, tx));
      await tx.insert(L).values({
        id, orgId, leadNo: no, name: cut(input.name, 120) ?? mobile ?? "Unknown", mobile, email: cut(input.email, 120), city: cut(input.city, 80), company: cut(input.company, 120), interest: cut(input.interest, 300),
        source, campaign: cut(input.campaign, 200), adName: cut(input.adName, 200), formName: cut(input.formName, 200), answers: input.answers ?? [], assignedTo: to, assignedAt: to ? new Date() : null, createdBy: by,
      });
      await activity(orgId, id, "created", null, by, { source }, tx);
      if (to && !input.assignedTo) await activity(orgId, id, "assign", "Given to a salesman automatically", null, { to }, tx);
    }
    if (input.metaLeadId) await tx.insert(T).values({ orgId, metaLeadId: input.metaLeadId, leadId: id });
    if (cut(input.note, 1000)) await activity(orgId, id, "note", cut(input.note, 1000), by, {}, tx);
    return { id, existing: !!same };
  });
}
/** Automatic assignment ON: the salesman ticked for it who got the fewest leads today. */
async function autoOwner(orgId: string, tx: Tx): Promise<string | null> {
  const [s] = await tx.select({ on: S.autoAssign }).from(S).where(eq(S.orgId, orgId));
  if (!s?.on) return null;
  const [m] = await tx.select({ id: M.userId }).from(M).where(and(eq(M.orgId, orgId), eq(M.active, true), eq(M.getsLeads, true)))
    .orderBy(sql`(select count(*) from ccrm_leads x where x.org_id = ${orgId} and x.assigned_to = "ccrm_members"."user_id" and x.assigned_at > now() - interval '24 hours')`, asc(M.createdAt)).limit(1);
  return m?.id ?? null;
}
export async function addLead(a: CrmActor, v: { name: string; mobile: string; email?: string; city?: string; company?: string; interest?: string; source?: string; note?: string }) {
  if (!/^[6-9]\d{9}$/.test(normMobile(v.mobile))) throw new CrmError("Enter a valid 10-digit mobile number");
  const r = await createLead(a.orgId, { ...v, assignedTo: isMgr(a) ? null : a.userId }, a.userId);
  if (r.existing && !isMgr(a)) {
    const [mine] = await (await getDb()).select({ id: L.id }).from(L).where(and(eq(L.id, r.id), scope(a)));
    if (!mine) throw new CrmError("This number is already a lead of another salesman. Ask your manager.");
  }
  return r;
}

/**
 * A lead whose number has an order in this account booked after the lead came is a customer (runs when the CRM opens).
 * A manager who moves it back is respected: only later orders count (won_from).
 */
export async function markOrdered(orgId: string) {
  const db = await getDb();
  const { rows } = await db.execute(sql`update ccrm_leads l set stage = 'won', won_at = now(), next_follow_up_at = null, updated_at = now()
    where l.org_id = ${orgId} and l.stage <> 'won' and length(l.mobile) = 10 and exists (select 1 from orders o where o.org_id = l.org_id and o.created_at > l.won_from
      and o.status not in ('draft', 'cancelled', 'booking_failed') and o.direction = 'forward' and right(regexp_replace(coalesce(o.consignee->>'mobile', ''), '\D', '', 'g'), 10) = l.mobile) returning l.id`);
  for (const r of rows as Array<{ id: string }>) await activity(orgId, r.id, "status", "Order booked for this number: now a customer", null, { auto: true });
  return rows.length;
}

// ---------------- boxes ----------------
const MISSED = sql`coalesce(${L.lastCallOutcome}, '') in (${sql.join(UNANSWERED.map((k) => sql`${k}`), sql`, `)})`;
const OPEN = sql`${L.stage} in ('new', 'follow_up', 'potential')`;
export function boxSql(k: BoxKey): SQL {
  switch (k) {
    case "converted": return sql`(${L.stage} = 'won')`;
    case "junk": return sql`(${L.stage} = 'closed')`;
    case "ready": return sql`(${OPEN} and ${L.assignedTo} is null)`;
    case "first_call": return sql`(${L.stage} = 'new' and ${L.assignedTo} is not null)`;
    case "need_call": return sql`(${L.stage} = 'follow_up' and ${L.assignedTo} is not null and not ${MISSED})`;
    case "not_connected": return sql`(${L.stage} = 'follow_up' and ${L.assignedTo} is not null and ${MISSED})`;
    case "potential": return sql`(${L.stage} = 'potential' and ${L.assignedTo} is not null)`;
    default: return sql`false`;
  }
}
/** Same rules as boxSql, for one lead already read. */
export function boxOf(l: Pick<ClientLead, "stage" | "assignedTo" | "lastCallOutcome">): BoxKey {
  if (l.stage === "won") return "converted";
  if (l.stage === "closed") return "junk";
  if (!l.assignedTo) return "ready";
  if (l.stage === "new") return "first_call";
  return l.stage === "potential" ? "potential" : UNANSWERED.includes(l.lastCallOutcome ?? "") ? "not_connected" : "need_call";
}
const stepSql = (n: number) => (n === 1 ? sql`${L.callAttempts} <= 1` : n === 4 ? sql`${L.callAttempts} >= 4` : sql`${L.callAttempts} = ${n}`);
type Filter = { q?: string; owner?: string };
function filterSql(a: CrmActor, f: Filter): SQL | undefined {
  const c: Array<SQL | undefined> = [];
  const q = (f.q ?? "").trim().slice(0, 60).replace(/[%_\\]/g, "");
  if (q) {
    const digits = q.replace(/\D/g, ""), no = q.match(/^#?(?:l-?)?(\d{1,7})$/i);
    c.push(or(ilike(L.name, `%${q}%`), ilike(L.company, `%${q}%`), ilike(L.city, `%${q}%`), ilike(L.email, `%${q}%`), digits.length >= 4 ? ilike(L.mobile, `%${digits.slice(-10)}%`) : undefined, no ? eq(L.leadNo, Number(no[1])) : undefined));
  }
  if (f.owner && isMgr(a)) c.push(f.owner === "none" ? isNull(L.assignedTo) : eq(L.assignedTo, f.owner));
  return and(...c);
}
export async function boxCounts(a: CrmActor, f: Filter = {}): Promise<Record<string, number>> {
  const cols = Object.fromEntries(CLIENT_BOXES.map((b) => [b.key, sql<number>`count(*) filter (where ${boxSql(b.key)})::int`]));
  const [r] = await (await getDb()).select(cols).from(L).where(and(scope(a), filterSql(a, f)));
  return Object.fromEntries(CLIENT_BOXES.map((b) => [b.key, Number((r as Record<string, unknown>)?.[b.key] ?? 0)]));
}
export async function stepCounts(a: CrmActor, box: BoxKey, f: Filter = {}): Promise<number[]> {
  const cols = Object.fromEntries([1, 2, 3, 4].map((n) => [`s${n}`, sql<number>`count(*) filter (where ${stepSql(n)})::int`]));
  const [r] = await (await getDb()).select(cols).from(L).where(and(scope(a), boxSql(box), filterSql(a, f)));
  return [1, 2, 3, 4].map((n) => Number((r as Record<string, unknown>)?.[`s${n}`] ?? 0));
}
const STAFF_MSG = sql`m.kind in ('whatsapp', 'wa_out') and m.by_user_id is not null`;
export const PAGE = 50;
export async function boxList(a: CrmActor, box: BoxKey, o: Filter & { page?: number; step?: number; ids?: string[] } = {}) {
  const db = await getDb(), ids = o.ids?.slice(0, PAGE);
  const where = ids?.length ? and(scope(a), inArray(L.id, ids)) : and(scope(a), boxSql(box), o.step && SUB_BOXES[box] ? stepSql(o.step) : undefined, filterSql(a, o));
  const page = Math.max(1, Math.min(200, Math.floor(o.page ?? 1)));
  const [rows, [{ n }]] = await Promise.all([
    db.select({ ...getTableColumns(L), msgs: sql<number>`(select count(*)::int from ccrm_activities m where m.lead_id = ccrm_leads.id and ${STAFF_MSG})`, lastMsgAt: sql<string | Date | null>`(select max(m.created_at) from ccrm_activities m where m.lead_id = ccrm_leads.id and ${STAFF_MSG})` })
      .from(L).where(where).orderBy(box === "need_call" || box === "not_connected" ? sql`${L.nextFollowUpAt} asc nulls last` : desc(L.createdAt)).limit(PAGE).offset(ids?.length ? 0 : (page - 1) * PAGE),
    db.select({ n: sql<number>`count(*)::int` }).from(L).where(where),
  ]);
  if (ids?.length) rows.sort((x, y) => ids.indexOf(x.id) - ids.indexOf(y.id));
  return { rows, total: Number(n), page, pages: Math.max(1, Math.ceil(Number(n) / PAGE)) };
}
/** Last calls, notes and messages of each lead, newest first. The ids must come from boxList (already in scope). */
export async function talks(a: CrmActor, ids: string[], each = 8) {
  const out = new Map<string, Array<{ kind: string; text: string; at: Date; by: string }>>();
  if (!ids.length) return out;
  const [{ rows }, names] = await Promise.all([(await getDb()).execute(sql`select * from (select m.lead_id, m.kind, m.body, m.created_at, m.by_user_id, row_number() over (partition by m.lead_id order by m.created_at desc) as rn
    from ccrm_activities m where m.org_id = ${a.orgId} and m.lead_id in (${sql.join(ids.map((i) => sql`${i}`), sql`, `)}) and m.kind in ('call', 'note', 'form', 'whatsapp', 'wa_out', 'wa_in')) t where rn <= ${each} order by created_at desc`), namesOf(a.orgId)]);
  for (const r of rows as Array<{ lead_id: string; kind: string; body: string | null; created_at: string | Date; by_user_id: string | null }>) {
    const text = r.kind === "whatsapp" ? "Message sent on WhatsApp" : (r.body ?? "").trim();
    if (text) out.set(r.lead_id, [...(out.get(r.lead_id) ?? []), { kind: r.kind === "form" ? "note" : r.kind, text: text.slice(0, 500), at: new Date(r.created_at), by: r.by_user_id ? names.get(r.by_user_id) ?? "" : "" }]);
  }
  return out;
}
export async function timeline(a: CrmActor, id: string) {
  await leadFor(a, id);
  return (await getDb()).select().from(A).where(and(eq(A.orgId, a.orgId), eq(A.leadId, id))).orderBy(desc(A.createdAt)).limit(200);
}

// ---------------- actions ----------------
export async function assign(a: CrmActor, ids: string[], to: string | null, reason?: string): Promise<number> {
  needMgr(a);
  const team = await people(a.orgId);
  const name = to ? team.find((p) => p.id === to)?.name : null;
  if (to && !name) throw new CrmError("Pick a person of your own team");
  let n = 0;
  for (const id of ids) {
    const l = await leadFor(a, id);
    if (l.assignedTo === to) continue;
    await set(a, id, { assignedTo: to, assignedAt: to ? new Date() : null });
    await activity(a.orgId, id, "assign", to ? `Given to ${name}${reason ? ` (${reason})` : ""}` : `Salesman removed${reason ? ` (${reason})` : ""}`, a.userId, { from: l.assignedTo, to });
    n++;
  }
  return n;
}
const inFuture = (at: Date | null | undefined) => { if (at && at.getTime() < Date.now() - 5 * 60_000) throw new CrmError("Pick a time in the future"); };
export async function setFollowUp(a: CrmActor, id: string, at: Date | null, note?: string | null) {
  await leadFor(a, id); inFuture(at);
  await set(a, id, { nextFollowUpAt: at });
  const { istShort } = await import("@/lib/crm");
  await activity(a.orgId, id, "follow_up", at ? `Follow-up set for ${istShort(at)} IST${note ? `: ${note}` : ""}` : "Follow-up cleared", a.userId);
}
export async function addNote(a: CrmActor, id: string, body: string) {
  await leadFor(a, id);
  if (!body.trim()) throw new CrmError("Write a note first");
  await activity(a.orgId, id, "note", body.trim().slice(0, 2000), a.userId);
}
export async function setQuality(a: CrmActor, id: string, q: string) {
  await leadFor(a, id);
  if (!isQuality(q)) throw new CrmError("Unknown priority");
  await set(a, id, { quality: q });
}
export async function updateProfile(a: CrmActor, id: string, v: { name: string; mobile: string; email: string; city: string; company: string; interest: string }) {
  const l = await leadFor(a, id), mobile = v.mobile.trim() ? normMobile(v.mobile) : null;
  if (mobile && !/^\d{8,15}$/.test(mobile)) throw new CrmError("Enter a valid mobile number");
  if (mobile && mobile !== l.mobile) {
    const [x] = await (await getDb()).select({ no: L.leadNo }).from(L).where(and(eq(L.orgId, a.orgId), eq(L.mobile, mobile))).limit(1);
    if (x) throw new CrmError("Another lead already has this mobile number");
  }
  await set(a, id, { name: cut(v.name, 120) ?? l.name, mobile, email: cut(v.email, 120), city: cut(v.city, 80), company: cut(v.company, 120), interest: cut(v.interest, 300) });
  await activity(a.orgId, id, "status", "Details changed", a.userId);
}

const STAGE_OF: Partial<Record<BoxKey, string>> = { need_call: "follow_up", not_connected: "follow_up", potential: "potential", junk: "closed", converted: "won" };
/** One lead into a box by hand: Admin's rules (a salesman never moves back, Potential needs what was discussed). */
export async function moveToBox(a: CrmActor, id: string, box: string, o: { note?: string | null; at?: Date | null } = {}): Promise<BoxKey> {
  if (!isClientBox(box)) throw new CrmError("Unknown box");
  const l = await leadFor(a, id), from = boxOf(l), note = cut(o.note, 500);
  if (!canMoveTo(from, box, isMgr(a))) throw new CrmError("Only the owner or a sales manager can move a lead back", "forbidden");
  inFuture(o.at);
  if (box === from && !note) return from;
  const v: Partial<typeof L.$inferInsert> = {};
  if (from === "converted" && box !== "converted") Object.assign(v, { wonAt: null, wonFrom: new Date() });
  if (box === "ready") Object.assign(v, { stage: "new", assignedTo: null, assignedAt: null });
  else if (!l.assignedTo && box !== "junk" && box !== "converted") throw new CrmError("Give this lead to a salesman first");
  else if (box === "first_call") Object.assign(v, { stage: "new", callAttempts: 0, lastCallAt: null, lastCallOutcome: null, nextFollowUpAt: null });
  else {
    if (box === "potential" && (note ?? "").length < 3) throw new CrmError("Write what was discussed: a Potential lead needs it");
    v.stage = STAGE_OF[box];
    if (box === "junk") Object.assign(v, { closeReason: "not_interested", nextFollowUpAt: null });
    if (box === "converted") Object.assign(v, { wonAt: new Date(), nextFollowUpAt: null });
    if (box === "need_call" || box === "not_connected") {
      if (box === "not_connected" && !l.callAttempts) Object.assign(v, { callAttempts: 1, lastCallAt: new Date() });
      if (UNANSWERED.includes(l.lastCallOutcome ?? "") !== (box === "not_connected")) v.lastCallOutcome = box === "not_connected" ? "no_answer" : "callback";
      v.nextFollowUpAt = o.at ?? (l.nextFollowUpAt && l.nextFollowUpAt > new Date() ? l.nextFollowUpAt : presetTime("tomorrow"));
    }
  }
  await set(a, id, v);
  if (note) await activity(a.orgId, id, "note", note, a.userId);
  await activity(a.orgId, id, "status", `Moved to ${clientBoxLabel(box)}`, a.userId, { from, to: box });
  return boxOf(await leadForOrg(a.orgId, id));
}
async function leadForOrg(orgId: string, id: string) { const [l] = await (await getDb()).select().from(L).where(and(eq(L.id, id), eq(L.orgId, orgId))); return l; }

/** One tap after a call: counted, saved with its result, and the lead goes to its box. */
export async function saveCall(a: CrmActor, id: string, result: string, o: { note?: string | null; at?: Date | null } = {}) {
  const r = CLIENT_CALL_RESULTS.find((x) => x.key === result);
  if (!r) throw new CrmError("Pick what happened on the call");
  inFuture(o.at);
  const note = cut(o.note, 500);
  if (r.talk && (note ?? "").length < 3) throw new CrmError("Write what was discussed on the call");
  const l = await leadFor(a, id), now = new Date(), n = l.callAttempts + 1;
  const missed = r.box === "not_connected";
  // a Potential lead that did not pick up stays Potential; a customer stays a customer
  const stage = l.stage === "won" ? "won" : missed && l.stage === "potential" ? "potential" : STAGE_OF[r.box as BoxKey]!;
  const next = !r.time || stage === "won" ? null : o.at ?? (missed ? nextAttemptAt(n, now) : r.key === "call_again" ? presetTime("tomorrow") : null);
  await set(a, id, {
    stage, callAttempts: n, lastCallAt: now, lastCallOutcome: r.outcome, nextFollowUpAt: next, closeReason: stage === "closed" ? r.key : null, ...(stage === "won" && !l.wonAt ? { wonAt: now } : {}),
    ...(l.assignedTo ? {} : { assignedTo: a.userId, assignedAt: now }),
  });
  await activity(a.orgId, id, "call", `Call ${n}: ${r.label.replace(/^\S+\s/, "")}${note ? ` — ${note}` : ""}`, a.userId, { outcome: r.outcome, result: r.key, attempt: n });
  return { calls: n, next, box: boxOf(await leadForOrg(a.orgId, id)) };
}
export async function undoCall(a: CrmActor, id: string) {
  needMgr(a);
  const l = await leadFor(a, id);
  if (!l.callAttempts) throw new CrmError("No call is saved on this lead");
  const n = l.callAttempts - 1;
  const [b] = n ? await (await getDb()).select({ meta: A.meta, at: A.createdAt }).from(A).where(and(eq(A.orgId, a.orgId), eq(A.leadId, id), eq(A.kind, "call"), sql`${A.meta}->>'attempt' = ${String(n)}`)).orderBy(desc(A.createdAt)).limit(1) : [];
  await set(a, id, { callAttempts: n, lastCallOutcome: (b?.meta as { outcome?: string } | undefined)?.outcome ?? null, lastCallAt: b?.at ?? null, ...(!n && l.stage === "follow_up" ? { stage: "new", nextFollowUpAt: null } : {}) });
  await activity(a.orgId, id, "status", `${nth(l.callAttempts)} call taken back`, a.userId);
  return { calls: n, box: boxOf(await leadForOrg(a.orgId, id)) };
}
/** WhatsApp opened on the person's own phone: saved as a message; a second tap within 10 minutes is the same one. */
export async function saveMessage(a: CrmActor, id: string) {
  await leadFor(a, id);
  const [again] = await (await getDb()).select({ id: A.id }).from(A).where(and(eq(A.orgId, a.orgId), eq(A.leadId, id), eq(A.kind, "whatsapp"), eq(A.byUserId, a.userId), gte(A.createdAt, new Date(Date.now() - 10 * 60_000)))).limit(1);
  if (!again) await activity(a.orgId, id, "whatsapp", "WhatsApp opened", a.userId);
  return !again;
}

// ---------------- report ----------------
/** Per person: leads held now, calls today and in 7 days, potential and customers. */
export async function report(a: CrmActor) {
  needMgr(a);
  const db = await getDb();
  const day = new Date(Math.floor((Date.now() + 5.5 * 3600_000) / 86400_000) * 86400_000 - 5.5 * 3600_000), week = new Date(day.getTime() - 6 * 86400_000);
  const [team, held, calls, sources] = await Promise.all([
    namesOf(a.orgId),
    db.select({ id: L.assignedTo, open: sql<number>`count(*) filter (where ${OPEN})::int`, potential: sql<number>`count(*) filter (where ${L.stage} = 'potential')::int`, won: sql<number>`count(*) filter (where ${L.stage} = 'won')::int`, late: sql<number>`count(*) filter (where ${OPEN} and ${L.nextFollowUpAt} < now())::int` }).from(L).where(eq(L.orgId, a.orgId)).groupBy(L.assignedTo),
    db.select({ id: A.byUserId, today: sql<number>`count(*) filter (where ${A.createdAt} >= ${day.toISOString()}::timestamptz)::int`, week: sql<number>`count(*)::int` }).from(A).where(and(eq(A.orgId, a.orgId), eq(A.kind, "call"), gte(A.createdAt, week))).groupBy(A.byUserId),
    db.select({ campaign: L.campaign, source: L.source, n: sql<number>`count(*)::int`, potential: sql<number>`count(*) filter (where ${L.stage} = 'potential')::int`, won: sql<number>`count(*) filter (where ${L.stage} = 'won')::int` }).from(L).where(eq(L.orgId, a.orgId)).groupBy(L.campaign, L.source).orderBy(desc(sql`count(*)`)).limit(20),
  ]);
  const ids = [...new Set([...(await people(a.orgId)).map((p) => p.id), ...held.map((h) => h.id), ...calls.map((c) => c.id)].filter((x): x is string => !!x))];
  return { people: ids.map((id) => { const h = held.find((x) => x.id === id), c = calls.find((x) => x.id === id); return { id, name: team.get(id) ?? "Former staff", open: h?.open ?? 0, potential: h?.potential ?? 0, won: h?.won ?? 0, late: h?.late ?? 0, today: c?.today ?? 0, week: c?.week ?? 0 }; }), sources };
}
