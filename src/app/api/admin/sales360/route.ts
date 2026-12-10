import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, parseJson } from "@/server/http";
import { apiActor } from "@/server/sales360/actor";
import * as s360 from "@/server/sales360/core";
import * as meta from "@/server/sales360/meta";
import * as inbox from "@/server/sales360/inbox";
import * as auto from "@/server/sales360/automation";
import { fromIstInput } from "@/lib/crm";
import { isQuality, presetTime } from "@/lib/sales360";

const id = z.string().min(1).max(40);
const str = (max: number) => z.string().max(max).optional().default("");
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("assign"), id, to: str(40), mode: z.enum(["manual", "round_robin", "smart"]).default("manual"), reason: str(300) }),
  z.object({ op: z.literal("bulk_assign"), ids: z.array(id).min(1).max(200), to: str(40), mode: z.enum(["manual", "round_robin", "smart"]).default("manual"), reason: str(300) }),
  z.object({ op: z.literal("bulk_stage"), ids: z.array(id).min(1).max(200), stage: z.string().max(20), lostReason: str(40) }),
  z.object({ op: z.literal("stage"), id, stage: z.string().max(20), lostReason: str(40), note: str(1000) }),
  z.object({ op: z.literal("quality"), id, quality: z.string().max(20) }),
  z.object({ op: z.literal("call"), id, outcome: z.string().max(30), note: str(2000), preset: str(20), at: str(20), next: z.boolean().optional() }),
  z.object({ op: z.literal("note"), id, body: z.string().min(1).max(2000) }),
  z.object({ op: z.literal("followup"), id, preset: str(20), at: str(20), note: str(1000) }),
  z.object({ op: z.literal("wa_opened"), id }),
  z.object({ op: z.literal("profile"), id, name: z.string().min(1).max(120), mobile: str(20), email: str(120), company: str(120), city: str(80), salesChannel: str(120), segment: str(10), codNeed: str(10), interest: str(300), volume: str(80), monthlyOrders: str(12), dailyOrders: str(12) }),
  z.object({ op: z.literal("next"), id: str(40) }),
  z.object({ op: z.literal("settings"), assignMode: z.enum(["manual", "round_robin", "smart"]), slaMinutes: z.coerce.number().int(), slaReassign: z.boolean().optional().default(false) }),
  z.object({ op: z.literal("meta_mapping"), mapping: z.record(z.string().max(80), z.string().max(30)) }),
  z.object({ op: z.literal("meta_sync") }),
  z.object({ op: z.literal("wa_template"), id, template: z.string().min(1).max(512), mediaUrl: str(1000) }),
  z.object({ op: z.literal("wa_text"), id, text: str(4096), mediaType: z.enum(["", "image", "video"]).optional().default(""), mediaUrl: str(1000) }),
  z.object({ op: z.literal("automation"), enabled: z.boolean(), rules: z.array(z.record(z.string(), z.unknown())).max(10),
    intro: z.object({ enabled: z.boolean(), template: z.string().max(512), b2bTemplate: z.string().max(512) }).optional() }),
  z.object({ op: z.literal("meta_retry") }),
  z.object({ op: z.literal("rep_manager"), userId: id, on: z.boolean() }),
  z.object({ op: z.literal("rep_auto"), userId: id, on: z.boolean() }),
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
        for (const lid of b.ids) if (await s360.setStage(a, lid, b.stage, b.lostReason || null)) n++;
        return NextResponse.json({ ok: true, message: `${n} lead(s) moved` });
      }
      case "stage": {
        await s360.setStage(a, b.id, b.stage, b.lostReason || null, b.note || null);
        return NextResponse.json({ ok: true, message: "Stage saved" });
      }
      case "quality": {
        if (!isQuality(b.quality)) return apiError(422, "validation_error", "Unknown quality");
        await s360.setQuality(a, b.id, b.quality);
        return NextResponse.json({ ok: true, message: "Quality saved" });
      }
      case "call": {
        const at = when(b.preset, b.at);
        if (at === "bad") return apiError(422, "validation_error", "Pick a valid follow-up time");
        const r = await s360.logCall(a, b.id, b.outcome as Parameters<typeof s360.logCall>[2], b.note || null, at);
        const next = b.next ? await s360.nextLeadId(a, b.id) : null;
        return NextResponse.json({ ok: true, message: `Call saved${r.next ? "" : ""}`, stage: r.stage, nextId: next });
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
        await s360.markWhatsAppOpened(a, b.id);
        return NextResponse.json({ ok: true, message: "Logged" });
      }
      case "profile": {
        await s360.updateProfile(a, b.id, b);
        return NextResponse.json({ ok: true, message: "Details saved" });
      }
      case "next": {
        return NextResponse.json({ ok: true, nextId: await s360.nextLeadId(a, b.id || undefined) });
      }
      case "settings": {
        await s360.saveS360Settings(a, { assignMode: b.assignMode, slaMinutes: b.slaMinutes, slaReassign: b.slaReassign });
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
    }
  } catch (e) {
    if (e instanceof s360.S360Error) return apiError(e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : e.code === "conflict" ? 409 : 422, e.code, e.message);
    throw e;
  }
}
