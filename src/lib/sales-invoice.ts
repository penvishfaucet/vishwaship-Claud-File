import { formatINR } from "@/lib/money";
import { saleTaxLines, saleTotals } from "@/lib/sale-lines";

/** Seller → buyer sales invoice HTML. Used by the real invoice download and by the settings preview. */
export interface InvoiceLook {
  businessName: string; gstin?: string; address?: string; phone?: string; email?: string; logo?: string;
  prefix?: string; footer?: string; signatureText?: string; showHsn?: boolean; color?: string;
  /** classic | modern (colour band) | minimal */
  template?: string; logoSize?: "s" | "m" | "l" | string;
}
export interface InvoiceData {
  number: string; date: string; consignee: { name: string; line1: string; city: string; state: string; pincode: string }; buyerGstin?: string | null;
  items: Array<{ name: string; qty: number; unitPrice: number; hsn?: string; discount?: number; taxBps?: number }>; /** seller's state, when there is no GSTIN to read it from */ sellerState?: string; payment: string; shippedVia?: string; ewayBill?: string | null;
}
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const safeColor = (c?: string) => (c && /^#[0-9a-fA-F]{6}$/.test(c) ? c : "#0b1f3a");
const safeLogo = (l?: string) => (l && /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/.test(l) ? l : "");

export function invoiceBodyHtml(look: InvoiceLook, d: InvoiceData) {
  const t = saleTotals(d.items);
  // Discount / tax columns appear only when the order uses them; a plain order prints as before
  const disc = t.discount > 0, tax = t.tax > 0;
  const td = (v: string) => `<td class="r">${esc(v)}</td>`;
  const col = safeColor(look.color);
  const logo = safeLogo(look.logo);
  const hsn = look.showHsn !== false;
  const span = 3 + (hsn ? 1 : 0) + (disc ? 1 : 0) + (tax ? 3 : 0);
  const sumRow = (label: string, v: string) => `<tr><td colspan="${span}" class="r">${esc(label)}</td>${td(v)}</tr>`;
  const sums = (disc ? sumRow("Products", formatINR(t.gross)) + sumRow("Discount", `- ${formatINR(t.discount)}`) : "")
    + (tax ? sumRow("Taxable value", formatINR(t.taxable)) + saleTaxLines(t.byRate, { sellerGstin: look.gstin, sellerState: d.sellerState, deliveryState: d.consignee.state }).map((x) => sumRow(x.label, formatINR(x.amount))).join("") : "");
  const tpl = look.template === "modern" || look.template === "minimal" ? look.template : "classic";
  // Logo box (height × max width). Big enough that a square logo still reads clearly on A4.
  const [lh, lw] = look.logoSize === "s" ? [64, 200] : look.logoSize === "l" ? [120, 320] : [90, 260];
  return `<div class="inv t-${tpl}" style="--c:${col}">
<div class="hd"><div class="sl">${logo ? `<div class="lg"><img src="${logo}" alt="${esc(look.businessName)}" style="height:${lh}px;max-width:${lw}px"></div>` : ""}<div class="sd"><div class="bn">${esc(look.businessName)}</div>
<div>${esc(look.address ?? "")}</div>${look.gstin ? `<div>GSTIN ${esc(look.gstin)}</div>` : ""}${look.phone || look.email ? `<div>${esc([look.phone, look.email].filter(Boolean).join(" · "))}</div>` : ""}</div></div>
<div class="r"><h2>${tax && look.gstin ? "Tax Invoice" : "Invoice"}</h2><div>No. ${esc(`${look.prefix ?? ""}${d.number}`)}</div><div>Date ${esc(d.date)}</div></div></div>
<div class="g"><div><b>Bill / ship to</b><br>${esc(d.consignee.name)}<br>${esc(d.consignee.line1)}, ${esc(d.consignee.city)}, ${esc(d.consignee.state)} ${esc(d.consignee.pincode)}${d.buyerGstin ? `<br>GSTIN ${esc(d.buyerGstin)}` : ""}</div>
<div><b>Payment</b><br>${esc(d.payment)}${d.shippedVia ? `<br>${esc(d.shippedVia)}` : ""}${d.ewayBill ? `<br>E-way bill ${esc(d.ewayBill)}` : ""}</div></div>
<table><thead><tr><th>Item</th>${hsn ? "<th>HSN</th>" : ""}<th class="r">Qty</th><th class="r">Rate</th>${disc ? `<th class="r">Discount</th>` : ""}${tax ? `<th class="r">Taxable value</th><th class="r">Tax %</th><th class="r">Tax</th>` : ""}<th class="r">Amount</th></tr></thead><tbody>
${d.items.map((i, n) => `<tr><td>${esc(i.name)}</td>${hsn ? `<td>${esc(i.hsn ?? "")}</td>` : ""}<td class="r">${i.qty}</td>${td(formatINR(i.unitPrice))}${disc ? td(formatINR(t.rows[n].gross - t.rows[n].net)) : ""}${tax ? td(formatINR(t.rows[n].net)) + td(`${(i.taxBps ?? 0) / 100}%`) + td(formatINR(t.rows[n].tax)) : ""}${td(formatINR(t.rows[n].total))}</tr>`).join("")}
${sums}<tr><th colspan="${span}" class="r">Total</th><th class="r">${esc(formatINR(t.total))}</th></tr></tbody></table>
<div class="ft"><div>${esc(look.footer ?? "")}</div><div class="r"><div style="height:36px"></div>${esc(look.signatureText ?? "Authorised signatory")}<br>for ${esc(look.businessName)}</div></div>
<div class="vs">Shipped with <img src="/brand/vishwaship-logo-transparent.png" alt="Vishwaship" height="30"> vishwaship.com</div></div>`;
}

export const INVOICE_CSS = `.inv{font:12px/1.5 Arial,sans-serif;color:#111}.inv table{width:100%;border-collapse:collapse}.inv td,.inv th{border:1px solid #bbb;padding:6px;text-align:left}.inv th{background:color-mix(in srgb,var(--c) 10%,#fff)}.inv .r{text-align:right}.inv .g{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin:12px 0}.inv .hd{display:flex;justify-content:space-between;gap:16px;border-bottom:3px solid var(--c);padding-bottom:10px}.inv .bn{font-weight:700;font-size:15px;color:var(--c)}.inv h2{margin:0;color:var(--c)}.inv .ft{display:flex;justify-content:space-between;gap:16px;margin-top:16px}`
  // Seller block: logo on the left, name / address beside it
  + `.inv .sl{display:flex;align-items:center;gap:14px}.inv .lg{flex:none}.inv .lg img{display:block;width:auto;object-fit:contain}.inv .bn{font-size:17px}`
  // Vishwaship's mark: small and grey at the side, under the customer's own invoice
  + `.inv .vs{display:flex;align-items:center;justify-content:flex-end;gap:4px;margin-top:14px;padding-top:6px;border-top:1px solid #eee;font-size:10px;color:#777}.inv .vs img{height:30px;width:auto;margin:-7px -4px}`
  // Modern: the header is a colour band, the logo on a white tile
  + `.inv.t-modern .hd{background:var(--c);color:#fff;border:0;border-radius:8px;padding:14px 16px;align-items:center}.inv.t-modern .hd .bn,.inv.t-modern .hd h2{color:#fff}.inv.t-modern .lg{background:#fff;border-radius:8px;padding:6px}.inv.t-modern th{background:var(--c);color:#fff;border-color:var(--c)}`
  // Minimal: no boxes, thin rules only
  + `.inv.t-minimal .hd{border-bottom:1px solid #ddd}.inv.t-minimal td,.inv.t-minimal th{border:0;border-bottom:1px solid #e5e5e5}.inv.t-minimal th{background:none;color:var(--c);text-transform:uppercase;font-size:10px;letter-spacing:.04em}.inv.t-minimal h2{font-weight:400;letter-spacing:.08em;text-transform:uppercase}`;

export function invoiceDocHtml(look: InvoiceLook, d: InvoiceData) {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Invoice ${esc(d.number)}</title><style>@page{size:A4;margin:14mm}body{margin:0}*{-webkit-print-color-adjust:exact;print-color-adjust:exact}${INVOICE_CSS}</style></head><body onload="window.print()">${invoiceBodyHtml(look, d)}</body></html>`;
}
