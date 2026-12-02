import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
const { detailVars } = await import("./shipment-details");
const { renderEmail } = await import("./service");

describe("shipment details in client emails", () => {
  const v = detailVars({ awb: "SPBC1000148676", lr: "323298570", order: "VSMX4HWA5J", store: "Agni auto", consignee: { name: "md najim", city: "Birbhum", state: "West Bengal" } });

  it("lists AWB, LR, store, customer, city and state — no street address", () => {
    expect(v.details_block).toBe("AWB: SPBC1000148676\nLR: 323298570\nOrder: VSMX4HWA5J\nStore: Agni auto\nCustomer: md najim\nCity: Birbhum\nState: West Bengal");
    expect(v.subject_suffix).toBe(" · md najim (Birbhum, West Bengal)");
  });

  it("skips an LR equal to the AWB and empty values", () => {
    const w = detailVars({ awb: "123", lr: "123", store: "S", consignee: { name: "", city: "Delhi", state: "" } });
    expect(w.details_block).toBe("AWB: 123\nStore: S\nCity: Delhi");
    expect(w.subject_suffix).toBe(" · Delhi");
  });

  it("renders the details table and subject suffix", () => {
    const m = renderEmail("shipment_delivered", { subject: "Delivered: {{awb_number}}", body: "Hello {{customer_name}}" }, { awb_number: "SPBC1000148676", customer_name: "Agni auto", tracking_link: "https://x", ...v });
    expect(m.subject).toBe("Delivered: SPBC1000148676 · md najim (Birbhum, West Bengal)");
    expect(m.html).toContain("Shipment details");
    expect(m.html).toContain("West Bengal");
    expect(m.text).toContain("Customer: md najim");
  });
});
