/**
 * Pure mapping from store order payloads to Vishwaship OrderInput. No I/O here (unit-tested).
 * Shopify: Admin REST API Order resource. WooCommerce: REST API v3 Order resource.
 */
import type { z } from "zod";
import type { OrderInput } from "@/server/orders/create";

type Input = z.input<typeof OrderInput>;
export interface DefaultPackage { lengthCm: number; breadthCm: number; heightCm: number; weightKg: number }
export type MapResult = { ok: true; externalId: string; name: string; input: Input } | { ok: false; externalId: string; name: string; reason: string; skip?: boolean };

const digits = (s: unknown) => String(s ?? "").replace(/\D/g, "");
const mobile10 = (s: unknown) => { const d = digits(s); return d.length > 10 ? d.slice(-10) : d; };
const money = (s: unknown) => Math.round(Number(s ?? 0) * 100) / 100;
const totalGrams = (items: Array<{ grams: number; qty: number }>) => items.reduce((t, i) => t + i.grams * i.qty, 0);

function pkg(def: DefaultPackage, grams: number) {
  return [{ count: 1, lengthCm: def.lengthCm, breadthCm: def.breadthCm, heightCm: def.heightCm, weightKg: Math.max(def.weightKg, grams / 1000) }];
}

// ---------------- Shopify ----------------
export interface ShopifyOrder {
  id: number | string; name: string; currency: string; total_price: string; financial_status: string;
  gateway?: string; payment_gateway_names?: string[]; cancelled_at?: string | null; fulfillment_status?: string | null;
  shipping_address?: { name?: string; first_name?: string; last_name?: string; address1?: string; address2?: string; city?: string; province?: string; zip?: string; phone?: string; country_code?: string } | null;
  phone?: string | null; customer?: { phone?: string | null } | null;
  line_items: Array<{ title: string; quantity: number; price: string; sku?: string | null; grams?: number; requires_shipping?: boolean }>;
}

export function mapShopifyOrder(o: ShopifyOrder, warehouseId: string, def: DefaultPackage): MapResult {
  const externalId = String(o.id), name = o.name;
  if (o.cancelled_at) return { ok: false, externalId, name, reason: "Cancelled in Shopify", skip: true };
  if (o.fulfillment_status === "fulfilled") return { ok: false, externalId, name, reason: "Already fulfilled", skip: true };
  const a = o.shipping_address;
  if (!a) return { ok: false, externalId, name, reason: "No shipping address (digital or pickup order)", skip: true };
  if (a.country_code && a.country_code !== "IN") return { ok: false, externalId, name, reason: "International order (not enabled)", skip: true };
  if (o.currency !== "INR") return { ok: false, externalId, name, reason: `Currency ${o.currency} is not supported` };
  const items = o.line_items.filter((l) => l.requires_shipping !== false);
  if (!items.length) return { ok: false, externalId, name, reason: "No shippable items", skip: true };
  const gateways = [o.gateway ?? "", ...(o.payment_gateway_names ?? [])].join(" ").toLowerCase();
  const cod = /cash on delivery|\bcod\b/.test(gateways) || o.financial_status === "pending";
  const total = money(o.total_price);
  return {
    ok: true, externalId, name,
    input: {
      orderNumber: `SH-${name.replace(/[^\w-]/g, "")}`.slice(0, 40), mode: "B2C", direction: "forward",
      paymentType: cod ? "cod" : "prepaid", codAmountRupees: cod ? total : 0, declaredValueRupees: Math.max(total, 1), warehouseId,
      consignee: {
        name: (a.name || `${a.first_name ?? ""} ${a.last_name ?? ""}`).trim(), mobile: mobile10(a.phone || o.phone || o.customer?.phone),
        line1: a.address1 ?? "", line2: a.address2 || undefined, pincode: digits(a.zip), city: a.city ?? "", state: a.province ?? "",
      },
      products: items.map((l) => ({ name: l.title.slice(0, 120), sku: l.sku ?? undefined, qty: l.quantity, unitPriceRupees: money(l.price) })),
      packages: pkg(def, totalGrams(items.map((l) => ({ grams: l.grams ?? 0, qty: l.quantity })))),
    },
  };
}

// ---------------- WooCommerce ----------------
export interface WooOrder {
  id: number; number: string; status: string; currency: string; total: string; payment_method: string;
  shipping: { first_name?: string; last_name?: string; address_1?: string; address_2?: string; city?: string; state?: string; postcode?: string; country?: string; phone?: string };
  billing: { phone?: string; first_name?: string; last_name?: string; address_1?: string; address_2?: string; city?: string; state?: string; postcode?: string; country?: string };
  line_items: Array<{ name: string; quantity: number; price: number | string; sku?: string }>;
}

/** WooCommerce returns Indian state codes (e.g. "MH"); map to names for the label. */
const IN_STATES: Record<string, string> = { AN: "Andaman and Nicobar Islands", AP: "Andhra Pradesh", AR: "Arunachal Pradesh", AS: "Assam", BR: "Bihar", CH: "Chandigarh", CT: "Chhattisgarh", DN: "Dadra and Nagar Haveli and Daman and Diu", DD: "Daman and Diu", DL: "Delhi", GA: "Goa", GJ: "Gujarat", HR: "Haryana", HP: "Himachal Pradesh", JK: "Jammu and Kashmir", JH: "Jharkhand", KA: "Karnataka", KL: "Kerala", LA: "Ladakh", LD: "Lakshadweep", MP: "Madhya Pradesh", MH: "Maharashtra", MN: "Manipur", ML: "Meghalaya", MZ: "Mizoram", NL: "Nagaland", OR: "Odisha", PY: "Puducherry", PB: "Punjab", RJ: "Rajasthan", SK: "Sikkim", TN: "Tamil Nadu", TS: "Telangana", TR: "Tripura", UP: "Uttar Pradesh", UK: "Uttarakhand", WB: "West Bengal" };

export function mapWooOrder(o: WooOrder, warehouseId: string, def: DefaultPackage): MapResult {
  const externalId = String(o.id), name = `#${o.number}`;
  if (!["processing", "on-hold"].includes(o.status)) return { ok: false, externalId, name, reason: `Status "${o.status}" is not ready to ship`, skip: true };
  const s = o.shipping?.address_1 ? o.shipping : o.billing;
  if (s.country && s.country !== "IN") return { ok: false, externalId, name, reason: "International order (not enabled)", skip: true };
  if (o.currency !== "INR") return { ok: false, externalId, name, reason: `Currency ${o.currency} is not supported` };
  const cod = o.payment_method === "cod";
  const total = money(o.total);
  return {
    ok: true, externalId, name,
    input: {
      orderNumber: `WC-${o.number}`.slice(0, 40), mode: "B2C", direction: "forward",
      paymentType: cod ? "cod" : "prepaid", codAmountRupees: cod ? total : 0, declaredValueRupees: Math.max(total, 1), warehouseId,
      consignee: {
        name: `${s.first_name ?? ""} ${s.last_name ?? ""}`.trim(), mobile: mobile10(o.shipping?.phone || o.billing?.phone),
        line1: s.address_1 ?? "", line2: s.address_2 || undefined, pincode: digits(s.postcode),
        city: s.city ?? "", state: IN_STATES[(s.state ?? "").toUpperCase()] ?? s.state ?? "",
      },
      products: o.line_items.map((l) => ({ name: l.name.slice(0, 120), sku: l.sku || undefined, qty: l.quantity, unitPriceRupees: money(l.price) })),
      packages: pkg(def, 0),
    },
  };
}

// ---------------- Amazon (SP-API Orders v0, India marketplace, Self Ship / MFN) ----------------
export interface AmazonOrder {
  AmazonOrderId: string; OrderStatus: string; FulfillmentChannel?: string; PaymentMethod?: string;
  OrderTotal?: { CurrencyCode?: string; Amount?: string } | null;
  /** Present only on Easy Ship orders (Amazon's own pickup). Self Ship orders do not have it. */
  EasyShipShipmentStatus?: string | null;
  ShippingAddress?: { Name?: string; AddressLine1?: string; AddressLine2?: string; AddressLine3?: string; City?: string; StateOrRegion?: string; PostalCode?: string; CountryCode?: string; Phone?: string } | null;
  BuyerInfo?: { BuyerName?: string } | null;
}
export interface AmazonOrderItem { OrderItemId: string; SellerSKU?: string; Title?: string; QuantityOrdered: number; QuantityShipped?: number; ItemPrice?: { Amount?: string } | null }

export function mapAmazonOrder(o: AmazonOrder, items: AmazonOrderItem[], warehouseId: string, def: DefaultPackage): MapResult {
  const externalId = o.AmazonOrderId, name = o.AmazonOrderId;
  if (o.FulfillmentChannel && o.FulfillmentChannel !== "MFN") return { ok: false, externalId, name, reason: "Fulfilled by Amazon (FBA)", skip: true };
  if (o.EasyShipShipmentStatus) return { ok: false, externalId, name, reason: "Easy Ship order — Amazon arranges the pickup, so it can't be self-shipped", skip: true };
  if (!["Unshipped", "PartiallyShipped"].includes(o.OrderStatus)) return { ok: false, externalId, name, reason: `Status "${o.OrderStatus}" is not ready to ship`, skip: true };
  const a = o.ShippingAddress;
  if (!a?.AddressLine1 && !a?.PostalCode) return { ok: false, externalId, name, reason: "Amazon did not share the buyer address (the app needs the Direct-to-Consumer Shipping role)" };
  if (a?.CountryCode && a.CountryCode !== "IN") return { ok: false, externalId, name, reason: "International order (not enabled)", skip: true };
  if (o.OrderTotal?.CurrencyCode && o.OrderTotal.CurrencyCode !== "INR") return { ok: false, externalId, name, reason: `Currency ${o.OrderTotal.CurrencyCode} is not supported` };
  const open = items.map((i) => ({ ...i, qty: i.QuantityOrdered - (i.QuantityShipped ?? 0) })).filter((i) => i.qty > 0);
  if (!open.length) return { ok: false, externalId, name, reason: "No items left to ship", skip: true };
  const cod = (o.PaymentMethod ?? "").toUpperCase() === "COD";
  // ItemPrice is the price for the whole quantity ordered.
  const lines = open.map((i) => ({ name: (i.Title || i.SellerSKU || "Item").slice(0, 120), sku: i.SellerSKU || undefined, qty: i.qty, unitPriceRupees: money(Number(i.ItemPrice?.Amount ?? 0) / Math.max(1, i.QuantityOrdered)) }));
  const total = money(o.OrderTotal?.Amount) || lines.reduce((t, l) => t + l.unitPriceRupees * l.qty, 0);
  return {
    ok: true, externalId, name,
    input: {
      orderNumber: `AZ-${o.AmazonOrderId}`.slice(0, 40), mode: "B2C", direction: "forward",
      paymentType: cod ? "cod" : "prepaid", codAmountRupees: cod ? total : 0, declaredValueRupees: Math.max(total, 1), warehouseId,
      consignee: {
        name: (a?.Name || o.BuyerInfo?.BuyerName || "").trim(), mobile: mobile10(a?.Phone),
        line1: a?.AddressLine1 || a?.AddressLine2 || "", line2: [a?.AddressLine1 ? a?.AddressLine2 : "", a?.AddressLine3].filter(Boolean).join(", ") || undefined,
        pincode: digits(a?.PostalCode), city: a?.City ?? "", state: a?.StateOrRegion ?? "",
      },
      products: lines,
      packages: pkg(def, 0),
    },
  };
}

// ---------------- CS-Cart (REST API, GET /api.php?_d=orders/{id}) ----------------
export interface CsCartOrder {
  order_id: string | number; status: string; total: string | number; secondary_currency?: string;
  s_firstname?: string; s_lastname?: string; s_address?: string; s_address_2?: string; s_city?: string; s_state?: string; s_state_descr?: string; s_country?: string; s_zipcode?: string; s_phone?: string;
  b_firstname?: string; b_lastname?: string; b_address?: string; b_address_2?: string; b_city?: string; b_state_descr?: string; b_zipcode?: string; b_phone?: string; phone?: string;
  payment_method?: { payment?: string } | null;
  products?: Record<string, { product?: string; product_code?: string; amount?: string | number; price?: string | number; weight?: string | number }> | null;
}

/** CS-Cart status codes: O = Open, P = Processed (paid). Anything else is not ready to ship. */
export function mapCsCartOrder(o: CsCartOrder, warehouseId: string, def: DefaultPackage): MapResult {
  const externalId = String(o.order_id), name = `#${o.order_id}`;
  if (!["O", "P"].includes(o.status)) return { ok: false, externalId, name, reason: `Status "${o.status}" is not ready to ship`, skip: true };
  const ship = !!(o.s_address || o.s_zipcode);
  const country = ship ? o.s_country : undefined;
  if (country && country !== "IN") return { ok: false, externalId, name, reason: "International order (not enabled)", skip: true };
  if (o.secondary_currency && o.secondary_currency !== "INR") return { ok: false, externalId, name, reason: `Currency ${o.secondary_currency} is not supported` };
  const items = Object.values(o.products ?? {});
  if (!items.length) return { ok: false, externalId, name, reason: "No products in the order", skip: true };
  const cod = /cash on delivery|\bcod\b/i.test(o.payment_method?.payment ?? "");
  const total = money(o.total);
  const grams = items.reduce((t, i) => t + Number(i.weight ?? 0) * 1000 * Number(i.amount ?? 1), 0);
  return {
    ok: true, externalId, name,
    input: {
      orderNumber: `CS-${externalId}`.slice(0, 40), mode: "B2C", direction: "forward",
      paymentType: cod ? "cod" : "prepaid", codAmountRupees: cod ? total : 0, declaredValueRupees: Math.max(total, 1), warehouseId,
      consignee: {
        name: `${(ship ? o.s_firstname : o.b_firstname) ?? ""} ${(ship ? o.s_lastname : o.b_lastname) ?? ""}`.trim(),
        mobile: mobile10(o.s_phone || o.b_phone || o.phone),
        line1: (ship ? o.s_address : o.b_address) ?? "", line2: (ship ? o.s_address_2 : o.b_address_2) || undefined,
        pincode: digits(ship ? o.s_zipcode : o.b_zipcode), city: (ship ? o.s_city : o.b_city) ?? "",
        state: (ship ? (o.s_state_descr || IN_STATES[(o.s_state ?? "").toUpperCase()] || o.s_state) : o.b_state_descr) ?? "",
      },
      products: items.map((i) => ({ name: (i.product || i.product_code || "Item").slice(0, 120), sku: i.product_code || undefined, qty: Math.max(1, Math.round(Number(i.amount ?? 1))), unitPriceRupees: money(i.price) })),
      packages: pkg(def, grams),
    },
  };
}

// ---------------- Flipkart (Seller API v3, Self Ship shipments) ----------------
export interface FlipkartOrderItem {
  orderId: string; orderItemId: string; quantity: number; status?: string; sku?: string; fsn?: string; title?: string;
  paymentType?: string; priceComponents?: { sellingPrice?: number; totalPrice?: number; customerPrice?: number; shippingCharge?: number } | null;
}
export interface FlipkartShipment {
  shipmentId: string; shipmentType?: string; hold?: boolean;
  orderItems: FlipkartOrderItem[];
  subShipments?: Array<{ packageTitle?: string; packageSku?: string }> | null;
  deliveryAddress?: { firstName?: string; lastName?: string; addressLine1?: string; addressLine2?: string; landmark?: string; city?: string; state?: string; stateName?: string; pincode?: string; contactNumber?: string } | null;
  buyerDetails?: { firstName?: string; lastName?: string } | null;
}

/** One Flipkart shipment = one Vishwaship order. Price is what the buyer pays (totalPrice per line). */
export function mapFlipkartShipment(s: FlipkartShipment, warehouseId: string, def: DefaultPackage): MapResult {
  const externalId = s.shipmentId;
  const name = s.orderItems[0]?.orderId ?? s.shipmentId;
  if (s.shipmentType && s.shipmentType !== "SELF") return { ok: false, externalId, name, reason: "Not a Self Ship order — Flipkart's courier picks it up", skip: true };
  if (s.hold) return { ok: false, externalId, name, reason: "On hold at Flipkart", skip: true };
  const items = s.orderItems.filter((i) => !i.status || !/CANCEL|RETURN/i.test(i.status));
  if (!items.length) return { ok: false, externalId, name, reason: "All items cancelled", skip: true };
  const a = s.deliveryAddress;
  if (!a?.addressLine1 && !a?.pincode) return { ok: false, externalId, name, reason: "Flipkart did not share the delivery address for this shipment" };
  const cod = items.some((i) => (i.paymentType ?? "").toUpperCase() === "COD");
  const lines = items.map((i, n) => {
    const total = Number(i.priceComponents?.totalPrice ?? i.priceComponents?.customerPrice ?? (i.priceComponents?.sellingPrice ?? 0) * i.quantity);
    return { name: (i.title || s.subShipments?.[n]?.packageTitle || i.sku || i.fsn || "Item").slice(0, 120), sku: i.sku || undefined, qty: Math.max(1, i.quantity), unitPriceRupees: money(total / Math.max(1, i.quantity)) };
  });
  const total = money(lines.reduce((t, l) => t + l.unitPriceRupees * l.qty, 0));
  return {
    ok: true, externalId, name,
    input: {
      orderNumber: `FK-${name}`.replace(/[^\w\-/#]/g, "").slice(0, 40), mode: "B2C", direction: "forward",
      paymentType: cod ? "cod" : "prepaid", codAmountRupees: cod ? total : 0, declaredValueRupees: Math.max(total, 1), warehouseId,
      consignee: {
        name: `${a?.firstName ?? s.buyerDetails?.firstName ?? ""} ${a?.lastName ?? s.buyerDetails?.lastName ?? ""}`.trim(),
        mobile: mobile10(a?.contactNumber),
        line1: a?.addressLine1 ?? "", line2: [a?.addressLine2, a?.landmark].filter(Boolean).join(", ") || undefined,
        pincode: digits(a?.pincode), city: a?.city ?? "", state: a?.stateName || a?.state || "",
      },
      products: lines,
      packages: pkg(def, 0),
    },
  };
}
