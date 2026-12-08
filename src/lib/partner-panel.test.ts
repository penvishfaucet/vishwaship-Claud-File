import { describe, expect, it } from "vitest";
import { partnerLabel } from "./partner-panel";

describe("partner label", () => {
  it("names the partner and, where one name books both, the service", () => {
    expect(partnerLabel("shipmozo", "B2B")).toBe("Shipmozo B2B");
    expect(partnerLabel("shipmozo", "B2C")).toBe("Shipmozo B2C");
    expect(partnerLabel("delhivery_b2b", "B2B")).toBe("Delhivery B2B");
    expect(partnerLabel("shiporax", "B2C")).toBe("Shipora X B2C");
    expect(partnerLabel("indiapost", "B2C")).toBe("India Post");
  });
});
