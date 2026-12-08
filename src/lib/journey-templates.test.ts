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

describe("Out for Delivery template", () => {
  it("fixed text at both ends, only variables the server fills, each with a sample", async () => {
    const { OFD_TEMPLATE } = await import("./journey-templates");
    const filled = new Set(["buyer_name", "order_id", "merchant_name", "carrier", "awb", "tracking_link", "payment_line"]);
    for (const body of Object.values(OFD_TEMPLATE)) {
      expect(body.trim().startsWith("{{")).toBe(false);
      expect(body.trim().endsWith("}}")).toBe(false);
      for (const v of templateVars(body)) { expect(filled.has(v), v).toBe(true); expect(JOURNEY_SAMPLE[v], v).toBeTruthy(); }
    }
  });
});

describe("template photos", () => {
  it("every ready-made buyer message has a photo file", async () => {
    const { WA_IMAGES, waTemplateName } = await import("./wa-images");
    const { existsSync } = await import("node:fs");
    for (const e of [...JOURNEY_EVENTS, "out_for_delivery", "cod_confirmation", "ndr_confirmation"]) {
      expect(WA_IMAGES[e], e).toBeTruthy();
      expect(existsSync(`public${WA_IMAGES[e]}`), e).toBe(true);
    }
    expect(waTemplateName("vs_cod_confirm", "hi")).toBe("vs_cod_confirm_v2_hi");
  });
});

describe("Online Store order templates", () => {
  // what src/server/store/notify.ts + sendEvent fill for each message
  const base = ["buyer_name", "order_id", "store_name", "merchant_name", "customer_name", "tracking_link"];
  const filled: Record<string, string[]> = {
    store_order_accepted: [...base, "order_total", "dispatch_by", "expected_delivery", "payment_line"],
    store_order_dispatched: [...base, "courier_name", "awb_number", "expected_delivery"],
    store_order_cancelled: [...base, "reason", "refund_line"],
  };
  it("fixed text at both ends, only variables the server fills, each with a sample; photo file exists", async () => {
    const { STORE_WA_EVENTS, STORE_WA_TEMPLATE, STORE_WA_SAMPLE } = await import("./store-wa-templates");
    const { WA_IMAGES } = await import("./wa-images");
    const { existsSync } = await import("node:fs");
    for (const e of STORE_WA_EVENTS) {
      for (const body of Object.values(STORE_WA_TEMPLATE[e])) {
        expect(body.trim().startsWith("{{"), e).toBe(false);
        expect(body.trim().endsWith("}}"), e).toBe(false);
        expect(body.length).toBeLessThan(1024);
        for (const v of templateVars(body)) { expect(filled[e], `${e}: ${v}`).toContain(v); expect(STORE_WA_SAMPLE[v], v).toBeTruthy(); }
      }
      expect(existsSync(`public${WA_IMAGES[e]}`), e).toBe(true);
    }
  });
});
