import "server-only";
import { inArray, eq } from "drizzle-orm";
import { stateName } from "@/lib/gst";
import { getDb, schema } from "@/server/db/client";
import { zip } from "@/server/zip";
import { CHARGE_TYPES } from "./invoicing";
import { documentPdf } from "./pdf";
import { companyTax, type DocLine } from "./posting";
import type { DocRow } from "./reports";
import { sections, serviceOf, splitLines, type SplitLine } from "./sections";

/**
 * AWB annexure of a tax invoice (owner 2026-12-12): "Download AWB details" on the invoice gives a ZIP with one Excel
 * workbook — every AWB on the invoice with each charge (freight, fuel, COD fee, RTO …), taxable value, CGST / SGST /
 * IGST and the amount debited — plus the invoice PDF. Built only from the invoice's own posted lines, so the sheet
 * totals are exactly the invoice totals (checked on the Summary sheet).
 */
const R = (p: number) => Math.round(p) / 100;
const day = (d: Date | null | undefined) => (d ? new Date(d.getTime() + 5.5 * 3600_000).toISOString().slice(0, 10) : "");
const COLS = ["forward", "fuel", "cod", "rto", "reverse", "weight", "other"] as const;
export const annexureName = (number: string) => `${number.replace(/[\\/:*?"<>|]+/g, "-")}_AWB_details`;

export async function annexureXlsx(doc: DocRow): Promise<Buffer> {
  const ExcelJS = (await import("exceljs")).default;
  const t = doc.tax;
  const lines = splitLines((doc.lines as DocLine[] | null) ?? [], { supplierState: doc.supplierState, pos: t.placeOfSupply, rateBps: doc.rateBps });
  const ship = lines.filter((l) => serviceOf(l) === "shipping"), other = lines.filter((l) => serviceOf(l) !== "shipping");

  // shipment details for every AWB on the invoice (in chunks: a month can have thousands)
  const db = await getDb();
  const ids = [...new Set(ship.map((l) => l.shipmentId).filter((x): x is string => !!x))];
  const info = new Map<string, { s: typeof schema.shipments.$inferSelect; o: typeof schema.orders.$inferSelect }>();
  for (let i = 0; i < ids.length; i += 500) {
    const rows = await db.select({ s: schema.shipments, o: schema.orders }).from(schema.shipments).innerJoin(schema.orders, eq(schema.orders.id, schema.shipments.orderId)).where(inArray(schema.shipments.id, ids.slice(i, i + 500)));
    for (const r of rows) info.set(r.s.id, r);
  }

  // one row per AWB
  type Row = { key: string; awb: string; shipmentId: string | null; charges: Record<string, number>; lines: SplitLine[] };
  const byAwb = new Map<string, Row>();
  for (const l of ship) {
    const key = l.shipmentId ?? l.awb ?? l.ref ?? "?";
    let r = byAwb.get(key);
    if (!r) { r = { key, awb: l.awb ?? (l.shipmentId ? info.get(l.shipmentId)?.s.awb ?? "" : l.ref ?? "") ?? "", shipmentId: l.shipmentId ?? null, charges: {}, lines: [] }; byAwb.set(key, r); }
    const c = (COLS as readonly string[]).includes(l.chargeType ?? "") ? l.chargeType! : "other";
    r.charges[c] = (r.charges[c] ?? 0) + l.taxablePaise;
    r.lines.push(l);
  }
  const sum = (ls: SplitLine[], k: "taxablePaise" | "gstPaise" | "cgstPaise" | "sgstPaise" | "utgstPaise" | "igstPaise") => ls.reduce((x, l) => x + l[k], 0);

  const wb = new ExcelJS.Workbook();
  wb.creator = "Vishwaship"; wb.created = doc.docDate;
  const NAVY = "FF0B2C6A", ORANGE = "FFE8590C";
  const money = "#,##0.00";
  const sheet = (name: string, headers: string[], widths: number[]) => {
    const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    const h = ws.addRow(headers);
    h.font = { bold: true, color: { argb: "FFFFFFFF" } }; h.height = 20;
    h.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } }; c.alignment = { vertical: "middle", wrapText: true }; });
    ws.columns.forEach((c, i) => { c.width = widths[i] ?? 14; });
    return ws;
  };
  const safe = (v: unknown) => (typeof v === "string" && /^[=+\-@]/.test(v) ? `'${v}` : v ?? "");
  const totalRow = (ws: import("exceljs").Worksheet, values: unknown[]) => {
    const r = ws.addRow(values);
    r.font = { bold: true }; r.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF1E8" } }; c.border = { top: { style: "thin", color: { argb: ORANGE } } }; });
  };

  // ---- Summary ----
  const secs = sections(lines);
  const sm = sheet("Summary", ["Item", "Value", "", "", "", "", "", ""], [34, 40, 14, 14, 14, 14, 14, 16]);
  const info2: Array<[string, string]> = [
    ["Tax invoice", doc.number], ["Invoice date", day(doc.docDate)], ["Billing period", doc.periodFrom ? `${day(doc.periodFrom)} to ${day(doc.periodTo)}` : "—"],
    ["Supplier", `Vishwaship Technology Solutions · GSTIN ${t.supplierGstin ?? "not set"}`], ["Bill to", `${t.recipientName ?? ""} · GSTIN ${t.recipientGstin ?? "Unregistered"}`],
    ...(doc.merchantId ? [["Merchant ID", doc.merchantId] as [string, string]] : []), ["Billing address", t.recipientAddress ?? ""], ["Place of supply", t.placeOfSupply ? `${stateName(t.placeOfSupply)} (${t.placeOfSupply})` : "—"], ["SAC", t.sac],
    ["AWBs on this invoice", String(byAwb.size)],
  ];
  for (const [k, v] of info2) { const r = sm.addRow([k, safe(v)]); r.getCell(1).font = { bold: true }; }
  sm.addRow([]);
  const sh = sm.addRow(["Service", "Details", "AWBs / items", "GST rate %", "Taxable (Rs.)", "CGST", "SGST / UTGST", "IGST"]);
  sh.font = { bold: true, color: { argb: "FFFFFFFF" } }; sh.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } }; });
  for (const s of secs) sm.addRow([s.title, s.note, s.service === "shipping" ? s.awbs : s.items, s.rate / 100, R(s.taxablePaise), R(s.cgstPaise), R(s.sgstPaise + s.utgstPaise), R(s.igstPaise)]);
  totalRow(sm, ["Total", "", byAwb.size, "", R(sum(lines, "taxablePaise")), R(sum(lines, "cgstPaise")), R(sum(lines, "sgstPaise") + sum(lines, "utgstPaise")), R(sum(lines, "igstPaise"))]);
  sm.addRow([]);
  const ok = sum(lines, "taxablePaise") === doc.taxablePaise && sum(lines, "gstPaise") === doc.gstPaise;
  sm.addRow(["Total GST (Rs.)", R(sum(lines, "gstPaise"))]).font = { bold: true };
  sm.addRow(["Invoice total incl. GST (Rs.)", R(doc.totalPaise)]).font = { bold: true };
  sm.addRow(["Check", ok ? "These sheets add up exactly to the tax invoice." : "Lines differ from the invoice totals - contact Vishwaship billing."]);
  sm.addRow(["Note", "Weight differences, refunds and other changes after the invoice come as separate debit / credit notes (Billing -> Credit / Debit Notes)."]);
  [5, 6, 7, 8].forEach((c) => { sm.getColumn(c).numFmt = money; });

  // ---- for the customer's CA: the invoice as it appears in GSTR-2B, and where to claim it ----
  const co = await (await import("./posting")).companyTax();
  const { rateBuckets } = await import("./gstr");
  const ca = sheet("For your CA (GST)", ["GSTIN of supplier", "Trade / Legal name", "Invoice number", "Invoice type", "Invoice date", "Invoice value (Rs.)", "Place of supply", "Supply attract reverse charge", "Rate (%)", "Taxable value (Rs.)", "Integrated tax (Rs.)", "Central tax (Rs.)", "State/UT tax (Rs.)", "Cess (Rs.)", "SAC"], [18, 34, 22, 10, 12, 14, 20, 11, 8, 14, 13, 13, 13, 8, 9]);
  const pos2 = t.placeOfSupply ? `${t.placeOfSupply}-${stateName(t.placeOfSupply)}` : "";
  for (const b of rateBuckets({ ...doc, supplierState: doc.supplierState, tax: t } as never)) ca.addRow([t.supplierGstin ?? co.gstin, `${co.tradeName || co.legalName} / ${co.legalName}`, doc.number, "Regular", day(doc.docDate), R(doc.totalPaise), pos2, "N", b.rate / 100, R(b.taxable), R(b.igst), R(b.cgst), R(b.sgst), 0, t.sac]);
  [6, 10, 11, 12, 13].forEach((c) => { ca.getColumn(c).numFmt = money; });
  ca.addRow([]);
  const how: Array<[string, string]> = t.recipientGstin ? [
    ["Your GSTIN on this invoice", t.recipientGstin],
    ["Where it appears", `Vishwaship reports this invoice in its GSTR-1 (B2B) for ${t.taxPeriod ?? "this month"}, by the 11th of the next month. It then shows in your GSTR-2B (B2B invoices) for the same period.`],
    ["Where to claim ITC", "GSTR-3B Table 4(A)(5) 'All other ITC' for the month it shows in your GSTR-2B (service SAC 996812, courier services; not blocked under section 17(5) when used for your business)."],
    ["Match with GSTR-2B", "Supplier GSTIN, invoice number, date, taxable value and tax in the row above are exactly as filed. Credit / debit notes (weight differences, refunds) are separate documents in Billing → Credit / Debit Notes and appear in GSTR-2B under CDNR."],
    ["Tax type", t.igstPaise ? "IGST (inter-state: your place of supply differs from Uttarakhand)" : "CGST + SGST (same state as Vishwaship, Uttarakhand)"],
  ] : [
    ["Your GSTIN", "Not on this invoice: it was issued to an unregistered customer, so no input tax credit can be claimed on it."],
    ["To claim ITC from next month", "Add your GSTIN in Profile → GST billing details (the billing address state must match the GSTIN). Invoices already issued cannot be changed."],
  ];
  for (const [k, v] of how) { const r = ca.addRow([k, v]); r.getCell(1).font = { bold: true }; ca.mergeCells(r.number, 2, r.number, 15); r.getCell(2).alignment = { wrapText: true, vertical: "top" }; r.height = 32; }

  // ---- AWB-wise charges ----
  const head = ["S.No", "AWB", "Order no.", "Booked on", "Courier", "Service", "Destination", "PIN", "Chargeable wt (kg)", "Payment", "Status",
    ...COLS.map((c) => `${CHARGE_TYPES[c] ?? c} (taxable)`), "Taxable value", "GST %", "CGST", "SGST / UTGST", "IGST", "Total GST", "Amount incl. GST (debited)"];
  const ws = sheet("AWB Charges", head, [6, 18, 16, 12, 14, 14, 18, 9, 10, 10, 14, 12, 11, 11, 10, 11, 11, 10, 13, 7, 11, 11, 11, 11, 16]);
  let n = 0;
  const rows = [...byAwb.values()].sort((a, b) => +(info.get(a.shipmentId ?? "")?.s.createdAt ?? 0) - +(info.get(b.shipmentId ?? "")?.s.createdAt ?? 0));
  for (const r of rows) {
    const x = r.shipmentId ? info.get(r.shipmentId) : undefined;
    const to = (x?.o.consignee ?? {}) as { city?: string; state?: string; pincode?: string };
    const rates = [...new Set(r.lines.map((l) => l.rate))];
    ws.addRow([++n, safe(r.awb), safe(x?.o.orderNumber ?? ""), day(x?.s.createdAt), safe(x?.s.carrierName ?? ""), safe(x?.s.serviceName ?? ""), safe([to.city, to.state].filter(Boolean).join(", ")), to.pincode ?? "",
      x ? x.s.chargeableWeightGrams / 1000 : "", x ? (x.o.paymentType === "cod" ? "COD" : "Prepaid") : "", safe((x?.s.status ?? "").replace(/_/g, " ")),
      ...COLS.map((c) => (r.charges[c] ? R(r.charges[c]) : 0)), R(sum(r.lines, "taxablePaise")), rates.length === 1 ? rates[0] / 100 : "Mixed",
      R(sum(r.lines, "cgstPaise")), R(sum(r.lines, "sgstPaise") + sum(r.lines, "utgstPaise")), R(sum(r.lines, "igstPaise")), R(sum(r.lines, "gstPaise")), R(sum(r.lines, "taxablePaise") + sum(r.lines, "gstPaise"))]);
  }
  totalRow(ws, ["", `Total (${rows.length} AWBs)`, "", "", "", "", "", "", "", "", "", ...COLS.map((c) => R(ship.filter((l) => (l.chargeType === c) || (c === "other" && !(COLS as readonly string[]).includes(l.chargeType ?? ""))).reduce((t, l) => t + l.taxablePaise, 0))),
    R(sum(ship, "taxablePaise")), "", R(sum(ship, "cgstPaise")), R(sum(ship, "sgstPaise") + sum(ship, "utgstPaise")), R(sum(ship, "igstPaise")), R(sum(ship, "gstPaise")), R(sum(ship, "taxablePaise") + sum(ship, "gstPaise"))]);
  for (let c = 12; c <= head.length; c++) if (c !== 20) ws.getColumn(c).numFmt = money;
  ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: head.length } };

  // ---- other services (notifications, store …) ----
  const os = sheet("Other Services", ["S.No", "Service", "Description", "Reference", "Taxable value", "GST %", "CGST", "SGST / UTGST", "IGST", "Total GST", "Amount incl. GST"], [6, 30, 44, 22, 13, 7, 11, 11, 11, 11, 14]);
  other.forEach((l, i) => os.addRow([i + 1, serviceOf(l) === "notifications" ? "WhatsApp / SMS notifications" : "Online Store & other services", safe(l.description), safe(l.ref ?? ""), R(l.taxablePaise), l.rate / 100, R(l.cgstPaise), R(l.sgstPaise + l.utgstPaise), R(l.igstPaise), R(l.gstPaise), R(l.taxablePaise + l.gstPaise)]));
  totalRow(os, ["", "Total", "", "", R(sum(other, "taxablePaise")), "", R(sum(other, "cgstPaise")), R(sum(other, "sgstPaise") + sum(other, "utgstPaise")), R(sum(other, "igstPaise")), R(sum(other, "gstPaise")), R(sum(other, "taxablePaise") + sum(other, "gstPaise"))]);
  [5, 7, 8, 9, 10, 11].forEach((c) => { os.getColumn(c).numFmt = money; });

  // ---- every posted line (for the CA) ----
  const al = sheet("All Charge Lines", ["S.No", "Service", "AWB / Ref", "Charge type", "Description", "Taxable value", "GST %", "CGST", "SGST", "UTGST", "IGST", "Total GST", "Amount incl. GST"], [6, 16, 20, 18, 44, 13, 7, 11, 11, 11, 11, 11, 14]);
  lines.forEach((l, i) => al.addRow([i + 1, serviceOf(l), safe(l.awb ?? l.ref ?? ""), CHARGE_TYPES[l.chargeType ?? ""] ?? l.chargeType ?? "", safe(l.description), R(l.taxablePaise), l.rate / 100, R(l.cgstPaise), R(l.sgstPaise), R(l.utgstPaise), R(l.igstPaise), R(l.gstPaise), R(l.taxablePaise + l.gstPaise)]));
  totalRow(al, ["", "Total", "", "", "", R(sum(lines, "taxablePaise")), "", R(sum(lines, "cgstPaise")), R(sum(lines, "sgstPaise")), R(sum(lines, "utgstPaise")), R(sum(lines, "igstPaise")), R(sum(lines, "gstPaise")), R(doc.totalPaise)]);
  [6, 8, 9, 10, 11, 12, 13].forEach((c) => { al.getColumn(c).numFmt = money; });

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** "Download AWB details": ZIP with the AWB Excel and the invoice PDF. */
export async function annexureZip(doc: DocRow) {
  const name = annexureName(doc.number);
  const files = [
    { name: `${name}/${name}.xlsx`, data: await annexureXlsx(doc) },
    { name: `${name}/${doc.number.replace(/[\\/:*?"<>|]+/g, "-")}.pdf`, data: await documentPdf(doc, await companyTax()) },
  ];
  return { name: `${name}.zip`, data: zip(files) };
}
