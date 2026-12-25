import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, parseJson } from "@/server/http";
import { apiActor } from "@/server/sales360/actor";
import * as s360 from "@/server/sales360/core";
import * as meta from "@/server/sales360/meta";
import * as inbox from "@/server/sales360/inbox";
import * as auto from "@/server/sales360/automation";
import * as cal from "@/server/sales360/calendar";
import * as quotes from "@/server/sales360/quotes";
import * as tgt from "@/server/sales360/targets";
import * as ret from "@/server/sales360/retention";
import { fromIstInput } from "@/lib/crm";
import { callListLabel } from "@/lib/sales360-calls";
import { isQuality, presetTime, stageLabel } from "@/lib/sales360";

const id = z.string().min(1).max(40);
const str = (max: number) => z.string().max(max).optional().default("");
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("assign"), id, to: str(40), mode: z.enum(["manual", "round_robin", "smart"]).default("manual"), reason: str(300) }),
  z.object({ op: z.literal("bulk_assign"), ids: z.array(id).min(1).max(200), to: str(40), mode: z.enum(["manual", "round_robin", "smart"]).default("manual"), reason: str(300) }),
  z.object({ op: z.literal("bulk_stage"), ids: z.array(id).min(1).max(200), stage: z.string().max(20), lostReason: str(40) }),
  z.object({ op: z.literal("stage"), id, stage: z.string().max(20), lostReason: str(40), note: str(1000), next: z.boolean().optional() }),
  z.object({ op: z.literal("quality"), id, quality: z.string().max(20) }),
  z.object({ op: z.literal("call"), id, outcome: z.string().max(30), note: str(2000), preset: str(20), at: str(20), next: z.boolean().optional(), stage: str(20), closeReason: str(40) }),
  z.object({ op: z.literal("note"), id, body: z.string().min(1).max(2000) }),
  z.object({ op: z.literal("followup"), id, preset: str(20), at: str(20), note: str(1000) }),
  z.object({ op: z.literal("wa_opened"), id, step: z.coerce.number().int().min(1).max(5).optional() }),
  z.object({ op: z.literal("cadence"), messages: z.array(z.object({ text: z.string().min(1).max(1000), afterHours: z.coerce.number() })).length(5), calls: z.array(z.object({ afterHours: z.coerce.number() })).length(5) }),
  z.object({ op: z.literal("profile"), id, name: z.string().min(1).max(120), mobile: str(20), email: str(120), company: str(120), city: str(80), salesChannel: str(120), segment: str(10), codNeed: str(10), interest: str(300), volume: str(80), monthlyOrders: str(12), dailyOrders: str(12), businessType: z.string().max(20).optional(), sellChannel: z.string().max(20).optional() }),
  z.object({ op: z.literal("next"), id: str(40) }),
  z.object({ op: z.literal("settings"), assignMode: z.enum(["manual", "round_robin", "smart"]), slaMinutes: z.coerce.number().int(), slaReassign: z.boolean().optional().default(false), teamVisible: z.boolean().optional().default(false),
    rules: z.object({ people: z.array(z.object({ userId: id, share: z.coerce.number(), dailyCap: z.coerce.number().nullable().optional() })).max(100),
      routes: z.array(z.object({ field: z.enum(["business", "source", "ship"]), value: z.string().max(40), to: z.array(id).max(50) })).max(20) }).optional() }),
  z.object({ op: z.literal("meta_mapping"), mapping: z.record(z.string().max(80), z.string().max(30)) }),
  z.object({ op: z.literal("meta_sync") }),
  z.object({ op: z.literal("retention_task"), orgId: id }),
  z.object({ op: z.literal("retention_bulk"), bucket: z.enum(["new", "recharge", "inactive", "dormant"]) }),
  z.object({ op: z.literal("event"), leadId: str(40), kind: z.string().max(20), title: str(120), at: z.string().max(20), minutes: z.coerce.number().int().optional(), userId: str(40), note: str(1000) }),
  z.object({ op: z.literal("event_status"), id, status: z.enum(["done", "cancelled"]) }),
  z.object({ op: z.literal("quote_create"), id, plan: z.string().max(10), origin: z.string().max(6), adjBps: z.coerce.number().int(), coverPct: z.coerce.number().optional(), note: str(1000) }),
  z.object({ op: z.literal("quote_decide"), id, approve: z.boolean(), reason: str(300) }),
  z.object({ op: z.literal("quote_send"), id, via: z.enum(["whatsapp_business", "shared"]) }),
  z.object({ op: z.literal("quote_close"), id, outcome: z.enum(["accepted", "lost", "withdrawn"]), lostReason: str(40) }),
  z.object({ op: z.literal("quote_rules"), execMaxBps: z.coerce.number(), mgrMaxBps: z.coerce.number(), floorBps: z.coerce.number(), validDays: z.coerce.number() }),
  z.object({ op: z.literal("targets"), month: z.string().max(7), userId: str(40), clear: z.boolean().optional(), callsPerDay: z.coerce.number().optional(), qualified: z.coerce.number().optional(), conversions: z.coerce.number().optional(), rechargeRupees: z.coerce.number().optional() }),
  z.object({ op: z.literal("wa_template"), id, template: z.string().min(1).max(512), mediaUrl: str(1000) }),
  z.object({ op: z.literal("wa_text"), id, text: str(4096), mediaType: z.enum(["", "image", "video"]).optional().default(""), mediaUrl: str(1000) }),
  z.object({ op: z.literal("automation"), enabled: z.boolean(), rules: z.array(z.record(z.string(), z.unknown())).max(10),
    intro: z.object({ enabled: z.boolean(), template: z.string().max(512), b2bTemplate: z.string().max(512) }).optional() }),
  z.object({ op: z.literal("meta_retry") }),
  z.object({ op: z.literal("rep_manager"), userId: id, on: z.boolean() }),
  z.object({ op: z.literal("rep_auto"), userId: id, on: z.boolean() }),
  z.object({ op: z.literal("wa_typing"), id }),
  z.object({ op: z.literal("ai_suggest"), id }),
  z.object({ op: z.literal("ai_send"), id, draftId: id, text: z.string().min(1).max(4096) }),
  z.object({ op: z.literal("ai_apply"), id, draftId: id }),
  z.object({ op: z.literal("ai_dismiss"), id, draftId: id }),
  z.object({ op: z.literal("ai_settings"), mode: z.enum(["off", "draft", "auto"]), persona: z.string().max(30), knowledge: z.string().max(8000) }),
]);

/** When: a quick preset (30 min, tomorrow 11 AM …) or a typed IST date-time; empty = none. */
function when(preset: string, at: string): Date | null | "bad" {
  if (preset) return presetTime(preset) ?? "bad";
  if (at) return fromIstInput(at) ?? "bad";
  return null;
}

/** Sales360 actions. Every rule (who may see / change what) is enforced in server/sales360/core.ts. */
export async function POST(req: Request) {
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const a = await apiActor();
  if (!a) return apiError(403, "forbidden", "You don't have access to Sales360");
  const b = p.data;
  try {
    switch (b.op) {
      case "assign": {
        const r = await s360.assignLead(a, b.id, b.to || null, { mode: b.mode, reason: b.reason });
        return NextResponse.json({ ok: true, message: r.changed ? (r.to ? "Lead assigned" : "Lead unassigned") : "No change" });
      }
      case "bulk_assign": {
        const n = await s360.bulkAssign(a, b.ids, b.to || null, b.mode, b.reason);
        return NextResponse.json({ ok: true, message: `${n} lead(s) assigned` });
      }
      case "bulk_stage": {
        if (!s360.isMgr(a)) return apiError(403, "forbidden", "Only the owner or a sales manager can change many leads at once");
        let n = 0;
        for (const lid of b.ids) await s360.noStepBack(a, lid, b.stage);
        for (const lid of b.ids) if (await s360.setStage(a, lid, b.stage, b.lostReason || null)) n++;
        return NextResponse.json({ ok: true, message: `${n} lead(s) moved` });
      }
      case "stage": {
        await s360.noStepBack(a, b.id, b.stage);
        const moved = await s360.setStage(a, b.id, b.stage, b.lostReason || null, b.note || null);
        return NextResponse.json({ ok: true, message: moved ? `Moved to ${stageLabel(b.stage)}` : "No change", nextId: b.next ? await s360.nextLeadId(a, b.id) : null });
      }
      case "quality": {
        if (!isQuality(b.quality)) return apiError(422, "validation_error", "Unknown quality");
        await s360.setQuality(a, b.id, b.quality);
        return NextResponse.json({ ok: true, message: "Quality saved" });
      }
      case "call": {
        const at = when(b.preset, b.at);
        if (at === "bad") return apiError(422, "validation_error", "Pick a valid follow-up time");
        if (b.stage && b.outcome !== "callback") await s360.noStepBack(a, b.id, b.stage);
        const r = await s360.logCall(a, b.id, b.outcome as Parameters<typeof s360.logCall>[2], b.note || null, at, new Date(), { stage: b.stage || null, closeReason: b.closeReason || null, strict: true });
        const next = b.next ? await s360.nextLeadId(a, b.id) : null;
        return NextResponse.json({ ok: true, message: r.stage === "closed" ? "Call saved · lead closed" : `Call saved · ${stageLabel(r.stage)} → ${callListLabel(r.list)}`, stage: r.stage, nextId: next });
      }
      case "note": {
        await s360.addNote(a, b.id, b.body);
        return NextResponse.json({ ok: true, message: "Note added" });
      }
      case "followup": {
        const at = when(b.preset, b.at);
        if (at === "bad") return apiError(422, "validation_error", "Pick a valid follow-up time");
        await s360.setFollowUp(a, b.id, at, b.note || null);
        return NextResponse.json({ ok: true, message: at ? "Follow-up scheduled" : "Follow-up cleared" });
      }
      case "wa_opened": {
        const counted = await s360.markWhatsAppOpened(a, b.id, b.step ?? null);
        return NextResponse.json({ ok: true, message: counted ? `Message ${b.step}/5 marked as sent` : "Logged" });
      }
      case "cadence": {
        await s360.saveCadence(a, { messages: b.messages, calls: b.calls });
        return NextResponse.json({ ok: true, message: "Contact plan saved — every lead's next step is updated" });
      }
      case "profile": {
        await s360.updateProfile(a, b.id, b);
        return NextResponse.json({ ok: true, message: "Details saved" });
      }
      case "next": {
        return NextResponse.json({ ok: true, nextId: await s360.nextLeadId(a, b.id || undefined) });
      }
      case "settings": {
        await s360.saveS360Settings(a, { assignMode: b.assignMode, slaMinutes: b.slaMinutes, slaReassign: b.slaReassign, teamVisible: b.teamVisible,
          rules: b.rules ? { people: b.rules.people.map((p) => ({ userId: p.userId, share: p.share, dailyCap: p.dailyCap ?? null })), routes: b.rules.routes } : undefined });
        return NextResponse.json({ ok: true, message: "Settings saved" });
      }
      case "meta_mapping": {
        const n = await meta.saveMapping(a, b.mapping);
        return NextResponse.json({ ok: true, message: `Field mapping saved (${n} change(s) from the built-in guess). New leads use it at once.` });
      }
      case "wa_template":
      case "wa_text": {
        const r = await inbox.sendFromInbox(a, b.id, b.op === "wa_template" ? { template: b.template, mediaUrl: b.mediaUrl } : { text: b.text, mediaType: b.mediaType, mediaUrl: b.mediaUrl });
        return r.ok ? NextResponse.json({ ok: true, message: r.message }) : apiError(422, "validation_error", r.message);
      }
      case "automation": {
        const v = await auto.saveAutomation(a, { enabled: b.enabled, rules: b.rules }, b.intro);
        return NextResponse.json({ ok: true, message: v.enabled ? `Automation saved and ON (${v.rules.filter((r) => r.active).length} rule(s) active)` : "Automation saved — it is OFF, nothing is sent" });
      }
      case "event": {
        const at = fromIstInput(b.at);
        if (!at) return apiError(422, "validation_error", "Pick the date and time");
        await cal.scheduleEvent(a, { leadId: b.leadId || null, kind: b.kind, title: b.title, startsAt: at, minutes: b.minutes, userId: b.userId || null, note: b.note });
        return NextResponse.json({ ok: true, message: "Scheduled — a reminder email goes 30 minutes before" });
      }
      case "event_status": {
        await cal.setEventStatus(a, b.id, b.status);
        return NextResponse.json({ ok: true, message: b.status === "done" ? "Marked done" : "Cancelled" });
      }
      case "quote_create": {
        const r = await quotes.createQuotation(a, b.id, { plan: b.plan, origin: b.origin, adjBps: b.adjBps, coverPct: b.coverPct, note: b.note });
        return NextResponse.json({ ok: true, message: r.needsApproval ? `Quotation ${r.number} made — the discount is above your limit, so it waits for the owner's approval` : `Quotation ${r.number} ready — share it with the client` });
      }
      case "quote_decide": {
        await quotes.decideQuotation(a, b.id, b.approve, b.reason);
        return NextResponse.json({ ok: true, message: b.approve ? "Approved — the rate page is ready to send" : "Declined" });
      }
      case "quote_send": {
        await quotes.sendQuotation(a, b.id, b.via);
        return NextResponse.json({ ok: true, message: b.via === "whatsapp_business" ? "Sent on WhatsApp" : "Marked as sent" });
      }
      case "quote_close": {
        await quotes.closeQuotation(a, b.id, b.outcome, b.lostReason);
        return NextResponse.json({ ok: true, message: b.outcome === "accepted" ? "Accepted 🎉 — next: send the sign-up link" : b.outcome === "lost" ? "Marked rejected" : "Withdrawn — the rate page no longer opens" });
      }
      case "quote_rules": {
        await quotes.saveQuoteSettings(a, b);
        return NextResponse.json({ ok: true, message: "Discount limits saved" });
      }
      case "targets": {
        await tgt.setTargets(a, b.month, b.userId || null, b.clear ? "clear" : { callsPerDay: b.callsPerDay, qualified: b.qualified, conversions: b.conversions, rechargePaise: Math.round((b.rechargeRupees ?? 0) * 100) });
        return NextResponse.json({ ok: true, message: b.clear ? "Personal targets removed — the team default applies" : "Targets saved" });
      }
      case "retention_task": {
        const r = await ret.retentionTask(a, b.orgId);
        return NextResponse.json({ ok: true, message: r.created ? "Call added to the calendar for tomorrow 11 AM" : "Already on the calendar" });
      }
      case "retention_bulk": {
        const n = await ret.retentionBulk(a, b.bucket);
        return NextResponse.json({ ok: true, message: `${n} call(s) added to the owners' calendars for tomorrow 11 AM` });
      }
      case "meta_sync": {
        await meta.syncNow(a);
        return NextResponse.json({ ok: true, message: "Checking Meta for new leads now — they appear within a minute" });
      }
      case "meta_retry": {
        const n = await meta.retryFailedLeads(a);
        return NextResponse.json({ ok: true, message: n ? `${n} lead(s) sent again` : "Nothing failed" });
      }
      case "rep_manager": {
        await s360.setRepManager(a, b.userId, b.on);
        return NextResponse.json({ ok: true, message: b.on ? "Now a sales manager" : "No longer a sales manager" });
      }
      case "rep_auto": {
        await s360.setRepAuto(a, b.userId, b.on);
        return NextResponse.json({ ok: true, message: b.on ? "Gets new leads automatically" : "Automatic leads off" });
      }
      case "wa_typing": {
        // staff are typing in the WhatsApp chat: the customer sees "typing…"
        if (a.s360 === "finance") return apiError(403, "forbidden", "Finance cannot message leads");
        const l = await s360.leadFor(a, b.id);
        const { typingForLead } = await import("@/server/crm/whatsapp");
        return NextResponse.json({ ok: true, message: (await typingForLead(l)).shown ? "Typing shown" : "Typing not shown" });
      }
      case "ai_suggest": {
        if (a.s360 === "finance") return apiError(403, "forbidden", "Finance cannot message leads");
        const l = await s360.leadFor(a, b.id);
        const { draftForLead } = await import("@/server/sales-ai/agent");
        const r = await draftForLead(l.id, { force: true });
        return r.ok ? NextResponse.json({ ok: true, message: "New AI suggestion ready" }) : apiError(422, "validation_error", r.skipped);
      }
      case "ai_send": {
        const { latestDraft, setDraftStatus } = await import("@/server/sales-ai/agent");
        const l = await s360.leadFor(a, b.id);
        const d = await latestDraft(l.id);
        if (!d || d.id !== b.draftId) return apiError(409, "conflict", "A newer AI suggestion exists — refresh the page");
        const r = await inbox.sendFromInbox(a, l.id, { text: b.text });
        if (!r.ok) return apiError(422, "validation_error", r.message);
        await setDraftStatus(l.id, d.id, "sent", { sentBy: a.userId, edited: b.text.trim() !== d.meta.reply.trim() });
        return NextResponse.json({ ok: true, message: r.message });
      }
      case "ai_apply": {
        if (a.s360 === "finance") return apiError(403, "forbidden", "Finance cannot change leads");
        const { applyDraft } = await import("@/server/sales-ai/apply");
        const done = await applyDraft(a, b.id, b.draftId);
        return NextResponse.json({ ok: true, message: done.length ? `Applied: ${done.join(" · ")}` : "Nothing to change" });
      }
      case "ai_dismiss": {
        const { setDraftStatus } = await import("@/server/sales-ai/agent");
        const l = await s360.leadFor(a, b.id);
        await setDraftStatus(l.id, b.draftId, "dismissed", { dismissedBy: a.userId });
        return NextResponse.json({ ok: true, message: "Suggestion dismissed" });
      }
      case "ai_settings": {
        if (!s360.isMgr(a)) return apiError(403, "forbidden", "Only the owner or a sales manager can change the AI salesman");
        const { saveSalesAiSettings } = await import("@/server/sales-ai/agent");
        const v = await saveSalesAiSettings({ mode: b.mode, persona: b.persona, knowledge: b.knowledge }, a.userId);
        return NextResponse.json({ ok: true, message: v.mode === "off" ? "AI salesman is OFF" : v.mode === "auto" ? `AI salesman AUTOMATIC for new leads as “${v.persona}”` : `AI salesman ON in training mode as “${v.persona}”` });
      }
    }
  } catch (e) {
    if (e instanceof Error && e.name === "SalesAiError") return apiError(422, "validation_error", e.message);
    if (e instanceof s360.S360Error) return apiError(e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : e.code === "conflict" ? 409 : 422, e.code, e.message);
    throw e;
  }
}
