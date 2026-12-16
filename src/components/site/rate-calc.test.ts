import { describe, expect, it } from "vitest";
import { completeMobile, mergePartners, DEFAULT_PARTNERS, safeHref } from "@/lib/site-content";

describe("website content helpers", () => {
  it("keeps every original partner when stored records are partial (additive)", () => {
    const merged = mergePartners([{ ...DEFAULT_PARTNERS[0], visible: false }, { id: "new-courier", name: "New", logoUrl: "/x.png", link: "", visible: true }]);
    for (const p of DEFAULT_PARTNERS) expect(merged.some((m) => m.id === p.id)).toBe(true);
    expect(merged.find((m) => m.id === DEFAULT_PARTNERS[0].id)?.visible).toBe(false);
    expect(merged.some((m) => m.id === "new-courier")).toBe(true);
  });
  it("only complete 10-digit numbers get contact buttons", () => {
    expect(completeMobile("8630982873")).toBe("8630982873");
    expect(completeMobile("+91 89295 90769")).toBe("8929590769");
    expect(completeMobile("786855")).toBeNull();
    expect(completeMobile("")).toBeNull();
  });
  it("rejects unsafe links", () => {
    expect(safeHref("javascript:alert(1)", "/login/")).toBe("/login/");
    expect(safeHref("//evil.example", "/login/")).toBe("/login/");
    expect(safeHref("https://customer.vishwaship.com/login", "/login/")).toBe("https://customer.vishwaship.com/login");
  });
});
