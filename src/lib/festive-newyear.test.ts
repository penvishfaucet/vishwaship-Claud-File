import { describe, expect, it } from "vitest";
import { currentFestival } from "./festive";

const at = (s: string) => currentFestival(new Date(s));
describe("New Year wish", () => {
  it("December: once per login, no first-login wish yet", () => expect(at("2026-12-31T18:29:00Z")).toEqual({ kind: "newyear", year: 2027, firstLogin: false, strip: true }));
  it("1 January, midnight in India: the first-login wish starts", () => expect(at("2026-12-31T18:30:00Z")).toEqual({ kind: "newyear", year: 2027, firstLogin: true, strip: true }));
  it("after 5 January: only the first-login wish, no strip", () => expect(at("2027-01-06T06:00:00Z")).toEqual({ kind: "newyear", year: 2027, firstLogin: true, strip: false }));
  it("gone on 1 February", () => { expect(at("2027-01-31T18:29:00Z")).not.toBeNull(); expect(at("2027-01-31T18:30:00Z")).toBeNull(); });
  it("Christmas is untouched", () => expect(at("2027-12-20T06:00:00Z")).toEqual({ kind: "christmas" }));
});
