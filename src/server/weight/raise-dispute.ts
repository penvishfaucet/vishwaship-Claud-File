import "server-only";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { newId } from "@/server/util/ids";
import { queueDispute } from "./courier-dispute";
import { dueText } from "./service";

type Dispute = typeof schema.weightDisputes.$inferSelect;

/**
 * The customer's dispute on a weight discrepancy, raised by them or, from their dispatch photos, for them.
 * Marked disputed once, staff bell, then it goes to the courier partner by itself. `by: "seller"` is what the
 * courier mail, the sweeps and the pages look for, so an automatic one carries it too (with auto: true).
 */
export async function raiseDispute(w: Dispute, a: { claimedGrams: number; note: string; urls: string[]; auto?: boolean }): Promise<{ ok: true } | { ok: false; message: string }> {
  // charged = debited when the courier charged it: refunded if the dispute wins; open = FoD, or a weight Admin is checking
  if (w.status !== "open" && w.status !== "charged") return { ok: false, message: "This discrepancy is already disputed or resolved" };
  if (w.deadlineAt < new Date()) return { ok: false, message: "The dispute window for this shipment has closed" };
  const db = await getDb();
  const evidence = [...(w.evidence as Array<Record<string, unknown>>), { label: a.auto ? "Dispute raised for you from your parcel photos" : "Seller dispute", by: "seller", ...(a.auto ? { auto: true } : {}), claimedGrams: a.claimedGrams, note: a.note, urls: a.urls, at: new Date().toISOString() }];
  const upd = await db.update(schema.weightDisputes).set({ status: "disputed", evidence }).where(and(eq(schema.weightDisputes.id, w.id), eq(schema.weightDisputes.status, w.status))).returning({ id: schema.weightDisputes.id });
  if (!upd.length) return { ok: false, message: "This discrepancy was just updated — refresh the page" };
  const [sh] = await db.select({ lr: schema.shipments.lrNumber, awb: schema.shipments.awb }).from(schema.shipments).where(eq(schema.shipments.id, w.shipmentId));
  const [o] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, w.orgId));
  const last = (w.calc as { partnerDeadline?: string } | null)?.partnerDeadline;
  const partner = last ? `Raise it in the courier partner's panel before ${dueText(new Date(last))}. ` : "";
  await db.insert(schema.staffAlerts).values({ id: newId("sal"), kind: "weight_dispute", title: `${partner}Weight dispute raised ${a.auto ? "from photos for" : "by"} ${o?.name ?? "a client"} — LR ${sh?.lr ?? sh?.awb ?? ""}: says ${(a.claimedGrams / 1000).toFixed(2)} kg vs courier ${(w.carrierGrams / 1000).toFixed(2)} kg`.slice(0, 200), href: "/admin/disputes/", perm: "shipments.read" });
  await queueDispute(w.id, evidence);
  return { ok: true };
}
