import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/server/audit";
import { apiStaff } from "@/server/auth/session";
import { addActivity, canSee, createLead, crmStaff, getLead, isManager, quickMessages } from "@/server/crm/leads";
import { getDb, schema } from "@/server/db/client";
import { apiError, parseJson } from "@/server/http";
import { CONNECTED_OUTCOMES, LEAD_SOURCES, MAX_CALL_ATTEMPTS, QUICK_MESSAGES_SETTING, STATUS_LABEL, callOutcome, fromIstInput, isLeadStatus, istShort, leadPriority, nextAttemptAt, normMobile } from "@/lib/crm";
import { AUTO_REPLY_SETTING, type CrmWaMedia, MEDIA_SETTING, sendSession, sendTemplate } from "@/server/crm/whatsapp";
import { getSetting } from "@/server/quotes/service";

const str = (max: number) => z.string().max(max).optional().default("");
const Body = z.discriminatedUnion("op", [
  z.object({ op: z.literal("create"), name: z.string().min(1).max(120), mobile: str(20), email: str(120), city: str(80), company: str(120), source: str(20), interest: str(300), volume: str(80), preferredTime: str(120), followUp: str(20), note: str(2000), assignedTo: str(40) }),
  z.object({ op: z.literal("update"), id: z.string().max(40), name: z.string().min(1).max(120), mobile: str(20), email: str(120), city: str(80), company: str(120), interest: str(300), volume: str(80), currentCourier: str(120), preferredTime: str(120) }),
  z.object({ op: z.literal("status"), id: z.string().max(40), status: z.string().max(20), note: str(2000) }),
  z.object({ op: z.literal("assign"), id: z.string().max(40), assignedTo: str(40) }),
  z.object({ op: z.literal("followup"), id: z.string().max(40), at: str(20), preferredTime: str(120), note: str(2000) }),
  z.object({ op: z.literal("log"), id: z.string().max(40), kind: z.enum(["note", "call", "whatsapp"]), outcome: str(20), body: str(2000), followUp: str(20) }),
  z.object({ op: z.literal("delete"), id: z.string().max(40) }),
  z.object({ op: z.literal("wa_open"), id: z.string().max(40), template: str(20) }),
  z.object({ op: z.literal("wa_template"), id: z.string().max(40), template: z.string().min(1).max(512), mediaUrl: str(1000) }),
  z.object({ op: z.literal("wa_text"), id: z.string().max(40), text: str(4096), mediaType: z.enum(["", "image", "video"]).optional().default(""), mediaUrl: str(1000) }),
  z.object({ op: z.literal("wa_media"), template: z.string().min(1).max(512), url: str(1000) }),
  z.object({ op: z.literal("temp"), id: z.string().max(40), temperature: z.enum(["hot", "potential", "cold", ""]) }),
  z.object({ op: z.literal("connected"), id: z.string().max(40), note: str(1000) }),
  z.object({ op: z.literal("auto_reply_save"), enabled: z.boolean(), openText: str(4000), closedText: str(4000) }),
  z.object({ op: z.literal("auto_intro_save"), enabled: z.boolean(), template: str(512), b2bTemplate: str(512) }),
  z.object({ op: z.literal("messages_save"), messages: z.array(z.object({ key: z.string().max(40), label: z.string().trim().min(1).max(60), text: z.string().max(1000) })).max(20) }),
]);

/** Admin → CRM Leads. crm.read works the caller's own leads; crm.manage works every lead and assigns them. */
export async function POST(req: Request) {
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const s = await apiStaff("crm.read");
  if (!s) return apiError(403, "forbidden", "You don't have access to CRM Leads");
  const b = p.data;
  const db = await getDb();
  const L = schema.crmLeads;
  const okStaff = async (id: string) => !id || (await crmStaff()).some((u) => u.id === id);

  if (b.op === "create") {
    if (b.mobile && !/^\+?[\d\s-]{8,16}$/.test(b.mobile)) return apiError(422, "validation_error", "Enter a valid mobile number");
    const assignedTo = isManager(s) ? b.assignedTo : s.userId; // staff's own leads are theirs
    if (!(await okStaff(assignedTo))) return apiError(422, "validation_error", "Pick a staff member with CRM access");
    const at = b.followUp ? fromIstInput(b.followUp) : null;
    const r = await createLead({ name: b.name, mobile: b.mobile || null, email: b.email, city: b.city, company: b.company, source: (LEAD_SOURCES as readonly string[]).includes(b.source) ? b.source : "manual", interest: b.interest, volume: b.volume, preferredTime: b.preferredTime, nextFollowUpAt: at, note: b.note, assignedTo: assignedTo || null }, s.userId);
    if (r.existing) return apiError(409, "conflict", `This mobile is already an open lead — open it: /admin/crm/${r.id}/`);
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "crm.lead_created", targetType: "crm_lead", targetId: r.id, details: {} });
    return NextResponse.json({ ok: true, id: r.id, message: "Lead added" });
  }

  if (b.op === "auto_reply_save") {
    if (!isManager(s)) return apiError(403, "forbidden", "Only the owner / a CRM manager can change this");
    const value = { enabled: b.enabled, openText: b.openText.trim(), closedText: b.closedText.trim() };
    await db.insert(schema.pricingSettings).values({ key: AUTO_REPLY_SETTING, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "crm.auto_reply", targetType: "setting", targetId: AUTO_REPLY_SETTING, details: { enabled: b.enabled } });
    return NextResponse.json({ ok: true, message: b.enabled ? "WhatsApp auto reply is ON" : "WhatsApp auto reply is OFF" });
  }
  if (b.op === "auto_intro_save") {
    if (!isManager(s)) return apiError(403, "forbidden", "Only the owner / a CRM manager can change this");
    if (b.enabled && !b.template.trim()) return apiError(422, "validation_error", "Pick the intro template first");
    const value = { enabled: b.enabled, template: b.template.trim(), b2bTemplate: b.b2bTemplate.trim() };
    await db.insert(schema.pricingSettings).values({ key: "crm_auto_intro", value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "crm.auto_intro", targetType: "setting", targetId: "crm_auto_intro", details: value });
    return NextResponse.json({ ok: true, message: b.enabled ? "Automatic first WhatsApp is ON for new ad leads" : "Automatic first WhatsApp is OFF" });
  }
  if (b.op === "messages_save") {
    if (!isManager(s)) return apiError(403, "forbidden", "Only the owner / a CRM manager can change the messages");
    const value = b.messages.map((m, i) => ({ key: m.key.replace(/[^a-z0-9_-]/gi, "").slice(0, 40) || `m${i + 1}`, label: m.label, text: m.text }));
    if (!value.length) return apiError(422, "validation_error", "Keep at least one message");
    await db.insert(schema.pricingSettings).values({ key: QUICK_MESSAGES_SETTING, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "crm.quick_messages", targetType: "setting", targetId: QUICK_MESSAGES_SETTING, details: { count: value.length } });
    return NextResponse.json({ ok: true, message: "Messages saved — everyone sees them at once" });
  }

  if (b.op === "wa_media") {
    if (!isManager(s)) return apiError(403, "forbidden", "Only the owner / a CRM manager can change WhatsApp settings");
    const url = b.url.trim();
    if (url && !/^https:\/\/\S+$/i.test(url)) return apiError(422, "validation_error", "The link must start with https://");
    const cur = (await getSetting<CrmWaMedia>(MEDIA_SETTING, {})).value;
    const value: CrmWaMedia = { ...cur };
    if (url) value[b.template] = { url }; else delete value[b.template];
    await db.insert(schema.pricingSettings).values({ key: MEDIA_SETTING, value }).onConflictDoUpdate({ target: schema.pricingSettings.key, set: { value, updatedAt: new Date() } });
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "crm.wa_media", targetType: "setting", targetId: MEDIA_SETTING, details: { template: b.template, url } });
    return NextResponse.json({ ok: true, message: url ? "Photo / video link saved" : "Link removed" });
  }

  const lead = await getLead(b.id);
  if (!lead || !canSee(s, lead)) return apiError(404, "not_found", "Lead not found");

  if (b.op === "delete") {
    // owner / CRM manager only: removes the lead and its timeline for good (test or junk entries)
    if (!isManager(s)) return apiError(403, "forbidden", "Only the owner / a CRM manager can delete leads");
    await db.transaction(async (tx) => {
      await tx.delete(schema.crmActivities).where(eq(schema.crmActivities.leadId, lead.id));
      await tx.delete(L).where(eq(L.id, lead.id));
    });
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "crm.lead_deleted", targetType: "crm_lead", targetId: lead.id, details: { name: lead.name, mobile: lead.mobile, source: lead.source, metaLeadId: lead.metaLeadId } });
    return NextResponse.json({ ok: true, message: "Lead deleted" });
  }

  if (b.op === "wa_template" || b.op === "wa_text") {
    const r = b.op === "wa_template"
      ? await sendTemplate(lead.id, b.template, s.userId, b.mediaUrl || undefined)
      : await sendSession(lead.id, b.text, s.userId, b.mediaType && b.mediaUrl ? { type: b.mediaType, url: b.mediaUrl.trim() } : undefined);
    return r.ok ? NextResponse.json({ ok: true, message: r.message }) : apiError(422, "validation_error", r.message);
  }

  if (b.op === "update") {
    await db.update(L).set({ priority: leadPriority({ volume: b.volume, source: lead.source, answers: lead.answers }) }).where(eq(L.id, lead.id));
    const mobile = b.mobile ? normMobile(b.mobile) : null;
    await db.update(L).set({ name: b.name.trim(), mobile, email: b.email.trim() || null, city: b.city.trim() || null, company: b.company.trim() || null, interest: b.interest.trim() || null, volume: b.volume.trim() || null, currentCourier: b.currentCourier.trim() || null, preferredTime: b.preferredTime.trim() || null, updatedAt: new Date() }).where(eq(L.id, lead.id));
    return NextResponse.json({ ok: true, message: "Details saved" });
  }
  if (b.op === "status") {
    if (!isLeadStatus(b.status)) return apiError(422, "validation_error", "Unknown status");
    if (b.status === lead.status && !b.note) return NextResponse.json({ ok: true, message: "No change" });
    const closed = ["signed_up", "not_interested", "lost"].includes(b.status);
    await db.update(L).set({ status: b.status, ...(closed ? { nextFollowUpAt: null } : {}), updatedAt: new Date() }).where(eq(L.id, lead.id));
    await addActivity(lead.id, "status", `${STATUS_LABEL[lead.status as keyof typeof STATUS_LABEL] ?? lead.status} → ${STATUS_LABEL[b.status]}${b.note ? ` — ${b.note}` : ""}`, s.userId, { from: lead.status, to: b.status });
    if (b.note) await addActivity(lead.id, "note", b.note, s.userId);
    return NextResponse.json({ ok: true, message: `Status: ${STATUS_LABEL[b.status]}` });
  }
  if (b.op === "assign") {
    if (!isManager(s)) return apiError(403, "forbidden", "Only the owner / a CRM manager can assign leads");
    if (!(await okStaff(b.assignedTo))) return apiError(422, "validation_error", "Pick a staff member with CRM access");
    const name = b.assignedTo ? (await crmStaff()).find((u) => u.id === b.assignedTo)?.name : null;
    await db.update(L).set({ assignedTo: b.assignedTo || null, updatedAt: new Date() }).where(eq(L.id, lead.id));
    await addActivity(lead.id, "assign", name ? `Assigned to ${name}` : "Unassigned", s.userId, { to: b.assignedTo || null });
    await audit({ actorUserId: s.userId, actorKind: "staff", action: "crm.lead_assigned", targetType: "crm_lead", targetId: lead.id, details: { to: b.assignedTo || null } });
    return NextResponse.json({ ok: true, message: name ? `Assigned to ${name}` : "Unassigned" });
  }
  if (b.op === "followup") {
    const at = b.at ? fromIstInput(b.at) : null;
    if (b.at && !at) return apiError(422, "validation_error", "Pick a valid date and time");
    await db.update(L).set({ nextFollowUpAt: at, preferredTime: b.preferredTime.trim() || lead.preferredTime, ...(at && lead.status === "new" ? { status: "follow_up" } : {}), updatedAt: new Date() }).where(eq(L.id, lead.id));
    await addActivity(lead.id, "follow_up", `${at ? `Next follow-up: ${istShort(at)}` : "Follow-up cleared"}${b.preferredTime ? ` · Best time: ${b.preferredTime}` : ""}${b.note ? ` — ${b.note}` : ""}`, s.userId, { at: at?.toISOString() ?? null });
    return NextResponse.json({ ok: true, message: at ? `Follow-up set for ${istShort(at)}` : "Follow-up cleared" });
  }
  if (b.op === "temp") {
    await db.update(L).set({ temperature: b.temperature || null, updatedAt: new Date() }).where(eq(L.id, lead.id));
    await addActivity(lead.id, "note", b.temperature ? `Marked ${b.temperature.toUpperCase()}` : "Hot / Potential / Cold back to automatic", s.userId, { temperature: b.temperature || null });
    return NextResponse.json({ ok: true, message: b.temperature ? `Marked ${b.temperature}` : "Automatic" });
  }
  if (b.op === "connected") {
    // they replied on WhatsApp on the phone (not through the CRM number) or we spoke another way
    await db.update(L).set({ connectedAt: lead.connectedAt ?? new Date(), ...(["new", "contacted"].includes(lead.status) ? { status: "follow_up" } : {}), updatedAt: new Date() }).where(eq(L.id, lead.id));
    await addActivity(lead.id, "whatsapp", `✅ Connected — reply aaya${b.note.trim() ? `: ${b.note.trim()}` : ""}`, s.userId, { connected: true });
    return NextResponse.json({ ok: true, message: "Marked Connected" });
  }
  if (b.op === "log") {
    const oc = b.kind === "call" ? callOutcome(b.outcome) : undefined;
    if (b.kind === "call" && !oc) return apiError(422, "validation_error", "Pick what happened on the call");
    if (b.kind !== "call" && !b.body.trim()) return apiError(422, "validation_error", "Write what happened");
    const label = { note: "", call: `📞 Call — ${oc?.label ?? ""}${b.body.trim() ? ": " : ""}`, whatsapp: "💬 WhatsApp: " }[b.kind];
    // every call is counted: Call 1, 2, 3 …
    const attempt = b.kind === "call" ? lead.callAttempts + 1 : lead.callAttempts;
    const connected = !!oc && CONNECTED_OUTCOMES.includes(oc.key);
    await addActivity(lead.id, b.kind, `${b.kind === "call" ? `📞 Call ${attempt} — ${oc?.label ?? ""}${b.body.trim() ? ": " : ""}` : label}${b.body.trim()}`, s.userId, oc ? { outcome: oc.key, attempt } : {});
    if (b.kind === "call") await db.update(L).set({ callAttempts: attempt, lastCallAt: new Date(), ...(connected && !lead.connectedAt ? { connectedAt: new Date() } : {}) }).where(eq(L.id, lead.id));
    let at = b.followUp ? fromIstInput(b.followUp) : null;
    if (b.followUp && !at) return apiError(422, "validation_error", "Pick a valid date and time");
    // nobody answered: the retry plan (3 h → next day → 2 days → 4 days); after the 5th unanswered call the lead closes
    const unanswered = !!oc && ["no_answer", "busy", "switched_off"].includes(oc.key);
    const giveUp = unanswered && attempt >= MAX_CALL_ATTEMPTS && !lead.connectedAt;
    if (!at && oc && oc.retryDays && !giveUp) at = unanswered ? nextAttemptAt(attempt) : nextAttemptAt(2);
    const closing = (oc && (oc.status === "not_interested" || oc.status === "lost")) || giveUp;
    if (at && !closing) {
      await db.update(L).set({ nextFollowUpAt: at, updatedAt: new Date() }).where(eq(L.id, lead.id));
      await addActivity(lead.id, "follow_up", `Next follow-up: ${istShort(at)}`, s.userId, { at: at.toISOString() });
    }
    const movable = ["new", "contacted", "follow_up"].includes(lead.status);
    const next = lead.status === "signed_up" ? null : giveUp ? "lost" : oc ? (closing ? oc.status : movable ? (at && oc.status === "contacted" ? "follow_up" : oc.status) : null)
      : lead.status === "new" && b.kind !== "note" ? (at ? "follow_up" : "contacted") : null;
    await db.update(L).set({
      ...(next && next !== lead.status ? { status: next } : {}), ...(closing ? { nextFollowUpAt: null } : {}),
      ...(oc ? { lastCallOutcome: oc.key } : {}), updatedAt: new Date(),
    }).where(eq(L.id, lead.id));
    if (next && next !== lead.status) await addActivity(lead.id, "status", `${STATUS_LABEL[lead.status as keyof typeof STATUS_LABEL] ?? lead.status} → ${STATUS_LABEL[next as keyof typeof STATUS_LABEL]} (${giveUp ? `not reachable after ${attempt} calls` : `call: ${oc?.label ?? b.kind}`})`, s.userId, { from: lead.status, to: next, auto: true });
    return NextResponse.json({ ok: true, message: giveUp ? `Closed — no answer on ${attempt} calls` : at && !closing ? `Saved — Call ${attempt + 1} on ${istShort(at)}` : "Saved to the timeline" });
  }
  // wa_open: the WhatsApp chat was opened from the CRM (the message itself is sent from the staff member's WhatsApp)
  const t = (await quickMessages()).find((x) => x.key === b.template);
  await addActivity(lead.id, "whatsapp", `💬 WhatsApp chat opened${t && t.key !== "blank" ? ` — “${t.label}” message` : ""}`, s.userId, { template: b.template });
  // the lead is now "messaged": the next WhatsApp click offers the follow-up message
  await db.update(L).set({ ...(lead.status === "new" ? { status: "contacted" } : {}), firstMessagedAt: lead.firstMessagedAt ?? new Date(), lastWaOutAt: new Date(), updatedAt: new Date() }).where(eq(L.id, lead.id));
  return NextResponse.json({ ok: true, message: "✓ Message bhej diya" });
}
