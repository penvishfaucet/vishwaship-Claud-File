import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: vi.fn(), schema: {} }));

describe("onboarding WhatsApp templates", async () => {
  const { ONBOARDING_TEMPLATES } = await import("./crm/onboarding-wa");
  const { bodyVars } = await import("./crm/whatsapp");
  for (const [kind, t] of Object.entries(ONBOARDING_TEMPLATES)) {
    it(`${kind}: valid for Meta (named vars match, fixed text at start and end, lowercase name)`, () => {
      expect(t.name).toMatch(/^[a-z0-9_]{1,512}$/);
      expect(bodyVars(t.body)).toEqual([...t.vars]);
      expect(t.body.trimStart().startsWith("{{")).toBe(false);
      expect(t.body.trimEnd().endsWith("}}")).toBe(false);
      for (const v of t.vars) expect((t.sample as Record<string, string>)[v]).toBeTruthy();
      expect(t.body.length).toBeLessThan(1024);
      expect(t.body.toLowerCase()).not.toContain("franchise");
    });
  }
});

describe("rate list email", async () => {
  const { rateListEmail } = await import("./rate-list-email");
  const m = rateListEmail({ name: "Ravi <b>", business: "Ravi & Sons", calcLink: "https://vishwaship.in/rate-list/ravi-1/", pdfLink: "https://vishwaship.in/api/rate-list/pdf/?link=ravi-1", replyTo: "contact@vishwaship.in" });
  it("escapes customer-typed names and keeps both buttons", () => {
    expect(m.html).toContain("Ravi &lt;b&gt;");
    expect(m.html).toContain("Ravi &amp; Sons");
    expect(m.html).toContain("Check Rates in Calculator");
    expect(m.html).toContain("Download Rate List (PDF)");
    expect(m.subject).toBe("Welcome to Vishwaship - Your Rate List | Ravi & Sons");
  });
  it("uses customer wording, not franchise", () => {
    expect(m.text.toLowerCase()).not.toContain("franchise rate");
    expect(m.html).toContain("valued customer");
    expect(m.html.toLowerCase()).not.toContain("franchise");
  });
});
