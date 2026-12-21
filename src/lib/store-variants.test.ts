import { describe, expect, it } from "vitest";
import { isColourOption, mergeValues, rebuildVariants, valueSuggestions } from "./store-variants";

type R = { id: string | null; values: string[]; price: string };
const row = (id: string | null, values: string[], price = "100"): R => ({ id, values, price });
const make = (values: string[], like: R | null): R => ({ id: null, values, price: like?.price ?? "base" });
const names = (rows: R[]) => rows.map((r) => r.values.join("/"));

describe("option values", () => {
  it("splits typed text, trims it and drops repeats in any letter case", () => {
    expect(mergeValues(["S"], " s, M ;L\nXL,, m")).toEqual(["S", "M", "L", "XL"]);
    expect(mergeValues([], Array.from({ length: 80 }, (_, i) => `v${i}`).join(","))).toHaveLength(50);
  });
  it("offers values that fit the option", () => {
    expect(valueSuggestions("Size")).toContain("XL");
    expect(valueSuggestions("Pack Size")).toContain("Pack of 2");
    expect(valueSuggestions("Colour")).toContain("Black");
    expect(valueSuggestions("Something")).toEqual([]);
    expect(isColourOption("Color")).toBe(true);
  });
});

describe("rebuildVariants", () => {
  it("keeps typed rows when a value is added; the new row starts from its closest one", () => {
    const cur = [row("a", ["Red", "S"], "150"), row("b", ["Blue", "S"], "250")];
    const out = rebuildVariants([["Red", "Blue"], ["S", "M"]], cur, cur, [], make);
    expect(names(out)).toEqual(["Red/S", "Red/M", "Blue/S", "Blue/M"]);
    expect(out.map((r) => r.id)).toEqual(["a", null, "b", null]);
    expect(out.map((r) => r.price)).toEqual(["150", "150", "250", "250"]);
  });
  it("adding an option keeps every saved row, on its first value", () => {
    const orig = [row("a", ["Red"], "150"), row("b", ["Blue"], "250")];
    const blank = orig.map((r) => ({ ...r, values: [...r.values, ""] }));
    const wait = rebuildVariants([["Red", "Blue"], []], blank, orig, [], make);
    expect(wait.map((r) => r.id)).toEqual(["a", "b"]);
    const out = rebuildVariants([["Red", "Blue"], ["S", "M"]], wait, orig, [], make);
    expect(names(out)).toEqual(["Red/S", "Red/M", "Blue/S", "Blue/M"]);
    expect(out.map((r) => r.id)).toEqual(["a", null, "b", null]);
    expect(out[3].price).toBe("250");
  });
  it("a value removed and added again gets its saved row back, and no id is used twice", () => {
    const orig = [row("a", ["Red"]), row("b", ["Blue"], "250")];
    const less = rebuildVariants([["Red"]], orig, orig, [], make);
    expect(less.map((r) => r.id)).toEqual(["a"]);
    const back = rebuildVariants([["Red", "Blue"]], less, orig, [], make);
    expect(back.map((r) => [r.id, r.price])).toEqual([["a", "100"], ["b", "250"]]);
    // option taken away again: the row without an id finds its saved one, with the price typed since
    const undo = rebuildVariants([["Red"]], [row(null, ["Red"], "175")], orig, [], make);
    expect(undo).toEqual([row("a", ["Red"], "175")]);
    const ids = rebuildVariants([["Red", "Blue"], ["S", "M"]], [row("a", ["Red", ""]), row("a2", ["Red", "M"])], [], [], make).map((r) => r.id).filter(Boolean);
    expect(new Set(ids).size).toBe(ids.length);
  });
  it("removed combinations stay away, also for an option added later", () => {
    expect(names(rebuildVariants([["Red", "Blue"], ["S", "M"]], [], [], [["Blue", "M"]], make))).toEqual(["Red/S", "Red/M", "Blue/S"]);
    expect(names(rebuildVariants([["Red", "Blue"], ["S", "M"]], [], [], [["Blue", ""]], make))).toEqual(["Red/S", "Red/M"]);
    expect(rebuildVariants([[], []], [], [], [], make)).toEqual([]);
  });
});
