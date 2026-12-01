import { describe, expect, it } from "vitest";
import { codState, parseReceiptLines } from "./cod-receipts";

describe("parseReceiptLines", () => {
  it("reads AWBs with and without amounts in common separators, skipping headers and blanks", () => {
    const { lines, skipped } = parseReceiptLines("AWB,Amount\n\n1234567890,1499\n1234567891\t799.50\n1234567892\t₹1,200\n1234567893;300\n  1234567894  \n");
    expect(skipped).toEqual(["AWB,Amount"]);
    expect(lines).toEqual([
      { awb: "1234567890", amountPaise: 149900 },
      { awb: "1234567891", amountPaise: 79950 },
      { awb: "1234567892", amountPaise: 120000 },
      { awb: "1234567893", amountPaise: 30000 },
      { awb: "1234567894", amountPaise: null },
    ]);
  });

  it("never guesses an amount from an ambiguous line", () => {
    const { lines, skipped } = parseReceiptLines("1234567892 ₹1,200\n1234567893,500,extra");
    expect(lines).toEqual([]);
    expect(skipped).toHaveLength(2);
  });

  it("uppercases, de-duplicates and strips quotes", () => {
    const { lines } = parseReceiptLines('"vs12345abc","100"\nVS12345ABC,200');
    expect(lines).toEqual([{ awb: "VS12345ABC", amountPaise: 10000 }]);
  });

  it("rejects bad amounts", () => {
    const { lines, skipped } = parseReceiptLines("1234567890,abc\n1234567891,-5");
    expect(lines).toEqual([]);
    expect(skipped).toHaveLength(2);
  });
});

describe("codState", () => {
  it("separates courier-received from awaiting courier", () => {
    expect(codState("delivered", null, false)).toBe("Awaiting courier remittance");
    expect(codState("delivered", null, true)).toBe("Ready for payout");
    expect(codState("delivered", "scheduled", false)).toBe("Scheduled");
    expect(codState("delivered", "paid", true)).toBe("Remitted");
    expect(codState("rto_delivered", null, false)).toBe("Not collectable");
    expect(codState("in_transit", null, false)).toBe("Not yet collected");
  });
});
