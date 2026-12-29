import { NextResponse } from "next/server";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { apiCustomer } from "@/server/auth/session";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { apiError, parseJson } from "@/server/http";
import { photoUrl, photosOf } from "@/server/weight/parcel-photos";
import { raiseDispute } from "@/server/weight/raise-dispute";

const Body = z.object({
  claimedGrams: z.number().int().min(10).max(5_000_000),
  reason: z.string().trim().min(10, "Explain the dispute in at least 10 characters").max(800),
  evidenceUrls: z.array(z.string().trim().url().max(300)).max(5).default([]),
  // Phase 3: names of files uploaded through ./evidence (optional; older clients send only links)
  evidenceFiles: z.array(z.string().regex(/^[A-Za-z0-9]{6,40}\.(jpg|png|webp|pdf)$/)).max(5).default([]),
});

/** Seller disputes a weight discrepancy before its deadline. Vishwaship ops resolve it (accept / waive / charge). */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const s = await apiCustomer();
  if (!s) return apiError(401, "unauthorized", "Please log in");
  const p = await parseJson(req, Body);
  if (!p.ok) return p.res;
  const { id } = await params;
  const db = await getDb();
  const [w] = await db.select().from(schema.weightDisputes).where(and(eq(schema.weightDisputes.id, id), eq(schema.weightDisputes.orgId, s.orgId)));
  if (!w) return apiError(404, "not_found", "Discrepancy not found");
  // the photos the customer took before pickup go along by themselves
  const saved = (await photosOf(w.shipmentId)).map((x) => photoUrl(x.orderId, x.id));
  const r = await raiseDispute(w, { claimedGrams: p.data.claimedGrams, note: p.data.reason, urls: [...p.data.evidenceUrls, ...p.data.evidenceFiles.map((f) => `/api/portal/disputes/${id}/evidence?f=${f}`), ...saved] });
  if (!r.ok) return apiError(409, "conflict", r.message);
  await audit({ actorUserId: s.userId, actorKind: s.impersonatorId ? "staff" : "customer", orgId: s.orgId, action: "weight.dispute", targetType: "shipment", targetId: w.shipmentId, details: { claimedGrams: p.data.claimedGrams } });
  return NextResponse.json({ ok: true, status: "disputed" });
}
