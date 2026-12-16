import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, parseJson } from "@/server/http";
import { apiActor } from "@/server/sales360/actor";
import { S360Error, isMgr } from "@/server/sales360/core";
import { rateLimit } from "@/server/security/rate-limit";

/**
 * Sales360 guided work API (CRM 2.0). GET ?v=<view> reads, POST {op} writes, POST multipart = Excel / CSV import.
 * Who may do what is decided in src/server/crm2/* and sales360/core.ts for every call, never by the screen.
 */
export const dynamic = "force-dynamic";
const noStore = { "cache-control": "no-store" };
function fail(e: unknown) {
  if (e instanceof S360Error) return apiError(e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : e.code === "conflict" ? 409 : 422, e.code, e.message);
  console.error("[crm flow]", e);
  return apiError(500, "internal_error", "Not saved. Something went wrong, please try again.");
}

export async function GET(req: Request) {
  const a = await apiActor();
  if (!a) return apiError(401, "unauthorized", "Please sign in");
  const q = Object.fromEntries(new URL(req.url).searchParams) as Record<string, string>;
  try {
    const work = await import("@/server/crm2/work");
    let data: unknown;
    switch (q.v) {
      case "lead": data = await (await import("@/server/crm2/flow")).flowLead(a, q.id ?? ""); break;
      case "work": data = await work.nextWork(a); break;
      case "home": data = await work.home(a); break;
      case "followups": data = await work.followUps(a, q.tab ?? "today", isMgr(a) ? q.user || undefined : a.userId); break;
      case "day": data = await work.daySummary(a, q.user || a.userId, q.day ?? ""); break;
      case "control": data = await (await import("@/server/crm2/control")).control(a); break;
      case "funnel": data = await (await import("@/server/crm2/control")).funnelBy(a, q.by ?? "all", q.period ?? "month", q.from, q.to); break;
      default: return apiError(404, "not_found", "Unknown view");
    }
    return NextResponse.json(data, { headers: noStore });
  } catch (e) { return fail(e); }
}

const id = z.string().min(1).max(40);
const str = (n: number) => z.string().max(n).optional().default("");
const opt = z.string().max(200).optional();
const Op = z.discriminatedUnion("op", [
  z.object({ op: z.literal("start"), category: str(20) }),
  z.object({ op: z.literal("pause") }),
  z.object({ op: z.literal("return_skipped") }),
  z.object({ op: z.literal("skip"), id, reason: z.string().max(20), note: str(300) }),
  z.object({ op: z.literal("save"), id, key: z.string().min(8).max(64), result: z.string().max(30), said: str(30), remark: str(1500), preset: str(20), at: str(40), nextAction: str(30), quality: str(20), voice: z.boolean().optional() }),
  z.object({ op: z.literal("message"), id, kind: z.string().max(20), state: z.enum(["opened", "confirmed", "copied"]) }),
  z.object({ op: z.literal("intro_exception"), id, reason: z.string().max(20), note: str(300) }),
  z.object({ op: z.literal("reschedule"), id, preset: str(20), at: str(40), reason: z.string().max(20), note: str(300) }),
  z.object({ op: z.literal("qualify"), id, v: z.object({ company: opt, businessType: opt, productCategory: opt, monthly: opt, weight: opt, courier: opt, rates: opt, pickupPin: opt, segment: opt, cod: opt, website: opt, onboardDate: opt, quality: opt }) }),
  z.object({ op: z.literal("junk"), id, reason: z.string().max(20), note: str(300) }),
  z.object({ op: z.literal("restore"), id, reason: z.string().max(300) }),
  z.object({ op: z.literal("life"), id, life: z.string().max(20), reason: z.string().max(300) }),
  z.object({ op: z.literal("life_auto"), id }),
  z.object({ op: z.literal("retry_review"), id }),
  z.object({ op: z.literal("link_account"), id, value: z.string().min(3).max(200) }),
  z.object({ op: z.literal("rules"), v: z.record(z.string(), z.unknown()) }),
  z.object({ op: z.literal("team"), userId: id, team: str(40) }),
]);

export async function POST(req: Request) {
  const a = await apiActor();
  if (!a) return apiError(401, "unauthorized", "Please sign in");
  const o = req.headers.get("origin");
  if (o && o !== new URL(req.url).origin && !/^https:\/\/(www\.)?vishwaship\.(in|com)$/.test(o)) return apiError(403, "forbidden", "Not allowed");
  if (!(await rateLimit(`crm-flow:${a.userId}`, 600, 300)).ok) return apiError(429, "rate_limited", "Too many requests. Please slow down");
  try {
    if ((req.headers.get("content-type") ?? "").startsWith("multipart/form-data")) {
      if (!isMgr(a)) throw new S360Error("Only the owner or a sales manager can import leads", "forbidden");
      if (Number(req.headers.get("content-length") ?? 0) > 6 * 1024 * 1024) throw new S360Error("The file is bigger than 5 MB");
      const f = await req.formData();
      const file = f.get("file");
      if (!(file instanceof File)) throw new S360Error("Choose a file");
      const imp = await import("@/server/crm2/import");
      const x = { name: file.name, data: Buffer.from(await file.arrayBuffer()) };
      return NextResponse.json(f.get("save") === "1" ? await imp.runImport(a, x, String(f.get("campaign") ?? "")) : await imp.previewImport(a, x));
    }
    const p = await parseJson(req, Op);
    if (!p.ok) return p.res;
    const b = p.data;
    const flow = await import("@/server/crm2/flow"), work = await import("@/server/crm2/work");
    switch (b.op) {
      case "start": return NextResponse.json(await work.startWork(a, b.category));
      case "pause": await work.pauseWork(a); break;
      case "return_skipped": return NextResponse.json(await work.returnSkipped(a));
      case "skip": return NextResponse.json(await work.skipWork(a, b.id, b.reason, b.note));
      case "save": { const { op: _op, id: leadId, ...v } = b; void _op; return NextResponse.json(await flow.saveWork(a, { leadId, ...v })); }
      case "message": await flow.recordMessage(a, b.id, b.kind, b.state); break;
      case "intro_exception": await flow.introException(a, b.id, b.reason, b.note); break;
      case "reschedule": return NextResponse.json(await flow.reschedule(a, b.id, b));
      case "qualify": await flow.saveQual(a, b.id, b.v); break;
      case "junk": await flow.junkLead(a, b.id, b.reason, b.note); break;
      case "restore": await flow.restoreLead(a, b.id, b.reason); break;
      case "life": await flow.setLife(a, b.id, b.life, b.reason); break;
      case "life_auto": await flow.clearLife(a, b.id); break;
      case "retry_review": await flow.retryReview(a, b.id); break;
      case "link_account": await flow.linkAccount(a, b.id, b.value); break;
      case "rules": return NextResponse.json(await (await import("@/server/crm2/settings")).saveCrm2Settings(a, b.v));
      case "team": await (await import("@/server/crm2/control")).setTeam(a, b.userId, b.team); break;
    }
    return NextResponse.json({ ok: true });
  } catch (e) { return fail(e); }
}
