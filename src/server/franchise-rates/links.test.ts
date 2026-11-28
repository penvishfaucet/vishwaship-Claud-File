import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: vi.fn(), schema: {} }));
const { linkMargin, validLinkMargin, DEFAULT_LINK_MARGIN_BPS } = await import("./links");
const { QuoteInput } = await import("@/server/quotes/input");

describe("personal rate link margin", () => {
  const link = (marginBps?: number) => ({ id: "firm-1a2b", firm: "Firm", shipora: false, createdAt: "", marginBps });
  it("defaults to 10% and uses each link's own margin", () => {
    expect(DEFAULT_LINK_MARGIN_BPS).toBe(1000);
    expect(linkMargin(link(1500), 1000)).toBe(1500);
    expect(linkMargin(link(2000), 1000)).toBe(2000);
    expect(linkMargin(link(undefined), 1200)).toBe(1200); // older links: the page margin
    expect(linkMargin(null, 1000)).toBe(1000);
  });
  it("accepts 0–100% only", () => {
    expect(validLinkMargin(0)).toBe(true);
    expect(validLinkMargin(10_000)).toBe(true);
    expect(validLinkMargin(10_001)).toBe(false);
    expect(validLinkMargin(-1)).toBe(false);
  });
});

describe("reverse rate check", () => {
  const base = { mode: "B2C", originPincode: "400001", destinationPincode: "110001", packages: [{ count: 1, lengthCm: 10, breadthCm: 10, heightCm: 10, weightKg: 1 }] };
  it("is prepaid only", () => {
    expect(QuoteInput.safeParse({ ...base, direction: "reverse", paymentType: "prepaid" }).success).toBe(true);
    expect(QuoteInput.safeParse({ ...base, direction: "reverse", paymentType: "cod", codAmountRupees: 500 }).success).toBe(false);
    expect(QuoteInput.safeParse({ ...base, paymentType: "prepaid" }).success).toBe(true); // forward by default
  });
});
