import { gstinState, splitGst, stateCodeOf } from "./gst";
import { lineTotal, toPaise } from "./order-form";

/**
 * The seller's own bill to the buyer: optional discount and tax on each product (owner 2026-12-28).
 * Used by Create Shipment (live totals), the saved order, the order page and both printed invoices, so all show the same figures.
 * Prices are before tax: tax is added on the amount left after the discount. Everything is in paise.
 */
export type SaleItem = { qty: number; unitPrice: number; discount?: number; taxBps?: number };

/** Tax choices on a product line (%). Empty = no tax. */
export const SALE_TAX_RATES = [3, 5, 6, 18, 40] as const;

export function saleTotals(items: SaleItem[]) {
  const rows = items.map((i) => lineTotal({ qty: Number(i.qty) || 0, unitPricePaise: Number(i.unitPrice) || 0, discountPaise: Number(i.discount) || 0, taxBps: Number(i.taxBps) || 0 }));
  const sum = (k: "gross" | "net" | "tax" | "total") => rows.reduce((t, r) => t + r[k], 0);
  const byRate = new Map<number, number>();
  items.forEach((i, n) => { if (rows[n].tax > 0) byRate.set(i.taxBps!, (byRate.get(i.taxBps!) ?? 0) + rows[n].tax); });
  const gross = sum("gross"), taxable = sum("net");
  return { rows, gross, discount: gross - taxable, taxable, tax: sum("tax"), total: sum("total"), byRate: [...byRate].sort((a, b) => a[0] - b[0]).map(([bps, tax]) => ({ bps, tax })) };
}

/**
 * Tax lines printed on the bill. Same state = CGST + SGST (UTGST), other state = IGST, by the place of delivery.
 * No seller GSTIN → a plain "Tax" line; a state we cannot read → "GST", never a guessed split.
 */
export function saleTaxLines(byRate: Array<{ bps: number; tax: number }>, a: { sellerGstin?: string | null; sellerState?: string | null; deliveryState?: string | null }) {
  const from = gstinState(a.sellerGstin) ?? stateCodeOf(a.sellerState), to = stateCodeOf(a.deliveryState);
  return byRate.flatMap(({ bps, tax }) => {
    const pct = bps / 100;
    if (!a.sellerGstin) return [{ label: `Tax ${pct}%`, amount: tax }];
    if (!from || !to) return [{ label: `GST ${pct}%`, amount: tax }];
    const s = splitGst(tax, from, to);
    if (s.igstPaise) return [{ label: `IGST ${pct}%`, amount: s.igstPaise }];
    return [{ label: `CGST ${pct / 2}%`, amount: s.cgstPaise }, { label: `${s.utgstPaise ? "UTGST" : "SGST"} ${pct / 2}%`, amount: s.utgstPaise || s.sgstPaise }];
  });
}

/** Typed discount (₹ or % of the line) → paise. */
export function discountPaise(typed: string, asPercent: boolean, grossPaise: number) {
  return asPercent ? Math.round((grossPaise * (Number(typed) || 0)) / 100) : toPaise(typed);
}

/** Order product as stored: discount / tax / line total only when used, so plain orders stay exactly as before. */
export function storedProduct(p: { name: string; sku?: string; qty: number; unitPriceRupees: number; hsn?: string; discountRupees?: number; taxPct?: number }) {
  const unitPrice = toPaise(p.unitPriceRupees), discount = toPaise(p.discountRupees), taxBps = Math.round((p.taxPct ?? 0) * 100);
  return {
    name: p.name, sku: p.sku, qty: p.qty, unitPrice, hsn: p.hsn,
    ...(discount || taxBps ? { discount: discount || undefined, taxBps: taxBps || undefined, lineTotal: saleTotals([{ qty: p.qty, unitPrice, discount, taxBps }]).total } : {}),
  };
}
