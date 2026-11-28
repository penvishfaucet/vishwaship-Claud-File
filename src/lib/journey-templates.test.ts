import { describe, expect, it } from "vitest";
import { JOURNEY_EVENTS, JOURNEY_SAMPLE, JOURNEY_TEMPLATE } from "./journey-templates";
import { templateVars } from "@/server/whatsapp/meta";

describe("buyer journey templates", () => {
  it("never start or end with a variable (Meta rejects those), in English and Hindi", () => {
    for (const e of JOURNEY_EVENTS) for (const body of Object.values(JOURNEY_TEMPLATE[e])) {
      expect(body.trim().startsWith("{{"), `${e} starts with a variable`).toBe(false);
      expect(body.trim().endsWith("}}"), `${e} ends with a variable`).toBe(false);
    }
  });
  it("use only variables the server fills, each with a sample for Meta", () => {
    for (const e of JOURNEY_EVENTS) for (const body of Object.values(JOURNEY_TEMPLATE[e])) {
      for (const v of templateVars(body)) expect(JOURNEY_SAMPLE[v], `${e}: ${v}`).toBeTruthy();
    }
    expect(templateVars(JOURNEY_TEMPLATE.review_request.en)).toContain("review_link");
  });
});
