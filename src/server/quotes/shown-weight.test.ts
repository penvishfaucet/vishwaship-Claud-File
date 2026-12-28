import { describe, expect, it } from "vitest";
import { shipmozoPricedGrams } from "@/lib/shipmozo-size-weight";
import { priceQuote } from "@/server/pricing/engine";
import { presentOffer } from "./present";

// Ekkam's order VSMY6WLMKQ (2026-12-28): 8 boxes, 190 kg, priced by size
const boxes = [[68, 58, 125], [85, 53, 107], [71, 41, 50], [64, 45, 49], [64, 42, 48], [40, 67, 50], [43, 48, 62], [78, 35, 59]]
  .map(([l, b, h]) => ({ count: 1, lengthMm: l * 10, breadthMm: b * 10, heightMm: h * 10, actualWeightGrams: 23_750 }));

describe("weight shown beside a rate", () => {
  it("is the weight the price follows, as measured on live rates", () => {
    expect(shipmozoPricedGrams("XpressBees LTL B2B", boxes)).toBe(404_000);
    expect(shipmozoPricedGrams("Delhivery Heavy MPS.", boxes)).toBe(363_000);
    expect(shipmozoPricedGrams("Delhivery B2B 10 CFT (For Dense Load)", boxes)).toBe(672_000);
    expect(shipmozoPricedGrams("Some new courier", boxes)).toBeNull();
    expect(shipmozoPricedGrams("TCI Express LTL B2B", boxes.map((b) => ({ ...b, actualWeightGrams: 60_000 })))).toBe(480_000); // dense load: dead weight
  });
  it("changes only what is shown: price and booked weight stay, flat plans keep their slab weight", () => {
    const q = { provider: "shipmozo", carrierCode: "xpressbees", carrierName: "Xpressbees", serviceName: "XpressBees LTL B2B", mode: "B2B" as const,
      components: [{ code: "freight" as const, label: "Freight", amount: 500_000 }], taxInclusive: false, taxRateBps: 1800, chargeableWeightGrams: 190_000 };
    const price = (x: Parameters<typeof priceQuote>[0]) => priceQuote(x, { bps: 1000, source: "global_default", version: 1 } as unknown as Parameters<typeof priceQuote>[1], { gstBps: 1800 });
    const plain = price(q), sized = price({ ...q, pricedWeightGrams: 404_000 });
    expect(sized.total).toBe(plain.total);
    expect(sized.chargeableWeightGrams).toBe(190_000);
    const offer = (p: object) => ({ ...p, quoteId: "q", payer: { sender: 1, receiver: 0 }, expiresAt: "", isDemo: false }) as unknown as Parameters<typeof presentOffer>[0];
    expect(presentOffer(offer(sized)).chargeableWeightGrams).toBe(404_000);
    expect(presentOffer(offer(plain)).chargeableWeightGrams).toBe(190_000);
    expect(presentOffer(offer({ ...sized, flatPlan: { slabGrams: 200_000, flatPaise: 1 } })).chargeableWeightGrams).toBe(190_000);
  });
});
