import { describe, expect, it } from "vitest";
import { DEFAULT_ZONE_MIX, applyFlatPlan, ceilRupee, flatRate, flatSlab, rtoOf, withinStatePin, zoneMixFrom, zoneOf, zoneSamplePins } from "./rate-chart";

describe("zones", () => {
  it("classifies lanes like a courier rate card", () => {
    expect(zoneOf("400001", "400070")).toBe("A"); // Mumbai → Mumbai
    expect(zoneOf("400001", "411001")).toBe("B"); // Mumbai → Pune (same state)
    expect(zoneOf("400001", "560001")).toBe("C"); // metro → metro
    expect(zoneOf("400001", "302001")).toBe("D"); // rest of India
    expect(zoneOf("400001", "781001")).toBe("E"); // North-East
    expect(zoneOf("400001", "190001")).toBe("E"); // J&K
  });
  it("finds a within-state PIN in another city", () => {
    const p = withinStatePin("400001")!;
    expect(zoneOf("400001", p)).toBe("B");
    expect(withinStatePin("411001")).toBe("400001");
  });
  it("every zone A-E gets sample PINs, with backups, never in the wrong zone (owner 2026-12-08)", () => {
    for (const origin of ["110034", "249408", "400001", "302001", "781001", "160017"]) {
      for (const z of ["A", "B", "C", "D", "E"] as const) {
        const pins = zoneSamplePins(origin, z, z === "C" ? "400001" : z === "D" ? "302001" : z === "E" ? "781001" : undefined);
        if (z === "C" && !["110", "400"].includes(origin.slice(0, 3))) { expect(pins, `${origin} zone C`).toEqual([]); continue; } // non-metro pickup: no zone C
        expect(pins.length, `${origin} zone ${z}`).toBeGreaterThan(0);
        if (z !== "A" && z !== "B") for (const p of pins) expect(p.slice(0, 3)).not.toBe(origin.slice(0, 3));
      }
      expect(zoneSamplePins(origin, "C").length + zoneSamplePins(origin, "D").length).toBeGreaterThan(2); // backups exist
    }
    expect(withinStatePin("110034")).toBe("132103"); // Delhi: the region around NCR (Panipat) — NCR itself is zone A
    expect(zoneSamplePins("302001", "D")[0]).not.toBe("302001"); // a Jaipur pickup never samples Jaipur as rest of India
    expect(zoneSamplePins("781001", "E")[0]).toBe("180001"); // Guwahati pickup: NE / J&K sample outside Assam
  });
  it("builds the client's zone mix from their orders, or none with too little history", () => {
    expect(zoneMixFrom([{ origin: "400001", dest: "400070" }])).toBeNull();
    const mix = zoneMixFrom([...Array(15).fill({ origin: "400001", dest: "302001" }), ...Array(5).fill({ origin: "400001", dest: "781001" })])!;
    expect(mix).toMatchObject({ D: 75, E: 25, A: 0 });
  });
});

describe("RTO", () => {
  it("uses the RTO line when the courier gives one, else forward freight + fuel; GST included", () => {
    expect(rtoOf([{ code: "freight", costPreTax: 4000, sellPreTax: 5000 }, { code: "rto", costPreTax: 3000, sellPreTax: 3600 }], 1800)).toEqual({ sell: 4248, cost: 3540 });
    expect(rtoOf([{ code: "freight", costPreTax: 4000, sellPreTax: 5000 }, { code: "fuel", costPreTax: 500, sellPreTax: 600 }, { code: "cod_fee", costPreTax: 3000, sellPreTax: 3000 }], 1800))
      .toEqual({ sell: 6608, cost: 5310 }); // COD fee is not charged again on RTO
  });
});

describe("Flat (all-India) rate", () => {
  const cells = [
    { zone: "A" as const, sell: 3000, cost: 2500 }, { zone: "B" as const, sell: 3500, cost: 2900 }, { zone: "C" as const, sell: 4000, cost: 3300 },
    { zone: "D" as const, sell: 4500, cost: 3700 }, { zone: "E" as const, sell: 6000, cost: 5000 },
  ];
  it("is the client's average over their zone mix", () => {
    const r = flatRate(cells, DEFAULT_ZONE_MIX)!;
    // 0.1×3000 + 0.2×3500 + 0.2×4000 + 0.4×4500 + 0.1×6000 = 4200
    expect(r.average).toBe(4200);
    expect(r.flat).toBe(4200); // not lifted to the costliest zone any more (owner 2026-12-07)
    // safety floor = average cost over the mix (₹34.70) + 5%
    expect(r.floor).toBe(3644);
  });
  it("is lifted to average cost + 5% when the margins are thin", () => {
    const r = flatRate(cells.map((c) => ({ ...c, sell: c.cost })), DEFAULT_ZONE_MIX)!;
    expect(r.flat).toBe(3700); // ₹36.44 → whole rupees up
  });
  it("is never below the average cost of the client's mix, whatever the mix", () => {
    for (const mix of [DEFAULT_ZONE_MIX, { A: 100, B: 0, C: 0, D: 0, E: 0 }, { A: 0, B: 0, C: 0, D: 0, E: 100 }]) {
      const r = flatRate(cells, mix)!;
      const total = Object.values(mix).reduce((t, v) => t + v, 0);
      const avgCost = cells.reduce((t, c) => t + c.cost * (mix[c.zone] ?? 0), 0) / total;
      expect(r.flat).toBeGreaterThan(avgCost);
    }
  });
  it("a costlier lane booked on the flat plan is charged at its own cost, never below", () => {
    const flat = flatRate(cells, DEFAULT_ZONE_MIX)!.flat; // ₹42 incl. GST
    const zoneE = { gstBps: 1800, costPreTax: 5000, sellingSubtotal: 6000, gst: 1080, total: 7080,
      lines: [{ code: "freight", costPreTax: 5000, sellPreTax: 6000 }] };
    const booked = applyFlatPlan(zoneE, flat);
    expect(booked.sellingSubtotal).toBe(5000);
    expect(booked.sellingSubtotal).toBeGreaterThanOrEqual(zoneE.costPreTax);
  });
  it("leaves out zones the courier does not serve, and rounds up to whole rupees", () => {
    const r = flatRate([{ zone: "A", sell: 3010, cost: 2000 }, { zone: "E", sell: 0, cost: 0 }], DEFAULT_ZONE_MIX)!;
    expect(r.flat).toBe(3100);
    expect(flatRate([], DEFAULT_ZONE_MIX)).toBeNull();
    expect(ceilRupee(3001)).toBe(3100);
  });
});

describe("Flat plan at booking", () => {
  const priced = (sell: number, cost: number, cod = 0) => ({
    lines: [{ code: "freight", costPreTax: cost, sellPreTax: sell }, ...(cod ? [{ code: "cod_fee", costPreTax: cod, sellPreTax: cod }] : [])],
    sellingSubtotal: sell + cod, gst: Math.round(((sell + cod) * 1800) / 10_000), total: 0, gstBps: 1800, costPreTax: cost + cod,
  });
  it("charges the flat rate (incl. GST) whatever the zone", () => {
    const near = applyFlatPlan(priced(3000, 2500), 5900); // flat ₹59 incl GST = ₹50 + GST
    expect(near.sellingSubtotal).toBe(5000);
    expect(near.total).toBe(5900);
    const far = applyFlatPlan(priced(7000, 4500), 5900);
    expect(far.total).toBe(5900);
    expect(far.lines.reduce((t, l) => t + l.sellPreTax, 0)).toBe(far.sellingSubtotal); // breakdown adds up
  });
  it("adds the COD charge on top", () => {
    const r = applyFlatPlan(priced(3000, 2500, 3000), 5900);
    expect(r.sellingSubtotal).toBe(8000);
  });
  it("is never below the actual cost of this shipment", () => {
    const r = applyFlatPlan(priced(9000, 6010), 5900);
    expect(r.sellingSubtotal).toBe(6010); // the cost (₹60.10), above the ₹50 flat
  });
  it("picks the slab that covers the chargeable weight", () => {
    expect(flatSlab([500, 1000, 2000, 5000, 10000], 500)).toBe(500);
    expect(flatSlab([500, 1000, 2000, 5000, 10000], 1200)).toBe(2000);
    expect(flatSlab([500, 1000, 2000, 5000, 10000], 12000)).toBeNull();
  });
});

describe("zone matrix (owner 2026-12-08)", () => {
  it("puts Delhi's neighbours in zone B and every state in a zone", async () => {
    const { zoneMatrix } = await import("./rate-chart");
    expect(zoneOf("110034", "122001")).toBe("A"); // Delhi → Gurugram: one NCR city for couriers
    expect(zoneOf("121003", "201301")).toBe("A"); // Faridabad → Noida
    expect(zoneOf("110034", "250001")).toBe("B"); // Delhi → Meerut: the region
    expect(zoneSamplePins("121003", "B").every((p) => !["110", "121", "122", "201"].includes(p.slice(0, 3)))).toBe(true);
    const m = zoneMatrix("110034");
    expect(m.find((x) => x.city === "Gurugram")?.zone).toBe("A");
    expect(m.find((x) => x.city === "Mumbai")?.zone).toBe("C");
    expect(m.find((x) => x.city === "Jaipur")?.zone).toBe("D");
    expect(m.find((x) => x.city === "Guwahati")?.zone).toBe("E");
    expect(m.find((x) => x.city === "New Delhi")?.zone).toBe("A");
    expect(zoneMatrix("12")).toEqual([]);
  });
});

describe("zone C only from a metro pickup (owner 2026-12-08)", () => {
  it("has no metro-to-metro sample from Haridwar, but has one from Delhi", () => {
    expect(zoneSamplePins("249402", "C")).toEqual([]);
    expect(zoneSamplePins("110034", "C").length).toBeGreaterThan(0);
  });
});
