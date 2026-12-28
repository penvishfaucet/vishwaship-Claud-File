import { describe, expect, it } from "vitest";
import { discountPaise, saleTaxLines, saleTotals, storedProduct } from "./sale-lines";
import { invoiceBodyHtml } from "./sales-invoice";

const items = [{ name: "Tap", qty: 2, unitPrice: 50_000, discount: 10_000, taxBps: 1800 }, { name: "Pipe", qty: 1, unitPrice: 20_000, taxBps: 500 }, { name: "Screw", qty: 1, unitPrice: 1_000 }];
const UK = "05ABCPZ9876K1Z2";
const inv = (over: object, gstin = UK) => invoiceBodyHtml({ businessName: "Asha", gstin }, { number: "1", date: "1/1/2027", consignee: { name: "R", line1: "x", city: "Haridwar", state: "Uttarakhand", pincode: "249402" }, items, payment: "Prepaid", ...over });
const rowSpans = (html: string) => [...html.matchAll(/<tr>(.*?)<\/tr>/g)].map((r) => [...r[1].matchAll(/<t[hd]\b([^>]*)>/g)].reduce((n, c) => n + Number(/colspan="(\d+)"/.exec(c[1])?.[1] ?? 1), 0));

describe("seller's bill: optional discount and tax", () => {
  it("tax is added on the amount left after the discount", () => {
    const t = saleTotals(items);
    expect(t).toMatchObject({ gross: 121_000, discount: 10_000, taxable: 111_000, tax: 17_200, total: 128_200 });
    expect(t.byRate).toEqual([{ bps: 500, tax: 1_000 }, { bps: 1800, tax: 16_200 }]);
  });
  it("discount can be typed in rupees or percent", () => {
    expect(discountPaise("150.50", false, 100_000)).toBe(15_050);
    expect(discountPaise("10", true, 99_999)).toBe(10_000);
    expect(discountPaise("", true, 99_999)).toBe(0);
  });
  it("same state = CGST + SGST, other state = IGST, no GSTIN = plain tax, unknown state = no guess", () => {
    const by = [{ bps: 500, tax: 1_001 }];
    expect(saleTaxLines(by, { sellerGstin: UK, deliveryState: "Uttarakhand" })).toEqual([{ label: "CGST 2.5%", amount: 500 }, { label: "SGST 2.5%", amount: 501 }]);
    expect(saleTaxLines(by, { sellerGstin: UK, deliveryState: "Delhi" })).toEqual([{ label: "IGST 5%", amount: 1_001 }]);
    expect(saleTaxLines(by, { sellerState: "Delhi", deliveryState: "Delhi" })).toEqual([{ label: "Tax 5%", amount: 1_001 }]);
    expect(saleTaxLines(by, { sellerGstin: UK, deliveryState: "Atlantis" })).toEqual([{ label: "GST 5%", amount: 1_001 }]);
  });
  it("an order without them is stored exactly as before", () => {
    expect(storedProduct({ name: "A", qty: 1, unitPriceRupees: 10 })).toEqual({ name: "A", sku: undefined, qty: 1, unitPrice: 1_000, hsn: undefined });
    expect(storedProduct({ name: "A", qty: 2, unitPriceRupees: 500, discountRupees: 100, taxPct: 18 })).toMatchObject({ discount: 10_000, taxBps: 1800, lineTotal: 106_200 });
  });
  it("printed invoice: columns line up in every combination and plain orders carry no tax words", () => {
    const full = inv({});
    for (const x of ["Tax Invoice", "Taxable value", "CGST 9%", "SGST 9%", "₹1,282.00", "- ₹100.00"]) expect(full).toContain(x);
    const strip = (k: string[]) => items.map((i) => Object.fromEntries(Object.entries(i).filter(([n]) => !k.includes(n))));
    const plain = inv({ items: strip(["discount", "taxBps"]) });
    expect(plain).not.toMatch(/Tax|Discount|GST \d/);
    for (const h of [full, plain, inv({ items: strip(["discount"]) }), inv({ items: strip(["taxBps"]) })]) expect(new Set(rowSpans(h)).size).toBe(1);
  });
});
