import "server-only";
import { and, eq, gte, inArray, ne, sql } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { freightBreakup } from "@/server/providers/delhivery-b2b";
import { providerContext } from "@/server/providers/registry";
import { courierGaveBack, raiseWeightDiscrepancy, reviseWeightDiscrepancy, syncFodReceiverFreight } from "./service";

/**
 * Delhivery B2B revised freight, read automatically (owner 2026-12-02: LR 323298570 was re-weighed 259 → 454.72 kg
 * and Delhivery took ₹5,132.74 instead of ₹3,025.08 from its wallet, with no discrepancy mail).
 *
 * Every 6 hours: GET /lrn/freight-breakup for Delhivery B2B shipments of the last 60 days (25 LRs per call). When the
 * actual pre-tax freight is above the cost booked with Vishwaship and the charged weight is above the booked weight,
 * a weight discrepancy is raised with the courier's real extra (same margin + GST to the client; prepaid / COD debited
 * at once, FoD only informed — see weight/service.ts). When Delhivery revises an LR again upwards, the client is
 * debited only the difference (top-up), once per revision — through reviseWeightDiscrepancy (weight/service.ts), the
 * same path every other courier report uses. Delhivery B2B top-ups were already automatic for older shipments
 * (owner 2026-12-02), so they keep `autoForPast`.
 * FoD shipments: the freight the receiver pays is kept equal to Delhivery's actual total (syncFodReceiverFreight).
 */
export type ReconcileResult = { checked: number; raised: number; toppedUp: number; lower: number; /** FoD shipments whose receiver freight was set to Delhivery's actual figure */ fodSynced: number; /** Delhivery took its charge back: refunded to the client */ refunded: number; errors: string[] };

export async function reconcileDelhiveryB2b(now = new Date(), days = 60): Promise<ReconcileResult> {
  const db = await getDb();
  const out: ReconcileResult = { checked: 0, raised: 0, toppedUp: 0, lower: 0, fodSynced: 0, refunded: 0, errors: [] };
  const accts = await db.select().from(schema.providerAccounts).where(and(eq(schema.providerAccounts.adapter, "delhivery_b2b"), eq(schema.providerAccounts.status, "enabled")));
  for (const acct of accts) {
    const ships = await db.select().from(schema.shipments).where(and(eq(schema.shipments.providerAccountId, acct.id), eq(schema.shipments.bookingStatus, "confirmed"),
      ne(schema.shipments.status, "cancelled"), gte(schema.shipments.createdAt, new Date(now.getTime() - days * 86400_000))));
    const byLrn = new Map(ships.filter((s) => s.lrNumber ?? s.awb).map((s) => [String(s.lrNumber ?? s.awb), s]));
    if (!byLrn.size) continue;
    const r = await freightBreakup(await providerContext(acct), [...byLrn.keys()]);
    if (!r.ok) { out.errors.push(`${acct.label}: ${r.error.message}`); continue; }
    const disputes = await db.select().from(schema.weightDisputes).where(inArray(schema.weightDisputes.shipmentId, ships.map((s) => s.id)));
    for (const f of r.value) {
      const s = byLrn.get(f.lrn);
      if (!s || !(f.preTaxPaise > 0)) continue;
      out.checked++;
      const base = s.carrierChargePaise ?? s.costPaise;
      const extra = f.preTaxPaise - base;
      const d = disputes.find((x) => x.shipmentId === s.id);
      try {
        // the freight breakup showed the higher charge before and is back at the booked cost: Delhivery accepted the dispute
        const seen = (d?.calc as { freightRaised?: boolean } | null)?.freightRaised;
        if (d && !seen && extra > 100) await db.update(schema.weightDisputes).set({ calc: sql`coalesce(${schema.weightDisputes.calc}, '{}'::jsonb) || '{"freightRaised":true}'::jsonb` }).where(eq(schema.weightDisputes.id, d.id));
        if (d && seen && extra <= 100 && (await courierGaveBack(s.id, 0, "delhivery_freight")) === "refunded") out.refunded++;
        if (extra < -100) out.lower++; // Delhivery charged less
        else if (extra > 100) { // more than ₹1 above the booked cost
          if (!d) {
            if (f.chargedGrams > s.chargeableWeightGrams) { // dearer but not heavier is not a weight discrepancy
              const res = await raiseWeightDiscrepancy({ shipmentId: s.id, carrierGrams: f.chargedGrams, courierExtraPaise: extra, source: "api",
                evidence: [{ kind: "courier", label: `Delhivery revised charged weight: ${(f.chargedGrams / 1000).toFixed(2)} kg` }] });
              if (res.status === "created") out.raised++;
            }
          } else if ((await reviseWeightDiscrepancy(d, s, { grams: f.chargedGrams, courierExtraPaise: extra }, "delhivery_freight", { autoForPast: true })).action === "debit") out.toppedUp++;
        }
        // FoD: the receiver pays Delhivery's own figure — keep ours identical to it, whatever happened above
        const total = f.totalPaise >= f.preTaxPaise ? f.totalPaise : f.gstPaise > 0 ? f.preTaxPaise + f.gstPaise : 0;
        if (s.freightPayer === "receiver" && (await syncFodReceiverFreight(s.id, total, f.chargedGrams, "delhivery_freight")).changed) out.fodSynced++;
      } catch (e) { out.errors.push(`${f.lrn}: ${(e as Error).message}`); }
    }
  }
  return out;
}

