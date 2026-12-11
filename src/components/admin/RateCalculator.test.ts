import { describe, expect, it } from "vitest";
import { ALL_ELIGIBLE_COMPONENT_RULES, type ProviderQuote, priceQuote, withBaseUplift } from "@/server/pricing/engine";
import { priceAt, type RateCalcRow } from "./RateCalculator";

const q: ProviderQuote = {
  provider: "velocity", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface", mode: "B2C",
  components: [{ code: "freight", label: "Freight", amount: 6123 }, { code: "fuel", label: "Fuel", amount: 917 }, { code: "cod_fee", label: "COD", amount: 3500 }],
  taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: 500,
};

function row(upliftBps: number): RateCalcRow {
  const p = priceQuote(q, { bps: 0, source: "global", ruleId: "x", ruleVersion: 0 }, { gstBps: 1800, componentRules: ALL_ELIGIBLE_COMPONENT_RULES });
  return { key: "k", carrierName: "", serviceName: "", partnerCode: null, source: "", etaDays: null, chargeableGrams: 500, costPreTax: p.costPreTax,
    eligibleCostPreTax: p.eligibleCostPreTax, passThroughPreTax: p.passThroughPreTax, gstBps: 1800, defaultMarginBps: 1000, upliftBps, systemTotal: p.total, pending: null, warning: null };
}

describe("Admin Rate Calculator price", () => {
  for (const [adapter, uplift] of [["shipmozo", 0], ["velocity", 1000]] as const) {
    for (const margin of [0, 750, 1000, 1350, 2500]) {
      it(`matches booking (${adapter}, margin ${margin} bps)`, () => {
        const mk = withBaseUplift(adapter, { bps: margin, source: "global", ruleId: "x", ruleVersion: 0 }, "B2C");
        const booking = priceQuote(q, mk, { gstBps: 1800, componentRules: ALL_ELIGIBLE_COMPONENT_RULES });
        expect(priceAt(row(uplift), margin).total).toBe(booking.total);
      });
    }
  }
});
