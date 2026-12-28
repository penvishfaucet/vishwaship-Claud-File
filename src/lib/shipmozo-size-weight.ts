/** Shipmozo prices B2B cargo by box size too, but its rate reply does not say which weight it used. These divisors were
 *  measured on live rates on 2026-12-28 (two box sets, 110086 → 800008): the price of the real boxes equals the price of
 *  exactly this dead weight. For DISPLAY only: prices, bookings and weight disputes never use it. A service that was not
 *  measured gives null, so nothing is guessed. */
const DIVISORS: Array<[RegExp, number]> = [
  [/^delhivery b2b 10 cft\b/, 2700],
  [/^(delhivery heavy mps|delhivery surface 10kg mps|movin b2b ltl air)$/, 5000],
  [/^(ekart b2b|ekart heavy mps|xpressbees ltl b2b|tci express ltl b2b|dtdc b2b ltl|delhivery b2b ltl ii|delhivery b2b ltl - n1 special|dp world b2b ltl|rivigo ltl b2b|gati b2b ltl|bluedart ltl b2b prime)$/, 4500],
];

/** The weight the price follows: dead weight or box size, whichever is more (size rounded up to the kg). */
export function shipmozoPricedGrams(serviceName: string, packages: Array<{ count: number; lengthMm: number; breadthMm: number; heightMm: number; actualWeightGrams: number }>): number | null {
  const name = serviceName.toLowerCase().replace(/\s+/g, " ").replace(/\.$/, "").trim();
  const divisor = DIVISORS.find(([re]) => re.test(name))?.[1];
  if (!divisor) return null;
  const actual = packages.reduce((t, p) => t + p.actualWeightGrams * p.count, 0);
  const cm3 = packages.reduce((t, p) => t + Math.ceil(p.lengthMm / 10) * Math.ceil(p.breadthMm / 10) * Math.ceil(p.heightMm / 10) * p.count, 0);
  return Math.max(actual, Math.ceil(cm3 / divisor) * 1000);
}
