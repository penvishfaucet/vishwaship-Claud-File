import { describe, expect, it } from "vitest";
import { byCustomerPrice, sortByCustomerPrice } from "./offer-order";

// Owner 2026-12-14: every courier rate list strictly cheapest first, dearest last.
type O = { id: string; total: number; pending?: string | null; etaDays?: number | null; featured?: boolean; recommended?: boolean; carrierName?: string; serviceName?: string };

describe("courier rates: cheapest first (owner 2026-12-14)", () => {
  const offers: O[] = [
    { id: "velocity-dear", total: 9_000, featured: true, recommended: true },
    { id: "mid", total: 5_000 },
    { id: "cheap", total: 3_900 },
    { id: "velocity-cheap", total: 4_428, featured: true },
    { id: "dearest", total: 12_000 },
  ];

  it("sorts by the price the customer pays, ascending; featured / recommended do not move a card", () => {
    expect(sortByCustomerPrice(offers).map((o) => o.id)).toEqual(["cheap", "velocity-cheap", "mid", "velocity-dear", "dearest"]);
  });

  it("every neighbour pair is in order (no uneven jumps)", () => {
    const list = sortByCustomerPrice(offers);
    for (let i = 1; i < list.length; i++) expect(list[i].total).toBeGreaterThanOrEqual(list[i - 1].total);
  });

  it("rate-pending (not bookable) offers go after the priced ones, cheapest first among themselves", () => {
    const list = sortByCustomerPrice([...offers, { id: "pending-cheap", total: 100, pending: "confirming" }, { id: "pending", total: 50, pending: "x" }]);
    expect(list.map((o) => o.id).slice(-2)).toEqual(["pending", "pending-cheap"]);
  });

  it("same price: faster delivery first, then by name; unknown ETA last", () => {
    const tie: O[] = [
      { id: "no-eta", total: 5_000, carrierName: "A" },
      { id: "slow", total: 5_000, etaDays: 5 },
      { id: "fast-b", total: 5_000, etaDays: 2, carrierName: "B" },
      { id: "fast-a", total: 5_000, etaDays: 2, carrierName: "A" },
    ];
    expect([...tie].sort(byCustomerPrice).map((o) => o.id)).toEqual(["fast-a", "fast-b", "slow", "no-eta"]);
  });

  it("does not change the input list", () => {
    const copy = [...offers];
    sortByCustomerPrice(offers);
    expect(offers).toEqual(copy);
  });
});
