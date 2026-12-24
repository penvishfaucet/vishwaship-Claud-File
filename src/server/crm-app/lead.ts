import "server-only";
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import * as core from "@/server/sales360/core";
import { type Actor, S360Error, isMgr } from "@/server/sales360/core";
import { type S360Outcome, stageLabel, STAGES, QUALITIES, CLOSE_REASONS } from "@/lib/sales360";
import { cadencePlan, fillMessage, inCadence } from "@/lib/sales360-cadence";
import { telLink, waLink } from "@/lib/crm";
import { CALL_RESULTS, DEMO_FEATURES, DEMO_STATUSES, MEETING_PLATFORMS, MEETING_PURPOSES, callResult, quickTime } from "@/lib/crm-app";
import { commitments, remarks } from "./accountability";
import { activityRows } from "./employee";
import { SHOWN } from "@/server/crm/shown";

/**
 * The one-screen lead workspace of the CRM app and its actions. All writes go through Sales360 (core.ts), so the
 * website and the app always show the same lead.
 *
 * Contact plan counting (owner spec §16–17): a message counts only when the salesperson confirms it was SENT (opening
 * WhatsApp is not enough), or when it was sent through the Vishwaship WhatsApp number (Cloud API, verified by
 * WhatsApp). A call counts only when the post-call report is saved (tapping Call only records "dialer opened").
 */
export async function leadDetail(a: Actor, id: string, now = new Date()) {
  const { lead: l, canWork } = await core.leadForView(a, id);
  const db = await getDb();
  const [names, plan, milestones, acts, assigns, promises, notes, meets, cad] = await Promise.all([
    core.namesOf([l.assignedTo]),
    Promise.resolve(null),
    (await import("@/server/sales360/conversion")).milestones(l),
    activityRows({ leadId: l.id, limit: 300 }),
    db.select().from(schema.crmLeadAssignments).where(eq(schema.crmLeadAssignments.leadId, l.id)).orderBy(asc(schema.crmLeadAssignments.createdAt)),
    commitments(a, { leadId: l.id }),
    isMgr(a) ? remarks(a, { leadId: l.id }) : remarks(a, { leadId: l.id }),
    db.select().from(schema.crmEvents).where(eq(schema.crmEvents.leadId, l.id)).orderBy(desc(schema.crmEvents.startsAt)).limit(30),
    core.cadenceSettings(),
  ]);
  void plan;
  const me = l.assignedTo ? names.get(l.assignedTo) ?? "" : "";
  const viewer = (await core.namesOf([a.userId])).get(a.userId) ?? "";
  const anames = await core.namesOf(assigns.flatMap((x) => [x.toUserId, x.fromUserId, x.byUserId]));
  // 5 messages / 5 calls with who / when / how (verified vs reported)
  const msgActs = acts.filter((x) => x.kind === "whatsapp" && (x.meta as { step?: number }).step).reverse();
  const callActs = acts.filter((x) => x.kind === "call").reverse();
  const waOut = acts.filter((x) => x.kind === "wa_out");
  const msgs = [1, 2, 3, 4, 5].map((n) => {
    const x = msgActs.find((m) => (m.meta as { step?: number }).step === n);
    const via = x ? (x.meta as { via?: string }).via : undefined;
    const cloud = via === "cloud" ? waOut.find((w) => Math.abs(new Date(w.at).getTime() - new Date(x!.at).getTime()) < 120_000) : undefined;
    return { n, done: n <= l.waSteps, at: x?.at ?? null, by: x?.user ?? null, verified: via === "cloud", status: cloud ? String((cloud.meta as { status?: string }).status ?? "sent") : x ? "sent (reported)" : null,
      text: fillMessage(cad.messages[n - 1].text, l.name, me || viewer) };
  });
  const calls = [1, 2, 3, 4, 5].map((n) => {
    const x = callActs[n - 1];
    const m = (x?.meta ?? {}) as Record<string, string>;
    return { n, done: n <= l.callAttempts, at: x?.at ?? null, by: x?.user ?? null, outcome: m.result ?? m.outcome ?? null, summary: m.summary ?? x?.body ?? null, connected: ["info_sent", "callback", "interested", "not_interested"].includes(m.outcome ?? "") };
  });
  const lastCall = callActs[callActs.length - 1] ?? null;
  const lastWa = acts.find((x) => x.kind === "wa_out" || x.kind === "wa_in" || x.kind === "whatsapp") ?? null;
  const step = l.cadenceStartAt && inCadence(l.stage) ? cadencePlan(cad, { msgs: l.waSteps, calls: l.callAttempts }, l.cadenceStartAt, now) : null;
  const windowOpen = !!l.lastWaInAt && now.getTime() - l.lastWaInAt.getTime() < 24 * 3600_000;
  return {
    lead: {
      id: l.id, no: l.leadNo, name: l.name, company: l.company, mobile: l.mobile, email: l.email, city: l.city, source: l.source, campaign: l.campaign,
      interest: l.interest, volume: l.volume, monthly: l.monthlyShipments, avgWeight: l.avgWeightGrams, segment: l.segment, cod: l.codNeed, currentCourier: l.currentCourier,
      stage: l.stage, stageLabel: stageLabel(l.stage), quality: l.quality, score: l.score, scoreReasons: l.scoreReasons, lostReason: l.lostReason,
      assignedTo: l.assignedTo, owner: me || null, createdAt: l.createdAt, assignedAt: l.assignedAt, firstContactAt: l.firstContactAt, lastActivityAt: l.lastActivityAt,
      nextFollowUpAt: l.nextFollowUpAt, fuFirstDueAt: l.fuFirstDueAt, fuReschedules: l.fuReschedules, waSteps: l.waSteps, callAttempts: l.callAttempts, waUnread: l.waUnread,
      demoStatus: l.demoStatus, demoFeatures: l.demoFeatures, orgId: l.orgId, answers: l.answers, preferredTime: l.preferredTime, optOut: !!l.waOptOutAt,
      tel: l.mobile ? telLink(l.mobile) : "", wa: l.mobile ? waLink(l.mobile, "") : "",
    },
    canWork, isMgr: isMgr(a), windowOpen,
    msgs, calls, next: step, lastCall, lastWa, milestones, timeline: acts.slice(0, 150),
    ownership: assigns.map((x) => ({ at: x.createdAt, from: x.fromUserId ? anames.get(x.fromUserId) ?? "—" : null, to: x.toUserId ? anames.get(x.toUserId) ?? "—" : "Unassigned", by: x.byUserId ? anames.get(x.byUserId) ?? "—" : "System", mode: x.mode, reason: x.reason })),
    promises, notes, meetings: meets,
    options: {
      stages: STAGES.map((s) => ({ key: s.key, label: s.label })), qualities: QUALITIES.map((q) => ({ key: q.key, label: q.label })), closeReasons: CLOSE_REASONS,
      callResults: CALL_RESULTS.map((c) => ({ key: c.key, label: c.label, connected: c.connected })), demoStatuses: DEMO_STATUSES, demoFeatures: DEMO_FEATURES,
      platforms: MEETING_PLATFORMS, purposes: MEETING_PURPOSES,
    },
  };
}

/** Post-call report (§18). Connected calls need a summary. Verified call events are never dropped for missing notes. */
export async function callReport(a: Actor, leadId: string, b: {
  result: string; said?: string; requirement?: string; objection?: string; promise?: string; nextAction?: string; followup?: string; followupAt?: string; note?: string; voice?: boolean;
}) {
  const r = callResult(b.result);
  if (!r) throw new S360Error("Pick what happened on the call");
  const parts = [b.said && `Customer said: ${b.said}`, b.requirement && `Requirement: ${b.requirement}`, b.objection && `Objection: ${b.objection}`, b.promise && `We promised: ${b.promise}`, b.nextAction && `Next: ${b.nextAction}`, b.note]
    .filter(Boolean).map((x) => String(x).trim()).filter((x) => x.length);
  const summary = parts.join(" · ").slice(0, 1800);
  if (r.connected && b.result !== "not_interested" && summary.length < 10) throw new S360Error("Write what the customer said (a short summary) for a connected call");
  const at = b.followupAt ? new Date(b.followupAt) : b.followup ? quickTime(b.followup) : null;
  if (at && isNaN(at.getTime())) throw new S360Error("Pick a valid follow-up time");
  const l = await core.leadFor(a, leadId);
  // a new lead that we spoke to must leave New (Sales360 rule): Follow-up by default, unless closed / interested
  const stage = "stage" in r && r.stage ? r.stage : r.connected && l.stage === "new" ? "follow_up" : null;
  const res = await core.logCall(a, leadId, r.outcome as S360Outcome, [["no_answer", "busy", "wrong_number", "connected"].includes(r.key) ? "" : r.label, summary].filter(Boolean).join(" — ") || null, at, new Date(), {
    stage, closeReason: "reason" in r ? r.reason : null, strict: false,
    extra: { result: r.key, summary, requirement: b.requirement ?? null, objection: b.objection ?? null, promise: b.promise ?? null, nextAction: b.nextAction ?? null, voice: !!b.voice, reportedVia: "crm_app" },
  });
  if (b.result === "demo" && l.demoStatus === "not_discussed") await setDemo(a, leadId, "interested", []);
  if (b.result === "rates" && b.promise) {
    const { addCommitment } = await import("./accountability");
    await addCommitment(a, leadId, "rates", b.promise, at ?? new Date(Date.now() + 2 * 3600_000)).catch(() => null);
  }
  const db = await getDb();
  const { istDay } = await import("@/server/crm/presence");
  await db.update(schema.staffPresence).set({ currentLeadId: leadId, currentLeadAt: new Date() }).where(and(eq(schema.staffPresence.userId, a.userId), eq(schema.staffPresence.day, istDay())));
  return { ...res, next: await core.nextLeadId(a, leadId) };
}

/** Contact plan message N confirmed as sent (from the salesperson's WhatsApp = reported) or sent now via the Cloud API (verified). */
export async function messageStep(a: Actor, leadId: string, step: number, via: "own" | "cloud", text?: string) {
  const l = await core.leadFor(a, leadId);
  if (step !== l.waSteps + 1) throw new S360Error(`Send message ${l.waSteps + 1} first`);
  if (via === "cloud") {
    if (!l.lastWaInAt || Date.now() - l.lastWaInAt.getTime() > 24 * 3600_000) throw new S360Error("The customer has not written in the last 24 hours — WhatsApp allows only approved templates. Send from your WhatsApp instead.");
    const { sendFromInbox } = await import("@/server/sales360/inbox");
    const r = await sendFromInbox(a, leadId, { text: (text ?? "").slice(0, 4000) });
    if (r && typeof r === "object" && "ok" in r && !(r as { ok: boolean }).ok) throw new S360Error((r as { message?: string }).message || "WhatsApp did not accept the message");
  }
  const counted = await core.markWhatsAppOpened(a, leadId, step);
  if (counted) {
    const db = await getDb();
    // mark the timeline line with how it was sent
    await db.execute(sql`update crm_activities set meta = meta || ${JSON.stringify({ via })}::jsonb, source = ${via === "cloud" ? "verified" : "manual"}
      where id = (select id from crm_activities where lead_id = ${leadId} and kind = 'whatsapp' and by_user_id = ${a.userId} order by created_at desc limit 1)`);
  }
  return { counted };
}

export async function setDemo(a: Actor, leadId: string, status: string, features: string[]) {
  const l = await core.leadFor(a, leadId);
  if (!DEMO_STATUSES.some((d) => d.key === status)) throw new S360Error("Pick the demo status");
  const feats = features.filter((f) => (DEMO_FEATURES as readonly string[]).includes(f)).slice(0, 12);
  const db = await getDb();
  await db.update(schema.crmLeads).set({ demoStatus: status, ...(feats.length ? { demoFeatures: feats } : {}), updatedAt: new Date() }).where(eq(schema.crmLeads.id, l.id));
  const { addActivity } = await import("@/server/crm/leads");
  await addActivity(l.id, "demo_status", `Dashboard demo: ${DEMO_STATUSES.find((d) => d.key === l.demoStatus)?.label} → ${DEMO_STATUSES.find((d) => d.key === status)?.label}${feats.length ? ` (explained: ${feats.join(", ")})` : ""}`, a.userId, { from: l.demoStatus, to: status, features: feats });
}

/** Meetings & demos (§20): schedule / log. Completed only when the salesperson closes it with what happened — never from opening a link. */
export async function saveMeeting(a: Actor, b: { leadId: string; kind: "meeting" | "demo"; platform: string; purpose: string; at: string; minutes?: number; link?: string; note?: string }) {
  if (!MEETING_PLATFORMS.some((p) => p.key === b.platform)) throw new S360Error("Pick the platform");
  if (b.link && !/^https:\/\/[^\s]+$/.test(b.link)) throw new S360Error("The meeting link must start with https://");
  if (b.link && /password|pwd=/i.test(b.link) && b.platform === "anydesk") throw new S360Error("Do not save remote-access passwords");
  const purpose = MEETING_PURPOSES.find((p) => p.key === b.purpose)?.label ?? "Meeting";
  const { scheduleEvent } = await import("@/server/sales360/calendar");
  const id = await scheduleEvent(a, { leadId: b.leadId, kind: b.kind, title: `${purpose} — ${MEETING_PLATFORMS.find((p) => p.key === b.platform)!.label}`, startsAt: new Date(b.at), minutes: b.minutes ?? 30, note: b.note });
  const db = await getDb();
  await db.update(schema.crmEvents).set({ platform: b.platform, purpose: b.purpose, link: b.link || null }).where(eq(schema.crmEvents.id, id));
  if (b.kind === "demo") { const l = await core.leadFor(a, b.leadId); if (!["completed"].includes(l.demoStatus)) await setDemo(a, b.leadId, "scheduled", []); }
  return id;
}
export async function closeMeeting(a: Actor, id: string, b: { status: string; startedAt?: string; endedAt?: string; feedback?: string; features?: string[]; nextAction?: string }) {
  const db = await getDb();
  const [e] = await db.select().from(schema.crmEvents).where(eq(schema.crmEvents.id, id));
  if (!e || (e.userId !== a.userId && !isMgr(a))) throw new S360Error("Meeting not found", "not_found");
  const ok = ["done", "cancelled", "rescheduled", "no_customer", "no_staff"];
  if (!ok.includes(b.status)) throw new S360Error("Pick what happened");
  const st = b.startedAt ? new Date(b.startedAt) : null, en = b.endedAt ? new Date(b.endedAt) : null;
  if (st && en && en <= st) throw new S360Error("End time must be after the start");
  const feats = (b.features ?? []).filter((f) => (DEMO_FEATURES as readonly string[]).includes(f));
  await db.update(schema.crmEvents).set({ status: b.status, actualStartAt: st, actualEndAt: en, feedback: [b.feedback, b.nextAction && `Next: ${b.nextAction}`].filter(Boolean).join(" · ").slice(0, 1000) || null, demoFeatures: feats, updatedAt: new Date() }).where(eq(schema.crmEvents.id, id));
  if (e.leadId) {
    const { addActivity } = await import("@/server/crm/leads");
    const label = { done: "completed", cancelled: "cancelled", rescheduled: "to be rescheduled", no_customer: "customer did not join", no_staff: "employee did not join" }[b.status];
    await addActivity(e.leadId, "note", `${e.title} — ${label}${st && en ? ` (${Math.round((en.getTime() - st.getTime()) / 60_000)} min, reported)` : ""}${b.feedback ? ` — ${b.feedback}` : ""}`, a.userId, { event: id, status: b.status });
    if (e.kind === "demo") await setDemo(a, e.leadId, b.status === "done" ? "completed" : b.status === "rescheduled" || b.status === "no_customer" ? "reschedule" : "pending", feats);
  }
}
export async function meetings(a: Actor, f: { status?: string; userId?: string }, now = new Date()) {
  const db = await getDb();
  const E = schema.crmEvents, L = schema.crmLeads;
  const who = isMgr(a) ? (f.userId ? eq(E.userId, f.userId) : undefined) : eq(E.userId, a.userId);
  const w = f.status === "missed" ? and(eq(E.status, "planned"), sql`coalesce(${E.endsAt}, ${E.startsAt}) < ${new Date(now.getTime() - 30 * 60_000)}`)
    : f.status === "upcoming" ? and(eq(E.status, "planned"), sql`${E.startsAt} >= ${new Date(now.getTime() - 30 * 60_000)}`)
      : f.status ? eq(E.status, f.status) : undefined;
  const rows = await db.select({ e: E, lead: L.name, company: L.company, no: L.leadNo }).from(E).leftJoin(L, eq(L.id, E.leadId))
    .where(and(who, inArray(E.kind, ["meeting", "demo", "visit"]), w)).orderBy(f.status === "upcoming" ? asc(E.startsAt) : desc(E.startsAt)).limit(300);
  const names = await core.namesOf(rows.map((r) => r.e.userId));
  return rows.map((r) => ({ ...r.e, lead: r.company || r.lead, leadNo: r.no, user: names.get(r.e.userId) ?? "—" }));
}

/** Lead list for the app (server-side paging, Sales360 filters + app filters). */
export async function appLeads(a: Actor, f: core.LeadFilter & { x?: string; period?: string; from?: string; to?: string }, page = 1, now = new Date()) {
  const db = await getDb();
  const L = schema.crmLeads;
  const st = a.s360 === "executive" ? await core.s360Settings() : null;
  const { appFilterWhere } = await import("./control");
  const { periodRange } = await import("@/lib/crm-app");
  const per = f.period ? periodRange(f.period, now, f.from, f.to) : undefined;
  const where = and(core.leadWhere(a, { ...f, from: undefined, to: undefined }, now, { teamVisible: !!st?.teamVisible }), appFilterWhere(f.x, now, per));
  const size = 40;
  const p = Math.max(1, Math.min(2500, Math.floor(page)));
  const order = f.sort === "score" ? [desc(L.score), desc(L.createdAt)] : f.sort === "followup" ? [sql`${L.nextFollowUpAt} asc nulls last`] : [desc(L.createdAt)];
  const [rows, [{ n }]] = await Promise.all([
    db.select().from(L).where(and(SHOWN, where)).orderBy(...order).limit(size).offset((p - 1) * size),
    db.select({ n: sql<number>`count(*)::int` }).from(L).where(and(SHOWN, where)),
  ]);
  const names = await core.namesOf(rows.map((r) => r.assignedTo));
  return {
    total: Number(n), page: p, pages: Math.max(1, Math.ceil(Number(n) / size)),
    rows: rows.map((l) => ({
      id: l.id, no: l.leadNo, name: l.name, company: l.company, mobile: l.mobile, city: l.city, source: l.source, campaign: l.campaign, stage: l.stage, stageLabel: stageLabel(l.stage),
      quality: l.quality, score: l.score, owner: l.assignedTo ? names.get(l.assignedTo) ?? "—" : null, ownerId: l.assignedTo, msgs: l.waSteps, calls: l.callAttempts,
      next: l.nextFollowUpAt, overdue: !!l.nextFollowUpAt && l.nextFollowUpAt <= now, unread: l.waUnread, untouched: !!l.assignedTo && !l.firstContactAt, createdAt: l.createdAt,
      monthly: l.monthlyShipments, lastNote: l.lastNote, demo: l.demoStatus,
      tel: l.mobile ? telLink(l.mobile) : "", wa: l.mobile ? waLink(l.mobile, "") : "",
    })),
  };
}

/** Start My Work (§35): the next lead to work, in this order: unanswered replies, overdue follow-ups, callbacks, hot, new, promises, onboarding. */
export async function nextWork(a: Actor, skip: string[] = [], now = new Date()) {
  const db = await getDb();
  const L = schema.crmLeads;
  const mine = eq(L.assignedTo, a.userId);
  const open = sql`${L.stage} in ('new','potential','follow_up','interested','recharge_pending')`;
  const bucket = sql<number>`case
    when ${L.waUnread} > 0 then 1
    when ${L.nextFollowUpAt} <= ${now} and coalesce(${L.lastCallOutcome}, '') <> 'callback' then 2
    when ${L.nextFollowUpAt} <= ${new Date(now.getTime() + 15 * 60_000)} and ${L.lastCallOutcome} = 'callback' then 3
    when ${L.quality} = 'hot' and (${L.nextFollowUpAt} is null or ${L.nextFollowUpAt} <= ${now}) then 4
    when ${L.firstContactAt} is null then 5
    when exists (select 1 from crm_commitments c where c.lead_id = ${L.id} and c.status = 'open' and c.due_at <= ${new Date(now.getTime() + 3600_000)}) then 6
    when ${L.cadenceNextAt} is not null and ${L.cadenceNextAt} <= ${now} then 6
    when ${L.orgId} is not null and ${L.stage} in ('interested','recharge_pending') and (${L.nextFollowUpAt} is null or ${L.nextFollowUpAt} <= ${now}) then 7
    else 9 end`;
  const rows = await db.select({ id: L.id, bucket }).from(L).where(and(SHOWN, mine, open, sql`${bucket} < 9`, skip.length ? sql`${L.id} not in (${sql.join(skip.slice(0, 200).map((s) => sql`${s}`), sql`, `)})` : undefined))
    .orderBy(asc(bucket), sql`${L.nextFollowUpAt} asc nulls last`, desc(L.score), asc(L.createdAt)).limit(1);
  const [counts] = await db.select({
    total: sql<number>`count(*) filter (where ${bucket} < 9)::int`,
    replies: sql<number>`count(*) filter (where ${bucket} = 1)::int`, overdue: sql<number>`count(*) filter (where ${bucket} = 2)::int`, callbacks: sql<number>`count(*) filter (where ${bucket} = 3)::int`,
    hot: sql<number>`count(*) filter (where ${bucket} = 4)::int`, fresh: sql<number>`count(*) filter (where ${bucket} = 5)::int`, promises: sql<number>`count(*) filter (where ${bucket} = 6)::int`, onboarding: sql<number>`count(*) filter (where ${bucket} = 7)::int`,
  }).from(L).where(and(SHOWN, mine, open));
  const REASON: Record<number, string> = { 1: "Customer replied — answer first", 2: "Follow-up overdue", 3: "Customer asked for a callback", 4: "Hot lead", 5: "New lead — first contact", 6: "Promise / contact plan step due", 7: "Help with onboarding" };
  const r = rows[0];
  return { leadId: r?.id ?? null, reason: r ? REASON[Number(r.bucket)] : null, counts: Object.fromEntries(Object.entries(counts).map(([k, v]) => [k, Number(v)])) };
}

export async function addNoteApp(a: Actor, leadId: string, body: string, voice = false) {
  await core.addNote(a, leadId, voice ? `🎙️ ${body}` : body);
}
void newId;
