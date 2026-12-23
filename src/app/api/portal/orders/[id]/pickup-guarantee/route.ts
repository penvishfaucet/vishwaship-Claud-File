import { NextResponse } from "next/server";
import { z } from "zod";
import { apiCustomer } from "@/server/auth/session";
import { apiError, parseJson } from "@/server/http";
import { answerPickup, backupOffers, saveBackup, switchCourier } from "@/server/pickup-guarantee";

const Body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("offers") }),
  z.object({ action: z.literal("backup"), quoteId: z.string().min(1).max(80) }),
  z.object({ action: z.literal("answer"), picked: z.boolean() }),
  z.object({ action: z.literal("switch"), quoteId: z.string().min(1).max(80), maxPaise: z.number().int().min(0) }),
]);
const STATUS: Record<string, number> = { not_found: 404, balance: 402, rebook: 502, team: 502, agreement_required: 403 };

/** Pickup Guarantee on one order: other couriers, the backup choice, the customer's answer, and the change of courier. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const { id } = await params;
  const who = { orgId: s.orgId, orderId: id, userId: s.userId, staff: !!s.impersonatorId };
  if (p.data.action === "offers") {
    const offers = await backupOffers(s.orgId, id);
    return offers ? NextResponse.json({ offers }) : apiError(404, "not_found", "This shipment is not waiting for a pickup any more");
  }
  const r = p.data.action === "backup" ? await saveBackup({ ...who, quoteId: p.data.quoteId })
    : p.data.action === "answer" ? await answerPickup({ ...who, picked: p.data.picked })
    : await switchCourier({ ...who, quoteId: p.data.quoteId, maxPaise: p.data.maxPaise });
  if (r.ok) return NextResponse.json(r);
  const { ok: _ok, ...error } = r;
  return NextResponse.json({ error }, { status: STATUS[r.code] ?? 409 });
}
