import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { resolveWeightDispute } from "@/server/admin/disputes";
import { apiCustomer } from "@/server/auth/session";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";

/** The customer accepts the courier's weight: the extra charge is debited now instead of at the deadline. */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const { id } = await params;
  const db = await getDb();
  const [w] = await db.select().from(schema.weightDisputes).where(and(eq(schema.weightDisputes.id, id), eq(schema.weightDisputes.orgId, s.orgId)));
  if (!w) return apiError(404, "not_found", "Discrepancy not found");
  if (w.status !== "open" || w.chargedAt) return apiError(409, "conflict", "This discrepancy is already disputed or resolved");
  const r = await resolveWeightDispute(id, "charge", s.userId, "customer");
  if (!r.ok) return apiError(409, "conflict", r.message);
  // accepted = final: the dispute form closes
  await db.update(schema.weightDisputes).set({ deadlineAt: new Date() }).where(eq(schema.weightDisputes.id, id));
  return NextResponse.json({ ok: true });
}
