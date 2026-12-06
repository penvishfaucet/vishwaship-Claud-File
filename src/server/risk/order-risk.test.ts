import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";
import { rtoRiskOf } from "@/lib/rto-risk";

// RTO risk on the Orders lists (owner 2026-12-06): High / Medium / Low with a reason, from the buyer's record and the PIN's RTO rate.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const { orderRtoRisks } = await import("./order-risk");

let n = 0;
async function ship(o: { pin: string; mobile: string; cod: boolean; status: string }) {
  const i = ++n;
  await db.insert(schema.orders).values({ id: `ok${i}`, orgId: "org_k", orderNumber: `VS-K${i}`, mode: "B2C", paymentType: o.cod ? "cod" : "prepaid", codAmountPaise: o.cod ? 50000 : 0, declaredValuePaise: 50000,
    consignee: { name: "Buyer", mobile: o.mobile, line1: "x", city: "Jaipur", state: "RJ", pincode: o.pin }, status: "booked" });
  await db.insert(schema.shipments).values({ id: `sk${i}`, orgId: "org_k", orderId: `ok${i}`, providerAccountId: "pa_k", provider: "demo", carrierCode: "rapid", carrierName: "Rapid", serviceName: "Surface",
    awb: `AWBK${i}`, bookingStatus: "confirmed", status: o.status, quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500 });
}

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org_k", name: "K", businessName: "K" });
  await db.insert(schema.providerAccounts).values({ id: "pa_k", adapter: "demo", category: "shipping", label: "Demo", status: "enabled" });
  // a buyer who returned 2 of 3; a buyer who accepted 3 of 3 (written with +91)
  for (const st of ["rto_delivered", "rto_delivered", "delivered"]) await ship({ pin: "560001", mobile: "9811111111", cod: true, status: st });
  for (let k = 0; k < 3; k++) await ship({ pin: "560001", mobile: "+91 98222 22222", cod: true, status: "delivered" });
  // PIN 341305: 10 finished, 4 came back (other buyers)
  for (let k = 0; k < 10; k++) await ship({ pin: "341305", mobile: `97000000${10 + k}`, cod: true, status: k < 4 ? "rto_delivered" : "delivered" });
});

describe("RTO risk of an order", () => {
  it("rules: buyer record first, then the PIN, then payment type", () => {
    expect(rtoRiskOf(true, { delivered: 1, returned: 2, refused: 0 }, null).level).toBe("high");
    expect(rtoRiskOf(true, { delivered: 4, returned: 0, refused: 1 }, null).level).toBe("medium");
    expect(rtoRiskOf(true, { delivered: 0, returned: 1, refused: 0 }, null).level).toBe("medium"); // one bad order alone is not a verdict
    expect(rtoRiskOf(true, null, { delivered: 6, rto: 4, scope: "pin" }).level).toBe("high");
    expect(rtoRiskOf(false, null, { delivered: 6, rto: 4, scope: "pin" }).level).toBe("medium");
    expect(rtoRiskOf(true, null, { delivered: 19, rto: 1, scope: "area" })).toMatchObject({ level: "low" });
    expect(rtoRiskOf(true, null, null).level).toBe("new");
    expect(rtoRiskOf(false, null, null).level).toBe("low");
    expect(rtoRiskOf(true, { delivered: 1, returned: 2, refused: 0 }, null).remark).toContain("2 of 3 past orders");
  });

  it("a page of orders in one go, from shipment history", async () => {
    const r = await orderRtoRisks([
      { id: "a", mobile: "9811111111", pincode: "560001", cod: true },
      { id: "b", mobile: "9822222222", pincode: "560001", cod: true },
      { id: "c", mobile: "9000000001", pincode: "341305", cod: true },
      { id: "d", mobile: "9000000002", pincode: "341305", cod: false },
      { id: "e", mobile: "9000000003", pincode: "110001", cod: true },
      { id: "f", mobile: "", pincode: "", cod: false },
    ]);
    expect(r.get("a")).toMatchObject({ level: "high" });
    expect(r.get("b")?.level).toBe("low");
    expect(r.get("b")?.remark).toContain("3 of 3");
    expect(r.get("c")?.level).toBe("high");
    expect(r.get("c")?.remark).toContain("RTO 40% of 10 shipments");
    expect(r.get("d")?.level).toBe("medium");
    expect(r.get("e")?.level).toBe("new");
    expect(r.get("f")?.level).toBe("low");
  });
});
