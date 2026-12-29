import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", async () => ({ getDb: vi.fn(), schema: await vi.importActual("@/server/db/schema") }));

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
    it(`${kind}: photo header, footer and link button within Meta's limits`, async () => {
      const { existsSync } = await import("node:fs");
      const { onboardingComponents } = await import("./crm/onboarding-wa");
      expect(existsSync(`public${t.image}`)).toBe(true);
      expect(t.footer.length).toBeLessThanOrEqual(60);
      expect(t.button.text.length).toBeLessThanOrEqual(25);
      expect(t.button.url).toMatch(/^https:\/\//);
      expect(t.fallbacks).not.toContain(t.name);
      // formal English (owner 2026-12-14): no Hinglish words, no Devanagari
      expect(t.body).not.toMatch(/[\u0900-\u097F]|\b(aap|aapka|kijiye|hai|ho gayi|dhanyavaad|badhai)\b/i);
      const c = onboardingComponents(kind as "signup", "4::aGFuZGxl");
      expect(c.map((x) => x.type)).toEqual(["HEADER", "BODY", "FOOTER", "BUTTONS"]);
      expect(c[0]).toMatchObject({ format: "IMAGE", example: { header_handle: ["4::aGFuZGxl"] } });
      // WhatsApp shows emojis: the body keeps them as written
      expect(/\p{Extended_Pictographic}/u.test(t.body)).toBe(true);
    });
  }
});

describe("KYC reminder and offer templates", async () => {
  const { CRM_EXTRA_TEMPLATES, ONBOARDING_TEMPLATES, onboardingComponents, builtinTemplatePhoto } = await import("./crm/onboarding-wa");
  const { existsSync } = await import("node:fs");
  it("old names lead to the English template first, then the older ones", async () => {
    const { templateChain } = await import("./crm/onboarding-wa");
    expect(templateChain("vishwaship_kyc_reminder_v1")).toEqual(["vishwaship_kyc_reminder_v2", "vishwaship_kyc_reminder_v1"]);
    expect(templateChain("vishwaship_kyc_approved")).toEqual(["vishwaship_kyc_active_v3", "vishwaship_kyc_active_v2", "vishwaship_kyc_approved"]);
    expect(templateChain("vs_intro")).toEqual(["vs_intro"]);
    expect(builtinTemplatePhoto("vishwaship_welcome_v2")).toBe(builtinTemplatePhoto("vishwaship_welcome_v3"));
    for (const t of Object.values(CRM_EXTRA_TEMPLATES)) expect(t.body, t.name).not.toMatch(/[\u0900-\u097F]|\b(aap|aapka|kijiye|hai|dhanyavaad)\b/i);
  });
  it("photo, emojis, Meta limits, unique names, no promised price", () => {
    const names = new Set([...Object.values(ONBOARDING_TEMPLATES), ...Object.values(CRM_EXTRA_TEMPLATES)].map((t) => t.name));
    expect(names.size).toBe(Object.keys(ONBOARDING_TEMPLATES).length + Object.keys(CRM_EXTRA_TEMPLATES).length);
    for (const t of Object.values(CRM_EXTRA_TEMPLATES)) {
      expect(existsSync("public" + t.image), t.name).toBe(true);
      expect(t.body.length).toBeLessThan(1024);
      expect(t.footer.length).toBeLessThanOrEqual(60);
      expect(t.button.text.length).toBeLessThanOrEqual(25);
      expect(/\p{Extended_Pictographic}/u.test(t.body)).toBe(true);
      expect(t.body).not.toMatch(/₹|%|\bfree\b|discount/i);
      for (const v of t.vars) expect(t.sample[v]).toBeTruthy();
      expect(onboardingComponents(t, "h").map((x) => x.type)).toEqual(["HEADER", "BODY", "FOOTER", "BUTTONS"]);
      expect(builtinTemplatePhoto(t.name)?.split("?")[0].endsWith(t.image)).toBe(true);
    }
    expect(builtinTemplatePhoto("someone_elses_template")).toBeUndefined();
  });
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
