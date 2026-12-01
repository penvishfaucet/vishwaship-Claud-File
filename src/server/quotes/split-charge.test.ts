import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => ({}), schema: {} }));
const { splitPaymentCharge } = await import("./service");

const q = (amount: number, extra: Array<{ code: "cod_fee" | "other"; label: string; amount: number }> = []) => ({
  provider: "shipmozo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "Surface 1kg", mode: "B2C" as const,
  components: [{ code: "freight" as const, label: "Shipping charges", amount }, ...extra], taxInclusive: true, taxRateBps: 1800, chargeableWeightGrams: 500,
});

describe("COD / FOD charge as its own line", () => {
  it("splits the courier's COD charge out of a combined amount (total unchanged)", () => {
    const r = splitPaymentCharge(q(12_800), q(8_900), { paymentType: "cod", codAmount: 260_000 });
    expect(r.components).toEqual([{ code: "freight", label: "Shipping charges", amount: 8_900 }, { code: "cod_fee", label: "COD charge", amount: 3_900 }]);
  });
  it("FOD: the difference becomes the FOD charge", () => {
    const r = splitPaymentCharge(q(30_000), q(27_000), { paymentType: "fod", codAmount: 0 });
    expect(r.components.at(-1)).toEqual({ code: "other", label: "FOD charge", amount: 3_000 });
  });
  it("leaves already itemised, prepaid or cheaper quotes as they are", () => {
    const itemised = q(8_900, [{ code: "cod_fee", label: "COD charge", amount: 3_900 }]);
    expect(splitPaymentCharge(itemised, q(8_900), { paymentType: "cod", codAmount: 1 })).toBe(itemised);
    expect(splitPaymentCharge(q(8_900), q(8_900), { paymentType: "prepaid", codAmount: 0 }).components).toHaveLength(1);
    expect(splitPaymentCharge(q(8_000), q(8_900), { paymentType: "cod", codAmount: 1 }).components).toHaveLength(1);
  });
});
