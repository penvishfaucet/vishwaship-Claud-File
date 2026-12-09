/**
 * Marketplace order-report import (Amazon, Flipkart). Pure, no I/O (unit-tested).
 *
 * Sellers download the "pending / to be shipped" order report from their seller panel
 * (Amazon Seller Central, Flipkart Seller Hub) and upload it here.
 * Column names differ per marketplace and change over time, so headers are matched by synonyms
 * instead of fixed positions. Rows with the same order ID become one order with several products.
 */
import type { z } from "zod";
import type { OrderInput } from "@/server/orders/create";
import { parseCsv } from "@/server/orders/bulk";
import type { DefaultPackage } from "./mapping";

export const MARKETPLACES = { amazon: { name: "Amazon", prefix: "AZ" }, flipkart: { name: "Flipkart", prefix: "FK" } } as const;
export type Marketplace = keyof typeof MARKETPLACES;

type Input = z.input<typeof OrderInput>;
export interface ReportOrder { externalId: string; rows: number[]; input?: Input; errors: string[] }

const norm = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Header synonyms, most specific first. */
const COLS = {
  orderId: ["suborderno", "suborderid", "suborder", "amazonorderid", "orderid", "orderno", "ordernumber", "orderitemid"],
  name: ["recipientname", "shiptoname", "customername", "buyername", "consigneename", "name"],
  phone: ["shipphonenumber", "buyerphonenumber", "customerphone", "phonenumber", "contactnumber", "mobilenumber", "mobileno", "mobile", "phone"],
  line1: ["shipaddress1", "addressline1", "shippingaddress", "deliveryaddress", "customeraddress", "address1", "address"],
  line2: ["shipaddress2", "addressline2", "address2"],
  line3: ["shipaddress3", "addressline3", "address3", "landmark"],
  city: ["shipcity", "customercity", "city"],
  state: ["shipstate", "customerstate", "state"],
  pincode: ["shippostalcode", "customerpincode", "pincode", "pincodeno", "postalcode", "pin", "zipcode", "zip"],
  product: ["productname", "producttitle", "itemname", "title", "product", "skuname"],
  sku: ["sku", "sellersku", "skuid", "fsn"],
  qty: ["quantitypurchased", "quantitytoship", "quantity", "qty"],
  /** Amounts for the whole line (all units). */
  lineTotal: ["itemprice", "invoiceamount", "totalprice", "ordervalue", "finalamount", "totalamount"],
  /** Amounts per unit. */
  unitPrice: ["sellingprice", "supplierlistedprice", "unitprice", "price", "listedprice"],
  payment: ["paymentmethod", "paymentmode", "paymenttype", "codprepaid", "modeofpayment"],
  weight: ["weightkg", "productweightkg", "deadweightkg", "weight"],
} as const;

/** Reads CSV or tab-separated text (Amazon reports are .txt with tabs). */
export function parseReport(text: string): string[][] {
  const first = text.replace(/^﻿/, "").split(/\r?\n/, 1)[0] ?? "";
  if (first.split("\t").length > first.split(",").length) {
    return text.replace(/^﻿/, "").split(/\r?\n/).map((l) => l.split("\t")).filter((r) => r.some((c) => c.trim() !== ""));
  }
  return parseCsv(text);
}

const num = (v: string | undefined) => { const n = Number(String(v ?? "").replace(/[₹,\s]|rs\.?|inr/gi, "")); return Number.isFinite(n) ? n : NaN; };
const digits = (s: string) => s.replace(/\D/g, "");

export function mapReport(rows: string[][], mp: Marketplace, warehouseId: string, def: DefaultPackage): { orders: ReportOrder[]; headerError?: string } {
  if (rows.length < 2) return { orders: [], headerError: "The file has no order rows." };
  const header = rows[0].map(norm);
  const idx = Object.fromEntries(Object.entries(COLS).map(([k, syn]) => [k, (syn as readonly string[]).map((s) => header.indexOf(s)).find((i) => i >= 0) ?? -1])) as Record<keyof typeof COLS, number>;
  const need: Array<[keyof typeof COLS, string]> = [["orderId", "Order ID"], ["name", "Customer name"], ["line1", "Address"], ["pincode", "PIN code"], ["qty", "Quantity"]];
  const missing = need.filter(([k]) => idx[k] < 0).map(([, l]) => l);
  if (missing.length) return { orders: [], headerError: `Could not find column(s): ${missing.join(", ")}. Upload the order report exactly as downloaded from ${MARKETPLACES[mp].name}.` };
  const get = (r: string[], k: keyof typeof COLS) => (idx[k] >= 0 ? (r[idx[k]] ?? "").trim() : "");

  const byId = new Map<string, { rows: number[]; r: string[]; lines: Array<{ name: string; sku?: string; qty: number; unit: number }>; weight: number; cod: boolean; errors: string[] }>();
  rows.slice(1).forEach((r, i) => {
    const id = get(r, "orderId");
    if (!id) return;
    const qty = Math.round(num(get(r, "qty")) || 1);
    const total = num(get(r, "lineTotal")), unitCol = num(get(r, "unitPrice"));
    const unit = Number.isFinite(total) && total > 0 ? total / Math.max(1, qty) : Number.isFinite(unitCol) ? unitCol : 0;
    const w = num(get(r, "weight"));
    const e = byId.get(id) ?? { rows: [], r, lines: [], weight: 0, cod: false, errors: [] };
    e.rows.push(i + 2);
    e.lines.push({ name: (get(r, "product") || get(r, "sku") || "Item").slice(0, 120), sku: get(r, "sku").slice(0, 60) || undefined, qty, unit: Math.round(unit * 100) / 100 });
    if (Number.isFinite(w) && w > 0) e.weight += w * qty;
    if (/\bcod\b|cash/i.test(get(r, "payment"))) e.cod = true;
    byId.set(id, e);
  });

  const orders: ReportOrder[] = [];
  for (const [id, e] of byId) {
    const r = e.r;
    const value = Math.round(e.lines.reduce((t, l) => t + l.unit * l.qty, 0) * 100) / 100;
    const m = digits(get(r, "phone"));
    const pin = digits(get(r, "pincode"));
    const errors = [...e.errors];
    if (!m) errors.push(`${MARKETPLACES[mp].name} did not include the buyer's phone number in this report; add it in the file or create this order by hand`);
    const input: Input = {
      orderNumber: `${MARKETPLACES[mp].prefix}-${id.replace(/[^\w-]/g, "")}`.slice(0, 40), mode: "B2C", direction: "forward",
      paymentType: e.cod ? "cod" : "prepaid", codAmountRupees: e.cod ? value : 0, declaredValueRupees: Math.max(value, 1), warehouseId,
      consignee: {
        name: get(r, "name"), mobile: m.length > 10 ? m.slice(-10) : m,
        line1: get(r, "line1"), line2: [get(r, "line2"), get(r, "line3")].filter(Boolean).join(", ") || undefined,
        pincode: pin.length > 6 ? pin.slice(0, 6) : pin, city: get(r, "city"), state: get(r, "state"),
      },
      products: e.lines.map((l) => ({ name: l.name, sku: l.sku, qty: l.qty, unitPriceRupees: l.unit })),
      packages: [{ count: 1, lengthCm: def.lengthCm, breadthCm: def.breadthCm, heightCm: def.heightCm, weightKg: Math.max(def.weightKg, Math.round(e.weight * 1000) / 1000) }],
    };
    orders.push({ externalId: id, rows: e.rows, input, errors });
  }
  return { orders };
}
