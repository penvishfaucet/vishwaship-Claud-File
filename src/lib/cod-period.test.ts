import { describe, expect, it } from "vitest";
import { codRange, codRangeQuery, inCodRange } from "./cod-period";

const NOW = new Date("2026-12-05T10:00:00+05:30"); // a Saturday
const r = (p: string, f?: string, t?: string) => { const x = codRange(p, f, t, NOW); return x && [x.from, x.to]; };

describe("COD periods", () => {
  it("week (Mon–Sun), month, quarter, and the ones before", () => {
    expect(r("this_week")).toEqual(["2026-11-30", "2026-12-06"]);
    expect(r("last_week")).toEqual(["2026-11-23", "2026-11-29"]);
    expect(r("this_month")).toEqual(["2026-12-01", "2026-12-31"]);
    expect(r("last_month")).toEqual(["2026-11-01", "2026-11-30"]);
    expect(r("this_quarter")).toEqual(["2026-10-01", "2026-12-31"]);
    expect(r("last_quarter")).toEqual(["2026-07-01", "2026-09-30"]);
    expect(r("all")).toBeNull();
  });
  it("custom dates, also when picked without choosing Custom; reversed dates are put in order", () => {
    expect(r("custom", "2026-11-10", "2026-11-20")).toEqual(["2026-11-10", "2026-11-20"]);
    expect(r("all", "2026-11-20", "2026-11-10")).toEqual(["2026-11-10", "2026-11-20"]);
    expect(r("custom", "", "")).toBeNull();
    expect(codRangeQuery(codRange("custom", "2026-11-10", "2026-11-20", NOW))).toBe("&period=custom&from=2026-11-10&to=2026-11-20");
    expect(codRangeQuery(codRange("this_month", null, null, NOW))).toBe("&period=this_month");
  });
  it("an order counts on its delivery day (IST), else its booking day", () => {
    const m = codRange("this_month", null, null, NOW);
    expect(inCodRange({ deliveredAt: new Date("2026-11-30T20:00:00Z"), bookedAt: new Date("2026-11-20") }, m)).toBe(true); // 1 Dec 01:30 IST
    expect(inCodRange({ deliveredAt: null, bookedAt: new Date("2026-11-29T10:00:00Z") }, m)).toBe(false);
  });
});
