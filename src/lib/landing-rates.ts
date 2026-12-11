/**
 * Franchise Rate List = the Meta-ads landing page "Check Shipping Rates" (owner 2026-12-05).
 * Pickup PIN + delivery PIN + weight only; everything else has a fixed default.
 */

/** Margin on each courier partner's own rate: 10%, Velocity 15%. No base uplift, no plans. */
export const LANDING_MARGIN = { default: 1000, byAdapter: { velocity: 1500 } as Record<string, number> };

/** Above this weight the page shows B2B rates; up to and including it, B2C. */
export const B2B_ABOVE_KG = 15;
export const modeForKg = (kg: number): "B2C" | "B2B" => (kg > B2B_ABOVE_KG ? "B2B" : "B2C");

/** Invoice value sent with every check (Delhivery B2B will not quote without one). */
export const DEFAULT_INVOICE_RUPEES = 5000;

/**
 * One cube box whose volumetric weight stays below the real weight (÷5000 → 0.6×; CFT at 6 kg/ft³ → 0.64×),
 * so the chargeable weight is the weight the visitor typed.
 */
export function defaultBox(kg: number) {
  const side = Math.min(200, Math.max(10, Math.floor(Math.cbrt(kg * 3000))));
  return { count: 1, lengthCm: side, breadthCm: side, heightCm: side, weightKg: kg };
}

/** One box size on the calculator (owner 2026-12-12): how many, the weight of each (kg), and L × B × H in cm (optional). */
export type CalcBox = { count: number; weightKg: number; lengthCm?: number; breadthCm?: number; heightCm?: number };

/** Packages to quote: each box size with its own L × B × H; a size left blank = a cube that keeps the weight typed. */
export function checkPackages(v: { weightKg?: number; boxes?: CalcBox[] }) {
  if (!v.boxes?.length) return [defaultBox(v.weightKg!)];
  return v.boxes.map((b) => (b.lengthCm && b.breadthCm && b.heightCm
    ? { count: b.count, lengthCm: b.lengthCm, breadthCm: b.breadthCm, heightCm: b.heightCm, weightKg: b.weightKg }
    : { ...defaultBox(b.weightKg), count: b.count }));
}
