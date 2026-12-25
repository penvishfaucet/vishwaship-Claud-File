import { describe, expect, it } from "vitest";
import { firstWithPush, pushLabel, pushedOffer } from "./push-courier";

type O = { id: string; total: number; push?: boolean; etaDays?: number | null; pending?: string | null; warning?: string | null };
const list: O[] = [
  { id: "amazon", total: 3582 }, { id: "shadowfax", total: 3800, etaDays: 2 }, { id: "ekart", total: 3894, etaDays: 3 },
  { id: "ours", total: 4050, etaDays: 4, push: true }, { id: "bluedart", total: 4956, etaDays: 2 },
];
const withEta = (d: number | null) => list.map((o) => (o.push ? { ...o, etaDays: d } : o));

describe("Delhivery B2C is the recommended courier (owner 2026-12-26)", () => {
  it("finds our Delhivery B2C whatever its price; none when it cannot be booked", () => {
    expect(pushedOffer(list)?.id).toBe("ours");
    expect(pushedOffer(list.map((o) => ({ ...o, provider: o.push ? "delhivery_b2c" : "velocity", push: undefined })))?.id).toBe("ours");
    expect(pushedOffer(list.map((o) => ({ ...o, warning: "refused" })))).toBeNull();
    expect(pushedOffer(list.map((o) => ({ ...o, pending: "rate" })))).toBeNull();
    expect(pushedOffer(list.filter((o) => !o.push))).toBeNull();
  });
  it("says Fastest delivery only when no other courier on the list shows fewer days", () => {
    const label = (d: number | null) => { const l = withEta(d); return pushLabel(pushedOffer(l)!, l); };
    expect(label(4)).toBe("Recommended");
    expect(label(null)).toBe("Recommended");
    expect(label(2)).toBe("Recommended · Fastest delivery");
    expect(label(1)).toBe("Recommended · Fastest delivery");
  });
  it("a shortened list still shows it, and stays cheapest first", () => {
    expect(firstWithPush(list, 2).map((o) => o.id)).toEqual(["amazon", "ours"]);
    expect(firstWithPush(list, 4).map((o) => o.id)).toEqual(["amazon", "shadowfax", "ekart", "ours"]);
    expect(firstWithPush(list.filter((o) => !o.push), 2)).toHaveLength(2);
  });
});
