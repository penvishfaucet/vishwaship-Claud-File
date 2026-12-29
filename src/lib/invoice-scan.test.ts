import { describe, expect, it } from "vitest";
import { cleanMobile, toScanResult, type RawInvoice } from "./invoice-scan";

const raw = (p: Partial<RawInvoice> = {}): RawInvoice => ({
  isInvoice: true,
  consignee: { name: "Ravi Kumar", mobile: "+91 98765 43210", altMobile: "", email: "", line1: "12 MG Road", line2: "Near Park", city: "Jaipur", state: "Rajasthan", pincode: "302 001" },
  products: [{ name: "Tap", hsn: "8481", qty: 2, unitPrice: 500, discount: 0, taxPct: 18 }],
  priceIncludesTax: false, invoiceNumber: "INV/12", invoiceDate: "2026-12-20", orderReference: "", ewayBill: "", invoiceTotal: 1180, cashOnDelivery: false, boxCount: 0, totalWeightKg: 0, unclear: [], ...p,
});
const T = "2026-12-29";

describe("invoice → Create Order values", () => {
  it("fills a clean bill and asks for nothing", () => {
    const s = toScanResult(raw(), T);
    expect(s.consignee).toMatchObject({ mobile: "9876543210", pincode: "302001" });
    expect(s.products).toEqual([{ name: "Tap", hsn: "8481", qty: "2", price: "500", disc: "", discPct: false, tax: "18" }]);
    expect(s).toMatchObject({ declared: "", invoiceDate: "2026-12-20", boxes: null, check: [] });
  });
  it("leaves unreadable numbers empty and names them", () => {
    const s = toScanResult(raw({ consignee: { ...raw().consignee, mobile: "98765", pincode: "3020" } }), T);
    expect([s.consignee.mobile, s.consignee.pincode]).toEqual(["", ""]);
    expect(s.check).toEqual(["Mobile number", "PIN code"]);
  });
  it("takes tax out of tax-inclusive prices", () => {
    const s = toScanResult(raw({ priceIncludesTax: true, products: [{ name: "Tap", hsn: "", qty: 1, unitPrice: 118, discount: 11.8, taxPct: 18 }], invoiceTotal: 106.2 }), T);
    expect(s.products[0]).toMatchObject({ price: "100", disc: "10" });
    expect(s.declared).toBe("");
  });
  it("keeps the printed total when freight is added, and warns when prices do not add up", () => {
    expect(toScanResult(raw({ invoiceTotal: 1181 }), T)).toMatchObject({ declared: "1181", check: [] });
    expect(toScanResult(raw({ invoiceTotal: 5000 }), T).check[0]).toMatch(/^Prices/);
  });
  it("turns 2.5 kg into one line with the full amount", () => {
    expect(toScanResult(raw({ products: [{ name: "Wire", hsn: "", qty: 2.5, unitPrice: 100, discount: 0, taxPct: 0 }], invoiceTotal: 250 }), T).products[0]).toMatchObject({ qty: "1", price: "250" });
  });
  it("splits the weight over the boxes; drops future dates and short e-way numbers", () => {
    const s = toScanResult(raw({ boxCount: 4, totalWeightKg: 50, invoiceDate: "2027-01-05", ewayBill: "1234" }), T);
    expect(s).toMatchObject({ boxes: { count: "4", w: "12.5" }, invoiceDate: "", ewayBill: "" });
  });
  it("moves a long address into line 2", () => {
    const s = toScanResult(raw({ consignee: { ...raw().consignee, line1: "Block ".repeat(45) } }), T);
    expect(s.consignee.line1.length).toBeLessThanOrEqual(200);
    expect(s.consignee.line2).toContain("Block");
    expect(s.consignee.line2).toContain("Near Park");
  });
  it("cleans mobiles", () => expect(["09876543210", "919876543210", "0135-2456789"].map(cleanMobile)).toEqual(["9876543210", "9876543210", ""]));
});
