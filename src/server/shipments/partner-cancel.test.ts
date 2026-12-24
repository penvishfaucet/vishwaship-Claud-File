import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
import { cancelledAwbsIn, isCancelRefundRow, missingRefunds } from "./partner-cancel";

// Shipmozo panel passbook, as shown 2026-12-18 (field names read loosely)
const cancelRow = { date: "17 Dec 2026, 06:24 PM", order_id: "61041AP118099327058", awb_number: "153291464409147", description: "Order Cancel amount Received", reference: "200/ORCL/22173176", amount: "+757.56", balance: "21730.71" };
const bookRow = { date: "14 Dec 2026, 05:31 PM", order_id: "61041AP118099327058", awb_number: "153291464409147", description: "Shipping charges deducted", reference: "200/ORDR/22173176", amount: "-757.56" };

describe("Shipmozo partner cancel", () => {
  it("knows a cancel refund line from a booking charge", () => {
    expect(isCancelRefundRow(cancelRow)).toBe(true);
    expect(isCancelRefundRow(bookRow)).toBe(false);
  });
  it("matches only the open AWBs a cancel line names", () => {
    const hit = cancelledAwbsIn([bookRow, cancelRow, { ...cancelRow, awb_number: "999999999999" }], ["153291464409147", "77362702270", "15329146440914"]);
    expect([...hit]).toEqual(["153291464409147"]);
  });
  it("finds the AWB inside a combined text field too", () => {
    const row = { details: "Order ID: 61041AP1 AWB: 153291464409147", type: "Order Cancel amount Received", amount: 757.56 };
    expect([...cancelledAwbsIn([row], ["153291464409147"])]).toEqual(["153291464409147"]);
  });
  it("finds an AWB nested deeper and as a number", () => {
    const row = { txn: { meta: { shipment: { awb: 153291464409147 } } }, remark: "Order Cancel amount Received" };
    expect([...cancelledAwbsIn([row], ["153291464409147"])]).toEqual(["153291464409147"]);
  });
  it("matches by Shipmozo order id when the line has no AWB", () => {
    const row = { order_id: "61041AP118099327058", narration: "Order Cancel amount Received", ref: "200/ORCL/22173176" };
    expect([...cancelledAwbsIn([row], ["153291464409147", "61041AP118099327058", "61041AP11809932705"])]).toEqual(["61041AP118099327058"]);
  });
  it("our refund is missing only when they charged it and no cancel line came", () => {
    const s = (awb: string, no: string) => ({ awb, ref: null, no });
    const charged = { ...bookRow, awb_number: "D90305314199", order_id: "61041AP572873440197" };
    expect(missingRefunds([bookRow, cancelRow, charged], [s("153291464409147", "A"), s("D90305314199", "B"), s("77362702270", "C")])).toEqual(["B (D90305314199)"]);
  });
  it("ignores a booking line for an open AWB", () => {
    expect(cancelledAwbsIn([bookRow], ["153291464409147"]).size).toBe(0);
  });
});
