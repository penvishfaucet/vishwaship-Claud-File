import "server-only";
import { and, desc, eq, inArray, isNull, lte, ne, or, sql } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import * as core from "@/server/sales360/core";
import { type Actor, type Lead, S360Error, isMgr } from "@/server/sales360/core";
import { crmAppSettings } from "@/server/crm-app/base";
import { SOURCE_LABEL, istShort, normMobile, telLink, waLink } from "@/lib/crm";
import { forwardStage, isQuality, leadRef, qualityLabel, stageLabel } from "@/lib/sales360";
import { inCadence } from "@/lib/sales360-cadence";
import {
  type Crm2Settings, INTRO_EXCEPTIONS, INTRO_LABEL, JUNK_REASONS, LIFE_ACTION, type Life, MANUAL_LIVES, MESSAGE_KINDS, type MessageKind, RESCHEDULE_REASONS, SAID, deriveLife, doNow, fillVars,
  intoWorkingHours, introDone, introState, isLife, isNextAction, lifeLabel, lifeTone, nextActionLabel, outcomeOf, presetAt, reattemptAt, resultLabel,
} from "@/lib/crm2";
import { crm2Settings } from "./settings";
import type { LifeHold } from "./sync";
import { closeItem } from "./work";

/**
 * Guided work (CRM 2.0), one customer: what to do now, WhatsApp introduction, call result, next action. Every change
 * goes through the Sales360 core functions, so the old screens, reports, commission and permissions stay as they are.
 */
const L = schema.crmLeads;
const SITE = "https://vishwaship.in";
const needWorker = (a: Actor) => { if (a.s360 === "finance") throw new S360Error("Finance can view reports only", "forbidden"); };
const needMgr = (a: Actor) => { if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can do this", "forbidden"); };
const log = async (...x: Parameters<typeof import("@/server/crm/leads").addActivity>) => (await import("@/server/crm/leads")).addActivity(...x);
/** Asked for no sales contact. */
const quiet = (l: Pick<Lead, "stage" | "lostReason" | "lastCallResult">) => (l.stage === "closed" && l.lostReason === "dnc") || l.lastCallResult === "dnc";

// ---------------- one lead on screen ----------------
export async function flowLead(a: Actor, id: string, now = new Date()) {
  const { lead: l, canWork } = await core.leadForView(a, id);
  const [s, h] = await Promise.all([crm2Settings(), crmAppSettings()]);
  const db = await getDb();
  const A = schema.crmActivities, U = schema.users, O = schema.orgs;
  const [names, [me], talks, org, steps] = await Promise.all([
    core.namesOf([l.assignedTo]),
    db.select({ name: U.name, mobile: U.mobile }).from(U).where(eq(U.id, a.userId)),
    db.select({ kind: A.kind, body: A.body, at: A.createdAt, name: U.name }).from(A).leftJoin(U, eq(U.id, A.byUserId))
      .where(and(eq(A.leadId, l.id), inArray(A.kind, ["call", "note", "wa_in", "form", "follow_up"]))).orderBy(desc(A.createdAt)).limit(4),
    l.orgId ? db.select({ name: O.businessName, kyc: O.kycStatus, reason: sql<string | null>`(select k.review_reason from kyc_documents k where k.org_id = ${O.id} and k.review_reason is not null order by k.reviewed_at desc nulls last limit 1)` }).from(O).where(eq(O.id, l.orgId)).then((r) => r[0] ?? null) : null,
    import("@/server/sales360/conversion").then((m) => m.milestones(l)),
  ]);
  const intro = introState(l);
  const vars = { customer_name: l.name.trim().split(/\s+/)[0] ?? "", salesperson_name: me?.name ?? "", business_name: l.company ?? "", registration_link: `${SITE}/signup/`, rate_calculator_link: `${SITE}/shipping-rate-calculator/`, account_manager_number: me?.mobile ?? "" };
  const can = canWork && !quiet(l) && l.stage !== "closed" && !!l.mobile;
  const messages = Object.fromEntries(MESSAGE_KINDS.map(({ key }) => { const text = fillVars(s.messages[key], vars); return [key, { text, href: can && !l.waOptOutAt ? waLink(l.mobile!, text) : "" }]; })) as Record<MessageKind, { text: string; href: string }>;
  const q = (l.qual ?? {}) as Record<string, string>;
  const hold = l.lifeHold as LifeHold | null;
  const contacts = [l.lastCallAt, l.lastWaInAt, l.lastWaOutAt].filter((d): d is Date => !!d).sort((x, y) => +y - +x);
  return {
    id: l.id, ref: leadRef(l.leadNo), name: l.name, company: l.company ?? "", mobile: l.mobile ?? "", city: l.city ?? "", source: SOURCE_LABEL[l.source] ?? l.source, campaign: l.campaign ?? "",
    owner: l.assignedTo ? names.get(l.assignedTo) ?? "Staff" : "Unassigned",
    stage: l.stage, stageLabel: stageLabel(l.stage), life: l.life, lifeLabel: lifeLabel(l.life, s.labels), lifeTone: lifeTone(l.life), hold: hold ? { reason: hold.reason, at: hold.at } : null,
    quality: l.quality, qualityLabel: qualityLabel(l.quality), volume: volumeText(l),
    attempts: l.callAttempts, naStreak: l.naStreak, maxAttempts: s.maxAttempts, lastResult: l.lastCallResult, lastResultLabel: resultLabel(l.lastCallResult), lastContactAt: contacts[0] ?? null,
    nextLabel: nextActionLabel(l.nextAction), nextNote: l.nextNote, nextFollowUpAt: l.nextFollowUpAt, overdue: !!l.nextFollowUpAt && l.nextFollowUpAt < now,
    introLabel: intro ? INTRO_LABEL[intro] : null, introDone: introDone(intro), introNote: l.introNote, needIntro: s.requireIntro && !introDone(intro) && !l.orgId && l.callAttempts === 0,
    first: !l.orgId && l.callAttempts === 0, now: doNow({ ...l, introDone: introDone(intro) }, now), review: !!l.reviewAt && !l.orgId, optOut: !!l.waOptOutAt, quiet: quiet(l), waUnread: l.waUnread, signupLinkAt: l.signupLinkAt,
    tel: can ? telLink(l.mobile!) : "", wa: can && !l.waOptOutAt ? waLink(l.mobile!, "") : "", messages,
    talks: talks.map((t) => ({ kind: t.kind, body: t.body ?? "", at: t.at, by: t.name ?? (t.kind === "wa_in" ? "Customer" : "System") })),
    org: org && l.orgId ? { id: l.orgId, name: org.name, kyc: org.kyc as string, reason: org.kyc === "changes_requested" || org.kyc === "rejected" ? org.reason : null } : null, milestones: steps,
    qual: { company: l.company ?? "", businessType: l.businessType ?? "", productCategory: q.productCategory ?? l.interest ?? "", monthly: l.monthlyShipments != null ? String(l.monthlyShipments) : "", weight: l.avgWeightGrams != null ? String(l.avgWeightGrams / 1000) : "", courier: l.currentCourier ?? "",
      rates: q.currentRates ?? "", pickupPin: q.pickupPin ?? "", segment: l.segment ?? "", cod: l.codNeed ?? "", website: q.website ?? "", onboardDate: q.onboardDate ?? "" },
    canWork, mgr: isMgr(a), remarkAll: s.remarks === "all",
    times: Object.fromEntries(["1h", "2h", "evening", "tomorrow_am", "tomorrow_pm", "2d"].map((k) => [k, presetAt(k, h, s, now)!.toISOString()])),
    retry: Object.fromEntries(["not_answered", "busy", "switched_off", "not_reachable", "restricted", "disconnected"].map((k) => [k, reattemptAt(k, s, h, now).toISOString()])),
  };
}
export type FlowLead = Awaited<ReturnType<typeof flowLead>>;
const volumeText = (l: Pick<Lead, "monthlyShipments" | "volume">) => (l.monthlyShipments != null ? `${l.monthlyShipments.toLocaleString("en-IN")} shipments / month` : l.volume ?? "");

/** The lead card of the mobile lists. */
export function card(l: Lead, s: Pick<Crm2Settings, "labels">, names: Map<string, string>, now = new Date()) {
  const off = quiet(l) || l.stage === "closed" || !l.mobile;
  return {
    id: l.id, ref: leadRef(l.leadNo), name: l.name, company: l.company ?? "", city: l.city ?? "", mobile: l.mobile ?? "", source: SOURCE_LABEL[l.source] ?? l.source,
    life: l.life, lifeLabel: lifeLabel(l.life, s.labels), lifeTone: lifeTone(l.life), quality: l.quality, result: resultLabel(l.lastCallResult),
    when: l.nextFollowUpAt ? istShort(l.nextFollowUpAt) : "", overdue: !!l.nextFollowUpAt && l.nextFollowUpAt < now,
    next: l.stage === "closed" ? null : nextActionLabel(l.nextAction) ?? nextActionLabel(LIFE_ACTION[(isLife(l.life) ? l.life : "new") as Life]),
    why: l.nextNote ?? "", talk: l.lastNote ?? "", owner: l.assignedTo ? names.get(l.assignedTo) ?? "Staff" : "Unassigned", volume: volumeText(l), unread: l.waUnread,
    tel: off ? "" : telLink(l.mobile!), wa: off || l.waOptOutAt ? "" : waLink(l.mobile!, ""),
  };
}
export type LeadCardData = ReturnType<typeof card>;

// ---------------- WhatsApp: introduction and ready messages ----------------
/**
 * state "opened" = only the chat was opened (nothing is claimed) · "confirmed" = the salesperson says it was sent.
 * A confirmed registration link moves the lead to Account creation pending with a check for the next working day.
 */
export async function recordMessage(a: Actor, leadId: string, kind: string, state: "opened" | "confirmed" | "copied", now = new Date()) {
  needWorker(a);
  const l = await core.leadFor(a, leadId);
  const m = kind === "chat" ? { label: "WhatsApp message" } : MESSAGE_KINDS.find((x) => x.key === kind);
  if (!m) throw new S360Error("Unknown message");
  if (quiet(l)) throw new S360Error("This person asked not to be contacted");
  const db = await getDb();
  if (state !== "confirmed") {
    await log(l.id, "wa_open", `${m.label}: ${state === "copied" ? "text copied" : "WhatsApp opened"} (sending not confirmed)`, a.userId, { message: kind, state });
    if (kind === "intro" && !introDone(introState(l))) await db.update(L).set({ introState: "opened", introAt: now }).where(eq(L.id, l.id));
    return;
  }
  const step = kind === "intro" && l.waSteps === 0 ? 1 : null; // the introduction is Message 1 of the contact plan
  const set: Partial<typeof L.$inferInsert> = {
    firstMessagedAt: l.firstMessagedAt ?? now, firstContactAt: l.firstContactAt ?? now, slaDueAt: null, waUnread: 0, updatedAt: now, // a confirmed message answers the customer
    ...(kind === "intro" ? { introState: "confirmed", introAt: now } : {}), ...(step ? { waSteps: 1, cadenceStartAt: l.cadenceStartAt ?? (inCadence(l.stage) ? now : null) } : {}),
  };
  if (kind === "signup" && !l.orgId) {
    set.signupLinkAt = now;
    const planned = !!l.nextFollowUpAt && l.nextFollowUpAt > now;
    if (!planned) { const at = presetAt("tomorrow_am", await crmAppSettings(), await crm2Settings(), now); Object.assign(set, { nextFollowUpAt: at, fuFirstDueAt: at, fuReschedules: 0 }); }
    if (!planned || l.nextAction !== "callback") Object.assign(set, { nextAction: "check_signup", nextNote: "Registration link sent" });
  }
  await db.update(L).set(set).where(eq(L.id, l.id));
  await log(l.id, "whatsapp", `${m.label} sent on WhatsApp — confirmed by the salesperson`, a.userId, { message: kind, state, ...(step ? { step } : {}) });
  await core.recompute(l.id, now);
}

/** The introduction could not be sent: the reason is kept on the lead and the call may go ahead. */
export async function introException(a: Actor, leadId: string, reason: string, note: string, now = new Date()) {
  needWorker(a);
  const l = await core.leadFor(a, leadId);
  const r = INTRO_EXCEPTIONS.find((x) => x.key === reason);
  if (!r) throw new S360Error("Pick why WhatsApp is not possible");
  if (reason === "other" && note.trim().length < 3) throw new S360Error("Write the reason");
  const text = [r.label, note.trim()].filter(Boolean).join(" — ").slice(0, 300);
  const db = await getDb();
  await db.update(L).set({ introState: "exception", introAt: now, introNote: text, updatedAt: now, ...(reason === "opted_out" && !l.waOptOutAt ? { waOptOutAt: now } : {}) }).where(eq(L.id, l.id));
  await log(l.id, "status", `WhatsApp introduction not possible: ${text}`, a.userId, { intro: "exception", reason });
}

// ---------------- save ----------------
export type SaveInput = { key: string; leadId: string; result: string; said?: string; remark?: string; /** TIME_PRESETS key */ preset?: string; at?: string; nextAction?: string; quality?: string; voice?: boolean };
export type SaveResult = { ok: true; leadId: string; lifeLabel: string; nextFollowUpAt: string | null; nextLabel: string | null; review: boolean; closed: boolean };

/** What a save will do, checked before anything is written. */
async function planSave(l: Lead, b: SaveInput, s: Crm2Settings, now: Date) {
  const o = outcomeOf(b.result);
  if (!o) throw new S360Error("Pick what happened on the call");
  if (l.stage === "closed") throw new S360Error("This lead is closed. Open it again first", "conflict");
  if (s.requireIntro && !l.orgId && l.callAttempts === 0 && !introDone(introState(l))) throw new S360Error("First send the WhatsApp introduction, or pick why it is not possible");
  const said = SAID.find((x) => x.key === b.said);
  const remark = (b.remark ?? "").trim().slice(0, 1500);
  if ((o.connected || s.remarks === "all") && remark.length < 3) throw new S360Error("Write a short remark: what was discussed");
  const customer = l.stage === "converted" || !!l.orgId;
  const wrong = o.core === "wrong_number";
  // a customer with an account is never closed from a call: the account, KYC, wallet and shipments go on
  const closes = (o.stage === "closed" || wrong) && !customer;
  const silent = closes || o.key === "dnc";
  const h = await crmAppSettings();
  let at: Date | null = null;
  if (b.at) {
    at = new Date(b.at);
    if (isNaN(+at) || +at < +now - 5 * 60_000) throw new S360Error("Pick a follow-up time in the future");
    if (+at > +now + 366 * 86400_000) throw new S360Error("Pick a follow-up within one year");
  } else if (b.preset) {
    at = presetAt(b.preset, h, s, now);
    if (!at) throw new S360Error("Pick a follow-up time");
  }
  if (silent) at = null;
  else if (!at) {
    if (o.when === "auto") at = reattemptAt(o.key, s, h, now);
    else if (o.when) at = presetAt(o.when, h, s, now);
    else if (wrong) at = presetAt("tomorrow_am", h, s, now);
    else if (customer && o.stage === "closed") at = presetAt("2d", h, s, now); // a customer who is not interested now: look again later
    else throw new S360Error("Pick when to call back");
  }
  const picked = isNextAction(b.nextAction) ? b.nextAction : said && o.connected ? said.next : null;
  const action = silent ? null : wrong ? "fix_number" : o.connected ? picked ?? o.next ?? LIFE_ACTION[(isLife(l.life) ? l.life : "contacted") as Life] : "reattempt";
  const to = closes ? (wrong ? null : "closed") : o.connected && l.stage !== "converted" ? forwardStage(l.stage, o.stage && o.stage !== "closed" ? o.stage : "follow_up") : null;
  return { o, said, remark, at, action, to: to && to !== l.stage ? to : null, wrong, customer };
}

/**
 * Save the call: outcome, remark, next action and time in one go. `key` is made on the phone for this one press of
 * the button: pressing twice, a retry after lost internet or a second tab returns the first result and writes nothing
 * again. When a step after the call failed, the retry continues without counting the call twice.
 */
export async function saveWork(a: Actor, b: SaveInput, now = new Date()): Promise<SaveResult> {
  needWorker(a);
  if (!/^[\w-]{8,64}$/.test(b.key)) throw new S360Error("Please reload the page and try again");
  const db = await getDb();
  const S = schema.crmSaves, A = schema.crmActivities;
  const s = await crm2Settings();
  const claimed = await db.insert(S).values({ key: b.key, userId: a.userId, leadId: b.leadId }).onConflictDoNothing().returning({ key: S.key });
  let logged = false;
  if (!claimed.length) {
    const [old] = await db.select().from(S).where(eq(S.key, b.key));
    if (!old || old.userId !== a.userId || old.leadId !== b.leadId) throw new S360Error("Please reload the page and try again", "conflict");
    if (old.result) return old.result as SaveResult;
    if (Date.now() - old.createdAt.getTime() < 20_000) throw new S360Error("Still saving. Please wait a few seconds", "conflict");
    logged = (await db.select({ id: A.id }).from(A).where(and(eq(A.leadId, b.leadId), sql`${A.meta}->>'saveKey' = ${b.key}`)).limit(1)).length > 0;
  }
  try {
    let l = await core.leadFor(a, b.leadId);
    if (!logged) {
      // news from the customer's account first, so it cannot replace the plan the salesperson is saving now
      if (l.orgId) { await (await import("./sync")).syncLead(l.id, now); l = await core.leadFor(a, b.leadId); }
      const p = await planSave(l, b, s, now);
      logged = true; // from here a retry looks at the timeline before it counts the call again
      await core.logCall(a, l.id, p.o.core, p.remark || null, p.at, now, {
        result: p.o.key, action: p.action, keepOpen: p.wrong && p.customer, ...(p.to ? { stage: p.to, closeReason: p.o.close } : {}),
        extra: { saveKey: b.key, ...(p.remark ? { summary: p.remark } : {}), ...(p.said ? { said: p.said.key } : {}), ...(p.action ? { next: p.action } : {}), ...(b.voice ? { voice: true } : {}) },
      });
      const q = isQuality(b.quality) ? b.quality : p.o.quality ?? null;
      if (q && q !== l.quality) await core.setQuality(a, l.id, q);
      // spoken to the customer: what they wrote before the call is answered, a message that came in since stays unread
      if (p.o.connected && l.waUnread > 0) await db.update(L).set({ waUnread: 0 }).where(and(eq(L.id, l.id), or(isNull(L.lastWaInAt), lte(L.lastWaInAt, l.lastWaInAt ?? now))));
      if (p.o.key === "dnc" && p.customer) {
        const mgrs = (await core.salesPeople()).filter((x) => x.isManager).map((x) => x.id);
        await (await import("@/server/crm-app/notify")).notify(mgrs, "activation", "Customer asked for no sales calls", `${leadRef(l.leadNo)} ${l.company || l.name}`, `/crm/lead/${l.id}/`, `dnc:${l.id}`);
      }
    }
    const [n] = await db.select().from(L).where(eq(L.id, b.leadId));
    const r: SaveResult = { ok: true, leadId: n.id, lifeLabel: lifeLabel(n.life, s.labels), nextFollowUpAt: n.nextFollowUpAt?.toISOString() ?? null, nextLabel: nextActionLabel(n.nextAction), review: !!n.reviewAt && !n.orgId, closed: n.stage === "closed" };
    await closeItem(a.userId, b.leadId, "done", null, now);
    await db.update(S).set({ result: r }).where(eq(S.key, b.key));
    return r;
  } catch (e) {
    // nothing was written: the same button may be pressed again at once
    if (!logged) await db.delete(S).where(and(eq(S.key, b.key), isNull(S.result))).catch(() => null);
    throw e;
  }
}

/** Follow-up moved without a call: the reason is always kept. */
export async function reschedule(a: Actor, leadId: string, v: { preset?: string; at?: string; reason: string; note?: string }, now = new Date()) {
  needWorker(a);
  const r = RESCHEDULE_REASONS.find((x) => x.key === v.reason);
  if (!r) throw new S360Error("Pick why the follow-up is moved");
  if (r.key === "other" && (v.note ?? "").trim().length < 3) throw new S360Error("Write the reason");
  const l = await core.leadFor(a, leadId);
  if (l.stage === "closed") throw new S360Error("This lead is closed. Open it again first", "conflict");
  const at = v.at ? new Date(v.at) : presetAt(v.preset ?? "", await crmAppSettings(), await crm2Settings(), now);
  if (!at || isNaN(+at)) throw new S360Error("Pick the new time");
  await core.setFollowUp(a, leadId, at, [r.label, (v.note ?? "").trim()].filter(Boolean).join(" — "));
  return { at: at.toISOString() };
}

export type QualInput = Partial<Record<"company" | "businessType" | "productCategory" | "monthly" | "weight" | "courier" | "rates" | "pickupPin" | "segment" | "cod" | "website" | "onboardDate" | "quality", string>>;
/** Potential customer details: everything optional, only filled fields are checked, kept on the lead. */
export async function saveQual(a: Actor, leadId: string, v: QualInput, now = new Date()) {
  needWorker(a);
  const l = await core.leadFor(a, leadId);
  const t = (k: keyof QualInput) => (v[k] === undefined ? undefined : v[k]!.trim().slice(0, 200));
  const pin = t("pickupPin"), monthly = t("monthly")?.replace(/,/g, ""), kg = t("weight"), day = t("onboardDate");
  if (pin && !/^[1-9]\d{5}$/.test(pin)) throw new S360Error("Pickup PIN must have 6 digits");
  if (monthly && !/^\d{1,8}$/.test(monthly)) throw new S360Error("Monthly shipments must be a whole number");
  if (kg && !(Number(kg) > 0 && Number(kg) <= 20_000)) throw new S360Error("Average weight must be a number in kg");
  if (day && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new S360Error("Pick a valid date");
  const { isBusiness } = await import("@/lib/sales360-class");
  const { SEGMENTS, COD_NEEDS } = await import("@/lib/sales360");
  const bt = t("businessType"), seg = t("segment"), cod = t("cod");
  const extra = ([["pickupPin", pin], ["currentRates", t("rates")], ["website", t("website")], ["onboardDate", day], ["productCategory", t("productCategory")]] as const).filter(([, x]) => x !== undefined);
  const db = await getDb();
  await db.update(L).set({
    qual: { ...(l.qual as Record<string, string>), ...Object.fromEntries(extra) }, updatedAt: now,
    ...(v.company !== undefined ? { company: t("company") || null } : {}), ...(v.courier !== undefined ? { currentCourier: t("courier") || null } : {}),
    ...(monthly !== undefined ? { monthlyShipments: monthly ? Number(monthly) : null } : {}), ...(kg !== undefined ? { avgWeightGrams: kg ? Math.round(Number(kg) * 1000) : null } : {}),
    ...(bt !== undefined ? { businessType: isBusiness(bt) ? bt : null } : {}), ...(seg !== undefined ? { segment: SEGMENTS.some((x) => x.key === seg) ? seg : null } : {}),
    ...(cod !== undefined ? { codNeed: COD_NEEDS.some((x) => x.key === cod) ? cod : null } : {}),
  }).where(eq(L.id, l.id));
  await log(l.id, "profile", "Shipping requirements updated", a.userId, { qual: true });
  await core.recompute(l.id, now);
  if (isQuality(v.quality) && v.quality !== l.quality) await core.setQuality(a, l.id, v.quality);
}

// ---------------- close / restore ----------------
/** Close from the lead page. Spam, fake and irrelevant are kept in words; a manager can restore. Linked accounts are never touched. */
export async function junkLead(a: Actor, leadId: string, reason: string, note: string) {
  const r = JUNK_REASONS.find((x) => x.key === reason);
  if (!r) throw new S360Error("Pick why the lead is closed");
  if (r.key === "other" && note.trim().length < 3) throw new S360Error("Write the reason");
  const l = await core.leadFor(a, leadId);
  if (l.stage === "converted") throw new S360Error("This lead is a customer. A customer is not closed as junk", "conflict");
  await core.setStage(a, leadId, "closed", r.close, [r.label, note.trim()].filter(Boolean).join(" — ").slice(0, 300));
  await closeItem(a.userId, leadId, "done", r.label);
}
/** Managers: a closed lead back to work, next action: call. */
export async function restoreLead(a: Actor, leadId: string, reason: string, now = new Date()) {
  needMgr(a);
  const l = await core.leadFor(a, leadId);
  if (l.stage !== "closed") throw new S360Error("This lead is already open", "conflict");
  if (reason.trim().length < 3) throw new S360Error("Write why the lead is opened again");
  await core.setStage(a, leadId, l.firstContactAt ? "follow_up" : "new", null, reason.trim().slice(0, 300));
  const at = intoWorkingHours(now, await crmAppSettings(), await crm2Settings());
  const db = await getDb();
  await db.update(L).set({ nextAction: "call", nextNote: `Opened again: ${reason.trim()}`.slice(0, 300), nextFollowUpAt: at, fuFirstDueAt: at, fuReschedules: 0, ...(l.lastCallResult === "dnc" ? { lastCallResult: null } : {}) }).where(eq(L.id, l.id));
}

// ---------------- manual step (managers) ----------------
export async function setLife(a: Actor, leadId: string, life: string, reason: string, now = new Date()) {
  needMgr(a);
  const l = await core.leadFor(a, leadId);
  if (!MANUAL_LIVES.includes(life as Life)) throw new S360Error("KYC, recharge and shipment steps come only from the customer's real account");
  if (l.orgId) throw new S360Error("This lead has a Vishwaship account, so its step follows the account and cannot be set by hand", "conflict");
  if (l.stage === "closed") throw new S360Error("This lead is closed. Open it again first", "conflict");
  if (reason.trim().length < 3) throw new S360Error("Write the reason for the change");
  const s = await crm2Settings();
  const hold: LifeHold = { life: life as Life, base: deriveLife({ ...l, account: null }, s, now), by: a.userId, at: now.toISOString(), reason: reason.trim().slice(0, 300) };
  const db = await getDb();
  await db.update(L).set({ lifeHold: hold, life, lifeAt: now, nextAction: LIFE_ACTION[life as Life], updatedAt: now }).where(eq(L.id, l.id));
  await log(l.id, "status", `${lifeLabel(l.life, s.labels)} → ${lifeLabel(life, s.labels)} (set by hand) — ${hold.reason}`, a.userId, { lifeFrom: l.life, lifeTo: life, manual: true, reason: hold.reason });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.life_override", targetType: "crm_lead", targetId: l.id, details: { from: l.life, to: life, reason: hold.reason } });
}
export async function clearLife(a: Actor, leadId: string, now = new Date()) {
  needMgr(a);
  const l = await core.leadFor(a, leadId);
  if (!l.lifeHold) return;
  const db = await getDb();
  await db.update(L).set({ lifeHold: null, updatedAt: now }).where(eq(L.id, l.id));
  await log(l.id, "status", "Automatic step switched on again", a.userId, { manual: false });
  await core.recompute(l.id, now);
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.life_auto", targetType: "crm_lead", targetId: l.id, details: {} });
}
/** Cold leads (too many unanswered calls): a manager gives them another try. Transfer and close use the normal buttons. */
export async function retryReview(a: Actor, leadId: string, now = new Date()) {
  needMgr(a);
  const l = await core.leadFor(a, leadId);
  if (!l.reviewAt) return;
  const at = intoWorkingHours(now, await crmAppSettings(), await crm2Settings());
  const db = await getDb();
  await db.update(L).set({ reviewAt: null, naStreak: 0, nextAction: "call", nextNote: "Manager asked to try again", nextFollowUpAt: at, fuFirstDueAt: at, fuReschedules: 0, updatedAt: now }).where(eq(L.id, l.id));
  await log(l.id, "status", "Reviewed by the manager: try again", a.userId, { review: "retry" });
  await core.recompute(l.id, now);
}

/**
 * "Account already created" with another number: a manager links the lead to that account. Only managers, because the
 * owner of the lead earns the customer's commission; an account that another lead has is refused.
 */
export async function linkAccount(a: Actor, leadId: string, value: string, now = new Date()) {
  needMgr(a);
  const l = await core.leadFor(a, leadId);
  if (l.orgId) throw new S360Error("This lead already has an account", "conflict");
  if (l.stage === "closed") throw new S360Error("This lead is closed. Open it again first", "conflict");
  const v = value.trim().toLowerCase(), m = normMobile(value);
  const byMail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v);
  if (!byMail && !/^[6-9]\d{9}$/.test(m)) throw new S360Error("Enter the account's 10-digit mobile number or e-mail");
  const db = await getDb();
  const U = schema.users;
  const [u] = await db.select({ orgId: U.orgId }).from(U).where(and(eq(U.kind, "customer"), byMail ? sql`lower(${U.email}) = ${v}` : eq(U.mobile, m))).limit(1);
  if (!u?.orgId) throw new S360Error("No Vishwaship account has this mobile number or e-mail", "not_found");
  const [other] = await db.select({ no: L.leadNo }).from(L).where(and(eq(L.orgId, u.orgId), ne(L.id, l.id))).limit(1);
  if (other) throw new S360Error(`This account already belongs to lead ${leadRef(other.no)}`, "conflict");
  await db.update(L).set({ orgId: u.orgId, updatedAt: now }).where(and(eq(L.id, l.id), isNull(L.orgId)));
  await log(l.id, "status", `Customer account linked by the manager (same ${byMail ? "e-mail" : "mobile"} as the account)`, a.userId, { orgId: u.orgId, linked: true });
  await audit({ actorUserId: a.userId, actorKind: "staff", action: "sales360.link_account", targetType: "crm_lead", targetId: l.id, details: { orgId: u.orgId } });
  await core.recompute(l.id, now);
  await core.reconcile().catch(() => null);
}
