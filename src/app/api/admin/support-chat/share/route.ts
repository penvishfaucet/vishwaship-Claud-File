import { NextResponse } from "next/server";
import { z } from "zod";
import { apiError, parseJson } from "@/server/http";
import { SUPPORT_BOX_KEYS } from "@/lib/support-boxes";
import { rateLimit } from "@/server/security/rate-limit";
import { apiSupport } from "@/server/support/access";
import { isShareBox, shareData, shareExcel, shareMail } from "@/server/support/share";

export const dynamic = "force-dynamic";

/** The open AWBs of a box per courier partner. ?format=xlsx (&partner=, &awbs=a,b): the same list as an Excel file. */
export async function GET(req: Request) {
  const a = await apiSupport();
  if (!a) return apiError(403, "forbidden", "Not allowed");
  const p = new URL(req.url).searchParams, box = p.get("box");
  if (!isShareBox(box)) return apiError(400, "validation_error", "Unknown box");
  if (p.get("format") !== "xlsx") return NextResponse.json(await shareData(a, box), { headers: { "cache-control": "no-store" } });
  const f = await shareExcel(a, { box, provider: p.get("partner"), awbs: p.get("awbs")?.split(",").slice(0, 1000) ?? null });
  if (!f) return apiError(404, "not_found", "These tickets are not open any more");
  return new Response(f.data, { headers: { "content-type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "content-disposition": `attachment; filename="${f.name}"`, "cache-control": "no-store" } });
}

/** Mail to the partner, from our partner mailbox, with the Excel attached. */
export async function POST(req: Request) {
  const a = await apiSupport();
  if (!a) return apiError(403, "forbidden", "Not allowed");
  const p = await parseJson(req, z.object({
    cid: z.string().regex(/^[\w-]{8,64}$/), box: z.enum(["all", ...SUPPORT_BOX_KEYS]), provider: z.string().min(1).max(40), awbs: z.array(z.string().max(60)).min(1).max(1000),
    to: z.string().max(1000), cc: z.string().max(1000), subject: z.string().trim().min(3).max(200), body: z.string().trim().min(10).max(100_000),
  }));
  if (!p.ok) return p.res;
  if (!(await rateLimit(`support-share:${a.userId}`, 30, 3600)).ok) return apiError(429, "rate_limited", "Too many mails in one hour. Please wait.");
  const r = await shareMail(a, p.data);
  return r.ok ? NextResponse.json(r) : apiError(409, "conflict", r.error);
}
