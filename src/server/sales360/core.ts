import "server-only";
import { SHOWN } from "@/server/crm/shown";
import { type SQL, and, asc, desc, eq, gte, ilike, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { can, hasRole, type StaffRole } from "@/server/auth/rbac";
import { ROLE_COL } from "@/server/auth/role-column";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { nextAttemptAt, normMobile } from "@/lib/crm";
import {
  type AssignMode, type Quality, type S360Outcome, type Stage, OPEN_STAGES, QUALIFIED_STAGES, WON_STAGES, isCloseReason, isQuality, isStage, leadScore,
  legacyStatus, normEmail, parseMonthlyOrders, SEGMENTS, COD_NEEDS, qualityToTemp, s360Outcome, stageFromLegacy, stageIndex, stageLabel, qualityLabel, lostReasonLabel,
} from "@/lib/sales360";
import { isBusiness, isChannel, isShipFilter, parseBizFilter } from "@/lib/sales360-class";
import {
  type AssignRules, type CadenceSettings, type RouteLead, CADENCE_KEY, CADENCE_STAGES, EMPTY_RULES, chooseOwner, cleanCadence, cleanRules, inCadence, matchRoute,
  nextCadenceStep, stepKey, stepLabel,
} from "@/lib/sales360-cadence";
import { callListOf } from "@/lib/sales360-calls";
import { callWhere } from "./calls";

/**
 * Sales360 server rules (phase 1). Works on the existing CRM leads (crm_leads); every write also sets the old
 * `status` so the old CRM pages, sweeps, badges and the team portal stay correct. Roles are enforced here, not in
 * the pages: an executive only ever reads or changes leads assigned to them.
 */
export class S360Error extends Error { constructor(msg: string, public code: "forbidden" | "not_found" | "validation_error" | "conflict" = "validation_error") { super(msg); } }

export type S360Role = "owner" | "manager" | "executive" | "finance";
export type Actor = { userId: string; role: StaffRole; s360: S360Role };
export type Lead = typeof schema.crmLeads.$inferSelect;

/** Owner · Sales Manager (crm.manage, or a sales rep marked manager) · Executive (crm.read) · Finance. Null = no access. */
export async function s360Role(s: { userId: string; role: StaffRole }): Promise<S360Role | null> {
  if (s.role === "owner") return "owner";
  if (can(s.role, "crm.manage")) return "manager";
  if (can(s.role, "crm.read")) {
    const db = await getDb();
    const [rep] = await db.select({ m: schema.salesReps.isManager }).from(schema.salesReps).where(eq(schema.salesReps.userId, s.userId));
    return rep?.m ? "manager" : "executive";
  }
  if (hasRole(s.role, "finance")) return "finance";
  return null;
}
export const isMgr = (a: Pick<Actor, "s360">) => a.s360 === "owner" || a.s360 === "manager";
export const canSeeLead = (a: Actor, l: Pick<Lead, "assignedTo">) => isMgr(a) || (a.s360 === "executive" && l.assignedTo === a.userId);
/** Read-only: with "executives see the team's leads" on, an executive may open (not change) a teammate's lead. */
export const canViewLead = (a: Actor, l: Pick<Lead, "assignedTo">, st: { teamVisible?: boolean }) => canSeeLead(a, l) || (a.s360 === "executive" && !!st.teamVisible && !!l.assignedTo);
const needMgr = (a: Actor) => { if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can do this", "forbidden"); };
const needWorker = (a: Actor) => { if (a.s360 === "finance") throw new S360Error("Finance can view reports only", "forbidden"); };

/** For the lead page: own / managed leads, plus teammates' leads (read only) when the owner allows it. */
export async function leadForView(a: Actor, id: string): Promise<{ lead: Lead; canWork: boolean }> {
  const db = await getDb();
  const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id));
  if (!l) throw new S360Error("Lead not found", "not_found");
  if (canSeeLead(a, l)) return { lead: l, canWork: a.s360 !== "finance" };
  if (a.s360 === "executive" && canViewLead(a, l, await s360Settings())) return { lead: l, canWork: false };
  throw new S360Error("Lead not found", "not_found");
}

export async function leadFor(a: Actor, id: string): Promise<Lead> {
  const db = await getDb();
  const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id));
  if (!l || !canSeeLead(a, l)) throw new S360Error("Lead not found", "not_found"); // other people's leads look like they do not exist
  return l;
}

// ---------------- settings ----------------
export type S360Settings = { assignMode: AssignMode; slaMinutes: number; /** Missed first response → give the lead to the next person (round robin / smart only). */ slaReassign?: boolean;
  /** Executives may see (read only) leads owned by other executives; off = own leads only (default). */ teamVisible?: boolean;
  /** Who is in the automatic pool, their share / daily cap, and routes by business type / source / shipping type. */ rules?: AssignRules };
export const S360_SETTINGS_KEY = "sales360_settings";
const DEFAULT_SETTINGS: S360Settings = { assignMode: "manual", slaMinutes: 30, slaReassign: false, teamVisible: false, rules: EMPTY_RULES };
export async function s360Settings(): Promise<S360Settings & { saved: boolean }> {
  const { getSetting } = await import("@/server/quotes/service");
  const r = await getSetting<Partial<S360Settings> | null>(S360_SETTINGS_KEY, null);
  return { ...DEFAULT_SETTINGS, ...(r.value ?? {}), rules: cleanRules(r.value?.rules), saved: !!r.value };
}
export async function saveS360Settings(a: Actor, v: S360Settings) {
  needMgr(a);
  if (!["manual", "round_robin", "smart"].includes(v.assignMode)) throw new S360Error("Unknown assignment mode");
  if (!Number.isInteger(v.slaMinutes) || v.slaMinutes < 5 || v.slaMinutes > 24 * 60) throw new S360Error("First response time: 5 to 1440 minutes");
  const rules = cleanRules(v.rules ?? (await s360Settings()).rules);
  const staff = new Set((await salesPeople()).map((p) => p.id));
  if (rules.people.some((p) => !staff.has(p.userId)) || rules.routes.some((r) => r.to.some((u) => !staff.has(u)))) throw new S360Error("Pick only staff members with CRM access");
  if (v.assignMode !== "manual" && !rules.people.length && v.rules) throw new S360Error("Automatic assignment needs at least one salesman — tick who gets new leads");
  v = { assignMode: v.assignMode, slaMinutes: v.slaMinutes, slaReassign: !!v.slaReassign, teamVisible: !!v.teamVisible, rules };
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: S360_SETTINGS_KEY, value: v }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: v, updatedAt: new Date() } });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.settings", targetType: "setting", targetId: S360_SETTINGS_KEY, details: v });
}

// ---------------- team ----------------
/** Staff who can own leads: active, CRM access. */
export async function salesPeople() {
  const db = await getDb();
  const users = await db.select({ id: schema.users.id, name: schema.users.name, role: ROLE_COL, email: schema.users.email }).from(schema.users)
    .where(and(eq(schema.users.kind, "staff"), eq(schema.users.active, true)));
  const list = users.filter((u) => can(u.role as StaffRole, "crm.read"));
  const reps = list.length ? await db.select().from(schema.salesReps).where(inArray(schema.salesReps.userId, list.map((u) => u.id))) : [];
  const open = list.length ? await db.select({ id: schema.crmLeads.assignedTo, n: sql<number>`count(*)::int` }).from(schema.crmLeads)
    .where(and(SHOWN, inArray(schema.crmLeads.assignedTo, list.map((u) => u.id)), inArray(schema.crmLeads.stage, OPEN_STAGES))).groupBy(schema.crmLeads.assignedTo) : [];
  return list.map((u) => {
    const rep = reps.find((r) => r.userId === u.id);
    return { ...u, autoAssign: hasRole(u.role, "sales") && rep?.autoAssign !== false, isManager: u.role === "owner" || can(u.role as StaffRole, "crm.manage") || !!rep?.isManager, openLeads: Number(open.find((o) => o.id === u.id)?.n ?? 0) };
  });
}
export async function namesOf(ids: Array<string | null | undefined>) {
  const want = [...new Set(ids.filter(Boolean) as string[])];
  if (!want.length) return new Map<string, string>();
  const db = await getDb();
  const r = await db.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, want));
  return new Map(r.map((u) => [u.id, u.name]));
}

/**
 * Who gets the next lead (assignment rules, lib/sales360-cadence.ts): the people ticked in the rules (else everyone
 * with "Gets new leads automatically"), or a route's people when the lead matches one; nobody past their daily cap.
 * Round robin = fewest leads today for their share, then longest since the last lead; smart = fewest open leads.
 */
export async function pickOwner(mode: AssignMode, exclude?: string | null, lead?: RouteLead | null): Promise<string | null> {
  if (mode === "manual") return null;
  const st = await s360Settings();
  const rules = st.rules ?? EMPTY_RULES;
  const staff = new Set((await salesPeople()).map((p) => p.id));
  const general = rules.people.length ? rules.people.map((p) => p.userId) : await (await import("@/server/crm/sales")).autoAssignPool();
  const route = lead ? matchRoute(rules, lead) : null;
  const fromRoute = route ? route.to.filter((u) => staff.has(u) && u !== exclude) : [];
  const base = general.filter((u) => staff.has(u) && u !== exclude);
  const db = await getDb();
  const L = schema.crmLeads, A = schema.crmLeadAssignments;
  const pick = async (pool: string[]) => {
    if (!pool.length) return null;
    const today = startOfTodayIst();
    const [last, legacyLast, todays, open] = await Promise.all([
      db.select({ u: A.toUserId, at: sql<Date | null>`max(${A.createdAt})` }).from(A).where(inArray(A.toUserId, pool)).groupBy(A.toUserId),
      db.select({ u: L.assignedTo, at: sql<Date | null>`max(${L.createdAt})` }).from(L).where(inArray(L.assignedTo, pool)).groupBy(L.assignedTo),
      db.select({ u: A.toUserId, n: sql<number>`count(distinct ${A.leadId})::int` }).from(A).where(and(inArray(A.toUserId, pool), gte(A.createdAt, today))).groupBy(A.toUserId),
      db.select({ u: L.assignedTo, n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, inArray(L.assignedTo, pool), inArray(L.stage, OPEN_STAGES))).groupBy(L.assignedTo),
    ]);
    const at = (id: string) => Math.max(...[...last, ...legacyLast].filter((x) => x.u === id).map((x) => (x.at ? new Date(x.at).getTime() : 0)), 0);
    return chooseOwner(pool.map((id) => {
      const p = rules.people.find((x) => x.userId === id);
      return { id, share: p?.share ?? 1, dailyCap: p?.dailyCap ?? null, today: Number(todays.find((x) => x.u === id)?.n ?? 0), open: Number(open.find((x) => x.u === id)?.n ?? 0), lastAt: at(id) };
    }), mode);
  };
  return (await pick(fromRoute)) ?? (await pick(base));
}

// ---------------- derived fields ----------------
/** Score, old status / temperature, normalised email and monthly orders — recomputed after every Sales360 change. */
export async function recompute(id: string, now = new Date()) {
  const db = await getDb();
  const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id));
  if (!l) return;
  const monthlyShipments = l.monthlyShipments ?? parseMonthlyOrders(l.volume);
  const { score, reasons } = leadScore({ ...l, monthlyOrders: monthlyShipments }, now);
  const step = l.cadenceStartAt && inCadence(l.stage) ? nextCadenceStep(await cadenceSettings(), { msgs: l.waSteps, calls: l.callAttempts }, l.cadenceStartAt) : null;
  await db.update(schema.crmLeads).set({
    cadenceNext: l.cadenceStartAt && inCadence(l.stage) ? stepKey(step) : l.cadenceStartAt ? "done" : null, cadenceNextAt: step?.dueAt ?? null,
    score, scoreReasons: reasons, monthlyShipments, emailNorm: normEmail(l.email), status: legacyStatus(l.stage, l.lostReason),
    ...(qualityToTemp(l.quality) ? { temperature: qualityToTemp(l.quality) } : {}),
  }).where(eq(schema.crmLeads.id, id));
  // CRM 2.0: lifecycle, next action and activation news follow every change (server/crm2/sync.ts)
  await (await import("@/server/crm2/sync")).syncLead(id, now);
}

async function activity(leadId: string, kind: string, body: string | null, by: string | null, meta: Record<string, unknown> = {}) {
  const { addActivity } = await import("@/server/crm/leads");
  await addActivity(leadId, kind, body, by, meta);
}

/** Called by createLead for every new lead (any source): stage, SLA, assignment history, score. */
export async function afterLeadCreated(id: string, by: string | null, auto?: { to: string; mode: string } | null) {
  const db = await getDb();
  const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, id));
  if (!l) return;
  const st = await s360Settings();
  const now = new Date();
  await db.update(schema.crmLeads).set({
    stage: "new", stageChangedAt: now, assignedAt: l.assignedTo ? now : null, cadenceStartAt: l.assignedTo ? now : null,
    slaDueAt: new Date(now.getTime() + st.slaMinutes * 60_000),
  }).where(eq(schema.crmLeads.id, id));
  if (l.assignedTo) await db.insert(schema.crmLeadAssignments).values({ id: newId("cla"), leadId: id, fromUserId: null, toUserId: l.assignedTo, byUserId: by, mode: auto?.mode ?? "manual", reason: auto ? "New lead, automatic" : "Added by staff" });
  await recompute(id, now);
}

/**
 * Owner for a lead that came in on its own: only when the automatic assignment rules are switched on (Sales360 →
 * Sales team & assignment). Off (the default, owner 2026-12-14) = the lead waits as "Unassigned" for a manager.
 */
export async function autoOwnerForNewLead(lead?: RouteLead | null): Promise<{ to: string; mode: string } | null> {
  const st = await s360Settings();
  if (st.assignMode === "manual") return null;
  const to = await pickOwner(st.assignMode, null, lead);
  return to ? { to, mode: st.assignMode } : null;
}

// ---------------- assignment ----------------
export async function assignLead(a: Actor, leadId: string, to: string | null, opts: { mode?: AssignMode; reason?: string } = {}) {
  needMgr(a);
  const l = await leadFor(a, leadId);
  const mode = opts.mode ?? "manual";
  const target = mode === "manual" ? to : await pickOwner(mode, null, l);
  if (mode !== "manual" && !target) throw new S360Error("Nobody is in the automatic pool — turn on 'Gets leads automatically' for a sales executive");
  if (target && !(await salesPeople()).some((u) => u.id === target)) throw new S360Error("Pick a staff member with CRM access");
  if (target === l.assignedTo) return { changed: false, to: target };
  await moveOwner(l, target, a.userId, mode, opts.reason);
  return { changed: true, to: target };
}

/**
 * Open promises and planned meetings of the present owner go to the new one, so nothing promised to the customer is
 * lost. Run BEFORE the lead row changes. A manager's own meeting on the lead stays with the manager.
 */
export async function moveOpenWork(db: Pick<Awaited<ReturnType<typeof getDb>>, "execute">, leadIds: string[], to: string) {
  if (!leadIds.length) return;
  const ids = sql.join(leadIds.map((x) => sql`${x}`), sql`, `);
  await db.execute(sql`update crm_commitments c set user_id = ${to} from crm_leads l where l.id = c.lead_id and l.id in (${ids}) and c.status = 'open' and c.user_id = l.assigned_to`);
  await db.execute(sql`update crm_events e set user_id = ${to}, updated_at = now() from crm_leads l where l.id = e.lead_id and l.id in (${ids}) and e.status = 'planned' and e.user_id = l.assigned_to`);
}

/** Change the owner (manager action or the SLA sweep): lead row, history, timeline, audit. */
async function moveOwner(l: Lead, target: string | null, by: string | null, mode: string, reason?: string) {
  const db = await getDb();
  const now = new Date();
  const st = await s360Settings();
  if (target) await moveOpenWork(db, [l.id], target);
  await db.update(schema.crmLeads).set({
    assignedTo: target, assignedAt: target ? now : null,
    ...(target && by ? { inLeads: true } : {}), // staff gave this person to a salesman: a lead from now on
    // the contact plan starts at the first assignment; a reassigned lead keeps its place in it
    ...(target && !l.cadenceStartAt && inCadence(l.stage) ? { cadenceStartAt: now } : {}),
    // a reassigned lead nobody has contacted gets a fresh first-response time
    slaDueAt: target && !l.firstContactAt ? new Date(now.getTime() + st.slaMinutes * 60_000) : l.slaDueAt, updatedAt: now,
  }).where(eq(schema.crmLeads.id, l.id));
  await db.insert(schema.crmLeadAssignments).values({ id: newId("cla"), leadId: l.id, fromUserId: l.assignedTo, toUserId: target, byUserId: by, mode, reason: reason?.slice(0, 300) || null });
  const names = await namesOf([target, l.assignedTo]);
  await activity(l.id, "assign", target ? `Assigned to ${names.get(target) ?? "staff"}${l.assignedTo ? ` (was ${names.get(l.assignedTo) ?? "someone"})` : ""}${mode !== "manual" ? ` — ${mode.replace("_", " ")}` : ""}${reason && !by ? ` — ${reason}` : ""}` : "Owner removed (unassigned)", by, { to: target, from: l.assignedTo, mode });
  await audit({ actorUserId: by, actorKind: by ? "staff" : "system", action: "sales360.assign", targetType: "crm_lead", targetId: l.id, details: { from: l.assignedTo, to: target, mode, reason: reason ?? null } });
  await recompute(l.id);
}

/** A lead nobody has yet goes to the salesman whose rate plan link the customer signed up from. */
export async function giveUnassigned(leadId: string, to: string, reason: string) {
  const db = await getDb();
  const [l] = await db.select().from(schema.crmLeads).where(eq(schema.crmLeads.id, leadId));
  if (l && !l.assignedTo) await moveOwner(l, to, null, "manual", reason);
}

/**
 * Every 5 minutes: open leads whose first response time passed with no call / message are escalated ONCE — a
 * timeline entry (no email: the owner stopped these mails on 2026-12-20, they used up the daily email limit), and, when switched on with round robin /
 * smart, the lead moves to the next person in the pool.
 */
export async function sweepSla(now = new Date()) {
  const db = await getDb();
  const L = schema.crmLeads;
  const late = await db.select().from(L).where(and(SHOWN, inArray(L.stage, OPEN_STAGES), isNull(L.firstContactAt), isNotNull(L.slaDueAt), lte(L.slaDueAt, now), isNull(L.slaEscalatedAt))).limit(200);
  if (!late.length) return { escalated: 0, reassigned: 0 };
  const st = await s360Settings();
  const names = await namesOf(late.map((l) => l.assignedTo));
  let reassigned = 0;
  for (const l of late) {
    const claimed = await db.update(L).set({ slaEscalatedAt: now }).where(and(eq(L.id, l.id), isNull(L.slaEscalatedAt))).returning({ id: L.id });
    if (!claimed.length) continue; // another worker took it
    const mins = Math.round((now.getTime() - (l.assignedAt ?? l.createdAt).getTime()) / 60_000);
    await activity(l.id, "status", `First response time missed — nobody called or messaged in ${mins} min${l.assignedTo ? ` (${names.get(l.assignedTo) ?? "owner"})` : " (no owner)"}. Escalated to the sales manager.`, null, { sla: "missed" });
    if (st.slaReassign && st.assignMode !== "manual") {
      const to = await pickOwner(st.assignMode, l.assignedTo, l);
      if (to) { await moveOwner(l, to, null, st.assignMode, "first response time missed"); reassigned++; }
    }
  }
  return { escalated: late.length, reassigned };
}

export async function bulkAssign(a: Actor, ids: string[], to: string | null, mode: AssignMode, reason?: string) {
  needMgr(a);
  if (!ids.length || ids.length > 200) throw new S360Error("Select 1 to 200 leads");
  let changed = 0;
  for (const id of ids) { const r = await assignLead(a, id, to, { mode, reason }); if (r.changed) changed++; }
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.bulk_assign", targetType: "crm_lead", targetId: ids[0], details: { count: ids.length, changed, to, mode } });
  return changed;
}

// ---------------- workspace actions ----------------
/**
 * Move Lead (one click, no confirmation page): any of the six steps or Closed. Rules:
 *  - Closed needs a reason (Junk / Not interested / Invalid / Duplicate / Do not contact / Other); reopening is allowed.
 *  - Recharge Pending needs the customer's account with KYC approved (activated).
 *  - Converted needs the first verified recharge — it is then recorded exactly as the automatic move does.
 *  - A converted lead is changed only by a manager.
 * Every move writes a timeline entry and an audit row.
 */
export async function setStage(a: Actor, leadId: string, stage: string, lostReason?: string | null, note?: string | null) {
  needWorker(a);
  const l = await leadFor(a, leadId);
  if (!isStage(stage)) throw new S360Error("Unknown step");
  if (l.stage === "converted" && stage !== "converted" && !isMgr(a)) throw new S360Error("This lead is already a customer; ask a manager to change it", "forbidden");
  if (stage === "closed" && !isCloseReason(lostReason)) throw new S360Error("Pick why the lead is closed");
  if (stage === l.stage && (stage !== "closed" || lostReason === l.lostReason) && !note) return false;
  if (stage === "recharge_pending" || stage === "converted") {
    const e = await eligibility(l);
    if (stage === "recharge_pending" && !e.activated) throw new S360Error(e.orgId ? "Recharge Pending opens after the customer's KYC is approved (account active)" : "Recharge Pending opens after the customer creates an account and KYC is approved — link the account first");
    if (stage === "converted") {
      if (!e.recharge) throw new S360Error("Converted needs the customer's first verified recharge");
      await convert(l, e.recharge, a.userId);
      return true;
    }
  }
  const db = await getDb();
  const now = new Date();
  await db.update(schema.crmLeads).set({ stage, stageChangedAt: now, lostReason: stage === "closed" ? lostReason!.slice(0, 40) : null, updatedAt: now, ...(stage === "closed" ? { nextFollowUpAt: null, nextAction: null, nextNote: null, reviewAt: null } : l.stage === "closed" ? { naStreak: 0, reviewAt: null } : {}) }).where(eq(schema.crmLeads.id, l.id));
  const reopened = l.stage === "closed" && stage !== "closed";
  await activity(l.id, "status", `${stageLabel(l.stage)} → ${stageLabel(stage)}${stage === "closed" ? ` (${lostReasonLabel(lostReason)})` : reopened ? " (reopened)" : ""}${note ? ` — ${note}` : ""}`, a.userId, { from: l.stage, to: stage, lostReason: stage === "closed" ? lostReason : null });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.stage", targetType: "crm_lead", targetId: l.id, details: { from: l.stage, to: stage, lostReason: lostReason ?? null } });
  await recompute(l.id);
  return true;
}

const STEP_RANK: Record<string, number> = { new: 0, follow_up: 1, potential: 2, interested: 3, recharge_pending: 4, converted: 5, closed: 6 };
/** A step changed by hand: only the owner / a manager may take a lead back or open a closed one (owner 2026-12-26). */
export async function noStepBack(a: Actor, leadId: string, stage: string) {
  if (isMgr(a)) return;
  const l = await leadFor(a, leadId);
  if ((STEP_RANK[stage] ?? 0) < (STEP_RANK[l.stage] ?? 0)) throw new S360Error("Only the owner or a sales manager can move a lead back", "forbidden");
}

type Eligibility = { orgId: string | null; activated: boolean; recharge: { at: Date; paise: number } | null };
/** What the customer's real account allows: activated = KYC approved; recharge = first credited, non-demo recharge. */
export async function eligibility(l: Pick<Lead, "orgId">): Promise<Eligibility> {
  if (!l.orgId) return { orgId: null, activated: false, recharge: null };
  const db = await getDb();
  const R = schema.recharges;
  const [o] = await db.select({ kyc: schema.orgs.kycStatus }).from(schema.orgs).where(eq(schema.orgs.id, l.orgId));
  const [r] = await db.select({ at: sql<Date>`coalesce(${R.paidAt}, ${R.createdAt})`, paise: R.amountPaise }).from(R)
    .where(and(eq(R.orgId, l.orgId), eq(R.status, "credited"), ne(R.method, "demo"), sql`${R.amountPaise} > 0`)).orderBy(sql`coalesce(${R.paidAt}, ${R.createdAt}) asc`).limit(1);
  return { orgId: l.orgId, activated: o?.kyc === "approved", recharge: r ? { at: new Date(r.at), paise: Number(r.paise) } : null };
}

/** Lead → Converted: date + first recharge amount recorded, timeline, audit, email to the executive (once). */
async function convert(l: Lead, rech: { at: Date; paise: number }, by: string | null) {
  const db = await getDb();
  const now = new Date();
  const done = await db.update(schema.crmLeads).set({ stage: "converted", stageChangedAt: now, convertedAt: rech.at, firstRechargePaise: rech.paise, lostReason: null, updatedAt: now,
    // the old step's follow-up ends here; a time the customer asked for, or the first-booking task, is kept
    nextFollowUpAt: l.nextAction === "first_booking" || (l.nextAction === "callback" && l.nextFollowUpAt && l.nextFollowUpAt > now) ? l.nextFollowUpAt : null })
    .where(and(eq(schema.crmLeads.id, l.id), ne(schema.crmLeads.stage, "converted"))).returning({ id: schema.crmLeads.id });
  if (!done.length) return false;
  const rupees = `₹${(rech.paise / 100).toLocaleString("en-IN")}`;
  await activity(l.id, "status", `${stageLabel(l.stage)} → Converted (first verified recharge ${rupees})`, by, { from: l.stage, to: "converted", auto: !by, firstRechargePaise: rech.paise });
  await audit({ actorUserId: by, actorKind: by ? "staff" : "system", action: "sales360.converted", targetType: "crm_lead", targetId: l.id, details: { from: l.stage, firstRechargePaise: rech.paise, orgId: l.orgId } });
  await recompute(l.id);
  if (l.assignedTo) {
    const p = (await salesPeople()).find((x) => x.id === l.assignedTo);
    if (p?.email) {
      const { sendEmail } = await import("@/server/email/service");
      const base = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
      await sendEmail({ event: "crm_lead_alert", to: p.email, toKind: "client", dedupeKey: `s360-converted:${l.id}`,
        vars: { staff_name: p.name.split(" ")[0] || "there", count: "1", lead_list: `Converted: #VS-${l.leadNo} ${l.name}${l.company ? ` (${l.company})` : ""} — first recharge ${rupees}`, link: `${base}/admin/sales360/lead/${l.id}/` } }).catch(() => null);
    }
  }
  return true;
}

export async function setQuality(a: Actor, leadId: string, q: Quality) {
  needWorker(a);
  const l = await leadFor(a, leadId);
  if (!isQuality(q)) throw new S360Error("Pick Hot, Warm, Cold or No tag");
  if (q === l.quality) return false;
  const db = await getDb();
  await db.update(schema.crmLeads).set({ quality: q, updatedAt: new Date() }).where(eq(schema.crmLeads.id, l.id));
  await activity(l.id, "status", `Quality: ${qualityLabel(l.quality)} → ${qualityLabel(q)}`, a.userId, { quality: q });
  await recompute(l.id);
  return true;
}

export async function setFollowUp(a: Actor, leadId: string, at: Date | null, note?: string | null, plan?: { action?: string | null }) {
  needWorker(a);
  const l = await leadFor(a, leadId);
  if (at && at.getTime() < Date.now() - 5 * 60_000) throw new S360Error("Pick a time in the future");
  const db = await getDb();
  // CRM app (migration 0112): a follow-up moved to a later time keeps its first due time and counts the move
  const moved = !!(at && l.nextFollowUpAt && at.getTime() > l.nextFollowUpAt.getTime() + 60_000);
  await db.update(schema.crmLeads).set({
    nextFollowUpAt: at, updatedAt: new Date(),
    nextAction: at ? plan?.action ?? l.nextAction ?? "call" : null, ...(note || !at ? { nextNote: at ? note!.slice(0, 300) : null } : {}), ...(at ? { reviewAt: null } : {}),
    fuFirstDueAt: at ? (moved ? (l.fuFirstDueAt ?? l.nextFollowUpAt) : l.nextFollowUpAt ? (l.fuFirstDueAt ?? l.nextFollowUpAt) : at) : null,
    fuReschedules: at ? (moved ? l.fuReschedules + 1 : l.nextFollowUpAt ? l.fuReschedules : 0) : 0,
  }).where(eq(schema.crmLeads.id, l.id));
  const { istShort } = await import("@/lib/crm");
  await activity(l.id, "follow_up", at ? `Follow-up ${moved ? "moved" : "set"} for ${istShort(at)} IST${note ? ` — ${note}` : ""}` : "Follow-up cleared", a.userId, { at: at?.toISOString() ?? null, ...(moved ? { from: l.nextFollowUpAt!.toISOString(), moves: l.fuReschedules + 1 } : {}) });
}

/**
 * Log a call: outcome, note, next follow-up, and (same screen) the next step. A call never moves the step by
 * itself, except Invalid number → Closed (Invalid), "call back later" on a New / Potential lead → Follow-up
 * (owner 2026-12-15), and a call not picked up on a New lead → Follow-up (owner 2026-12-25). Unanswered calls are never closed automatically.
 */
export async function logCall(a: Actor, leadId: string, outcome: S360Outcome, note: string | null, followUp: Date | null, now = new Date(), move?: { stage?: string | null; closeReason?: string | null; strict?: boolean; extra?: Record<string, unknown>;
  /** Guided work (server/crm2/flow.ts): exact result, next action, and "keep open" for a wrong number of a customer who has an account. */
  result?: string; action?: string | null; keepOpen?: boolean }) {
  needWorker(a);
  const l = await leadFor(a, leadId);
  const o = s360Outcome(outcome);
  if (!o) throw new S360Error("Pick what happened on the call");
  if (move?.stage && !isStage(move.stage)) throw new S360Error("Unknown step");
  // Sales360 screens (owner 2026-12-14): a call where we spoke needs what was discussed, and a New lead must leave
  // New after that talk — to Follow-up, or Closed as Junk / Not interested (or a later step)
  if (move?.strict && o.connected && (note ?? "").trim().length < 3) throw new S360Error("Write what was discussed on the call");
  // a New lead that was called but did not pick up needs another call: it leaves "First call pending" (owner 2026-12-25)
  const later = !move?.stage && ((outcome === "callback" && (l.stage === "new" || l.stage === "potential")) || (!o.connected && outcome !== "wrong_number" && l.stage === "new")) ? "follow_up" : null;
  if (move?.strict && outcome === "callback" && move.stage !== "closed" && !followUp) throw new S360Error("Pick when to call back");
  if (move?.strict && o.connected && l.stage === "new" && !later && (!move.stage || move.stage === "new")) throw new S360Error("After talking to a new lead, move it to Follow-up, or close it as Junk / Not interested");
  const attempts = (l.callAttempts ?? 0) + 1;
  const connectedAt = o.connected ? (l.connectedAt ?? now) : l.connectedAt;
  let next: Date | null = followUp;
  if (!next && !o.connected && outcome !== "wrong_number" && l.stage !== "closed") next = nextAttemptAt(attempts, now);
  // unanswered calls in a row: after the last allowed one the lead waits for a manager (never closed automatically)
  const streak = o.connected ? 0 : outcome === "wrong_number" ? l.naStreak : l.naStreak + 1;
  const review = streak > l.naStreak && !l.orgId && OPEN_STAGES.includes(l.stage as Stage) && streak >= (await (await import("@/server/crm2/settings")).crm2Settings()).maxAttempts;
  if (review) next = null;
  const closing = move?.stage === "closed" || (outcome === "wrong_number" && !move?.keepOpen);
  const db = await getDb();
  await db.update(schema.crmLeads).set({
    callAttempts: attempts, lastCallAt: now, lastCallOutcome: outcome, connectedAt, firstContactAt: l.firstContactAt ?? now, slaDueAt: null, nextFollowUpAt: next, updatedAt: now,
    fuFirstDueAt: next, fuReschedules: 0,
    lastCallResult: move?.result ?? outcome, naStreak: streak, reviewAt: review ? now : o.connected ? null : l.reviewAt,
    nextAction: closing ? null : review ? "review" : move?.action !== undefined ? move.action : next ? (o.connected ? "callback" : "reattempt") : null, nextNote: closing ? null : (note ?? "").slice(0, 300) || null,
  }).where(eq(schema.crmLeads.id, l.id));
  // the follow-up this call answered (due within the next 30 min or already late) — for follow-up delay reports
  const answered = l.nextFollowUpAt && l.nextFollowUpAt.getTime() <= now.getTime() + 30 * 60_000
    ? { fuDue: l.nextFollowUpAt.toISOString(), fuFirst: (l.fuFirstDueAt ?? l.nextFollowUpAt).toISOString(), fuMoves: l.fuReschedules } : {};
  const label = (move?.result && (await import("@/lib/crm2")).resultLabel(move.result)) || o.label;
  await activity(l.id, "call", `Call ${attempts}${attempts <= 5 && l.cadenceStartAt ? "/5" : ""}: ${label}${note ? ` — ${note}` : ""}`, a.userId, { outcome, attempt: attempts, followUp: next?.toISOString() ?? null, ...answered, ...(move?.result ? { result: move.result } : {}), ...(move?.extra ?? {}) });
  let stage = l.stage;
  const to = outcome === "wrong_number" ? (move?.keepOpen ? null : "closed") : move?.stage || later;
  if (to && to !== l.stage) {
    await setStage(a, l.id, to, to === "closed" ? (outcome === "wrong_number" ? "invalid" : move?.closeReason) : null);
    stage = to;
  } else await recompute(l.id, now);
  return { stage, next, list: callListOf({ callAttempts: attempts, lastCallOutcome: outcome }) };
}

export async function addNote(a: Actor, leadId: string, body: string) {
  needWorker(a);
  const l = await leadFor(a, leadId);
  if (!body.trim()) throw new S360Error("Write the note first");
  await activity(l.id, "note", body.trim().slice(0, 2000), a.userId);
}

/**
 * Opening WhatsApp (staff's own app) counts as the first touch for the SLA. Sent / delivered is never assumed.
 * With `step` (contact plan Message N, in order) the lead's message count goes up: Msg N/5.
 */
export async function markWhatsAppOpened(a: Actor, leadId: string, step?: number | null) {
  needWorker(a);
  const l = await leadFor(a, leadId);
  const db = await getDb();
  const now = new Date();
  const counts = !!step && step === l.waSteps + 1 && step <= 5;
  await db.update(schema.crmLeads).set({ firstMessagedAt: l.firstMessagedAt ?? now, firstContactAt: l.firstContactAt ?? now, slaDueAt: null, updatedAt: now,
    ...(counts ? { waSteps: step, cadenceStartAt: l.cadenceStartAt ?? (inCadence(l.stage) ? now : null) } : {}) }).where(eq(schema.crmLeads.id, l.id));
  await activity(l.id, "whatsapp", counts ? `Message ${step}/5 sent from the staff member's WhatsApp (contact plan)` : "WhatsApp chat opened from Sales360 (sent from the staff member's WhatsApp — not confirmed by WhatsApp)", a.userId, counts ? { step } : {});
  await recompute(l.id, now);
  return counts;
}

// ---------------- contact plan (5 messages + 5 calls) ----------------
export async function cadenceSettings(): Promise<CadenceSettings> {
  const { getSetting } = await import("@/server/quotes/service");
  return cleanCadence((await getSetting<unknown>(CADENCE_KEY, null)).value);
}
export async function saveCadence(a: Actor, v: unknown) {
  needMgr(a);
  const c = cleanCadence(v);
  for (let i = 1; i < 5; i++) {
    if (c.messages[i].afterHours < c.messages[i - 1].afterHours || c.calls[i].afterHours < c.calls[i - 1].afterHours) throw new S360Error("Each message and call must be due at or after the one before it");
  }
  const db = await getDb();
  await db.insert(schema.pricingSettings).values({ key: CADENCE_KEY, value: c }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value: c, updatedAt: new Date() } });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.cadence", targetType: "setting", targetId: CADENCE_KEY, details: c });
  await refreshCadence(5000, true);
  return c;
}
/** Works out the next step for leads in the plan whose next step is not known yet (all of them after a settings change). */
export async function refreshCadence(limit = 500, all = false) {
  const db = await getDb();
  const L = schema.crmLeads;
  const rows = await db.select({ id: L.id }).from(L).where(and(isNotNull(L.cadenceStartAt), inArray(L.stage, [...CADENCE_STAGES]), all ? undefined : isNull(L.cadenceNext))).limit(limit);
  for (const r of rows) await recompute(r.id);
  return rows.length;
}
export const cadenceText = (l: Pick<Lead, "cadenceNext">) => stepLabel(l.cadenceNext);

export type ProfileInput = { name: string; mobile: string; email: string; company: string; city: string; salesChannel: string; segment: string; codNeed: string; interest: string; volume: string; monthlyOrders: string; dailyOrders: string; businessType?: string; sellChannel?: string };
export async function updateProfile(a: Actor, leadId: string, p: ProfileInput) {
  needWorker(a);
  const l = await leadFor(a, leadId);
  const mobile = p.mobile.trim() ? normMobile(p.mobile) : null;
  const emailNorm = normEmail(p.email);
  if (p.email.trim() && !emailNorm) throw new S360Error("Enter a valid email");
  const dup = await findDuplicate({ mobile, emailNorm }, l.id);
  if (dup) throw new S360Error(`Another open lead already has this ${dup.by}: ${dup.ref} ${dup.name}`, "conflict");
  const int = (v: string) => { const t = v.trim().replace(/,/g, ""); if (!t) return null; const n = Number(t); if (!Number.isInteger(n) || n < 0 || n > 10_000_000) throw new S360Error("Orders must be a whole number"); return n; };
  const db = await getDb();
  await db.update(schema.crmLeads).set({
    name: p.name.trim().slice(0, 120) || l.name, mobile, email: p.email.trim() || null, company: p.company.trim() || null, city: p.city.trim() || null,
    salesChannel: p.salesChannel.trim() || null, interest: p.interest.trim() || null, volume: p.volume.trim() || null,
    segment: p.segment === "" ? null : SEGMENTS.some((x) => x.key === p.segment) ? p.segment : l.segment, codNeed: COD_NEEDS.some((x) => x.key === p.codNeed) ? p.codNeed : l.codNeed,
    monthlyShipments: int(p.monthlyOrders), dailyOrders: int(p.dailyOrders), updatedAt: new Date(),
    ...(p.businessType !== undefined ? { businessType: isBusiness(p.businessType) ? p.businessType : null } : {}),
    ...(p.sellChannel !== undefined ? { sellChannel: isChannel(p.sellChannel) ? p.sellChannel : null } : {}),
  }).where(eq(schema.crmLeads.id, l.id));
  const fixed = [["businessType", p.businessType, l.businessType], ["sellChannel", p.sellChannel, l.sellChannel], ["segment", p.segment, l.segment]].filter(([, v, o]) => v !== undefined && (v || null) !== (o || null));
  if (fixed.length) await activity(l.id, "status", `Classification corrected: ${fixed.map(([k, v]) => `${k} = ${v || "not specified"}`).join(", ")}`, a.userId, { classify: Object.fromEntries(fixed.map(([k, v]) => [k, v || null])) });
  await recompute(l.id);
}

/** An open lead (not lost, not a customer yet) with the same normalised mobile or email. */
export async function findDuplicate(k: { mobile?: string | null; emailNorm?: string | null }, exceptId?: string) {
  if (!k.mobile && !k.emailNorm) return null;
  const db = await getDb();
  const L = schema.crmLeads;
  const [d] = await db.select({ id: L.id, leadNo: L.leadNo, name: L.name, mobile: L.mobile, emailNorm: L.emailNorm }).from(L)
    .where(and(or(k.mobile ? eq(L.mobile, k.mobile) : undefined, k.emailNorm ? eq(L.emailNorm, k.emailNorm) : undefined), inArray(L.stage, OPEN_STAGES), exceptId ? ne(L.id, exceptId) : undefined)).limit(1);
  return d ? { id: d.id, ref: `#VS-${d.leadNo}`, name: d.name, by: d.mobile && d.mobile === k.mobile ? "mobile" : "email" } : null;
}

// ---------------- reconciliation with the old CRM and the customer modules ----------------
/**
 * 1) Leads whose old status was changed outside Sales360 get the matching stage.
 * 2) Customer milestones from real data: signed-up leads → KYC pending / Account active (KYC approved) / Converted
 *    (first credited — i.e. verified — wallet recharge). Never set by hand.
 */
export async function reconcile() {
  const db = await getDb();
  const L = schema.crmLeads;
  const want = sql`(case ${L.stage} when 'new' then 'new' when 'potential' then 'contacted' when 'follow_up' then 'follow_up' when 'interested' then 'interested'
    when 'recharge_pending' then 'signed_up' when 'converted' then 'signed_up' else (case when ${L.lostReason} = 'not_interested' then 'not_interested' else 'lost' end) end)`;
  const drift = await db.select({ id: L.id, status: L.status, stage: L.stage }).from(L).where(sql`${L.status} <> ${want}`).limit(500);
  for (const d of drift) {
    const stage = stageFromLegacy(d.status);
    const lostReason = stage === "closed" ? (d.status === "not_interested" ? "not_interested" : "other") : null;
    if (stage === d.stage) { await db.update(L).set({ status: legacyStatus(stage, lostReason) }).where(eq(L.id, d.id)); continue; }
    await db.update(L).set({ stage, stageChangedAt: new Date(), lostReason, status: legacyStatus(stage, lostReason) }).where(eq(L.id, d.id));
    await activity(d.id, "status", `${stageLabel(d.stage)} → ${stageLabel(stage)} (changed in the old CRM / team portal)`, null, { from: d.stage, to: stage, auto: true });
  }
  // Simple CRM (owner 2026-12-18): every customer account has a lead, so the account boxes count every customer
  await (await import("./simple")).linkAccounts().catch((e) => console.error("[sales360 link accounts]", (e as Error).message));
  // milestones from the customer's real account: account → Interested, KYC approved → Recharge Pending, first verified recharge → Converted
  const open = await db.select().from(L).where(and(isNotNull(L.orgId), inArray(L.stage, OPEN_STAGES))).limit(500);
  let moved = 0;
  for (const l of open) {
    const e = await eligibility(l);
    if (e.recharge) { if (await convert(l, e.recharge, null)) moved++; continue; }
    const to: Stage = e.activated ? "recharge_pending" : "interested";
    if (stageIndex(to) > stageIndex(l.stage)) {
      await db.update(L).set({ stage: to, stageChangedAt: new Date() }).where(eq(L.id, l.id));
      await activity(l.id, "status", `${stageLabel(l.stage)} → ${stageLabel(to)} (${to === "recharge_pending" ? "customer's KYC approved — account active" : "customer created an account"})`, null, { from: l.stage, to, auto: true });
      await recompute(l.id);
      moved++;
    }
  }
  await (await import("@/server/crm2/sync")).sweepLife();
  const classified = await classifyOld();
  const cadence = await refreshCadence();
  return { drift: drift.length, moved, classified, cadence };
}

/**
 * Leads from before the automatic classification (migration 0097) get their business type, selling channel and
 * shipping type once: the /start form's exact answers (kept on the "form" timeline entry), else the same matching
 * new leads use. Values already set (a manual correction) are never overwritten.
 */
export async function classifyOld(limit = 500) {
  const db = await getDb();
  const L = schema.crmLeads, A = schema.crmActivities;
  const rows = await db.select().from(L).where(isNull(L.classifiedAt)).limit(limit);
  if (!rows.length) return 0;
  const { classify, isBusiness: isB, isChannel: isC } = await import("@/lib/sales360-class");
  const forms = await db.select({ leadId: A.leadId, meta: A.meta }).from(A).where(and(eq(A.kind, "form"), inArray(A.leadId, rows.map((r) => r.id))));
  for (const l of rows) {
    const f = (forms.filter((x) => x.leadId === l.id).map((x) => x.meta as Record<string, unknown> | null).find((m) => m?.page === "start")) ?? null;
    const c = classify({ ...l, businessType: l.businessType || (isB(f?.business) ? String(f!.business) : null), sellChannel: l.sellChannel || (isC(f?.channel) ? String(f!.channel) : null),
      segment: l.segment || (f?.weight === "over10" ? "b2b" : f?.weight === "under10" ? "b2c" : null) });
    await db.update(L).set({ businessType: c.businessType, sellChannel: c.sellChannel, segment: c.segment, classifiedAt: new Date() }).where(and(eq(L.id, l.id), isNull(L.classifiedAt)));
  }
  return rows.length;
}

// ---------------- lists, queue, KPIs ----------------
export const VIEWS = [
  { key: "all", label: "All leads" }, { key: "new", label: "New leads" }, { key: "unassigned", label: "Unassigned" }, { key: "mine", label: "My leads" },
  { key: "due", label: "Follow-ups due" }, { key: "sla", label: "Response overdue" }, { key: "won", label: "Converted / customers" }, { key: "lost", label: "Closed" },
] as const;
export type View = (typeof VIEWS)[number]["key"];
export type LeadFilter = { view?: string; q?: string; source?: string; stage?: string; quality?: string; owner?: string; from?: string; to?: string; page?: number; sort?: string;
  /** "b:manufacturer" / "c:shopify" (sales360-class.ts) */ biz?: string; /** b2b | b2c | both | other | none */ ship?: string;
  /** Follow-up tab: overdue | today | tomorrow | upcoming */ fu?: string; /** Closed tab: close reason */ reason?: string; campaign?: string;
  /** Call list (sales360-calls.ts): none | c1…c5 | na | later */ call?: string; /** Never called: nc | 1d | 3d | 7d */ wait?: string;
  /** Ready list (server/crm2/lists.ts): kyc_pending, first_booking, late_recharge … */ list?: string; /** Set by withList(). */ listSql?: SQL };
/** Adds the ready list's condition to a filter (needs the saved rules, so it is prepared before leadWhere). */
export async function withList(f: LeadFilter, now = new Date()): Promise<LeadFilter> {
  if (!f.list || f.listSql) return f;
  const [{ listWhere }, { crm2Settings }] = await Promise.all([import("@/server/crm2/lists"), import("@/server/crm2/settings")]);
  return { ...f, listSql: listWhere(f.list, await crm2Settings(), now) };
}
export const FU_FILTERS = [{ key: "overdue", label: "Overdue" }, { key: "today", label: "Today" }, { key: "tomorrow", label: "Tomorrow" }, { key: "upcoming", label: "Upcoming" }] as const;

const endOfTodayIst = (now = new Date()) => new Date(Math.ceil((now.getTime() + 5.5 * 3600_000) / 86400_000) * 86400_000 - 5.5 * 3600_000);
const startOfTodayIst = (now = new Date()) => new Date(endOfTodayIst(now).getTime() - 86400_000);

/** `chats` = the WhatsApp chats page, which also lists people who are not leads (server/crm/shown.ts). */
function scopeOf(a: Actor, teamVisible = false, chats = false): SQL | undefined {
  const shown = chats ? undefined : SHOWN;
  if (isMgr(a)) return shown;
  if (a.s360 === "executive") return and(shown, teamVisible ? isNotNull(schema.crmLeads.assignedTo) : eq(schema.crmLeads.assignedTo, a.userId));
  return sql`false`;
}

export function leadWhere(a: Actor, f: LeadFilter, now = new Date(), opts: { teamVisible?: boolean; noStage?: boolean; chats?: boolean } = {}): SQL | undefined {
  const L = schema.crmLeads;
  const c: Array<SQL | undefined> = [scopeOf(a, opts.teamVisible, opts.chats)];
  const view = VIEWS.some((v) => v.key === f.view) ? (f.view as View) : "all";
  if (view === "new") c.push(eq(L.stage, "new"));
  if (view === "unassigned") c.push(isNull(L.assignedTo), inArray(L.stage, OPEN_STAGES));
  if (view === "mine") c.push(eq(L.assignedTo, a.userId));
  if (view === "due") c.push(inArray(L.stage, OPEN_STAGES), isNotNull(L.nextFollowUpAt), lte(L.nextFollowUpAt, endOfTodayIst(now)));
  if (view === "sla") c.push(inArray(L.stage, OPEN_STAGES), isNull(L.firstContactAt), isNotNull(L.slaDueAt), lte(L.slaDueAt, now));
  if (view === "won") c.push(inArray(L.stage, WON_STAGES));
  if (view === "lost") c.push(eq(L.stage, "closed"));
  if (f.source) c.push(eq(L.source, f.source));
  if (f.campaign) c.push(eq(L.campaign, f.campaign.slice(0, 200)));
  if (!opts.noStage && f.stage && isStage(f.stage)) c.push(eq(L.stage, f.stage));
  if (!opts.noStage && f.stage === "open") c.push(inArray(L.stage, OPEN_STAGES)); // "All open" tab
  if (!opts.noStage) c.push(callWhere(f, now));
  if (f.listSql) c.push(f.listSql);
  if (!opts.noStage && f.stage === "closed" && isCloseReason(f.reason)) c.push(eq(L.lostReason, f.reason!));
  const bz = parseBizFilter(f.biz);
  if (bz.business) c.push(eq(L.businessType, bz.business));
  if (bz.channel) c.push(eq(L.sellChannel, bz.channel));
  if (isShipFilter(f.ship)) c.push(f.ship === "none" ? isNull(L.segment) : eq(L.segment, f.ship!));
  if (!opts.noStage && f.fu) {
    const eod = endOfTodayIst(now), sod = startOfTodayIst(now);
    if (f.fu === "overdue") c.push(isNotNull(L.nextFollowUpAt), lte(L.nextFollowUpAt, now));
    if (f.fu === "today") c.push(isNotNull(L.nextFollowUpAt), gte(L.nextFollowUpAt, sod), lte(L.nextFollowUpAt, eod), gte(L.nextFollowUpAt, now));
    if (f.fu === "tomorrow") c.push(gte(L.nextFollowUpAt, eod), lte(L.nextFollowUpAt, new Date(eod.getTime() + 86400_000)));
    if (f.fu === "upcoming") c.push(gte(L.nextFollowUpAt, new Date(eod.getTime() + 86400_000)));
  }
  if (f.quality) c.push(eq(L.quality, f.quality));
  if (f.owner && isMgr(a)) c.push(f.owner === "none" ? isNull(L.assignedTo) : eq(L.assignedTo, f.owner));
  const day = (s?: string, end = false) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(`${s}T${end ? "23:59:59" : "00:00:00"}+05:30`) : null);
  const from = day(f.from), to = day(f.to, true);
  if (from) c.push(gte(L.createdAt, from));
  if (to) c.push(lte(L.createdAt, to));
  const q = (f.q ?? "").trim().slice(0, 60).replace(/[%_\\]/g, "");
  if (q) {
    const like = `%${q}%`;
    const no = q.replace(/^#?vs-?/i, "");
    const digits = q.replace(/\D/g, "");
    c.push(or(ilike(L.name, like), ilike(L.company, like), ilike(L.email, like), ilike(L.city, like), digits.length >= 4 ? ilike(L.mobile, `%${digits.slice(-10)}%`) : undefined, /^\d{1,9}$/.test(no) ? eq(L.leadNo, Number(no)) : undefined,
      eq(L.id, q), eq(L.orgId, q), sql`exists (select 1 from orgs o where o.id = ${L.orgId} and (o.business_name ilike ${like} or o.merchant_id = ${q}))`)); // merchant ID, lead ID, customer ID, account name
  }
  return and(...c);
}

export const PAGE_SIZE = 50;
export async function listLeads(a: Actor, f: LeadFilter, limit = PAGE_SIZE) {
  const db = await getDb();
  const L = schema.crmLeads;
  f = await withList(f);
  const st = a.s360 === "executive" ? await s360Settings() : null;
  const where = leadWhere(a, f, new Date(), { teamVisible: !!st?.teamVisible });
  const page = Math.max(1, Math.min(500, Math.floor(f.page ?? 1)));
  const order = f.sort === "score" ? [desc(L.score), desc(L.createdAt)] : f.sort === "followup" ? [sql`${L.nextFollowUpAt} asc nulls last`, desc(L.score)] : f.sort === "waiting" ? [asc(L.createdAt)] : f.sort === "lastcall" ? [sql`${L.lastCallAt} asc nulls first`, asc(L.createdAt)] : [desc(L.createdAt)];
  const [rows, [{ n }]] = await Promise.all([
    db.select().from(L).where(where).orderBy(...order).limit(limit).offset((page - 1) * limit),
    db.select({ n: sql<number>`count(*)::int` }).from(L).where(where),
  ]);
  return { rows, total: Number(n), page, pages: Math.max(1, Math.ceil(Number(n) / limit)) };
}

/** Lead count per step (tabs) with the business / shipping / search filters applied. */
export async function stageCounts(a: Actor, f: LeadFilter) {
  const db = await getDb();
  const L = schema.crmLeads;
  f = await withList(f);
  const st = a.s360 === "executive" ? await s360Settings() : null;
  const rows = await db.select({ stage: L.stage, n: sql<number>`count(*)::int` }).from(L).where(leadWhere(a, { ...f, view: "all" }, new Date(), { teamVisible: !!st?.teamVisible, noStage: true })).groupBy(L.stage);
  return Object.fromEntries(rows.map((r) => [r.stage, Number(r.n)])) as Record<string, number>;
}

/**
 * Next Best Action queue for one person: 1) follow-ups already due, 2) first response overdue, 3) new leads never
 * contacted (highest score first), 4) rest of today's follow-ups. Executives: own leads; managers: own leads, then
 * unassigned ones when they have none.
 */
export async function workQueue(a: Actor, limit = 30, now = new Date()) {
  const db = await getDb();
  const L = schema.crmLeads;
  const mine = eq(L.assignedTo, a.userId);
  const open = inArray(L.stage, OPEN_STAGES);
  const bucket = sql<number>`case
    when ${L.nextFollowUpAt} is not null and ${L.nextFollowUpAt} <= ${now} then 1
    when ${L.firstContactAt} is null and ${L.slaDueAt} is not null and ${L.slaDueAt} <= ${now} then 2
    when ${L.cadenceNextAt} is not null and ${L.cadenceNextAt} <= ${now} then 3
    when ${L.firstContactAt} is null and ${L.nextFollowUpAt} is null then 4
    when ${L.nextFollowUpAt} is not null and ${L.nextFollowUpAt} <= ${endOfTodayIst(now)} then 5
    else 9 end`;
  const q = (scope: SQL | undefined) => db.select({ lead: L, bucket }).from(L).where(and(SHOWN, scope, open, sql`${bucket} < 9`))
    .orderBy(asc(bucket), sql`case when ${bucket} in (1,5) then extract(epoch from ${L.nextFollowUpAt}) when ${bucket} = 3 then extract(epoch from ${L.cadenceNextAt}) else 0 end`, desc(L.score), asc(L.createdAt)).limit(limit);
  let rows = a.s360 === "finance" ? [] : await q(mine);
  if (!rows.length && isMgr(a)) rows = await q(isNull(L.assignedTo));
  return rows.map((r) => ({ ...r.lead, bucket: Number(r.bucket) }));
}
export const BUCKET_LABEL: Record<number, string> = { 1: "Follow-up due", 2: "Response overdue", 3: "Contact plan due", 4: "New — first contact", 5: "Later today" };
/** "Message 2 due" for a contact-plan task, else the bucket's label. */
export const bucketText = (l: { bucket: number; cadenceNext: string | null }) => (l.bucket === 3 && cadenceText(l) ? `${cadenceText(l)} due` : BUCKET_LABEL[l.bucket]);

/** The next lead after `currentId` in the person's queue (Save & next lead). */
export async function nextLeadId(a: Actor, currentId?: string) {
  const q = await workQueue(a, 40);
  return q.find((l) => l.id !== currentId)?.id ?? null;
}

export async function kpis(a: Actor, now = new Date()) {
  const db = await getDb();
  const L = schema.crmLeads;
  const scope = scopeOf(a);
  const today = startOfTodayIst(now);
  const monthStart = new Date(`${new Date(now.getTime() + 5.5 * 3600_000).toISOString().slice(0, 7)}-01T00:00:00+05:30`);
  const count = async (w: SQL | undefined) => Number((await db.select({ n: sql<number>`count(*)::int` }).from(L).where(and(scope, w)))[0].n);
  const [total, newToday, unassigned, slaLate, dueToday, qualified, converted, convertedMonth, byStage] = await Promise.all([
    count(undefined), count(gte(L.createdAt, today)), count(and(isNull(L.assignedTo), inArray(L.stage, OPEN_STAGES))),
    count(and(inArray(L.stage, OPEN_STAGES), isNull(L.firstContactAt), isNotNull(L.slaDueAt), lte(L.slaDueAt, now))),
    count(and(inArray(L.stage, OPEN_STAGES), isNotNull(L.nextFollowUpAt), lte(L.nextFollowUpAt, endOfTodayIst(now)))),
    count(inArray(L.stage, QUALIFIED_STAGES)),
    count(eq(L.stage, "converted")), count(and(eq(L.stage, "converted"), gte(sql`coalesce(${L.convertedAt}, ${L.stageChangedAt})`, monthStart))),
    db.select({ stage: L.stage, n: sql<number>`count(*)::int` }).from(L).where(scope).groupBy(L.stage),
  ]);
  const callsToday = Number((await db.select({ n: sql<number>`count(*)::int` }).from(schema.crmActivities)
    .where(and(eq(schema.crmActivities.kind, "call"), gte(schema.crmActivities.createdAt, today), isMgr(a) ? undefined : eq(schema.crmActivities.byUserId, a.userId))))[0].n);
  return { total, newToday, unassigned, slaLate, dueToday, qualified, converted, convertedMonth, callsToday, byStage: Object.fromEntries(byStage.map((r) => [r.stage, Number(r.n)])) as Record<string, number> };
}

/**
 * The full record of leads, from the first one until now (owner 2026-12-15): how many came, were contacted, converted
 * (first verified recharge), closed or are still open, in all and per month received (IST). Executives: own leads only.
 */
export async function leadTotals(a: Actor, now = new Date()) {
  const db = await getDb();
  const L = schema.crmLeads;
  const today = startOfTodayIst(now), DAY = 86400_000;
  const month = sql<string>`to_char(${L.createdAt} at time zone 'Asia/Kolkata', 'YYYY-MM')`;
  const m = {
    total: sql<number>`count(*)::int`,
    contacted: sql<number>`count(*) filter (where ${isNotNull(L.firstContactAt)})::int`,
    converted: sql<number>`count(*) filter (where ${eq(L.stage, "converted")})::int`,
    closed: sql<number>`count(*) filter (where ${eq(L.stage, "closed")})::int`,
    open: sql<number>`count(*) filter (where ${inArray(L.stage, OPEN_STAGES)})::int`,
  };
  const since = (from: Date, to?: Date) => sql<number>`count(*) filter (where ${and(gte(L.createdAt, from), to ? lt(L.createdAt, to) : undefined)})::int`;
  const [[all], months] = await Promise.all([
    db.select({ ...m, today: since(today), yesterday: since(new Date(today.getTime() - DAY), today), last7: since(new Date(today.getTime() - 6 * DAY)), first: sql<Date | string | null>`min(${L.createdAt})` }).from(L).where(scopeOf(a)),
    db.select({ month, ...m }).from(L).where(scopeOf(a)).groupBy(sql`1`).orderBy(sql`1 desc`),
  ]);
  return { ...all, first: all.first ? new Date(all.first) : null, months };
}

/** Per-person table for managers: open, qualified+, customers, calls today, overdue follow-ups. */
export async function teamTable(a: Actor, now = new Date()) {
  needMgr(a);
  const db = await getDb();
  const L = schema.crmLeads;
  const people = await salesPeople();
  const ids = people.map((p) => p.id);
  if (!ids.length) return [];
  const agg = await db.select({
    u: L.assignedTo,
    total: sql<number>`count(*)::int`,
    open: sql<number>`count(*) filter (where ${inArray(L.stage, OPEN_STAGES)})::int`,
    qualified: sql<number>`count(*) filter (where ${inArray(L.stage, ["potential", "follow_up", "interested", "recharge_pending"])})::int`,
    won: sql<number>`count(*) filter (where ${inArray(L.stage, WON_STAGES)})::int`,
    converted: sql<number>`count(*) filter (where ${eq(L.stage, "converted")})::int`,
    overdue: sql<number>`count(*) filter (where ${inArray(L.stage, OPEN_STAGES)} and ${L.nextFollowUpAt} < ${now})::int`,
  }).from(L).where(and(SHOWN, inArray(L.assignedTo, ids))).groupBy(L.assignedTo);
  const calls = await db.select({ u: schema.crmActivities.byUserId, n: sql<number>`count(*)::int` }).from(schema.crmActivities)
    .where(and(eq(schema.crmActivities.kind, "call"), gte(schema.crmActivities.createdAt, startOfTodayIst(now)), inArray(schema.crmActivities.byUserId, ids))).groupBy(schema.crmActivities.byUserId);
  return people.map((p) => {
    const r = agg.find((x) => x.u === p.id);
    return { ...p, total: Number(r?.total ?? 0), open: Number(r?.open ?? 0), qualified: Number(r?.qualified ?? 0), won: Number(r?.won ?? 0), converted: Number(r?.converted ?? 0), overdue: Number(r?.overdue ?? 0), callsToday: Number(calls.find((c) => c.u === p.id)?.n ?? 0) };
  });
}

export async function timeline(leadId: string) {
  const db = await getDb();
  const acts = await db.select().from(schema.crmActivities).where(eq(schema.crmActivities.leadId, leadId)).orderBy(desc(schema.crmActivities.createdAt)).limit(200);
  const assigns = await db.select().from(schema.crmLeadAssignments).where(eq(schema.crmLeadAssignments.leadId, leadId)).orderBy(desc(schema.crmLeadAssignments.createdAt)).limit(50);
  return { acts, assigns };
}

/** Sales manager flag on a sales rep (owner only). */
export async function setRepManager(a: Actor, userId: string, on: boolean) {
  if (a.s360 !== "owner") throw new S360Error("Only the owner can make someone a sales manager", "forbidden");
  const db = await getDb();
  await db.insert(schema.salesReps).values({ userId, isManager: on }).onConflictDoUpdate({ target: schema.salesReps.userId, set: { isManager: on, updatedAt: new Date() } });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.manager_flag", targetType: "user", targetId: userId, details: { on } });
}
export async function setRepAuto(a: Actor, userId: string, on: boolean) {
  needMgr(a);
  const db = await getDb();
  await db.insert(schema.salesReps).values({ userId, autoAssign: on }).onConflictDoUpdate({ target: schema.salesReps.userId, set: { autoAssign: on, updatedAt: new Date() } });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.auto_assign_flag", targetType: "user", targetId: userId, details: { on } });
}

