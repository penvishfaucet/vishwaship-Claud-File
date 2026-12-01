import "server-only";
import { and, eq, gte, inArray, ne } from "drizzle-orm";
import { audit } from "@/server/audit";
import { getDb, schema } from "@/server/db/client";
import { withLedger } from "@/server/ledger/db-store";
import { debit } from "@/server/ledger/wallet";
import { formatINR } from "@/lib/money";
import { freightBreakup } from "@/server/providers/delhivery-b2b";
import { providerContext } from "@/server/providers/registry";
import { newId } from "@/server/util/ids";
import { computeWeightCharge, type PricedSnapshot } from "./calc";
import { AUTO_CHARGE_MAX_RATIO, raiseWeightDiscrepancy } from "./service";

/**
 * Delhivery B2B revised freight, read automatically (owner 2026-12-02: LR 323298570 was re-weighed 259 → 454.72 kg
 * and Delhivery took ₹5,132.74 instead of ₹3,025.08 from its wallet, with no discrepancy mail).
 *
 * Every 6 hours: GET /lrn/freight-breakup for Delhivery B2B shipments of the last 60 days (25 LRs per call). When the
 * actual pre-tax freight is above the cost booked with Vishwaship and the charged weight is above the booked weight,
 * a weight discrepancy is raised with the courier's real extra (same margin + GST to the client; prepaid / COD debited
 * at once, FoD only informed — see weight/service.ts). When Delhivery revises an LR again upwards, the client is
 * debited only the difference (top-up), once per revision.
 */
export type ReconcileResult = { checked: number; raised: number; toppedUp: number; lower: number; errors: string[] };

export async function reconcileDelhiveryB2b(now = new Date(), days = 60): Promise<ReconcileResult> {
  const db = await getDb();
  const out: ReconcileResult = { checked: 0, raised: 0, toppedUp: 0, lower: 0, errors: [] };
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
        if (extra <= 100) { if (extra < -100) out.lower++; continue; } // within ₹1, or Delhivery charged less
        if (!d) {
          if (!(f.chargedGrams > s.chargeableWeightGrams)) continue; // dearer but not heavier: not a weight discrepancy
          const res = await raiseWeightDiscrepancy({ shipmentId: s.id, carrierGrams: f.chargedGrams, courierExtraPaise: extra, source: "api",
            evidence: [{ kind: "courier", label: `Delhivery revised charged weight: ${(f.chargedGrams / 1000).toFixed(2)} kg` }] });
          if (res.status === "created") out.raised++;
        } else if (await topUp(d, s, f.chargedGrams, extra)) out.toppedUp++;
      } catch (e) { out.errors.push(`${f.lrn}: ${(e as Error).message}`); }
    }
  }
  return out;
}

/** Delhivery revised an LR again after its discrepancy was debited: debit only the difference (once per revision). */
async function topUp(d: typeof schema.weightDisputes.$inferSelect, s: typeof schema.shipments.$inferSelect, grams: number, extra: number) {
  const fod = !!(d.calc as { fod?: boolean } | null)?.fod;
  if (d.status === "waived" || fod || !d.chargedAt) return false; // FoD: receiver pays; waived / not debited: nothing to top up
  if (extra <= (d.courierExtraPaise ?? 0) + 100) return false;
  if (grams > s.chargeableWeightGrams * AUTO_CHARGE_MAX_RATIO) return false;
  const db = await getDb();
  const [q] = await db.select({ priced: schema.quotes.priced }).from(schema.quotes).where(eq(schema.quotes.id, s.quoteId));
  if (!q) return false;
  const calc = computeWeightCharge({ priced: q.priced as PricedSnapshot, bookedGrams: s.chargeableWeightGrams, revisedGrams: Math.max(grams, d.carrierGrams), courierExtraPreTax: extra });
  if (!calc) return false;
  const delta = calc.chargePaise - d.chargePaise;
  if (delta <= 0) return false;
  const [w] = await db.select().from(schema.wallets).where(eq(schema.wallets.orgId, s.orgId));
  const [org] = await db.select({ name: schema.orgs.businessName }).from(schema.orgs).where(eq(schema.orgs.id, s.orgId));
  const kg = (g: number) => `${(g / 1000).toFixed(2)} kg`;
  await withLedger((st) => debit(st, { walletId: w.id, amount: delta, kind: "weight_charge", idempotencyKey: `wd-topup:${d.id}:${extra}`, refType: "weight_dispute", refId: d.id, allowNegative: true,
    memo: `Weight discrepancy (revised again) · AWB ${s.awb ?? s.lrNumber ?? ""} · ${org?.name ?? ""} · booked ${kg(s.chargeableWeightGrams)} → courier ${kg(Math.max(grams, d.carrierGrams))}`.slice(0, 250) }));
  await db.update(schema.weightDisputes).set({ chargePaise: calc.chargePaise, courierExtraPaise: extra, carrierGrams: Math.max(grams, d.carrierGrams), revisedChargeableGrams: Math.max(grams, d.carrierGrams),
    calc: { ...(d.calc as object), ...calc, walletChargePaise: calc.chargePaise } }).where(eq(schema.weightDisputes.id, d.id));
  await db.update(schema.shipments).set({ carrierWeightGrams: Math.max(grams, d.carrierGrams) }).where(eq(schema.shipments.id, s.id));
  await db.insert(schema.inAppAlerts).values({ id: newId("al"), orgId: s.orgId, kind: "wallet", href: `/portal/tools/weight-discrepancy/?id=${d.id}`,
    title: `Weight discrepancy revised on AWB ${s.awb ?? s.lrNumber ?? ""}: courier weight now ${kg(Math.max(grams, d.carrierGrams))}. ${formatINR(delta)} more debited from your wallet.`.slice(0, 200) });
  await audit({ actorKind: "system", orgId: s.orgId, action: "weight_dispute.topup", targetType: "weight_dispute", targetId: d.id, details: { grams, extra, delta } });
  return true;
}
