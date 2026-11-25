import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { shareLinkFor, shareMessage, waNumber } = await import("./share");

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  for (const o of ["org_sh_a", "org_sh_b"]) await db.insert(schema.orgs).values({ id: o, name: o, businessName: o });
  for (const [n, org] of [[1, "org_sh_a"], [2, "org_sh_b"]] as const) {
    await db.insert(schema.orders).values({ id: `o_sh${n}`, orgId: org, orderNumber: `SH${n}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 100, status: "booked",
      consignee: { name: "Ravi Kumar", mobile: "98765 43210", line1: "x", city: "Delhi", state: "DL", pincode: "110001" } });
    await db.insert(schema.shipments).values({ id: `s_sh${n}`, orgId: org, orderId: `o_sh${n}`, providerAccountId: "pa", provider: "demo", carrierCode: "delhivery", carrierName: "Delhivery", serviceName: "S", awb: `99000000${n}`,
      bookingStatus: "confirmed", status: "in_transit", quoteId: "q", sellPaise: 10_000, costPaise: 8_000, chargeableWeightGrams: 500 });
  }
  await db.insert(schema.trackingPages).values({ id: "tp_b", orgId: "org_sh_b", slug: "shopb", isPublished: true } as never);
});

describe("tracking share link", () => {
  it("turns Indian mobiles into wa.me numbers", () => {
    expect(waNumber("98765 43210")).toBe("919876543210");
    expect(waNumber("+91-9876543210")).toBe("919876543210");
    expect(waNumber("09876543210")).toBe("919876543210");
    expect(waNumber("12345")).toBeNull();
    expect(waNumber(undefined)).toBeNull();
  });

  it("writes a short message with the link", () => {
    expect(shareMessage({ buyerName: "Ravi Kumar", orderNumber: "VS123", carrier: "Delhivery", awb: "1234567890", url: "https://vishwaship.in/t/tabc" }))
      .toBe("Hi Ravi, your order VS123 has been shipped via Delhivery (AWB 1234567890).\nTrack it live here: https://vishwaship.in/t/tabc");
    expect(shareMessage({ orderNumber: "VS9", carrier: "", awb: null, url: "u" })).toBe("Hi, your order VS9 has been shipped.\nTrack it live here: u");
  });

  it("gives the customer a stable public link for their own shipment only; staff any; branded page when published", async () => {
    const a = await shareLinkFor("s_sh1", "org_sh_a");
    expect(a?.url).toMatch(/\/t\/t[\w-]{16}$/);
    expect(a?.buyerMobile).toBe("919876543210");
    expect(a?.message).toContain(a!.url);
    expect((await shareLinkFor("s_sh1", null))?.url).toBe(a?.url);
    expect(await shareLinkFor("s_sh1", "org_sh_b")).toBeNull();
    expect((await shareLinkFor("s_sh2", "org_sh_b"))?.url).toMatch(/\/t\/shopb\/t[\w-]{16}$/);
  });
});
