import { NextResponse } from "next/server";
import { z } from "zod";
import { readSession } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError, parseJson } from "@/server/http";
import { clientIp, rateLimit } from "@/server/security/rate-limit";
import { newId } from "@/server/util/ids";

const Body = z.object({
  rating: z.number().int().min(1).max(5),
  message: z.string().trim().min(3).max(1500),
  name: z.string().trim().max(80).optional().default(""),
  contact: z.string().trim().max(120).optional().default(""),
  phoneOs: z.enum(["android", "ios", "other"]).optional(),
});

/** App beta feedback (owner 2026-12-14). Anyone may send it; signed-in customers are linked to their account. */
export async function POST(req: Request) {
  const ip = clientIp(req);
  const rl = await rateLimit(`app-feedback:${ip}`, 5, 3600);
  if (!rl.ok) return apiError(429, "rate_limited", "Thank you! You have already sent feedback — please try again later.");
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const s = await readSession("customer").catch(() => null);
  const db = await getDb();
  await db.insert(schema.appFeedback).values({
    id: newId("afb"), rating: p.data.rating, message: p.data.message, name: p.data.name || s?.name || null, contact: p.data.contact || s?.email || null,
    phoneOs: p.data.phoneOs ?? null, userId: s?.userId ?? null, orgId: s?.orgId ?? null, ip,
  });
  return NextResponse.json({ ok: true });
}
