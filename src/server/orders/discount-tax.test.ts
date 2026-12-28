import { beforeAll, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));
const { OrderInput, createOrder, updateOrder } = await import("./create");
const { orderSummary } = await import("./summary");

const body = (p: object) => ({ mode: "B2C", paymentType: "prepaid", declaredValueRupees: 1062, warehouseId: "wh_dt", consignee: { name: "Asha Rao", mobile: "9876543210", line1: "12 MG Road", pincode: "560001", city: "Bengaluru", state: "Karnataka" },
  products: [{ name: "Tap", qty: 2, unitPriceRupees: 500, ...p }], packages: [{ count: 1, lengthCm: 20, breadthCm: 15, heightCm: 10, weightKg: 1 }] });

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: "org_dt", name: "DT", businessName: "DT Traders" });
  await db.insert(schema.warehouses).values({ id: "wh_dt", orgId: "org_dt", label: "Main", contactName: "Ravi", mobile: "9876543210", line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand", code: "W1" });
});

it("discount and tax are saved, shown on the order page, and can be removed again", async () => {
  const r = await createOrder("org_dt", OrderInput.parse(body({ discountRupees: 100, taxPct: 18 })));
  if (!r.ok) throw new Error(r.message);
  const s = await orderSummary(r.orderId, { customerSafe: true });
  expect(s?.bill).toEqual({ gross: 100_000, discount: 10_000, taxable: 90_000, tax: 16_200 });
  expect(s?.grandTotal).toBe(106_200);
  expect((await updateOrder("org_dt", r.orderId, OrderInput.parse(body({})))).ok).toBe(true);
  const [o] = await db.select().from(schema.orders).where(eq(schema.orders.id, r.orderId));
  expect(o.products).toEqual([{ name: "Tap", qty: 2, unitPrice: 50_000 }]);
  expect((await orderSummary(r.orderId, { customerSafe: true }))?.bill).toBeNull();
});
it("a discount above the product amount is refused", () => {
  expect(OrderInput.safeParse(body({ discountRupees: 1000 })).success).toBe(true);
  expect(OrderInput.safeParse(body({ discountRupees: 1000.01 })).success).toBe(false);
});
