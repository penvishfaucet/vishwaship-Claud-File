import { NextResponse } from "next/server";
import { z } from "zod";
import { apiStaff } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { savePartnerMail } from "@/server/support/courier-tickets";

/** Save one booking partner's support e-mail address(es) for Courier Tickets. Empty "to" removes it. */
export async function POST(req: Request) {
  const s = await apiStaff("tickets.write");
  if (!s) return apiError(403, "forbidden", "You cannot change this setting");
  const p = await parseJson(req, z.object({ provider: z.string().max(40), to: z.string().max(1000).default(""), cc: z.string().max(1000).default("") }));
  if (!p.ok) return p.res;
  const r = await savePartnerMail(p.data, s.userId);
  return r.ok ? NextResponse.json(r) : apiError(422, "validation_error", r.message);
}
