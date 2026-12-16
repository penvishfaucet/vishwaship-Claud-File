import "server-only";
import { and, eq, inArray, isNotNull, notInArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { can, type StaffRole } from "@/server/auth/rbac";
import { newId } from "@/server/util/ids";
import { CLOSED_STATUSES, QUICK_MESSAGES_SETTING, WA_TEMPLATES, leadPriority, normMobile, upgradeQuickMessages, type QuickMessage } from "@/lib/crm";
import { normEmail, parseMonthlyOrders } from "@/lib/sales360";
import { businessFrom, channelFrom, classify } from "@/lib/sales360-class";
import { META_MAPPING_SETTING, type MetaMapping, fieldFor, segmentFrom } from "@/lib/sales360-meta";

/**
 * Admin → CRM Leads. Leads come from Meta Lead Ads forms (see server/marketing/meta-leads.ts) or are added by staff.
 * Owner / managers (crm.manage) see and assign every lead; other staff with crm.read work only the leads assigned to them.
 */

export type Lead = typeof schema.crmLeads.$inferSelect;
type Staff = { userId: string; role: StaffRole };

export const isManager = (s: Staff) => can(s.role, "crm.manage");
export const canSee = (s: Staff, l: Pick<Lead, "assignedTo">) => isManager(s) || l.assignedTo === s.userId;

export async function getLead(id: string) {
  const db = await getDb();
  const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id));
  return l ?? null;
}

/** Append to the lead's timeline; notes / calls / chats also become the "last conversation" shown in the list. */
export async function addActivity(leadId: string, kind: string, body: string | null, by: string | null, meta: Record<string, unknown> = {}) {
  const db = await getDb();
  // verified = provider / system record, manual = staff reported, ai = AI suggestion (CRM app, migration 0112)
  const source = ["wa_in", "wa_out"].includes(kind) ? "verified" : ["status", "assign", "created", "form"].includes(kind) ? "system" : kind === "ai_draft" ? "ai" : "manual";
  await db.insert(schema.crmActivities).values({ id: newId("cra"), leadId, kind, body, meta, byUserId: by, source });
  const talk = ["note", "call", "whatsapp", "form"].includes(kind);
  await db.update(schema.crmLeads).set({
    lastActivityAt: new Date(), updatedAt: new Date(),
    ...(talk && body ? { lastNote: body.slice(0, 300) } : {}),
  }).where(eq(schema.crmLeads.id, leadId));
}

export type NewLead = {
  name: string; mobile?: string | null; email?: string | null; city?: string | null; company?: string | null;
  source?: string; campaign?: string | null; adName?: string | null; metaLeadId?: string | null;
  interest?: string | null; volume?: string | null; currentCourier?: string | null; answers?: Array<{ q: string; a: string }>;
  /** A new customer account signed up: a lead that already belongs to another account is never reused. */ newAccount?: boolean;
  assignedTo?: string | null; nextFollowUpAt?: Date | null; preferredTime?: string | null; note?: string | null;
  /** Sales360: form fields mapped in Sales360 → Meta ads → Field mapping. */
  salesChannel?: string | null; dailyOrders?: number | null; segment?: string | null;
  /** Sales360 classification keys (sales360-class.ts); filled from the answers when not given. */
  businessType?: string | null; sellChannel?: string | null;
  /** Meta attribution exactly as Meta sent it (migration 0092). */
  meta?: { campaignId?: string | null; adsetId?: string | null; adsetName?: string | null; adId?: string | null; formId?: string | null; formName?: string | null; platform?: string | null; isOrganic?: boolean | null; createdAt?: Date | null };
};

/** An open lead (not signed up / lost) with this mobile, so the same person is never two leads. */
export async function openLeadByMobile(mobile: string) {
  const db = await getDb();
  const [l] = await db.select().from(schema.crmLeads)
    .where(and(eq(schema.crmLeads.mobile, mobile), notInArray(schema.crmLeads.status, [...CLOSED_STATUSES]))).limit(1);
  return l ?? null;
}

export async function createLead(input: NewLead, by: string | null): Promise<{ id: string; existing: boolean }> {
  const mobile = input.mobile ? normMobile(input.mobile) : null;
  if (mobile) {
    const ex = await openLeadByMobile(mobile);
    if (ex) return { id: ex.id, existing: true };
  }
  const s360 = await import("@/server/sales360/core");
  // Sales360: the same person by email is not a second lead either
  const dupByEmail = await s360.findDuplicate({ emailNorm: normEmail(input.email) });
  if (dupByEmail) return { id: dupByEmail.id, existing: true };
  // CRM 2.0: a closed lead or a customer who enquires again keeps its lead and history (never a second record)
  const again = await (await import("@/server/crm2/enquiry")).enquiredAgain({ mobile, emailNorm: normEmail(input.email), source: input.source, campaign: input.campaign, note: input.note, interest: input.interest, newAccount: input.newAccount }, by);
  if (again) return { id: again, existing: true };
  const db = await getDb();
  const id = newId("lead", 12);
  const cls = classify({ answers: input.answers, interest: input.interest, salesChannel: input.salesChannel, segment: input.segment, businessType: input.businessType, sellChannel: input.sellChannel });
  // leads that come in on their own (ads, WhatsApp, website) go to a salesman only when Sales360's automatic
  // assignment rules are on; otherwise they wait as "Unassigned" for a manager (owner 2026-12-14)
  let auto: { to: string; mode: string } | null = null;
  if (!input.assignedTo && by == null) { try { auto = await s360.autoOwnerForNewLead({ businessType: cls.businessType, segment: cls.segment, source: input.source ?? "manual" }); } catch { auto = null; } }
  const autoTo = auto?.to ?? null;
  if (autoTo) input = { ...input, assignedTo: autoTo };
  await db.insert(schema.crmLeads).values({
    id, name: input.name.trim().slice(0, 120) || "Unknown", mobile, email: input.email?.trim() || null, city: input.city?.trim() || null,
    company: input.company?.trim() || null, source: input.source ?? "manual", campaign: input.campaign ?? null, adName: input.adName ?? null,
    metaLeadId: input.metaLeadId ?? null, interest: input.interest?.trim() || null, volume: input.volume?.trim() || null,
    currentCourier: input.currentCourier?.trim() || null, answers: input.answers ?? [], assignedTo: input.assignedTo || null,
    nextFollowUpAt: input.nextFollowUpAt ?? null, preferredTime: input.preferredTime?.trim() || null, createdBy: by,
    salesChannel: input.salesChannel?.trim() || null, dailyOrders: input.dailyOrders ?? null, segment: cls.segment,
    businessType: cls.businessType, sellChannel: cls.sellChannel, classifiedAt: new Date(),
    metaCampaignId: input.meta?.campaignId ?? null, metaAdsetId: input.meta?.adsetId ?? null, metaAdsetName: input.meta?.adsetName ?? null, metaAdId: input.meta?.adId ?? null,
    metaFormId: input.meta?.formId ?? null, metaFormName: input.meta?.formName ?? null, metaPlatform: input.meta?.platform ?? null, metaIsOrganic: input.meta?.isOrganic ?? null, metaCreatedAt: input.meta?.createdAt ?? null,
    lastActivityAt: new Date(), priority: leadPriority({ volume: input.volume, source: input.source, answers: input.answers }),
  }).onConflictDoNothing();
  await addActivity(id, "created", null, by, { source: input.source ?? "manual" });
  if (autoTo) await addActivity(id, "assign", "Given to a salesman automatically (assignment rules)", null, { to: autoTo, auto: true });
  if (input.note?.trim()) await addActivity(id, "note", input.note.trim(), by);
  await s360.afterLeadCreated(id, by, auto);
  return { id, existing: false };
}

// ---------- Meta Lead Ads ----------
type FieldData = Array<{ name: string; values?: string[] }>;
export type MetaLead = {
  id: string; created_time?: string; field_data?: FieldData; ad_name?: string; adset_name?: string; campaign_name?: string;
  form_id?: string; platform?: string; is_organic?: boolean; ad_id?: string; adset_id?: string; campaign_id?: string;
  /** Not from Meta's lead object: the form's name, looked up once by its ID. */
  form_name?: string;
};

const tidy = (s: string) => s.replace(/_/g, " ").trim();
const pretty = (k: string) => k.replace(/[_?]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * Form answers → lead fields, by the saved field mapping (Sales360 → Meta ads), else the built-in guess by the
 * question key. Every answer is also kept as asked. Attribution IDs are copied exactly; nothing is invented.
 */
export function fromMetaLead(l: MetaLead, mapping?: MetaMapping | null): NewLead {
  const created = l.created_time ? new Date(l.created_time.replace(/([+-]\d{2})(\d{2})$/, "$1:$2")) : null;
  const out: NewLead = {
    name: "", source: "meta_form", metaLeadId: l.id, campaign: l.campaign_name ?? (l.is_organic ? "Organic (no ad)" : null), adName: l.ad_name ?? null, answers: [],
    meta: { campaignId: l.campaign_id ?? null, adsetId: l.adset_id ?? null, adsetName: l.adset_name ?? null, adId: l.ad_id ?? null, formId: l.form_id ?? null, formName: l.form_name ?? null,
      platform: l.platform ?? null, isOrganic: typeof l.is_organic === "boolean" ? l.is_organic : null, createdAt: created && !isNaN(+created) ? created : null },
  };
  let first = "", last = "";
  for (const f of l.field_data ?? []) {
    const val = tidy((f.values ?? []).join(", "));
    if (!val) continue;
    out.answers!.push({ q: pretty(f.name), a: val });
    switch (fieldFor(f.name, mapping)) {
      case "name": out.name = out.name ? `${out.name} ${val}` : val; break;
      case "first_name": first = val; break;
      case "last_name": last = val; break;
      case "mobile": out.mobile = out.mobile ?? val; break;
      case "email": out.email = out.email ?? val; break;
      case "city": out.city = val; break;
      case "company": out.company = val; break;
      case "volume": out.volume = val; break;
      case "dailyOrders": { const n = parseMonthlyOrders(val); out.dailyOrders = n; break; }
      case "salesChannel": out.salesChannel = val; out.sellChannel = channelFrom(val) || null; break;
      case "businessType": out.businessType = businessFrom(val) || null; break;
      case "segment": out.segment = segmentFrom(val); break;
      case "interest": out.interest = out.interest ? `${out.interest}; ${val}` : val; break;
      case "currentCourier": out.currentCourier = val; break;
      default: break;
    }
  }
  if (!out.name && (first || last)) out.name = `${first} ${last}`.trim();
  if (l.platform) out.answers!.push({ q: "Platform", a: l.platform === "ig" ? "Instagram" : l.platform === "fb" ? "Facebook" : l.platform });
  if (!out.name) out.name = out.mobile ?? "Meta lead";
  return out;
}

/** Store one Meta lead (idempotent by lead ID). The same mobile again → a timeline entry on the existing lead. */
export async function ingestMetaLead(l: MetaLead): Promise<{ id: string; created: boolean; merged?: boolean }> {
  const db = await getDb();
  const [dup] = await db.select({ id: schema.crmLeads.id }).from(schema.crmLeads).where(eq(schema.crmLeads.metaLeadId, l.id));
  if (dup) return { id: dup.id, created: false };
  // the same form sent again by Meta, already kept on another lead of this person
  const [seen] = await db.select({ id: schema.crmActivities.leadId }).from(schema.crmActivities).where(and(eq(schema.crmActivities.kind, "form"), sql`${schema.crmActivities.meta}->>'metaLeadId' = ${l.id}`)).limit(1);
  if (seen) return { id: seen.id, created: false, merged: true };
  const { getSetting } = await import("@/server/quotes/service");
  const mapping = (await getSetting<MetaMapping | null>(META_MAPPING_SETTING, null)).value;
  const nl = fromMetaLead(l, mapping);
  const summary = `Form filled${nl.campaign ? ` — ${nl.campaign}` : ""}: ${(nl.answers ?? []).map((a) => `${a.q}: ${a.a}`).join(" · ")}`.slice(0, 1000);
  const mobile = nl.mobile ? normMobile(nl.mobile) : null;
  const ex = mobile ? await openLeadByMobile(mobile) : null;
  if (ex) {
    await db.insert(schema.crmActivities).values({ id: newId("cra"), leadId: ex.id, kind: "form", body: summary, meta: { metaLeadId: l.id, repeat: true }, byUserId: null });
    await db.update(schema.crmLeads).set({ lastActivityAt: new Date(), updatedAt: new Date(), lastNote: summary.slice(0, 300) }).where(eq(schema.crmLeads.id, ex.id));
    return { id: ex.id, created: false, merged: true };
  }
  const r = await createLead(nl, null);
  await db.insert(schema.crmActivities).values({ id: newId("cra"), leadId: r.id, kind: "form", body: summary, meta: { metaLeadId: l.id }, byUserId: null });
  await db.update(schema.crmLeads).set({ lastNote: summary.slice(0, 300) }).where(eq(schema.crmLeads.id, r.id));
  if (!r.existing) {
    const { enqueue } = await import("@/server/jobs/runner");
    await enqueue("crm.auto_intro", { leadId: r.id }, { dedupeKey: `crm.auto_intro:${r.id}` });
  }
  return { id: r.id, created: true };
}

/** Leads whose mobile has since signed up as a customer → Signed up, linked to the account. */
export async function sweepSignedUp() {
  const db = await getDb();
  const rows = await db.select({ id: schema.crmLeads.id, orgId: schema.users.orgId }).from(schema.crmLeads)
    .innerJoin(schema.users, and(eq(schema.users.kind, "customer"), eq(schema.users.mobile, schema.crmLeads.mobile)))
    .where(and(isNotNull(schema.crmLeads.mobile), notInArray(schema.crmLeads.status, ["signed_up"]), sql`${schema.crmLeads.orgId} is null`)).limit(50);
  for (const r of rows) {
    await db.update(schema.crmLeads).set({ status: "signed_up", orgId: r.orgId, updatedAt: new Date() }).where(eq(schema.crmLeads.id, r.id));
    await addActivity(r.id, "status", "Signed up on Vishwaship (same mobile) — marked Signed up automatically", null, { to: "signed_up", auto: true });
  }
  // CRM 2.0: signed up with another mobile but the same e-mail — only when the customer has confirmed that e-mail
  const L = schema.crmLeads, U = schema.users;
  const mails = await db.select({ id: L.id, orgId: U.orgId }).from(L).innerJoin(U, and(eq(U.kind, "customer"), isNotNull(U.emailVerifiedAt), sql`lower(${U.email}) = ${L.emailNorm}`))
    .where(and(isNotNull(L.emailNorm), isNotNull(U.orgId), notInArray(L.status, ["signed_up"]), sql`${L.orgId} is null`)).limit(50);
  for (const r of mails) {
    const ok = await db.update(L).set({ status: "signed_up", orgId: r.orgId, updatedAt: new Date() }).where(and(eq(L.id, r.id), sql`${L.orgId} is null`)).returning({ id: L.id });
    if (ok.length) await addActivity(r.id, "status", "Signed up on Vishwaship (same verified e-mail) — linked automatically", null, { to: "signed_up", auto: true });
  }
  return rows.length + mails.length;
}

/** End of today in IST (follow-ups due "today" include everything overdue). */
export const endOfTodayIst = (now = new Date()) => new Date(Math.ceil((now.getTime() + 5.5 * 3600_000) / 86400_000) * 86400_000 - 5.5 * 3600_000);

/**
 * Today's work for this staff member (managers: everyone's): open leads whose follow-up is due by tonight (overdue first)
 * and leads with unread WhatsApp replies. Shown on the Admin dashboard and as the CRM Leads badge.
 */
export async function crmToday(s: Staff, limit = 12) {
  const db = await getDb();
  const L = schema.crmLeads;
  const mine = isManager(s) ? undefined : eq(L.assignedTo, s.userId);
  const open = notInArray(L.status, [...CLOSED_STATUSES]);
  const dueCond = and(mine, open, isNotNull(L.nextFollowUpAt), sql`${L.nextFollowUpAt} <= ${endOfTodayIst()}`);
  const waCond = and(mine, sql`${L.waUnread} > 0`);
  const [due, [{ n: dueCount }], [{ n: waCount }]] = await Promise.all([
    db.select().from(L).where(dueCond).orderBy(L.nextFollowUpAt).limit(limit),
    db.select({ n: sql<number>`count(*)::int` }).from(L).where(dueCond),
    db.select({ n: sql<number>`count(*)::int` }).from(L).where(waCond),
  ]);
  return { due, dueCount: Number(dueCount), waCount: Number(waCount) };
}

/** Active staff who can be given leads (CRM access). */
export async function crmStaff() {
  const db = await getDb();
  const all = await db.select({ id: schema.users.id, name: schema.users.name, role: schema.users.staffRole, email: schema.users.email }).from(schema.users)
    .where(and(eq(schema.users.kind, "staff"), eq(schema.users.active, true)));
  return all.filter((u) => can(u.role as StaffRole, "crm.read"));
}

export async function staffNames(ids: string[]) {
  if (!ids.length) return new Map<string, string>();
  const db = await getDb();
  const r = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, ids));
  return new Map(r.map((u) => [u.id, u.name]));
}

/** The quick WhatsApp messages (editable in Admin → CRM → Messages); the built-in set until someone edits them. */
export async function quickMessages(): Promise<QuickMessage[]> {
  const { getSetting } = await import("@/server/quotes/service");
  const v = (await getSetting<QuickMessage[] | null>(QUICK_MESSAGES_SETTING, null)).value;
  const list = Array.isArray(v) ? v.filter((m) => m && typeof m.key === "string" && typeof m.text === "string") : [];
  return list.length ? upgradeQuickMessages(list) : WA_TEMPLATES;
}

/**
 * Every 10 minutes (10 AM–8 PM IST): leads nobody has called 30+ minutes after they came in. Each staff member gets at
 * most one email every 2 hours listing their waiting leads (hot first); unassigned leads go to the CRM managers.
 */
export async function sweepWaitingLeads(now = new Date()) {
  const h = new Date(now.getTime() + 5.5 * 3600_000).getUTCHours();
  if (h < 10 || h >= 20) return 0;
  const db = await getDb();
  const L = schema.crmLeads;
  const waiting = await db.select().from(L).where(and(eq(L.callAttempts, 0), inArray(L.status, ["new", "contacted"]), sql`${L.nextFollowUpAt} is null`,
    sql`${L.createdAt} <= ${new Date(now.getTime() - 30 * 60_000)}`, sql`${L.createdAt} >= ${new Date(now.getTime() - 3 * 86400_000)}`)).limit(300);
  if (!waiting.length) return 0;
  const staff = await crmStaff();
  const managers = staff.filter((u) => can(u.role as StaffRole, "crm.manage"));
  const byUser = new Map<string, Lead[]>();
  for (const l of waiting) for (const u of l.assignedTo ? staff.filter((x) => x.id === l.assignedTo) : managers) byUser.set(u.id, [...(byUser.get(u.id) ?? []), l]);
  const { sendEmail } = await import("@/server/email/service");
  const { leadPriority, PRIORITY_LABEL, waited } = await import("@/lib/crm");
  const base = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
  const slot = Math.floor(now.getTime() / (2 * 3600_000));
  let sent = 0;
  for (const [uid, list] of byUser) {
    const u = staff.find((x) => x.id === uid);
    if (!u?.email) continue;
    const rows = [...list].sort((a, b) => leadPriority(b) - leadPriority(a) || a.createdAt.getTime() - b.createdAt.getTime()).slice(0, 15)
      .map((l) => `• ${l.name} (${PRIORITY_LABEL[leadPriority(l)]}) — ${l.mobile ?? "no mobile"} — ${l.volume ?? l.campaign ?? l.source} — waiting ${waited(l.createdAt, now)}`);
    const r = await sendEmail({ event: "crm_lead_alert", to: u.email, toKind: "client", dedupeKey: `crm-wait:${uid}:${slot}`,
      vars: { staff_name: u.name.split(" ")[0] || "there", count: String(list.length), lead_list: rows.join("\n"), link: `${base}/admin/sales360/tasks/` } });
    if (r.status === "sent") sent++;
  }
  return sent;
}
