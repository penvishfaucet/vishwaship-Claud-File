import { NextResponse } from "next/server";
import { z } from "zod";
import { apiCustomer } from "@/server/auth/session";
import { requestCallback } from "@/server/callbacks";
import { apiError, parseJson } from "@/server/http";
import { CALL_TOPICS, type CallTopic } from "@/lib/pickup-guarantee";

const Body = z.object({
  mobile: z.string().trim().regex(/^[6-9]\d{9}$/, "Enter a 10-digit mobile number"),
  topic: z.enum(CALL_TOPICS.map((t) => t.key) as [CallTopic, ...CallTopic[]]),
  note: z.string().trim().max(300).optional(),
  orderId: z.string().max(80).optional(),
});

export async function POST(req: Request) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const r = await requestCallback({ orgId: s.orgId, userId: s.userId, ...p.data });
  return r.ok ? NextResponse.json(r, { status: r.already ? 200 : 201 }) : apiError(403, "forbidden", r.message);
}
