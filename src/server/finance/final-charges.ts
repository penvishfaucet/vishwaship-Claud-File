import "server-only";
import { and, eq } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { parseFinalCharges } from "./pnl";

/**
 * Save the courier's actual final charge per AWB (pre-GST: freight after weight discrepancy, RTO and any other
 * courier charges, as billed to Vishwaship). The P&L uses it as the courier cost instead of the quoted cost.
 */
export async function applyFinalCharges(text: string, actorUserId: string) {
  const { ok, bad } = parseFinalCharges(text);
  const db = await getDb();
  const updated: string[] = [], notFound: string[] = [...bad];
  for (const { awb, paise } of ok) {
    const found = await db.select({ id: schema.shipments.id, cost: schema.shipments.costPaise, prev: schema.shipments.carrierChargePaise }).from(schema.shipments)
      .where(and(eq(schema.shipments.awb, awb), eq(schema.shipments.bookingStatus, "confirmed")));
    if (found.length !== 1) { notFound.push(found.length ? `${awb} (more than one shipment)` : `${awb} (not found)`); continue; }
    const s = found[0];
    await db.update(schema.shipments).set({ carrierChargePaise: paise, chargeCheck: paise > s.cost ? "higher" : "ok" }).where(eq(schema.shipments.id, s.id));
    await audit({ actorUserId, actorKind: "staff", action: "shipment.carrier_final_charge", targetType: "shipment", targetId: s.id, details: { awb, chargePaise: paise, previousPaise: s.prev, quotedCostPaise: s.cost } });
    updated.push(awb);
  }
  return { updated, notFound };
}
