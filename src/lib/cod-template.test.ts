import { describe, expect, it } from "vitest";
import { COD_TEMPLATE, COD_VARS, buyerChatLink, fillTemplate, numbered, roughDelivery } from "./cod-template";
import { codDisplay } from "./order-view";

describe("COD confirmation template", () => {
  it("uses every variable, in a fixed order for numbered providers", () => {
    for (const lang of ["en", "hi"] as const) {
      const n = numbered(COD_TEMPLATE[lang]);
      expect(n.order).toEqual([...COD_VARS]);
      expect(n.text).not.toMatch(/[a-z_]+\}\}/);
    }
  });
  it("fills the preview", () => {
    expect(fillTemplate("Hi {{buyer_name}}, pay {{cod_amount}}", { buyer_name: "Ravi", cod_amount: "₹500" })).toBe("Hi Ravi, pay ₹500");
  });
  it("estimates delivery: 3 days in the same state, 5 elsewhere, skipping Sundays", () => {
    const mon = new Date("2026-11-23T06:00:00Z"); // Monday IST
    expect(roughDelivery("Uttarakhand", "uttarakhand", mon).toISOString().slice(0, 10)).toBe("2026-11-26");
    expect(roughDelivery("Uttarakhand", "Tripura", mon).toISOString().slice(0, 10)).toBe("2026-11-28");
  });
});

describe("FOD orders that also collect COD get the confirmation", () => {
  const base = { included: true, enabled: true, confirmation: { status: "confirmed", cancellationStatus: null }, messageStatus: "read" };
  it("FOD + COD shows the buyer's answer", () => {
    expect(codDisplay({ ...base, paymentType: "fod", codPaise: 20_000 }).buyer).toBe("confirmed");
  });
  it("FOD without COD is not applicable", () => {
    expect(codDisplay({ ...base, paymentType: "fod", codPaise: 0 }).buyer).toBe("not_applicable");
  });
});

describe("COD template for Meta", () => {
  it("does not start or end with a variable (Meta rejects such templates)", () => {
    for (const body of Object.values(COD_TEMPLATE)) {
      expect(body.trim().startsWith("{{")).toBe(false);
      expect(body.trim().endsWith("}}")).toBe(false);
    }
  });
});

describe("buyerChatLink", () => {
  const v = { buyerName: "Ravi Kumar", storeName: "My Store", orderId: "VS1001", codAmount: "₹1,499" };
  it("opens a chat with the buyer's Indian mobile and a typed note", () => {
    const l = buyerChatLink("+91 98765-43210", v)!;
    expect(l.startsWith("https://api.whatsapp.com/send/?phone=919876543210&text=")).toBe(true);
    const text = decodeURIComponent(l.split("text=")[1]);
    expect(text).toContain("Hello Ravi,");
    expect(text).toContain("VS1001");
    expect(text).toContain("₹1,499");
  });
  it("uses Hindi when asked", () => {
    expect(decodeURIComponent(buyerChatLink("9876543210", { ...v, language: "hi" })!)).toContain("नमस्ते Ravi");
  });
  it("returns null for a missing or invalid number", () => {
    expect(buyerChatLink("", v)).toBeNull();
    expect(buyerChatLink("12345", v)).toBeNull();
    expect(buyerChatLink(undefined, v)).toBeNull();
  });
});
