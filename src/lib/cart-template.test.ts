import { describe, expect, it } from "vitest";
import { CART_SAMPLE, CART_TEMPLATE, isStopReply, offerLine } from "./cart-template";
import { templateVars } from "@/server/whatsapp/meta";

describe("abandoned cart template", () => {
  it("never starts or ends with a variable, has a sample for every variable, and says how to stop", () => {
    for (const body of Object.values(CART_TEMPLATE)) {
      expect(body.trim().startsWith("{{")).toBe(false);
      expect(body.trim().endsWith("}}")).toBe(false);
      expect(body).toContain("STOP");
      for (const v of templateVars(body)) expect(CART_SAMPLE[v]).toBeTruthy();
    }
  });
  it("offer line: the client's text, else their coupon, else a nudge — never empty", () => {
    expect(offerLine({ offerText: "Free delivery today!" })).toBe("Free delivery today!");
    expect(offerLine({ coupon: "save10" })).toContain("SAVE10");
    expect(offerLine({}).length).toBeGreaterThan(5);
    expect(offerLine({}, "hi").length).toBeGreaterThan(5);
  });
  it("reads STOP replies", () => {
    for (const s of ["STOP", "stop", " Stop. ", "unsubscribe", "बंद"]) expect(isStopReply(s)).toBe(true);
    for (const s of ["stop sending me the kurta", "Confirm Order", "ok"]) expect(isStopReply(s)).toBe(false);
  });
});
