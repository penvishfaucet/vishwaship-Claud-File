import { describe, expect, it } from "vitest";
import { addB2bOffers, bookingMode, canAddB2b } from "./booking-offers";

const o = (providerAccountId: string, carrierCode: string, serviceName: string, total: number) => ({ providerAccountId, carrierCode, serviceName, total });

describe("B2B services on a light B2C parcel", () => {
  const b2c = [o("plus_b2c", "xpressbees", "XpressBees 5Kg", 18727), o("plus_b2c", "delhivery", "Delhivery Surface 10kg MPS", 30125)];
  it("adds the LTL services the B2C list does not have", () => {
    const r = addB2bOffers(b2c, [o("plus_b2b", "movin", "Movin B2B LTL Air", 51011)], []);
    expect(r.map((x) => x.serviceName)).toContain("Movin B2B LTL Air");
    expect(r).toHaveLength(3);
  });
  it("never lets a B2C account undercut its own price with the B2B margin", () => {
    const r = addB2bOffers(b2c, [o("plus_b2c", "xpressbees", "XpressBees 5Kg", 17912), o("plus_b2c", "movin", "Movin Air 5 Kg", 69843)], []);
    expect(r).toEqual(b2c);
  });
  it("leaves out a B2C account whose B2C answer failed", () => {
    expect(addB2bOffers([], [o("plus_b2c", "xpressbees", "XpressBees 5Kg", 17912)], ["plus_b2c"])).toEqual([]);
  });
  it("keeps the B2C price of a service both accounts sell", () => {
    const r = addB2bOffers(b2c, [o("plus_b2b", "delhivery", "Delhivery Surface 10Kg  MPS", 28816)], []);
    expect(r).toEqual(b2c);
  });
  it("only on forward B2C orders without FOD, and the order follows the picked service", () => {
    expect(canAddB2b({ mode: "B2C", paymentType: "cod" })).toBe(true);
    expect(canAddB2b({ mode: "B2C", direction: "reverse", paymentType: "prepaid" })).toBe(false);
    expect(canAddB2b({ mode: "B2B", paymentType: "prepaid" })).toBe(false);
    expect(canAddB2b({ mode: "B2C", paymentType: "fod" })).toBe(false);
    expect(bookingMode({ mode: "B2C", direction: "forward", paymentType: "prepaid" }, "B2B")).toBe("B2B");
    expect(bookingMode({ mode: "B2C", direction: "reverse", paymentType: "prepaid" }, "B2B")).toBe("B2C");
    expect(bookingMode({ mode: "B2B", direction: "forward", paymentType: "prepaid" }, "B2C")).toBe("B2B");
  });
});
