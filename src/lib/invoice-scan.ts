import { saleTotals } from "./sale-lines";
import { toPaise, validEway } from "./order-form";

/**
 * Invoice autofill in Create Order (owner 2026-12-29): the customer uploads the bill, Claude reads it, and these pure
 * functions turn the answer into form values. Anything that does not look right is left empty and named in `check`,
 * so a misread digit is never booked as if it were certain.
 */
export type RawInvoice = {
  isInvoice: boolean;
  consignee: { name: string; mobile: string; altMobile: string; email: string; line1: string; line2: string; city: string; state: string; pincode: string };
  products: Array<{ name: string; hsn: string; qty: number; unitPrice: number; discount: number; taxPct: number }>;
  priceIncludesTax: boolean;
  invoiceNumber: string; invoiceDate: string; orderReference: string; ewayBill: string;
  invoiceTotal: number; cashOnDelivery: boolean;
  boxCount: number; totalWeightKg: number;
  unclear: string[];
};
export type ScanResult = {
  consignee: RawInvoice["consignee"];
  products: Array<{ name: string; hsn: string; qty: string; price: string; disc: string; discPct: false; tax: string }>;
  invoiceNumber: string; invoiceDate: string; referenceId: string; ewayBill: string;
  /** typed invoice value; empty = same as the products' total, so the form keeps following the products */
  declared: string;
  boxes: { count: string; w: string } | null;
  cashOnDelivery: boolean;
  /** fields the customer has to fill or look at again */
  check: string[];
};

const t = (s: string, max: number) => s.replace(/\s+/g, " ").trim().slice(0, max).trim();
const num = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);
const rs = (n: number) => (n > 0 ? String(Math.round(n * 100) / 100) : "");
export function cleanMobile(v: string) {
  const d = v.replace(/\D/g, "").replace(/^(?:0091|91|0)(?=\d{10}$)/, "");
  return /^[6-9]\d{9}$/.test(d) ? d : "";
}

export function toScanResult(r: RawInvoice, today: string): ScanResult {
  const check: string[] = [];
  const c = r.consignee;
  // an address longer than one line's limit runs on into line 2 instead of being cut
  let line1 = t(c.line1, 1000), line2 = t(c.line2, 1000);
  if (line1.length > 200) { const at = line1.lastIndexOf(" ", 200); const n = at > 100 ? at : 200; line2 = `${line1.slice(n).trim()} ${line2}`.trim(); line1 = line1.slice(0, n).trim(); }
  if (line2.length > 200) check.push("Address line 2 (too long, shortened)");
  const mobile = cleanMobile(c.mobile), alt = cleanMobile(c.altMobile);
  const consignee = {
    name: t(c.name, 80), mobile: mobile || alt, altMobile: mobile && alt !== mobile ? alt : "",
    email: /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c.email.trim()) ? c.email.trim() : "",
    line1, line2: line2.slice(0, 200).trim(), city: t(c.city, 60), state: t(c.state, 60),
    pincode: /^[1-9]\d{5}$/.test(c.pincode.replace(/\s/g, "")) ? c.pincode.replace(/\s/g, "") : "",
  };
  if (consignee.name.length < 2) check.push("Name");
  if (!consignee.mobile) check.push("Mobile number");
  if (consignee.line1.length < 3) check.push("Address");
  if (!consignee.pincode) check.push("PIN code");

  const named = r.products.filter((p) => p.name.trim());
  if (named.length > 100) check.push("Products (only the first 100 were filled)");
  const products = named.slice(0, 100).map((p) => {
    const taxPct = p.taxPct > 0 && p.taxPct <= 40 ? p.taxPct : 0;
    // the form's price is before tax
    const f = r.priceIncludesTax ? 1 + taxPct / 100 : 1;
    let qty = num(p.qty) || 1, unit = num(p.unitPrice) / f;
    // 2.5 kg / 3.2 m: the form takes whole numbers, so it becomes one line with the full amount
    if (!Number.isInteger(qty) || qty > 10_000) { unit *= qty; qty = 1; }
    const disc = num(p.discount) / f;
    const discOk = toPaise(disc) <= qty * toPaise(unit);
    if (!discOk) check.push("Discount");
    return { name: t(p.name, 120), hsn: p.hsn.replace(/\D/g, "").slice(0, 8), qty: String(qty), price: rs(unit), disc: discOk ? rs(disc) : "", discPct: false as const, tax: taxPct ? String(taxPct) : "" };
  });
  if (!products.length) check.push("Products");

  const total = saleTotals(products.map((p) => ({ qty: Number(p.qty), unitPrice: toPaise(p.price), discount: toPaise(p.disc), taxBps: Math.round(Number(p.tax) * 100) }))).total;
  const printed = toPaise(num(r.invoiceTotal));
  // rounding, freight or packing on the bill: the printed total is the invoice value
  const declared = printed && printed !== total ? rs(printed / 100) : "";
  if (printed && total && Math.abs(printed - total) > Math.max(200, printed * 0.02)) check.push("Prices (products do not add up to the bill total)");

  const dateOk = /^\d{4}-\d{2}-\d{2}$/.test(r.invoiceDate) && !Number.isNaN(Date.parse(r.invoiceDate)) && r.invoiceDate <= today && r.invoiceDate >= "2015-01-01";
  const eway = r.ewayBill.replace(/\D/g, "");
  const count = Number.isInteger(r.boxCount) && r.boxCount >= 1 && r.boxCount <= 500 ? r.boxCount : 0;
  const kg = r.totalWeightKg > 0 && r.totalWeightKg <= 5000 ? r.totalWeightKg : 0;
  return {
    consignee, products,
    invoiceNumber: t(r.invoiceNumber, 40), invoiceDate: dateOk ? r.invoiceDate : "", referenceId: t(r.orderReference, 60), ewayBill: validEway(eway) ? eway : "",
    declared, boxes: count || kg ? { count: String(count || 1), w: kg ? String(Math.max(0.001, Math.round((kg / (count || 1)) * 1000) / 1000)) : "" } : null,
    cashOnDelivery: r.cashOnDelivery,
    check: [...new Set([...check, ...r.unclear.map((u) => t(u, 60)).filter(Boolean).slice(0, 6)])],
  };
}

/** Did the bill give us anything worth filling? */
export const scanFoundSomething = (s: ScanResult) => !!(s.consignee.name || s.consignee.line1 || s.consignee.pincode || s.products.length);
