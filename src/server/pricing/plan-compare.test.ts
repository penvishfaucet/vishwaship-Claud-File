import { describe, expect, it, vi } from "vitest";
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => { throw new Error("no db in this test"); }, schema: {} }));
const { mergePlans, publicPlansOf } = await import("./plan-compare");

const z = (name: string, kind = "zone") => ({ name, kind });
const offer = (serviceName: string, total: number, quoteId: string) => ({ mode: "B2C", carrierCode: "delhivery", serviceName, paymentMode: "prepaid", quoteId, total, gst: 1, sellingSubtotal: total - 1, lines: [], payer: { sender: total, receiver: 0 } }) as never;

describe("public plan comparison", () => {
  it("shows only Gold, Gold Plus and Smart Saver, in that order", () => {
    const l = [z("Smart Saver"), z("Special for one client"), z("Gold plan"), z("Gold Plus"), z("Gold", "flat")];
    expect(publicPlansOf(l).map((x) => x.name)).toEqual(["Gold plan", "Gold Plus", "Smart Saver"]);
  });
  it("puts the plans' prices of one service in one row, in the first plan's order", () => {
    const rows = mergePlans([
      { plan: { id: "g", name: "Gold" }, offers: [offer("Surface", 100, "a"), offer("Air", 150, "b")] },
      { plan: { id: "s", name: "Smart Saver" }, offers: [offer("Air", 140, "c"), offer("Surface", 90, "d")] },
    ]);
    expect(rows.map((r) => r.prices.map((p) => [p.name, p.total]))).toEqual([[["Gold", 100], ["Smart Saver", 90]], [["Gold", 150], ["Smart Saver", 140]]]);
  });
});
