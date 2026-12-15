import { describe, expect, it } from "vitest";
import { OPERATOR } from "./company";
import { gstinChecksumOk } from "./gst";
import { POLICY_DEFAULTS } from "./policies";

describe("company details on the public policies", () => {
  it("every policy names the company, its GSTIN and the head office", () => {
    expect(OPERATOR).toMatchObject({ name: "Vishwaship Technology Solutions", gstin: "05CZSPP7978K3Z3" });
    expect(gstinChecksumOk(OPERATOR.gstin)).toBe(true);
    for (const [k, text] of Object.entries(POLICY_DEFAULTS)) {
      expect(text, k).toContain(`Managed by: ${OPERATOR.name}\nProprietor: Monty Panchal\nGSTIN: ${OPERATOR.gstin}\nHead office: ${OPERATOR.address}`);
      expect(text, k).not.toMatch(/\$\{|undefined/);
    }
  });
});
