import { describe, expect, it } from "vitest";
import { NDR_BUTTONS, NDR_SAMPLE, NDR_TEMPLATE, NDR_VARS, ndrDecisionFromReply } from "./ndr-template";
import { COD_BUTTONS } from "./cod-template";
import { templateVars } from "@/server/whatsapp/meta";

describe("NDR WhatsApp template", () => {
  it("does not start or end with a variable (Meta rejects such templates)", () => {
    for (const body of Object.values(NDR_TEMPLATE)) {
      expect(body.trim().startsWith("{{")).toBe(false);
      expect(body.trim().endsWith("}}")).toBe(false);
    }
  });
  it("uses only the documented variables, each with a sample", () => {
    for (const body of Object.values(NDR_TEMPLATE)) {
      for (const v of templateVars(body)) {
        expect(NDR_VARS).toContain(v);
        expect(NDR_SAMPLE[v as keyof typeof NDR_SAMPLE]).toBeTruthy();
      }
    }
  });
  it("has quick-reply buttons Meta accepts and that differ from the COD buttons", () => {
    for (const b of Object.values(NDR_BUTTONS)) {
      expect(b.length).toBeLessThanOrEqual(25);
      expect(Object.values(COD_BUTTONS).map((x) => x.toLowerCase())).not.toContain(b.toLowerCase());
    }
  });
  it("reads the buyer's button press", () => {
    expect(ndrDecisionFromReply("Deliver again")).toBe("reattempt");
    expect(ndrDecisionFromReply(" deliver AGAIN ")).toBe("reattempt");
    expect(ndrDecisionFromReply("Return the order")).toBe("rto");
    expect(ndrDecisionFromReply("RTO")).toBe("rto");
    expect(ndrDecisionFromReply("Cancel Order")).toBeNull();
    expect(ndrDecisionFromReply("hello")).toBeNull();
  });
});
