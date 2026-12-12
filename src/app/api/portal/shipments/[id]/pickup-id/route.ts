import { hideProviders } from "@/server/customer-safe";
import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { apiCustomer } from "@/server/auth/session";
import { fetchPickupId } from "@/server/carriers/automation";
import { getDb, schema } from "@/server/db/client";
import { apiError } from "@/server/http";
import { rateLimit } from "@/server/security/rate-limit";

/**
 * "Get pickup ID": the courier's pickup request ID (Delhivery PUR) for this shipment. Returns the saved ID, asks the
 * courier for it when the request has none yet, or raises the pickup request for the next slot when there is none.
 */
export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  if (!(await rateLimit(`pickup-id:${s.orgId}`, 30, 600)).ok) return apiError(429, "rate_limited", "Too many tries. Please wait a few minutes.");
  const { id } = await params;
  const db = await getDb();
  const [own] = await db.select({ id: schema.shipments.id }).from(schema.shipments).where(and(eq(schema.shipments.id, id), eq(schema.shipments.orgId, s.orgId)));
  if (!own) return apiError(404, "not_found", "Shipment not found");
  const r = await fetchPickupId(own.id, { userId: s.userId, kind: s.impersonatorId ? "staff" : "customer" });
  if (!r.ok) return apiError(409, "conflict", hideProviders(r.message));
  return NextResponse.json({ ok: true, pickupRef: r.pickupRef, date: r.date, created: r.created, message: hideProviders(r.message) });
}
