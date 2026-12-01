import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: vi.fn(), schema: {} }));

describe("KYC approved email", async () => {
  const { kycApprovedEmail, sendKycApprovedEmail } = await import("./kyc-approval");

  it("is English, names the business, links to login and rates", () => {
    const m = kycApprovedEmail({ name: "Ravi", business: "Agni Auto", replyTo: "contact@vishwaship.in" });
    expect(m.subject).toBe("Your KYC is approved - your best rates are now active | Agni Auto");
    expect(m.html).toContain("Congratulations, Agni Auto!");
    expect(m.html).toContain("customised your shipping rates");
    expect(m.html).toContain("/login/");
    expect(m.html).toContain("/portal/rates/");
    expect(m.text).toContain("Dear Ravi ji,");
  });

  it("escapes HTML in names and keeps the subject on one line", () => {
    const m = kycApprovedEmail({ name: "<b>x</b>", business: "A&B\nCo", replyTo: "a@b.in" });
    expect(m.html).not.toContain("<b>x</b>");
    expect(m.html).toContain("&lt;b&gt;x&lt;/b&gt;");
    expect(m.html).toContain("A&amp;B");
    expect(m.subject).not.toMatch(/[\r\n]/);
  });

  it("rejects a bad address before sending", async () => {
    expect(await sendKycApprovedEmail({ name: "Ravi", business: "Agni Auto", email: "not-an-email", staffId: null })).toEqual({ ok: false, message: "Enter a valid email address" });
    expect(await sendKycApprovedEmail({ name: "R", business: "Agni Auto", email: "a@b.in", staffId: null })).toEqual({ ok: false, message: "Enter the customer's name" });
  });
});
