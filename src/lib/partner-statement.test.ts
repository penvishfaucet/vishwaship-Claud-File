import { describe, expect, it } from "vitest";
import { awbIn, chargeKind, judgeLine, parseAmount, parseDate, rowsFromTable, type ShipFacts } from "./partner-statement";

const ship = (o: Partial<ShipFacts> = {}): ShipFacts => ({ shipmentId: "s1", forwardPaise: 11_800, cancelled: false, rto: false, weightPaise: 0, ...o });

describe("partner statement", () => {
  it("reads amounts and dates as partners write them", () => {
    expect(parseAmount("₹1,234.50")).toBe(123_450);
    expect(parseAmount("1,234.50 Dr")).toBe(-123_450);
    expect(parseAmount("(50)")).toBe(-5_000);
    expect(parseAmount("-118")).toBe(-11_800);
    expect(parseAmount("abc")).toBeNull();
    expect(parseDate("11-12-2026 14:05")?.toISOString()).toBe("2026-12-11T08:35:00.000Z");
    expect(parseDate("2026-12-11")?.toISOString()).toBe("2026-12-10T18:30:00.000Z");
    expect(parseDate("11 Dec 2026 2:05 PM")?.toISOString()).toBe("2026-12-11T08:35:00.000Z");
    expect(awbIn("Freight charges for AWB 1234567890123")).toBe("1234567890123");
  });

  it("reads a debit / credit passbook with a title row above the headers", () => {
    const r = rowsFromTable([
      ["Wallet passbook"],
      ["Transaction ID", "Date", "AWB No", "Remarks", "Debit", "Credit", "Closing Balance"],
      ["T1", "10-12-2026 10:00", "", "Wallet recharge via UPI", "", "5000", "6000"],
      ["T2", "10-12-2026 11:00", "AWB123456789", "Freight charges", "118", "", "5882"],
      ["", "", "", "", "", "", ""],
    ]);
    expect(r.error).toBeUndefined();
    expect(r.rows).toHaveLength(2);
    expect(r.rows[0]).toMatchObject({ extId: "id:T1", amountPaise: 500_000, balanceAfterPaise: 600_000 });
    expect(r.rows[1]).toMatchObject({ amountPaise: -11_800, awb: "AWB123456789" });
    expect(r.skipped).toBe(1);
  });

  it("reads an amount + type passbook and keeps identical lines apart", () => {
    const r = rowsFromTable([["Date", "Type", "Amount", "Description"], ["2026-12-10", "Debit", "50", "Platform fee"], ["2026-12-10", "Debit", "50", "Platform fee"]]);
    expect(r.rows.map((x) => x.amountPaise)).toEqual([-5_000, -5_000]);
    expect(new Set(r.rows.map((x) => x.extId)).size).toBe(2);
  });

  it("classifies charges", () => {
    expect(chargeKind("Wallet recharge via Razorpay", 100)).toBe("recharge");
    expect(chargeKind("Cancelled order refund", 100)).toBe("refund");
    expect(chargeKind("RTO freight", -100)).toBe("rto");
    expect(chargeKind("Weight discrepancy charge", -100)).toBe("weight");
    expect(chargeKind("Shipping charges", -100)).toBe("forward");
    expect(chargeKind("Monthly platform subscription", -100)).toBe("fee");
  });

  it("judges debits against Vishwaship's records", () => {
    const fwd = (amt: number, s: ShipFacts | null, earlier: number[] = [], awb: string | null = "A1") => judgeLine({ amountPaise: amt, description: "Freight", awb }, "forward", s, earlier);
    expect(fwd(-11_800, ship()).verdict).toBe("ok");
    expect(fwd(-11_850, ship()).verdict).toBe("ok"); // 50 paise rounding
    expect(fwd(-15_000, ship())).toMatchObject({ verdict: "over", diffPaise: -3_200 });
    expect(fwd(-10_000, ship()).verdict).toBe("under");
    expect(fwd(-11_800, ship(), [-11_800]).verdict).toBe("duplicate");
    expect(fwd(-11_800, ship(), [-11_800, 11_800]).verdict).toBe("ok"); // charged, refunded, charged again (rebooked)
    expect(fwd(-11_800, null).verdict).toBe("not_ours");
    expect(fwd(-5_000, null, [], null).verdict).toBe("unknown");
    expect(fwd(-11_800, ship({ forwardPaise: 0 })).verdict).toBe("unknown"); // FoD: receiver pays
  });

  it("weight and RTO charges need a record", () => {
    expect(judgeLine({ amountPaise: -5_900, description: "Weight", awb: "A1" }, "weight", ship(), []).verdict).toBe("unknown");
    expect(judgeLine({ amountPaise: -5_900, description: "Weight", awb: "A1" }, "weight", ship({ weightPaise: 5_900 }), []).verdict).toBe("ok");
    expect(judgeLine({ amountPaise: -9_000, description: "Weight", awb: "A1" }, "weight", ship({ weightPaise: 5_900 }), []).verdict).toBe("over");
    expect(judgeLine({ amountPaise: -9_000, description: "RTO", awb: "A1" }, "rto", ship(), []).verdict).toBe("unknown");
    expect(judgeLine({ amountPaise: -9_000, description: "RTO", awb: "A1" }, "rto", ship({ rto: true }), []).verdict).toBe("ok");
    expect(judgeLine({ amountPaise: -9_000, description: "RTO", awb: "A1" }, "rto", ship({ rto: true }), [-9_000]).verdict).toBe("duplicate");
  });
});
