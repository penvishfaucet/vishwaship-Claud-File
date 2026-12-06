/**
 * RTO risk of one order (owner 2026-12-06): High / Medium / Low with a one-line reason, shown on the Orders lists.
 * Worked out from Vishwaship's own history only — the buyer's past orders (by mobile number, counts only) and how
 * often parcels to the delivery PIN come back. "new" = nothing to judge by yet.
 */
export type RtoRiskLevel = "high" | "medium" | "low" | "new";
export type RtoRisk = { level: RtoRiskLevel; remark: string };
export type BuyerCounts = { delivered: number; returned: number; refused: number };
export type PinCounts = { delivered: number; rto: number; scope: "pin" | "area" };

export const RTO_RISK_LABEL: Record<RtoRiskLevel, string> = { high: "High", medium: "Medium", low: "Low", new: "Not known" };

/** A PIN needs this many finished shipments before its RTO rate is used (an area — first 3 digits — needs more). */
export const PIN_MIN = 8, AREA_MIN = 20;
const pct = (a: number, b: number) => (b ? Math.round((a * 100) / b) : 0);

export function rtoRiskOf(cod: boolean, buyer: BuyerCounts | null, pin: PinCounts | null): RtoRisk {
  const bad = buyer ? buyer.returned + buyer.refused : 0;
  const n = buyer ? buyer.delivered + bad : 0;
  const share = n ? bad / n : 0;
  const pinN = pin ? pin.delivered + pin.rto : 0;
  const pinRto = pin ? pct(pin.rto, pinN) : 0;
  const where = pin?.scope === "area" ? "this area" : "this PIN";
  const orders = (k: number) => `${k} past order${k === 1 ? "" : "s"}`;

  if (n >= 2 && share >= 0.5) return { level: "high", remark: `This buyer returned or refused ${bad} of ${orders(n)}. ${cod ? "Ask for Prepaid, or confirm on call before shipping." : "Confirm the address on call before shipping."}` };
  if (pin && cod && pinRto >= 30) return { level: "high", remark: `Parcels to ${where} come back often — RTO ${pinRto}% of ${pinN} shipments. Confirm the COD order with the buyer before shipping.` };
  if (bad >= 1 && share >= 0.2) return { level: "medium", remark: `This buyer returned or refused ${bad} of ${orders(n)}. Confirm on WhatsApp / call before shipping.` };
  if (pin && pinRto >= (cod ? 18 : 30)) return { level: "medium", remark: `RTO to ${where} is ${pinRto}% of ${pinN} shipments. ${cod ? "Confirm the COD order before shipping." : "Check the address before shipping."}` };
  if (n >= 1) return { level: "low", remark: `This buyer accepted ${buyer!.delivered} of ${orders(n)}.` };
  if (pin) return { level: "low", remark: `New buyer. RTO to ${where} is low — ${pinRto}% of ${pinN} shipments.` };
  if (!cod) return { level: "low", remark: "Prepaid order — prepaid parcels are rarely returned. No history for this buyer or PIN yet." };
  return { level: "new", remark: "New buyer and no delivery history for this PIN yet. For a first COD order, WhatsApp COD confirmation helps." };
}
