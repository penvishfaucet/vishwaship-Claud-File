/**
 * A courier raises its charge AGAIN after a weight discrepancy was raised (owner 2026-12-05: VSMWW48ZOX — Shipmozo
 * first 18 → 21.5 kg (+₹15), later 30.51 kg (shipping ₹291 → ₹432); the second revision was dropped as "already
 * exists", so the client paid less than Shipmozo charged and P&L still showed a profit).
 *
 * Owner rule: the client always pays Vishwaship's real courier cost + the same margin as at booking + GST. When the
 * cost goes up later, the difference is debited automatically with a clear reason. This file only DECIDES (pure, no
 * database); weight/service.ts applies the decision.
 *
 *   none     nothing to do (courier amount not higher, dispute waived, FoD …)
 *   debit    debit the difference now (target − already charged), once per revision
 *   store    the discrepancy is not debited yet (open / under review): its amount is raised, debited when charged
 *   pending  higher cost recorded, NOT debited: needs the owner's approval in Admin (booked before automatic
 *            recovery started, or a weight over AUTO_CHARGE_MAX_RATIO × booked — likely a data error)
 *   cost     the courier's cost went up but the client already pays at least that much (an earlier re-rated
 *            estimate was higher): only the cost is recorded, nothing more to charge
 */
import { computeWeightCharge, type PricedSnapshot, type WeightCalc } from "./calc";

/** A courier amount must rise by more than ₹1 to count as a new revision (rounding in courier reports). */
export const REVISION_TOLERANCE_PAISE = 100;

export type RevisionDispute = {
  status: string; chargePaise: number; chargedAt: Date | null; carrierGrams: number; courierExtraPaise: number | null;
  bookedChargeableGrams?: number | null; calc: unknown;
};
export type RevisionShipment = { chargeableWeightGrams: number; createdAt: Date };
export type RevisionReport = { grams: number; courierExtraPaise: number | null };

export type PendingReason = "before_auto" | "over_ratio" | "not_debited";
export type RevisionPlan =
  | { action: "none"; reason: string }
  | { action: "debit" | "store" | "pending" | "cost"; calc: WeightCalc; grams: number; courierExtraPaise: number | null; targetPaise: number; deltaPaise: number; reason?: PendingReason };

type StoredCalc = { fod?: boolean; basis?: string; extraCostPreTax?: number } | null;

export function planRevision(
  d: RevisionDispute, s: RevisionShipment, priced: PricedSnapshot, report: RevisionReport,
  opts: { autoFrom: Date | null; autoForPast?: boolean; maxRatio: number },
): RevisionPlan {
  const c = (d.calc ?? null) as StoredCalc;
  if (d.status === "waived") return { action: "none", reason: "The courier accepted the client's dispute (waived)" };
  if (c?.fod) return { action: "none", reason: "FoD — the receiver pays the courier at delivery" };
  const booked = d.bookedChargeableGrams ?? s.chargeableWeightGrams;
  const grams = Math.max(Math.round(report.grams) || 0, d.carrierGrams);
  const extra = report.courierExtraPaise != null && Number.isFinite(report.courierExtraPaise) && report.courierExtraPaise > 0 ? Math.round(report.courierExtraPaise) : null;
  // what the current charge is based on: the courier's own amount, else our re-rated estimate
  const oldExtra = d.courierExtraPaise ?? c?.extraCostPreTax ?? 0;
  if (extra != null) {
    if (extra <= oldExtra + REVISION_TOLERANCE_PAISE) return { action: "none", reason: "The courier's amount is not higher than before" };
  } else {
    // a weight alone never overrides an amount the courier stated (it is the courier's real charge)
    if (d.courierExtraPaise != null) return { action: "none", reason: "The courier's stated amount stands; a new weight without an amount does not change it" };
    if (!(report.grams > d.carrierGrams)) return { action: "none", reason: "The courier weight is not higher than before" };
  }
  const calc = computeWeightCharge({ priced, bookedGrams: booked, revisedGrams: grams, courierExtraPreTax: extra });
  if (!calc) return { action: "none", reason: "Nothing more to charge at the booking rate" };
  const base = { calc, grams, courierExtraPaise: extra, targetPaise: calc.chargePaise, deltaPaise: calc.chargePaise - d.chargePaise };
  if (base.deltaPaise <= 0) return { ...base, action: "cost" };
  if (grams > booked * opts.maxRatio) return { ...base, action: "pending", reason: "over_ratio" };
  if (!d.chargedAt) return ["open", "disputed"].includes(d.status) ? { ...base, action: "store" } : { ...base, action: "pending", reason: "not_debited" };
  if (!opts.autoForPast && (!opts.autoFrom || s.createdAt.getTime() < opts.autoFrom.getTime())) return { ...base, action: "pending", reason: "before_auto" };
  return { ...base, action: "debit" };
}

export const PENDING_REASON_TEXT: Record<PendingReason, string> = {
  before_auto: "booked before automatic recovery started — debit only with the owner's approval",
  over_ratio: "courier weight is over 5× the booked weight — check it before debiting",
  not_debited: "the first discrepancy was never debited — check it before debiting",
};
