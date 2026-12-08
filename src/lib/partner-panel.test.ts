import { describe, expect, it } from "vitest";
import { panelLink } from "./partner-panel";

describe("partner panel link", () => {
  it("fills the saved link, falls back to the panel home, refuses anything but https", () => {
    expect(panelLink("https://panel.example.com/orders?q={awb}&o={order}", "shipmozo", { awb: "D903 05", order: "61041AP" })).toBe("https://panel.example.com/orders?q=D903%2005&o=61041AP");
    expect(panelLink(null, "delhivery_b2b", { awb: "323464393" })).toBe("https://one.delhivery.com/");
    expect(panelLink("", "shipmozo", { awb: "x" })).toBeNull();
    expect(panelLink("javascript:alert(1)", "shipmozo", { awb: "x" })).toBeNull();
  });
});
