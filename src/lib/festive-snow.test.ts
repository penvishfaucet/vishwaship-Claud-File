import { describe, expect, it } from "vitest";
import { snowSeason } from "./festive";

describe("snowSeason", () => {
  it("lasts through 1 January 2027 in India and is gone at midnight", () => {
    expect(snowSeason(new Date("2026-12-29T14:00:00+05:30"))).toBe(true);
    expect(snowSeason(new Date("2027-01-01T23:59:59+05:30"))).toBe(true);
    expect(snowSeason(new Date("2027-01-02T00:00:00+05:30"))).toBe(false);
    expect(snowSeason(new Date("2027-12-28T12:00:00+05:30"))).toBe(false);
  });
});
