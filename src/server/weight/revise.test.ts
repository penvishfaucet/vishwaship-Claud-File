import { describe, expect, it } from "vitest";
import { planRevision, type RevisionDispute } from "./revise";

// VSMWW48ZOX as booked (live 2026-11-25): Shipmozo shipping ₹291 + COD ("Overhead") ₹40 = ₹331 pre-tax, 15% margin,
// GST 18% → ₹449.17. First discrepancy 18 → 21.5 kg, Shipmozo extra ₹15 → client debited ₹20.35.
const priced = { lines: [{ code: "freight", costPreTax: 29_100, markupEligible: true }, { code: "other", costPreTax: 4_000, markupEligible: true }], markup: { bps: 1500 }, gstBps: 1800 };
const ship = { chargeableWeightGrams: 18_000, createdAt: new Date("2026-11-25T12:45:00Z") };
const first: RevisionDispute = { status: "charged", chargePaise: 2_035, chargedAt: new Date("2026-11-30T06:30:00Z"), carrierGrams: 21_500, courierExtraPaise: 1_500, bookedChargeableGrams: 18_000,
  calc: { basis: "courier", extraCostPreTax: 1_500 } };
const after = { autoFrom: new Date("2026-11-01T00:00:00Z"), maxRatio: 5 }; // booked after automatic recovery started
// Shipmozo later: 30.51 kg, shipping ₹432 → extra ₹141 over the booking
const later = { grams: 30_510, courierExtraPaise: 14_100 };

describe("courier revises a weight discrepancy again (VSMWW48ZOX)", () => {
  it("debits the difference so the client pays Shipmozo's real cost + the booking margin + GST", () => {
    const p = planRevision(first, ship, priced, later, after);
    expect(p.action).toBe("debit");
    if (p.action === "none") return;
    // cost ₹331 + ₹141 = ₹472 → ×1.15 = ₹542.80 + GST ₹97.70 = ₹640.50; before ₹449.17 → ₹191.33 for the discrepancy
    expect(p.calc.after).toMatchObject({ costPreTax: 47_200, subtotal: 54_280, gst: 9_770, total: 64_050 });
    expect(p.targetPaise).toBe(19_133);
    expect(p.deltaPaise).toBe(19_133 - 2_035); // ₹170.98 more
    expect(p.grams).toBe(30_510);
    // the client now pays at least Shipmozo's ₹556.96 (incl. GST)
    expect(44_917 + p.targetPaise).toBeGreaterThanOrEqual(55_696);
  });

  it("booked before automatic recovery started: recorded, waits for the owner (never debited on deploy)", () => {
    const p = planRevision(first, ship, priced, later, { autoFrom: new Date("2026-12-06T00:00:00Z"), maxRatio: 5 });
    expect(p).toMatchObject({ action: "pending", reason: "before_auto", deltaPaise: 17_098 });
    expect(planRevision(first, ship, priced, later, { autoFrom: null, maxRatio: 5 })).toMatchObject({ action: "pending", reason: "before_auto" });
    // Delhivery B2B top-ups were already automatic for older shipments (owner 2026-12-02)
    expect(planRevision(first, ship, priced, later, { autoFrom: null, autoForPast: true, maxRatio: 5 }).action).toBe("debit");
  });

  it("the same or a lower courier figure again does nothing (no double debit)", () => {
    const done = { ...first, chargePaise: 19_133, carrierGrams: 30_510, courierExtraPaise: 14_100 };
    expect(planRevision(done, ship, priced, later, after).action).toBe("none");
    expect(planRevision(done, ship, priced, { grams: 30_510, courierExtraPaise: 14_150 }, after).action).toBe("none"); // within ₹1
    expect(planRevision(first, ship, priced, { grams: 21_500, courierExtraPaise: 1_000 }, after).action).toBe("none");
  });

  it("a weight alone never overrides an amount the courier stated", () => {
    expect(planRevision(first, ship, priced, { grams: 30_510, courierExtraPaise: null }, after).action).toBe("none");
  });

  it("re-rated discrepancy (no courier amount): a higher weight re-rates at the booking rate", () => {
    const rerated = { ...first, courierExtraPaise: null, calc: { basis: "rerated", extraCostPreTax: 5_658 } };
    const p = planRevision(rerated, ship, priced, { grams: 24_000, courierExtraPaise: null }, after);
    expect(p.action).toBe("debit");
    expect(planRevision(rerated, ship, priced, { grams: 21_500, courierExtraPaise: null }, after).action).toBe("none");
  });

  it("waived, FoD, not yet debited, and a weight over 5× booked", () => {
    expect(planRevision({ ...first, status: "waived" }, ship, priced, later, after).action).toBe("none");
    expect(planRevision({ ...first, calc: { fod: true } }, ship, priced, later, after).action).toBe("none");
    expect(planRevision({ ...first, status: "open", chargedAt: null }, ship, priced, later, after)).toMatchObject({ action: "store", targetPaise: 19_133 });
    expect(planRevision({ ...first, status: "accepted", chargedAt: null }, ship, priced, later, after)).toMatchObject({ action: "pending", reason: "not_debited" });
    expect(planRevision(first, ship, priced, { grams: 95_000, courierExtraPaise: 90_000 }, after)).toMatchObject({ action: "pending", reason: "over_ratio" });
  });

  it("cost went up but an earlier re-rated estimate already covers it: cost recorded, nothing more charged", () => {
    const high = { ...first, courierExtraPaise: null, chargePaise: 30_000, calc: { basis: "rerated", extraCostPreTax: 1_000 } };
    expect(planRevision(high, ship, priced, later, after).action).toBe("cost");
  });
});
