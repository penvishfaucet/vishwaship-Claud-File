import { describe, expect, it } from "vitest";
import { type BookedParcel, type PhotoReading, askForPhotos, canAddPhotos, dimsText, judgePhotos, photosDone } from "./parcel-photos";

const P: BookedParcel = { awb: "77362698523", lr: null, mode: "B2C", bookedGrams: 1500, courierGrams: 3000, boxes: [{ count: 1, l: 30, b: 20, h: 10 }] };
const R: PhotoReading = { labelNumbers: ["7736 2698 523"], scales: [{ value: 1.42, unit: "kg", clear: true }], sizes: [{ length: 30, breadth: 20, height: 10, unit: "cm", clear: true }] };
const v = (r: Partial<PhotoReading>, p: Partial<BookedParcel> = {}) => judgePhotos({ ...R, ...r }, { ...P, ...p });

describe("judgePhotos", () => {
  it("label, weight and size prove the booking: the courier is wrong", () => {
    expect(v({})).toMatchObject({ verdict: "courier_wrong", grams: 1420, sizeFromPhoto: true });
    expect(v({ scales: [{ value: 1420, unit: "g", clear: true }] }).grams).toBe(1420);
  });
  it("a tape in inches is converted", () => {
    const r = v({ sizes: [{ length: 11.8, breadth: 7.9, height: 3.9, unit: "in", clear: true }] });
    expect(r.verdict).toBe("courier_wrong");
    expect(r.sizes[0].l).toBeCloseTo(29.97, 1);
    expect(dimsText({ l: 30, b: 20, h: 10 })).toBe("30 × 20 × 10 cm (11.8 × 7.9 × 3.9 in)");
    // the same numbers in inches are a much bigger box
    expect(v({ sizes: [{ length: 30, breadth: 20, height: 10, unit: "in", clear: true }] }).verdict).toBe("over_booked");
  });
  it("no dispute when the customer booked too little", () => {
    expect(v({ scales: [{ value: 2.9, unit: "kg", clear: true }] }).verdict).toBe("over_booked");
    expect(v({ sizes: [{ length: 50, breadth: 40, height: 30, unit: "cm", clear: true }] }).verdict).toBe("over_booked");
  });
  it("a bigger B2C box is fine while its volumetric weight stays within the booked weight; not for B2B", () => {
    const sizes = [{ length: 30, breadth: 20, height: 12, unit: "cm" as const, clear: true }]; // 1.44 kg volumetric
    expect(v({ sizes }).verdict).toBe("courier_wrong");
    expect(v({ sizes }, { mode: "B2B" }).verdict).toBe("over_booked");
  });
  it("another parcel's label, an unreadable label or an unclear scale never raise a dispute", () => {
    expect(v({ labelNumbers: ["99999999999"] })).toMatchObject({ verdict: "unclear", why: expect.stringContaining("does not show this AWB") });
    expect(v({ labelNumbers: [] }).verdict).toBe("unclear");
    expect(v({ scales: [{ value: 1.42, unit: "kg", clear: false }] }).verdict).toBe("unclear");
    expect(v({ scales: [{ value: 1.42, unit: "unknown", clear: true }] }).verdict).toBe("unclear");
    expect(v({ scales: [] }).verdict).toBe("unclear");
  });
  it("size not readable: the booked size is used and named so", () => expect(v({ sizes: [] })).toMatchObject({ verdict: "courier_wrong", sizeFromPhoto: false, sizes: [{ l: 30, b: 20, h: 10 }] }));
  it("several boxes need a reading each, and are added up", () => {
    const boxes = [{ count: 2, l: 30, b: 20, h: 10 }];
    expect(v({}, { boxes }).verdict).toBe("unclear");
    expect(v({ scales: [{ value: 0.7, unit: "kg", clear: true }, { value: 0.6, unit: "kg", clear: true }] }, { boxes })).toMatchObject({ verdict: "courier_wrong", grams: 1300 });
  });
});
it("when photos can be added and are complete", () => {
  const s = { awb: "1", bookingStatus: "confirmed", status: "booked" };
  expect([askForPhotos(s), canAddPhotos({ ...s, status: "in_transit" }), askForPhotos({ ...s, status: "in_transit" }), canAddPhotos({ ...s, status: "delivered" }), canAddPhotos({ ...s, awb: null })]).toEqual([true, true, false, false, false]);
  expect([photosDone({ weight: 1, size: 0, parcel: 2 }), photosDone({ weight: 1, size: 1, parcel: 0 })]).toEqual([false, true]);
});
