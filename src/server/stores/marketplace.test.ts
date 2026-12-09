import { describe, expect, it } from "vitest";
import { OrderInput } from "@/server/orders/create";
import { mapAmazonOrder } from "./mapping";
import { mapReport, parseReport } from "./marketplace-report";

const def = { lengthCm: 20, breadthCm: 15, heightCm: 10, weightKg: 0.5 };

describe("Amazon SP-API mapping", () => {
  const order = {
    AmazonOrderId: "402-0000000-0000001", OrderStatus: "Unshipped", FulfillmentChannel: "MFN", PaymentMethod: "COD",
    OrderTotal: { CurrencyCode: "INR", Amount: "998.00" },
    ShippingAddress: { Name: "Test Buyer", AddressLine1: "1 Synthetic Lane", AddressLine2: "Near Park", City: "Pune", StateOrRegion: "MAHARASHTRA", PostalCode: "411001", CountryCode: "IN", Phone: "+919876543210" },
  };
  const items = [{ OrderItemId: "11", SellerSKU: "MUG-1", Title: "Sample mug", QuantityOrdered: 2, QuantityShipped: 0, ItemPrice: { Amount: "998.00" } }];

  it("maps a Self Ship COD order to a valid order", () => {
    const m = mapAmazonOrder(order, items, "wh1", def);
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    expect(m.input.orderNumber).toBe("AZ-402-0000000-0000001");
    expect(m.input.paymentType).toBe("cod");
    expect(m.input.codAmountRupees).toBe(998);
    expect(m.input.products[0]).toMatchObject({ qty: 2, unitPriceRupees: 499 });
    expect(OrderInput.safeParse(m.input).success).toBe(true);
  });
  it("skips Easy Ship and FBA orders", () => {
    expect(mapAmazonOrder({ ...order, EasyShipShipmentStatus: "PendingSchedule" }, items, "wh1", def)).toMatchObject({ ok: false, skip: true });
    expect(mapAmazonOrder({ ...order, FulfillmentChannel: "AFN" }, items, "wh1", def)).toMatchObject({ ok: false, skip: true });
  });
  it("reports a missing address as an error (role not granted)", () => {
    expect(mapAmazonOrder({ ...order, ShippingAddress: null }, items, "wh1", def)).toMatchObject({ ok: false });
  });
});

describe("Marketplace order reports", () => {
  it("reads an Amazon unshipped-orders .txt report (tab separated)", () => {
    const txt = [
      "order-id\torder-item-id\tsku\tproduct-name\tquantity-purchased\titem-price\tpayment-method\trecipient-name\tship-address-1\tship-address-2\tship-city\tship-state\tship-postal-code\tship-phone-number",
      "402-1\t11\tMUG-1\tSample mug\t2\t998.00\tCOD\tTest Buyer\t1 Synthetic Lane\t\tPune\tMaharashtra\t411001\t9876543210",
      "402-1\t12\tCUP-1\tSample cup\t1\t200.00\tCOD\tTest Buyer\t1 Synthetic Lane\t\tPune\tMaharashtra\t411001\t9876543210",
    ].join("\n");
    const r = mapReport(parseReport(txt), "amazon", "wh1", def);
    expect(r.headerError).toBeUndefined();
    expect(r.orders).toHaveLength(1);
    const o = r.orders[0];
    expect(o.input?.orderNumber).toBe("AZ-402-1");
    expect(o.input?.products).toHaveLength(2);
    expect(o.input?.codAmountRupees).toBe(1198);
    expect(OrderInput.safeParse(o.input).success).toBe(true);
  });
  it("reads a CSV with sub-order numbers and prepaid payment", () => {
    const csv = "Sub Order No,Customer Name,Address,Pincode,Mobile,Product Name,SKU,Quantity,Supplier Listed Price,Payment Mode\n"
      + "SO-77_1,Test Buyer,\"2 Synthetic Road, Jaipur\",302001,09876543210,Sample lamp,L1,1,\"1,299\",Prepaid\n";
    const r = mapReport(parseReport(csv), "flipkart", "wh1", def);
    expect(r.orders[0].input).toMatchObject({ orderNumber: "FK-SO-77_1", paymentType: "prepaid", declaredValueRupees: 1299 });
    expect(r.orders[0].input?.consignee).toMatchObject({ mobile: "9876543210", pincode: "302001" });
  });
  it("explains missing columns", () => {
    const r = mapReport([["foo", "bar"], ["1", "2"]], "flipkart", "wh1", def);
    expect(r.headerError).toMatch(/Order ID/);
  });
  it("flags a missing phone number instead of guessing", () => {
    const csv = "Order Id,Customer Name,Address Line 1,City,State,Pincode,Product Title,Quantity,Selling Price\nOD1,Test Buyer,1 Lane,Pune,Maharashtra,411001,Mug,1,500\n";
    const r = mapReport(parseReport(csv), "flipkart", "wh1", def);
    expect(r.orders[0].errors.join(" ")).toMatch(/phone/);
  });
});

describe("CS-Cart mapping", () => {
  it("maps an open COD order with shipping address", async () => {
    const { mapCsCartOrder } = await import("./mapping");
    const m = mapCsCartOrder({
      order_id: 105, status: "O", total: "750.00", s_firstname: "Test", s_lastname: "Buyer", s_address: "3 Synthetic Street", s_city: "Pune", s_state: "MH", s_country: "IN", s_zipcode: "411001", s_phone: "+91 98765 43210",
      payment_method: { payment: "Cash on delivery" }, products: { "1": { product: "Sample bag", product_code: "BAG1", amount: "2", price: "375", weight: "0.4" } },
    }, "wh1", def);
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    expect(m.input).toMatchObject({ orderNumber: "CS-105", paymentType: "cod", codAmountRupees: 750 });
    expect(m.input.consignee.state).toBe("Maharashtra");
    expect(m.input.packages[0].weightKg).toBe(0.8);
    expect(OrderInput.safeParse(m.input).success).toBe(true);
  });
  it("skips completed orders", async () => {
    const { mapCsCartOrder } = await import("./mapping");
    expect(mapCsCartOrder({ order_id: 1, status: "C", total: 1 }, "wh1", def)).toMatchObject({ ok: false, skip: true });
  });
});

describe("Flipkart mapping", () => {
  const ship = {
    shipmentId: "SHP-1", shipmentType: "SELF",
    orderItems: [{ orderId: "OD123", orderItemId: "1", quantity: 2, sku: "MUG-1", title: "Sample mug", paymentType: "COD", priceComponents: { sellingPrice: 300, totalPrice: 600 } }],
    deliveryAddress: { firstName: "Test", lastName: "Buyer", addressLine1: "4 Synthetic Lane", landmark: "Near Park", city: "Pune", stateName: "Maharashtra", pincode: "411001", contactNumber: "9876543210" },
  };
  it("maps a Self Ship COD shipment", async () => {
    const { mapFlipkartShipment } = await import("./mapping");
    const m = mapFlipkartShipment(ship, "wh1", def);
    expect(m.ok).toBe(true);
    if (!m.ok) return;
    expect(m.input).toMatchObject({ orderNumber: "FK-OD123", paymentType: "cod", codAmountRupees: 600 });
    expect(m.input.products[0]).toMatchObject({ qty: 2, unitPriceRupees: 300 });
    expect(OrderInput.safeParse(m.input).success).toBe(true);
  });
  it("skips shipments Flipkart's courier picks up, and flags a missing address", async () => {
    const { mapFlipkartShipment } = await import("./mapping");
    expect(mapFlipkartShipment({ ...ship, shipmentType: "NORMAL" }, "wh1", def)).toMatchObject({ ok: false, skip: true });
    expect(mapFlipkartShipment({ ...ship, deliveryAddress: null }, "wh1", def)).toMatchObject({ ok: false });
  });
});
