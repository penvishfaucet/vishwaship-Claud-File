import { describe, expect, it } from "vitest";
import { boxShape } from "./ParcelSize";

describe("the animated parcel's shape", () => {
  it("keeps the proportions of the size typed, in any unit", () => {
    const cm = boxShape({ l: 40, b: 20, h: 10 }), inch = boxShape({ l: 4, b: 2, h: 1 });
    expect(cm).toEqual({ l: 1, b: 0.5, h: 0.25 });
    expect(inch).toEqual(cm);
  });
  it("a very thin side stays visible, an empty side gets a middle size, no size gives the example box", () => {
    expect(boxShape({ l: 200, b: 100, h: 1 }).h).toBe(0.12);
    expect(boxShape({ l: 30, b: 0, h: 0 })).toEqual({ l: 1, b: 0.6, h: 0.6 });
    expect(boxShape({ l: 0, b: 0, h: 0 })).toEqual({ l: 1, b: 0.8, h: 0.62 });
  });
});
