import { NextResponse } from "next/server";
import { z } from "zod";
import { apiCustomer } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { rateTicket } from "@/server/support/tickets";

/** Customer's rating (1–5 stars + optional comment) of a resolved / closed ticket. Own tickets only; can be changed. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const p = await parseJson(req, z.object({ rating: z.number().int().min(1).max(5), feedback: z.string().trim().max(500).default("") }));
  if (!p.ok) return p.res;
  const { id } = await params;
  const r = await rateTicket({ ticketId: id, orgId: s.orgId, userId: s.userId, rating: p.data.rating, feedback: p.data.feedback });
  return r.ok ? NextResponse.json({ ok: true }) : apiError(r.status, r.status === 404 ? "not_found" : "conflict", r.message);
}
