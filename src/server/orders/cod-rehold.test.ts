import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { eq } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real SQL on in-memory PGlite: once a COD order is confirmed (by the buyer or by the seller), saving it again
// on the courier step (Save & Assign → updateOrder) must not put it back on the WhatsApp COD hold.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { createOrder, updateOrder } = await import("./create");
const { applyDecision, releaseConfirmedHold } = await import("@/server/whatsapp/service");

const ORG = "org_rehold";
const input = (orderNumber: string, saveAs: "draft" | "ready" = "ready") => ({
  orderNumber, mode: "B2B" as const, direction: "forward" as const, paymentType: "cod" as const, codAmountRupees: 13562, declaredValueRupees: 10000, saveAs,
  warehouseId: "wh_rehold",
  consignee: { name: "Gopal Mandal", mobile: "9000000005", line1: "Vill Fadilpur", pincode: "742213", city: "Murshidabad", state: "West Bengal" },
  products: [{ name: "CP FITTING", qty: 1, unitPriceRupees: 10000 }],
  packages: [{ count: 1, lengthCm: 45, breadthCm: 58, heightCm: 42, weightKg: 29 }],
});
const order = async (id: string) => (await db.select().from(schema.orders).where(eq(schema.orders.id, id)))[0];
const conf = async (orderId: string) => (await db.select().from(schema.codConfirmations).where(eq(schema.codConfirmations.orderId, orderId)))[0];

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "Rehold Test", businessName: "Diamond Hardware" });
  await db.insert(schema.warehouses).values({ id: "wh_rehold", orgId: ORG, label: "Main", contactName: "Desk", mobile: "9800000001", line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand" });
  await db.insert(schema.notificationSettings).values({ id: "ns_rehold", orgId: ORG, channel: "whatsapp", event: "cod_confirmation", enabled: true });
});

describe("COD confirmation hold on save", () => {
  it("seller-confirmed order stays released when saved again on the courier step", async () => {
    const c = await createOrder(ORG, input("REHOLD1"));
    expect(c.ok && c.codHold).toBe(true);
    const id = c.ok ? c.orderId : "";
    const cf = await conf(id);
    expect((await applyDecision({ confirmationId: cf.id, decision: "confirm", source: "customer" })).ok).toBe(true);
    expect((await order(id)).status).toBe("ready");

    const u = await updateOrder(ORG, id, input("REHOLD1"));
    expect(u).toMatchObject({ ok: true, codHold: false });
    expect((await order(id)).status).toBe("ready");
    expect((await conf(id)).status).toBe("confirmed");
  });

  it("buyer-confirmed order stays released too", async () => {
    const c = await createOrder(ORG, input("REHOLD2"));
    const id = c.ok ? c.orderId : "";
    await applyDecision({ confirmationId: (await conf(id)).id, decision: "confirm", source: "buyer" });
    expect(await updateOrder(ORG, id, input("REHOLD2"))).toMatchObject({ ok: true, codHold: false });
    expect((await order(id)).status).toBe("ready");
  });

  it("an order already re-held by the old bug (confirmed but cod_hold) can be released", async () => {
    const c = await createOrder(ORG, input("REHOLD4"));
    const id = c.ok ? c.orderId : "";
    const cf = await conf(id);
    await applyDecision({ confirmationId: cf.id, decision: "confirm", source: "buyer" });
    await db.update(schema.orders).set({ status: "cod_hold" }).where(eq(schema.orders.id, id)); // the stuck state
    expect(await releaseConfirmedHold(cf.id, ORG)).toMatchObject({ ok: true });
    expect((await order(id)).status).toBe("ready");
    expect(await releaseConfirmedHold(cf.id, ORG)).toMatchObject({ ok: false }); // nothing left to release
    expect(await releaseConfirmedHold(cf.id, "org_other")).toMatchObject({ ok: false }); // other account
  });

  it("a draft saved as ready for the first time is still held for the buyer", async () => {
    const c = await createOrder(ORG, input("REHOLD3", "draft"));
    expect(c.ok && c.codHold).toBe(false);
    const id = c.ok ? c.orderId : "";
    expect(await updateOrder(ORG, id, input("REHOLD3"))).toMatchObject({ ok: true, codHold: true });
    expect((await order(id)).status).toBe("cod_hold");
    expect((await conf(id)).status).toBe("pending");
  });
});
