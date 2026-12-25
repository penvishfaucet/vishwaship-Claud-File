import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, parseJson } from "@/server/http";
import { apiActor } from "@/server/sales360/actor";
import { S360Error, isMgr } from "@/server/sales360/core";
import * as core from "@/server/sales360/core";
import { rateLimit } from "@/server/security/rate-limit";
import { audit } from "@/server/audit";

/**
 * Vishwaship CRM app API (one endpoint, like Sales360). GET ?v=<view> reads, POST {op} writes. Roles are checked on
 * the server for every call (executives: own leads only; managers / owner: team). Same database as the website.
 */
export const dynamic = "force-dynamic";
const noStore = { "cache-control": "no-store" };

function fail(e: unknown) {
  if (e instanceof S360Error) return apiError(e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : e.code === "conflict" ? 409 : 422, e.code, e.message);
  console.error("[crm api]", e);
  return apiError(500, "internal_error", "Something went wrong. Please try again.");
}

export async function GET(req: Request) {
  const a = await apiActor();
  if (!a) return apiError(401, "unauthorized", "Please sign in");
  const u = new URL(req.url);
  const q = Object.fromEntries(u.searchParams) as Record<string, string>;
  try {
    const v = q.v ?? "me";
    let data: unknown;
    switch (v) {
      case "me": {
        const { unreadCount } = await import("@/server/crm-app/notify");
        const { crmAppSettings, ROLE_TITLE } = await import("@/server/crm-app/base");
        const { myPresenceToday } = await import("@/server/crm/presence");
        const s = await crmAppSettings();
        const { getDb, schema } = await import("@/server/db/client");
        const { and, eq } = await import("drizzle-orm");
        const db = await getDb();
        const { istDay } = await import("@/server/crm/presence");
        const [p] = await db.select({ status: schema.staffPresence.workStatus }).from(schema.staffPresence).where(and(eq(schema.staffPresence.userId, a.userId), eq(schema.staffPresence.day, istDay())));
        const [user] = await db.select({ prefs: schema.users.prefs }).from(schema.users).where(eq(schema.users.id, a.userId));
        data = { id: a.userId, name: a.name, role: a.s360, title: ROLE_TITLE[a.s360], admin: isMgr(a), owner: a.s360 === "owner", unread: await unreadCount(a.userId), today: await myPresenceToday(a.userId), status: p?.status ?? null,
          disclosure: s.disclosure, accepted: !!(user?.prefs as Record<string, unknown> | null)?.crmDisclosureAt };
        break;
      }
      case "control": data = await (await import("@/server/crm-app/control")).controlCentre(a, q.period, new Date(), q.from, q.to); break;
      case "team": data = await (await import("@/server/crm-app/presence")).liveTeam(a); break;
      case "attention": data = await (await import("@/server/crm-app/accountability")).attention(a); break;
      case "negligence": data = await (await import("@/server/crm-app/accountability")).delays(a, { userId: q.user, action: q.action, bucket: q.bucket }); break;
      case "followups": data = await (await import("@/server/crm-app/accountability")).followups(a, q.tab ?? "today", { userId: q.user }); break;
      case "commitments": data = await (await import("@/server/crm-app/accountability")).commitments(a, { userId: q.user, open: q.open === "1" }); break;
      case "remarks": data = await (await import("@/server/crm-app/accountability")).remarks(a, { userId: q.user, open: q.open === "1" }); break;
      case "leads": data = await (await import("@/server/crm-app/lead")).appLeads(a, { view: q.view, q: q.q, source: q.source, stage: q.stage, quality: q.quality, owner: q.owner, campaign: q.campaign, sort: q.sort, x: q.x, period: q.period, from: q.from, to: q.to, fu: q.fu }, Number(q.page ?? 1)); break;
      case "lead": data = await (await import("@/server/crm-app/lead")).leadDetail(a, q.id ?? ""); break;
      case "work": data = await (await import("@/server/crm-app/lead")).nextWork(a, (q.skip ?? "").split(",").filter(Boolean)); break;
      case "profile": data = await (await import("@/server/crm-app/employee")).profile(a, q.id || a.userId, q.tab ?? "overview", q.period ?? "month", new Date(), q.from, q.to); break;
      case "timeline": data = await (await import("@/server/crm-app/employee")).timelineFor(a, { userId: q.user, leadId: q.lead, kind: q.kind, source: q.source, day: q.day }); break;
      case "meetings": data = await (await import("@/server/crm-app/lead")).meetings(a, { status: q.status, userId: q.user }); break;
      case "report": data = await (await import("@/server/crm-app/reports")).report(a, q.key ?? "activity", { period: q.period, from: q.from, to: q.to, userId: q.user, connected: q.connected }); break;
      case "reports": data = (await import("@/server/crm-app/reports")).REPORTS; break;
      case "daily": data = await (await import("@/server/crm-app/reports")).dailyReport(a, q.day ?? "", q.user); break;
      case "leaderboard": {
        const { periodRange } = await import("@/lib/crm-app");
        const p = periodRange(q.period ?? "month", new Date(), q.from, q.to);
        const lb = await (await import("@/server/crm-app/stats")).leaderboard(p.start, p.end);
        data = { period: p.label, rows: isMgr(a) ? lb : lb.map((r) => (r.id === a.userId ? r : { ...r, stats: undefined, parts: undefined, strong: [], improve: [] })) };
        break;
      }
      case "bell": data = await (await import("@/server/crm-app/notify")).bell(a, { category: q.category, unread: q.unread === "1" }); break;
      case "transfer": data = await (await import("@/server/crm-app/bulk")).transferOptions(a); break;
      case "bulk_jobs": data = await (await import("@/server/crm-app/bulk")).bulkJobs(a); break;
      case "bulk_job": data = await (await import("@/server/crm-app/bulk")).bulkStatus(q.id ?? ""); break;
      case "people": data = (await core.salesPeople()).map((p) => ({ id: p.id, name: p.name, isManager: p.isManager, openLeads: p.openLeads, autoAssign: p.autoAssign })); break;
      case "settings": {
        const { crmAppSettings } = await import("@/server/crm-app/base");
        const [s, s360] = await Promise.all([crmAppSettings(), core.s360Settings()]);
        data = { crm: s, sla: s360.slaMinutes, assignMode: s360.assignMode };
        break;
      }
      case "targets": data = await (await import("@/server/sales360/targets")).board(a, (q.month ?? new Date(Date.now() + 5.5 * 3600_000).toISOString().slice(0, 7))); break;
      case "funnel": data = await (await import("@/server/crm-app/control")).funnel(a, q.period, new Date(), q.from, q.to); break;
      case "inbox": data = await (await import("@/server/sales360/inbox")).listInbox(a, q.tab ?? "all", q.q ?? ""); break;
      case "chat": data = await (await import("@/server/sales360/inbox")).chatFor(a, q.id ?? ""); break;
      case "templates": data = await (await import("@/server/sales360/automation")).approvedNames().catch(() => []); break;
      case "sessions": {
        if (a.s360 !== "owner") throw new S360Error("Owner only", "forbidden");
        const { getDb, schema } = await import("@/server/db/client");
        const { and, eq, gt, isNull, desc } = await import("drizzle-orm");
        const db = await getDb();
        data = await db.select({ id: schema.sessions.id, userId: schema.sessions.userId, name: schema.users.name, createdAt: schema.sessions.createdAt, expiresAt: schema.sessions.expiresAt, ua: schema.sessions.userAgent, active: schema.users.active })
          .from(schema.sessions).innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
          .where(and(eq(schema.users.kind, "staff"), isNull(schema.sessions.revokedAt), isNull(schema.sessions.impersonatorId), gt(schema.sessions.expiresAt, new Date()))).orderBy(desc(schema.sessions.createdAt)).limit(200);
        data = (data as Array<{ id: string }>).map((x) => ({ ...x, id: x.id.slice(0, 12) }));
        break;
      }
      default: return apiError(404, "not_found", "Unknown view");
    }
    return NextResponse.json(data, { headers: noStore });
  } catch (e) { return fail(e); }
}

const id = z.string().min(1).max(40);
const str = (n: number) => z.string().max(n).optional().default("");
const Spec = z.object({
  ids: z.array(id).max(50_000).optional(), exclude: z.array(id).max(50_000).optional(),
  filter: z.record(z.string(), z.string().max(200)).optional(), kind: z.enum(["assign", "stage"]).optional(),
  mode: z.enum(["one", "equal", "workload", "custom", "unassign"]).optional(), to: z.array(id).max(50).optional(),
  counts: z.record(z.string(), z.coerce.number().int().min(0).max(50_000)).optional(), stage: z.string().max(20).optional(), lostReason: z.string().max(40).optional(), reason: z.string().max(300).optional(),
});
const Op = z.discriminatedUnion("op", [
  z.object({ op: z.literal("heartbeat"), active: z.boolean(), path: str(200), leadId: str(40) }),
  z.object({ op: z.literal("status"), status: z.string().max(20), note: str(200) }),
  z.object({ op: z.literal("accept_disclosure") }),
  z.object({ op: z.literal("dial"), id }),
  z.object({ op: z.literal("call_report"), id, result: z.string().max(30), said: str(600), requirement: str(400), objection: z.string().max(400).optional(), promise: str(400), nextAction: str(300), followup: str(20), followupAt: str(40), note: str(1000), voice: z.boolean().optional() }),
  z.object({ op: z.literal("msg_step"), id, step: z.coerce.number().int().min(1).max(5), via: z.enum(["own", "cloud"]), text: str(4000) }),
  z.object({ op: z.literal("wa_text"), id, text: z.string().min(1).max(4000) }),
  z.object({ op: z.literal("wa_template"), id, template: z.string().min(1).max(512) }),
  z.object({ op: z.literal("note"), id, body: z.string().min(1).max(2000), voice: z.boolean().optional() }),
  z.object({ op: z.literal("followup"), id, preset: str(20), at: str(40), note: str(300), reason: str(30) }),
  z.object({ op: z.literal("stage"), id, stage: z.string().max(20), lostReason: str(40), note: str(500) }),
  z.object({ op: z.literal("quality"), id, quality: z.string().max(20) }),
  z.object({ op: z.literal("demo"), id, status: z.string().max(20), features: z.array(z.string().max(40)).max(12).default([]) }),
  z.object({ op: z.literal("meeting"), id, kind: z.enum(["meeting", "demo"]), platform: z.string().max(20), purpose: z.string().max(20), at: z.string().max(40), minutes: z.coerce.number().int().min(5).max(480).optional(), link: str(500), note: str(500) }),
  z.object({ op: z.literal("meeting_close"), id, status: z.string().max(20), startedAt: str(40), endedAt: str(40), feedback: str(1000), features: z.array(z.string().max(40)).max(12).default([]), nextAction: str(300) }),
  z.object({ op: z.literal("commitment"), id, kind: z.string().max(20), details: str(500), at: z.string().max(40) }),
  z.object({ op: z.literal("commitment_close"), id, status: z.enum(["done", "cancelled"]), reason: str(300) }),
  z.object({ op: z.literal("remark"), userId: id, leadId: str(40), about: str(30), instruction: z.string().min(3).max(2000), priority: str(10), due: str(40) }),
  z.object({ op: z.literal("remark_answer"), id, response: z.string().min(2).max(2000) }),
  z.object({ op: z.literal("remark_close"), id }),
  z.object({ op: z.literal("assign"), id, to: str(40) }),
  z.object({ op: z.literal("bulk_preview"), spec: Spec }),
  z.object({ op: z.literal("bulk_start"), spec: Spec }),
  z.object({ op: z.literal("bulk_step"), id }),
  z.object({ op: z.literal("bulk_retry"), id }),
  z.object({ op: z.literal("read"), id: z.string().max(40) }),
  z.object({ op: z.literal("daily_note"), day: z.string().max(10), text: z.string().max(2000) }),
  z.object({ op: z.literal("settings"), crm: z.record(z.string(), z.unknown()) }),
  z.object({ op: z.literal("revoke_sessions"), userId: id }),
  z.object({ op: z.literal("suspend"), userId: id, on: z.boolean() }),
  z.object({ op: z.literal("targets"), month: z.string().max(7), userId: str(40), callsPerDay: z.coerce.number().optional(), qualified: z.coerce.number().optional(), conversions: z.coerce.number().optional(), rechargeRupees: z.coerce.number().optional() }),
  z.object({ op: z.literal("ai_suggest"), id }),
]);

export async function POST(req: Request) {
  const a = await apiActor();
  if (!a) return apiError(401, "unauthorized", "Please sign in");
  const o = req.headers.get("origin");
  if (o && o !== new URL(req.url).origin && !/^https:\/\/(www\.)?vishwaship\.(in|com)$/.test(o)) return apiError(403, "forbidden", "Not allowed");
  if (!(await rateLimit(`crm-app:${a.userId}`, 600, 300)).ok) return apiError(429, "rate_limited", "Too many requests — please slow down");
  const p = await parseJson(req, Op);
  if (!p.ok) return p.res;
  const b = p.data;
  try {
    const lead = await import("@/server/crm-app/lead");
    const acc = await import("@/server/crm-app/accountability");
    const bulk = await import("@/server/crm-app/bulk");
    switch (b.op) {
      case "heartbeat": {
        await (await import("@/server/crm-app/presence")).appHeartbeat(a.userId, { active: b.active, path: b.path, leadId: b.leadId || null });
        const { extendStaffSession } = await import("@/server/auth/session");
        if (b.active && Math.random() < 0.1) await extendStaffSession().catch(() => null);
        const { unreadCount } = await import("@/server/crm-app/notify");
        return NextResponse.json({ ok: true, unread: await unreadCount(a.userId) });
      }
      case "status": await (await import("@/server/crm-app/presence")).setWorkStatus(a, b.status, b.note); break;
      case "accept_disclosure": {
        const { getDb, schema } = await import("@/server/db/client");
        const { eq, sql } = await import("drizzle-orm");
        const db = await getDb();
        await db.update(schema.users).set({ prefs: sql`${schema.users.prefs} || ${JSON.stringify({ crmDisclosureAt: new Date().toISOString() })}::jsonb` }).where(eq(schema.users.id, a.userId));
        await audit({ actorUserId: a.userId, actorKind: "staff", action: "crm_app.disclosure_accepted" });
        break;
      }
      case "dial": await (await import("@/server/crm-app/presence")).markDial(a, b.id); break;
      case "call_report": return NextResponse.json(await lead.callReport(a, b.id, b));
      case "msg_step": return NextResponse.json(await lead.messageStep(a, b.id, b.step, b.via, b.text));
      case "wa_text": case "wa_template": {
        const { sendFromInbox } = await import("@/server/sales360/inbox");
        const r = await sendFromInbox(a, b.id, b.op === "wa_text" ? { text: b.text } : { template: b.template });
        if (r && typeof r === "object" && "ok" in r && !(r as { ok: boolean }).ok) throw new S360Error((r as { message?: string }).message || "WhatsApp did not accept the message");
        break;
      }
      case "note": await lead.addNoteApp(a, b.id, b.body, !!b.voice); break;
      case "followup": {
        const { quickTime } = await import("@/lib/crm-app");
        const at = b.at ? new Date(b.at) : b.preset === "clear" ? null : quickTime(b.preset);
        if (b.preset !== "clear" && (!at || isNaN(at.getTime()))) throw new S360Error("Pick when to follow up");
        await core.setFollowUp(a, b.id, at, [b.reason === "customer" ? "Customer asked to postpone" : "", b.note].filter(Boolean).join(" — ") || null);
        break;
      }
      case "stage": await core.noStepBack(a, b.id, b.stage); await core.setStage(a, b.id, b.stage, b.lostReason || null, b.note || null); break;
      case "quality": {
        const { isQuality } = await import("@/lib/sales360");
        if (!isQuality(b.quality)) throw new S360Error("Pick a tag");
        await core.setQuality(a, b.id, b.quality);
        break;
      }
      case "demo": await lead.setDemo(a, b.id, b.status, b.features); break;
      case "meeting": return NextResponse.json({ id: await lead.saveMeeting(a, { leadId: b.id, kind: b.kind, platform: b.platform, purpose: b.purpose, at: b.at, minutes: b.minutes, link: b.link, note: b.note }) });
      case "meeting_close": await lead.closeMeeting(a, b.id, b); break;
      case "commitment": return NextResponse.json({ id: await acc.addCommitment(a, b.id, b.kind, b.details, new Date(b.at)) });
      case "commitment_close": await acc.closeCommitment(a, b.id, b.status, b.reason); break;
      case "remark": return NextResponse.json({ id: await acc.addRemark(a, { userId: b.userId, leadId: b.leadId || null, about: b.about || "employee", instruction: b.instruction, priority: b.priority, dueAt: b.due ? new Date(b.due) : null }) });
      case "remark_answer": await acc.answerRemark(a, b.id, b.response); break;
      case "remark_close": await acc.closeRemark(a, b.id); break;
      case "assign": return NextResponse.json(await core.assignLead(a, b.id, b.to || null, { mode: "manual" }));
      case "bulk_preview": return NextResponse.json(await bulk.bulkPreview(a, b.spec as never));
      case "bulk_start": return NextResponse.json(await bulk.bulkStart(a, b.spec as never));
      case "bulk_step": { const { needAdmin } = await import("@/server/crm-app/base"); needAdmin(a); return NextResponse.json(await bulk.bulkStep(b.id, a)); }
      case "bulk_retry": return NextResponse.json(await bulk.bulkRetry(a, b.id));
      case "read": await (await import("@/server/crm-app/notify")).markRead(a, b.id === "all" ? "all" : b.id); break;
      case "daily_note": await (await import("@/server/crm-app/reports")).saveDailyNote(a, b.day, b.text); break;
      case "settings": return NextResponse.json(await (await import("@/server/crm-app/base")).saveCrmAppSettings(a, b.crm));
      case "revoke_sessions": case "suspend": {
        if (a.s360 !== "owner") throw new S360Error("Only the owner can log out or suspend staff", "forbidden");
        if (b.userId === a.userId) throw new S360Error("You cannot do this to your own login");
        const { revokeAllSessions } = await import("@/server/auth/session");
        const { getDb, schema } = await import("@/server/db/client");
        const { eq, and } = await import("drizzle-orm");
        const db = await getDb();
        const [u] = await db.select({ role: schema.users.staffRole }).from(schema.users).where(and(eq(schema.users.id, b.userId), eq(schema.users.kind, "staff")));
        if (!u) throw new S360Error("Staff member not found", "not_found");
        if (u.role === "owner") throw new S360Error("Owner logins are changed in Admin → Staff only", "forbidden");
        if (b.op === "suspend") {
          await db.update(schema.users).set({ active: !b.on }).where(eq(schema.users.id, b.userId));
          await db.update(schema.staffJoinings).set({ lastDay: b.on ? (await import("@/lib/staff-pay")).istDate(new Date()) : null }).where(eq(schema.staffJoinings.userId, b.userId)); // the salary stops with the login
        }
        if (b.op === "revoke_sessions" || b.on) await revokeAllSessions(b.userId);
        await audit({ actorUserId: a.userId, actorKind: "staff", action: b.op === "suspend" ? (b.on ? "staff.deactivate" : "staff.activate") : "staff.revoke", targetType: "user", targetId: b.userId, details: { via: "crm_app" } });
        break;
      }
      case "targets": {
        const { setTargets } = await import("@/server/sales360/targets");
        await setTargets(a, b.month, b.userId || null, { callsPerDay: b.callsPerDay, qualified: b.qualified, conversions: b.conversions, rechargePaise: b.rechargeRupees != null ? Math.round(b.rechargeRupees * 100) : undefined } as never);
        break;
      }
      case "ai_suggest": {
        const { draftForLead } = await import("@/server/sales-ai/agent");
        await core.leadFor(a, b.id);
        return NextResponse.json(await draftForLead(b.id, { force: true }));
      }
    }
    return NextResponse.json({ ok: true });
  } catch (e) { return fail(e); }
}
