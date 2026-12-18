import { describe, expect, it } from "vitest";
import { DEFAULT_ALLIN, allinCodExtra, allinCost, allinFits, allinSlab, allinSpeed, applyAllin, preTax, suggestCell } from "./allin";

const line = (code: string, cost: number, sell = cost) => ({ code, label: code, costPreTax: cost, sellPreTax: sell, markupEligible: true });
const priced = (freight: number, cod = 0) => {
  const lines = [line("freight", freight, Math.round(freight * 1.15)), ...(cod ? [line("cod_fee", cod, Math.round(cod * 1.15))] : [])];
  const sub = lines.reduce((t, l) => t + l.sellPreTax, 0);
  return { lines, costPreTax: freight + cod, sellingSubtotal: sub, gstBps: 1800, gst: Math.round(sub * 0.18), total: Math.round(sub * 1.18) };
};

describe("Flat All-in (owner 2026-12-18)", () => {
  it("speed and slab", () => {
    expect(allinSpeed("Delhivery Surface 0.5 Kg")).toBe("surface");
    expect(allinSpeed("Blue Dart Air")).toBe("express");
    expect(allinSpeed("Xpressbees Express")).toBe("express");
    expect(allinSpeed("XpressBees Standard 1 Kg")).toBe("surface");
    expect(allinSlab(500)).toBe(500);
    expect(allinSlab(1200)).toBe(2000);
    expect(allinSlab(2500)).toBe(3000);
    expect(allinSlab(10_001)).toBeNull();
  });

  it("all-in cost = partner bill (incl. COD charge) + RTO share", () => {
    const p = priced(4000, 3000); // ₹40 freight + ₹30 COD
    expect(allinCost(p, DEFAULT_ALLIN)).toBe(7000 + 800); // 20% of the ₹40 return
  });

  it("one price with COD included; the COD line shows only the extra above the cap", () => {
    const p = priced(4000, 3000);
    const a = applyAllin(p, 9900, 500, "surface", 0, DEFAULT_ALLIN);
    expect(a.total).toBe(9900 - (9900 - preTax(9900, 1800)) + Math.round(preTax(9900, 1800) * 0.18));
    expect(a.sellingSubtotal).toBe(preTax(9900, 1800));
    expect(a.lines.find((l) => l.code === "cod_fee")!.sellPreTax).toBe(0);
    expect(a.costPreTax).toBe(7000);
    expect(a.allin.rtoCostPrePaise).toBe(4000);
    const extra = allinCodExtra(500_000, DEFAULT_ALLIN); // ₹5,000 COD, ₹2,500 included → 2% of ₹2,500
    expect(extra).toBe(5000);
    const b = applyAllin(p, 9900, 500, "surface", extra, DEFAULT_ALLIN);
    expect(b.sellingSubtotal).toBe(preTax(9900, 1800) + 5000);
    expect(b.lines.reduce((t, l) => t + l.sellPreTax, 0)).toBe(b.sellingSubtotal);
  });

  it("a shipment that would earn less than the minimum is not offered (never a loss)", () => {
    expect(allinFits(priced(4000, 3000), 9900, 0, DEFAULT_ALLIN)).toBe(true); // ₹83.90 vs ₹78 × 1.05
    expect(allinFits(priced(7000, 3000), 9900, 0, DEFAULT_ALLIN)).toBe(false); // ₹114 all-in cost
  });

  it("card price = mix-weighted average of the three cheapest couriers + target profit, not the dearest zone", () => {
    const mix = { A: 10, B: 20, C: 0, D: 60, E: 10 };
    const couriers = {
      Delhivery: { A: 6000, B: 6500, D: 7000, E: 9000 },
      Xpressbees: { A: 5500, B: 6000, D: 6800, E: 8800 },
      Ekart: { A: 6000, B: 6200, D: 7200 },
      BlueDart: { A: 9000, B: 9500, D: 11000, E: 13000 },
    };
    const c = suggestCell(couriers, mix, DEFAULT_ALLIN, 1800)!;
    const avgX = (5500 * 10 + 6000 * 20 + 6800 * 60 + 8800 * 10) / 100;
    expect(c.basisCostPaise).toBeLessThan(7500); // far below the dearest zone (₹90+)
    expect(c.basisCostPaise).toBeGreaterThan(avgX - 1);
    const pre = preTax(c.pricePaise, 1800);
    expect(pre / c.basisCostPaise).toBeGreaterThanOrEqual(1.15);
    expect(pre / c.basisCostPaise).toBeLessThan(1.17);
    expect([...c.couriers, ...c.partial]).toContain("Xpressbees"); // fits A, B, D; not the remote zone E
    expect(c.couriers).not.toContain("BlueDart");
    expect(c.pricePaise % 100).toBe(0);
  });
});

describe("Flat All-in remote lane", () => {
  it("protected price = all-in cost + least profit, never a loss", async () => {
    const { allinProtectedPrice, allinCost: cost } = await import("./allin");
    const p = priced(9000, 3000);
    const pr = allinProtectedPrice(p, 0, DEFAULT_ALLIN);
    expect(preTax(pr, 1800)).toBeGreaterThanOrEqual(Math.ceil(cost(p, DEFAULT_ALLIN) * 1.05) - 1);
    expect(pr % 100).toBe(0);
  });
});
