import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
vi.mock("@/server/audit", () => ({ audit: async () => undefined }));
const Q = await import("@/server/quotes/service");
const R = await import("./rules");
const L = await import("@/server/admin/awb-lookup");

const O = "o_agni";
beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: O, name: "Agni", businessName: "Agni Auto", kycStatus: "approved" });
});

describe("Admin → Customers → Pricing: a client's margin per provider", () => {
  it("saves a different % for each provider; each quote uses its own", async () => {
    const changed = await R.saveClientMargins(O, [
      { key: "*", bps: null }, { key: "shipmozo", bps: 1200 }, { key: "velocity", bps: 1800 }, { key: "delhivery_b2b", bps: 900 },
      { key: "delhivery_b2c", bps: 800 }, { key: "shiporax", bps: null }, { key: "shiprocket", bps: 0 },
    ], "usr_owner");
    expect(changed.sort()).toEqual(["delhivery_b2b", "delhivery_b2c", "shipmozo", "shiprocket", "velocity"]);
    expect(await Q.effectiveMarkup("shipmozo", "B2C", O)).toMatchObject({ bps: 1200, source: "customer_override" });
    expect(await Q.effectiveMarkup("shipmozo", "B2B", O)).toMatchObject({ bps: 1200, source: "customer_override" });
    expect(await Q.effectiveMarkup("velocity", "B2C", O)).toMatchObject({ bps: 1800, source: "customer_override" });
    expect(await Q.effectiveMarkup("delhivery_b2c", "B2C", O)).toMatchObject({ bps: 800 });
    expect(await Q.effectiveMarkup("delhivery_b2b", "B2B", O)).toMatchObject({ bps: 900 });
    expect(await Q.effectiveMarkup("shiprocket", "B2C", O)).toMatchObject({ bps: 0, source: "customer_override" }); // a saved 0% counts
    expect(await Q.effectiveMarkup("shiporax", "B2C", O)).toMatchObject({ bps: 1000, source: "provider_default" }); // blank = the Admin → Pricing default (plans off, owner 2026-12-04)
  });
  it("saving again changes only what changed; blank clears back to the default", async () => {
    const changed = await R.saveClientMargins(O, [{ key: "shipmozo", bps: 1200 }, { key: "velocity", bps: null }, { key: "delhivery_b2c", bps: 850 }], "usr_owner");
    expect(changed.sort()).toEqual(["delhivery_b2c", "velocity"]);
    expect(await Q.effectiveMarkup("velocity", "B2C", O)).toMatchObject({ bps: 1500, source: "provider_default" }); // back to the default
    expect(await Q.effectiveMarkup("delhivery_b2c", "B2C", O)).toMatchObject({ bps: 850 });
    expect(await Q.effectiveMarkup("shipmozo", "B2C", O)).toMatchObject({ bps: 1200 });
  });
  it("Shipmozo B2B and B2C each have their own box (owner 2026-12-04); the service % comes before the old one-for-both %", async () => {
    await R.saveClientMargins(O, [{ key: "shipmozo:B2C", bps: 1400 }, { key: "shipmozo:B2B", bps: 1100 }], "usr_owner");
    expect(await Q.effectiveMarkup("shipmozo", "B2C", O)).toMatchObject({ bps: 1400, source: "customer_override" });
    expect(await Q.effectiveMarkup("shipmozo", "B2B", O)).toMatchObject({ bps: 1100, source: "customer_override" });
    await R.saveClientMargins(O, [{ key: "shipmozo:B2C", bps: null }, { key: "shipmozo:B2B", bps: null }], "usr_owner");
  });
  it("Velocity: its rate + 10% first, then the margin — ₹100 → ₹110 → 10% more = ₹121", async () => {
    const E = await import("./engine");
    const m = E.withBaseUplift("velocity", { bps: 1000, source: "customer_override", ruleId: "x", ruleVersion: 1 });
    expect(m).toMatchObject({ bps: 2100, baseUpliftBps: 1000, marginBps: 1000 });
    expect(E.withBaseUplift("velocity", { bps: 0, source: "global", ruleId: "x", ruleVersion: 0 }).bps).toBe(1000);
    expect(E.withBaseUplift("shipmozo", { bps: 1000, source: "global", ruleId: "x", ruleVersion: 0 }).bps).toBe(1000); // others: no uplift
    const q = { carrierCode: "c", carrierName: "C", serviceName: "S", mode: "B2C" as const, chargeableWeightGrams: 500, components: [{ code: "freight" as const, label: "Freight", amount: 100_00 }], taxInclusive: false };
    const p = E.priceQuote(q as never, m, { gstBps: 0, componentRules: E.ALL_ELIGIBLE_COMPONENT_RULES, componentRulesVersion: 1 });
    expect(p.sellingSubtotal).toBe(121_00);
  });
  it("one % for all applies to providers left blank", async () => {
    await R.saveClientMargins(O, [{ key: "*", bps: 2500 }], "usr_owner");
    expect(await Q.effectiveMarkup("velocity", "B2C", O)).toMatchObject({ bps: 2500, source: "customer_override" });
    expect(await Q.effectiveMarkup("shipmozo", "B2C", O)).toMatchObject({ bps: 1200 }); // its own % still first
  });
});

describe("Admin Support: AWB lookup", () => {
  it("finds the shipment by AWB / Order ID with client, receiver, courier and booking partner", async () => {
    await db.insert(schema.orders).values({ id: "ord_1", orgId: O, orderNumber: "VS1001", mode: "B2C", paymentType: "cod", codAmountPaise: 49_900, declaredValuePaise: 49_900, status: "booked",
      consignee: { name: "Ramesh Kumar", mobile: "9876543210", city: "Pune", state: "MH", pincode: "411001" } });
    await db.insert(schema.providerAccounts).values({ id: "pa_v", adapter: "velocity", category: "shipping", label: "Velocity Shipping B2C", mode: "live", status: "enabled", configPublic: {} });
    await db.insert(schema.shipments).values({ id: "shp_1", orgId: O, orderId: "ord_1", providerAccountId: "pa_v", provider: "velocity", carrierCode: "vl-12", carrierName: "Delhivery", serviceName: "Delhivery Surface",
      awb: "VEL123456789", bookingStatus: "confirmed", status: "in_transit", quoteId: "q", sellPaise: 9_000, costPaise: 7_000, chargeableWeightGrams: 500 });
    for (const q of ["VEL123456789", "vel123456789", " VEL123456789 ", "VS1001", "#vs1001"]) {
      const [x] = await L.findSupportShipments(q);
      expect(x).toMatchObject({ awb: "VEL123456789", orderNumber: "VS1001", clientName: "Agni Auto", receiverName: "Ramesh Kumar", receiverCity: "Pune",
        partner: "Velocity B2C", accountLabel: "Velocity Shipping B2C", courier: "Delhivery", status: "in_transit", codAmountPaise: 49_900 });
    }
    expect(await L.findSupportShipments("VEL1234")).toEqual([]); // exact only, no partial guesses
    expect((await L.supportShipmentById("shp_1"))?.partner).toBe("Velocity B2C");
  });
  it("names every booking partner", () => {
    expect(L.partnerName("shipmozo", "B2B")).toBe("Shipmozo B2B");
    expect(L.partnerName("delhivery_b2c", "B2C")).toBe("Delhivery B2C");
    expect(L.partnerName("delhivery_b2b", "B2B")).toBe("Delhivery B2B");
    expect(L.partnerName("shiporax", "B2C")).toBe("Shipora X B2C");
  });
});
