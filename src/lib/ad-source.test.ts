import { describe, expect, it } from "vitest";
import { adSourceFromField, adSourceFromQuery } from "./ad-source";

describe("ad source of a sign-up", () => {
  it("reads the tags from the address, and survives the hidden field", () => {
    const a = adSourceFromQuery("?utm_source=facebook&utm_medium=reels&utm_campaign=B2B%20Cargo&utm_content=Ad%201&fbclid=X1");
    expect(a).toEqual({ source: "facebook", medium: "reels", campaign: "B2B Cargo", content: "Ad 1", fbclid: "X1" });
    expect(adSourceFromField(JSON.stringify(a))).toEqual(a);
  });
  it("is null without tags, and for junk", () => {
    expect(adSourceFromQuery("?next=/portal/")).toBeNull();
    for (const j of ["", "{", "null", "[]", '"x"', '{"campaign":5}', undefined, "x".repeat(3000)]) expect(adSourceFromField(j)).toBeNull();
    expect(adSourceFromField(JSON.stringify({ campaign: "a\u0000b" + "c".repeat(500), evil: "1" }))!.campaign).toHaveLength(160);
  });
});
