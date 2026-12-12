import { describe, expect, it } from "vitest";
import { OrderInput } from "./create";

/** Receiver's alternate number (owner 2026-12-12): optional for every customer, checked only when filled in. */
const base = {
  mode: "B2C", paymentType: "prepaid", declaredValueRupees: 500, warehouseId: "wh_1",
  consignee: { name: "Sarda Rai", mobile: "8509422873", line1: "152, 2nd Main", pincode: "560038", city: "Bangalore", state: "Karnataka" },
  products: [{ name: "Jacket", qty: 1, unitPriceRupees: 500 }],
  packages: [{ count: 1, lengthCm: 35, breadthCm: 30, heightCm: 10, weightKg: 2 }],
};
const withAlt = (altMobile?: string) => OrderInput.safeParse({ ...base, consignee: { ...base.consignee, altMobile } });

describe("alternate number on booking", () => {
  it("is optional: missing or empty saves no alternate number", () => {
    for (const v of [undefined, "", "   "]) {
      const r = withAlt(v);
      expect(r.success).toBe(true);
      expect(r.success && r.data.consignee.altMobile).toBeUndefined();
    }
  });
  it("a valid number is kept as 10 digits (+91 / 0 / spaces removed)", () => {
    for (const v of ["9876543210", "+91 98765 43210", "09876543210"]) {
      const r = withAlt(v);
      expect(r.success && r.data.consignee.altMobile).toBe("9876543210");
    }
  });
  it("a wrong number is refused with a clear message", () => {
    const r = withAlt("12345");
    expect(r.success).toBe(false);
    expect(JSON.stringify(r.error?.issues)).toContain("alternate number");
  });
});
