import { beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { and, eq, like } from "drizzle-orm";
import * as schema from "@/server/db/schema";

// Real SQL on PGlite: the buyer's "order placed" WhatsApp (prepaid at once, COD 10 minutes after the COD confirmation),
// the messages that are on for every account, and the payment line of order placed / out for delivery.
const client = new PGlite();
const db = drizzle(client, { schema });
vi.mock("server-only", () => ({}));
vi.mock("@/server/db/client", () => ({ getDb: async () => db, schema }));

const { createOrder } = await import("@/server/orders/create");
const wa = await import("./service");
const { paymentLine, ORDER_PLACED_AFTER_COD_MS } = await import("@/lib/journey-templates");
const { applyTemplateStatus } = await import("./template-sync");

const ORG = "org_op";
const input = (orderNumber: string, paymentType: "prepaid" | "cod" = "prepaid", saveAs: "draft" | "ready" = "ready") => ({
  orderNumber, mode: "B2C" as const, direction: "forward" as const, paymentType, codAmountRupees: paymentType === "cod" ? 1299 : 0, declaredValueRupees: 1299, saveAs,
  warehouseId: "wh_op",
  consignee: { name: "Ravi Kumar", mobile: "9876543210", line1: "1 MG Road", pincode: "560001", city: "Bengaluru", state: "Karnataka" },
  products: [{ name: "Kurta", qty: 1, unitPriceRupees: 1299 }],
  packages: [{ count: 1, lengthCm: 20, breadthCm: 15, heightCm: 10, weightKg: 0.5 }],
});
const opJobs = (orderId: string) => db.select().from(schema.jobs).where(and(eq(schema.jobs.queue, "wa.order_placed"), like(schema.jobs.dedupeKey, `wa.order_placed:${orderId}:%`)));
const msgFor = async (orderNumber: string) => (await db.select().from(schema.whatsappMessages).where(eq(schema.whatsappMessages.dedupeKey, `wa:order_placed:${ORG}:${orderNumber}`)))[0];

beforeAll(async () => {
  await migrate(db, { migrationsFolder: "./migrations" });
  await db.insert(schema.orgs).values({ id: ORG, name: "OP", businessName: "OP Traders" });
  await db.insert(schema.warehouses).values({ id: "wh_op", orgId: ORG, label: "Main", contactName: "Desk", mobile: "9800000001", line1: "Plot 1", pincode: "249402", city: "Haridwar", state: "Uttarakhand" });
  await db.insert(schema.providerAccounts).values({ id: "pa_demo", adapter: "demo", category: "shipping", label: "Demo", status: "enabled" });
  await db.insert(schema.creditBalances).values({ orgId: ORG, credits: 100 });
});

describe("order placed WhatsApp", () => {
  it("prepaid: queued as soon as the order is placed, sent once (no courier needed), drafts wait", async () => {
    const r = await createOrder(ORG, input("OP-1"));
    if (!r.ok) throw new Error(r.message);
    const [j] = await opJobs(r.orderId);
    expect(j.runAt.getTime()).toBeLessThanOrEqual(Date.now());
    expect((await wa.sendOrderPlaced(r.orderId)).status).toBe("sent"); // demo mode: recorded, nothing leaves
    expect((await msgFor("OP-1")).status).toBe("sent");
    expect((await wa.sendOrderPlaced(r.orderId)).status).toBe("duplicate");

    const d = await createOrder(ORG, input("OP-2", "prepaid", "draft"));
    if (!d.ok) throw new Error(d.message);
    expect(await opJobs(d.orderId)).toHaveLength(0);
    expect((await wa.sendOrderPlaced(d.orderId)).reason).toMatch(/not placed yet/);
  });

  it("COD: not while it waits for the buyer; 10 minutes after the buyer confirms", async () => {
    await db.insert(schema.orders).values({ id: "o_cod", orgId: ORG, orderNumber: "OP-COD", mode: "B2C", paymentType: "cod", codAmountPaise: 129900, declaredValuePaise: 129900,
      consignee: { name: "Asha", mobile: "9876543211" }, status: "cod_hold" });
    await db.insert(schema.codConfirmations).values({ id: "c_cod", orgId: ORG, orderId: "o_cod", status: "pending", sentAt: new Date() });
    expect((await wa.sendOrderPlaced("o_cod")).status).toBe("skipped");
    const t0 = Date.now();
    expect((await wa.applyDecision({ confirmationId: "c_cod", decision: "confirm", source: "buyer" })).ok).toBe(true);
    const [j] = await opJobs("o_cod");
    expect(j.runAt.getTime()).toBeGreaterThanOrEqual(t0 + ORDER_PLACED_AFTER_COD_MS - 1000);
    // booked right after the confirmation: still waits out the 10 minutes
    await wa.queueOrderPlacedAfterBooking("o_cod");
    const booked = (await opJobs("o_cod")).find((x) => x.dedupeKey?.endsWith(":booked"))!;
    expect(booked.runAt.getTime()).toBeGreaterThan(t0 + ORDER_PLACED_AFTER_COD_MS - 60_000);
    expect((await wa.sendOrderPlaced("o_cod")).status).toBe("sent");
  });

  it("while the approved template still shows the courier / AWB, it waits for the booking", async () => {
    await db.insert(schema.notificationTemplates).values({ id: "tpl_old", channel: "whatsapp", event: "order_placed", language: "en", body: "Hi {{buyer_name}}, booked with {{carrier}} AWB {{awb}}", providerTemplateName: "vs_order_placed_v2_en", approvalState: "approved" });
    const r = await createOrder(ORG, input("OP-3"));
    if (!r.ok) throw new Error(r.message);
    expect((await wa.sendOrderPlaced(r.orderId)).reason).toMatch(/Waits for the courier booking/);
    expect(await msgFor("OP-3")).toBeUndefined(); // nothing recorded, so the booking can still send it
    await db.insert(schema.shipments).values({ id: "s_op3", orgId: ORG, orderId: r.orderId, providerAccountId: "pa_demo", provider: "demo", carrierCode: "demo", carrierName: "Demo", serviceName: "Surface",
      awb: "AWBOP3", bookingStatus: "confirmed", status: "booked", quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500 });
    expect((await wa.sendOrderPlaced(r.orderId)).status).toBe("sent");

    // the new version (order ID + tracking link) is approved → the old mapping goes, sends no longer wait
    await db.insert(schema.notificationTemplates).values({ id: "tpl_new", channel: "whatsapp", event: "order_placed", language: "en", body: "Hi {{buyer_name}}, order {{order_id}} {{tracking_link}}", providerTemplateName: "vs_order_placed_v3_en", approvalState: "submitted" });
    await applyTemplateStatus("vs_order_placed_v3_en", "APPROVED");
    const left = await db.select().from(schema.notificationTemplates).where(eq(schema.notificationTemplates.event, "order_placed"));
    expect(left.map((t) => t.providerTemplateName)).toEqual(["vs_order_placed_v3_en"]);
    const r4 = await createOrder(ORG, input("OP-4"));
    if (!r4.ok) throw new Error(r4.message);
    expect((await wa.sendOrderPlaced(r4.orderId)).status).toBe("sent");
  });
});

describe("messages on for every account", () => {
  async function ship(i: number, status: string) {
    await db.insert(schema.orders).values({ id: `oj${i}`, orgId: ORG, orderNumber: `OPJ${i}`, mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 50000,
      consignee: { name: "Ravi", mobile: "9876543210" }, status: "booked" });
    await db.insert(schema.shipments).values({ id: `sj${i}`, orgId: ORG, orderId: `oj${i}`, providerAccountId: "pa_demo", provider: "demo", carrierCode: "demo", carrierName: "Demo", serviceName: "Surface",
      awb: `AWBJ${i}`, bookingStatus: "confirmed", status, quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500 });
    return `sj${i}`;
  }
  it("picked up / delivered / out for delivery go without switching them on; an account can still switch one off", async () => {
    expect((await wa.sendShipmentEvent("picked_up", await ship(1, "picked_up"))).status).toBe("sent");
    expect((await wa.sendShipmentEvent("delivered", await ship(2, "delivered"))).status).toBe("sent");
    expect((await wa.sendOutForDelivery(await ship(3, "out_for_delivery"), "wa:ofd:sj3:d")).status).toBe("sent");
    // pickup scheduled / in transit stay opt-in
    expect((await wa.sendShipmentEvent("in_transit", await ship(4, "in_transit"))).status).toBe("skipped");
    await db.insert(schema.notificationSettings).values({ id: "ns_off", orgId: ORG, channel: "whatsapp", event: "delivered", enabled: false });
    expect((await wa.sendShipmentEvent("delivered", await ship(5, "delivered"))).reason).toBe("Turned off by the customer");
  });

  it("Online Store orders now get order placed and picked up too (only cancelled stays the store's own)", async () => {
    await db.insert(schema.orders).values({ id: "oj_store", orgId: ORG, orderNumber: "OPS1", mode: "B2C", paymentType: "prepaid", codAmountPaise: 0, declaredValuePaise: 50000, source: "online_store",
      consignee: { name: "Ravi", mobile: "9876543210" }, status: "booked" });
    await db.insert(schema.shipments).values({ id: "sj_store", orgId: ORG, orderId: "oj_store", providerAccountId: "pa_demo", provider: "demo", carrierCode: "demo", carrierName: "Demo", serviceName: "Surface",
      awb: "AWBS1", bookingStatus: "confirmed", status: "picked_up", quoteId: "q", sellPaise: 1, costPaise: 1, chargeableWeightGrams: 500 });
    expect((await wa.sendShipmentEvent("picked_up", "sj_store")).status).toBe("sent");
  });
});

describe("payment line and order link", () => {
  it("COD asks to keep the amount ready (cash or UPI); prepaid says nothing to pay", () => {
    expect(paymentLine({ cod: true, amount: "₹1,299", language: "en", when: "ofd" })).toBe("Cash on Delivery: please keep ₹1,299 ready and pay our delivery person in cash or online (UPI).");
    expect(paymentLine({ cod: false, amount: "₹1,299", language: "en", when: "ofd" })).toMatch(/nothing to pay/);
    expect(paymentLine({ cod: true, amount: "₹1,299", language: "hi", when: "ofd" })).toMatch(/₹1,299 तैयार रखें/);
    expect(paymentLine({ cod: false, amount: "₹1", language: "en", when: "placed" })).toMatch(/Payment received/);
    // a template variable may not hold line breaks
    for (const cod of [true, false]) for (const language of ["en", "hi"]) for (const when of ["placed", "ofd"] as const) expect(paymentLine({ cod, amount: "₹9", language, when })).not.toMatch(/\n/);
  });

  it("order link is signed per order", () => {
    const l = wa.orderTrackingLink("ord_abc");
    expect(l).toMatch(/\/o\/ord_abc\.[A-Za-z0-9_-]{16}\/$/);
    expect(wa.orderLinkSig("ord_abc")).not.toBe(wa.orderLinkSig("ord_abd"));
  });
});
