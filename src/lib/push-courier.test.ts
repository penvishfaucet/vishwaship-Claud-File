import { describe, expect, it } from "vitest";
import { orderText, pushLabel, pushedOffer, sortForDisplay } from "./push-courier";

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
  it("stands first whatever its price, then the cheapest to the dearest", () => {
    const ids = (l: O[]) => sortForDisplay(l).map((o) => o.id);
    const mixed = [...list].reverse();
    expect(ids(mixed)).toEqual(["ours", "amazon", "shadowfax", "ekart", "bluedart"]);
    expect(ids(mixed.map((o) => (o.push ? { ...o, total: 99_900 } : o)))[0]).toBe("ours");
    expect(orderText(list)).toBe("recommended first, then lowest price");
    expect(mixed[0].id).toBe("bluedart"); // the input is left as it is
  });
  it("not bookable or not served: strictly cheapest first as before", () => {
    const without = list.filter((o) => !o.push);
    expect(sortForDisplay(without).map((o) => o.id)).toEqual(["amazon", "shadowfax", "ekart", "bluedart"]);
    expect(orderText(without)).toBe("lowest price first");
    expect(sortForDisplay(list.map((o) => (o.push ? { ...o, warning: "refused" } : o))).at(-1)?.id).toBe("ours");
  });
});
