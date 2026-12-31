import "server-only";
import type { Workbook, Worksheet } from "exceljs";
import { and, eq, gte, inArray, lte } from "drizzle-orm";
import { getDb, schema } from "@/server/db/client";
import { GROUPS, type Group } from "@/lib/finance-center";
import { istYmd } from "@/lib/fin";
import { istFrom, istTo } from "@/lib/gst";
import { toCsv } from "@/lib/csv";
import { byCourier, byCustomer, byPartner, result, type Line, type Party, type Snapshot } from "./engine";
import { COLS, letter } from "./columns";
import { codRows, customerWalletEntries, type Balances } from "./balances";
import { gstPosition } from "./gst";
import type { Finding } from "./reconcile";
import { CHECKS } from "./reconcile";

/**
 * The financial report: 25 sheets from one snapshot. "All Orders" is the master list; the status sheets are filtered copies
 * and are never added together. Profit & Loss is made of formulas over All Orders and the two expense sheets, so a changed or
 * added expense changes the profit in the file.
 */
const NAVY = "FF051C46", INR = '[$₹-4009]\\ #,##,##0.00;[Red]-[$₹-4009]\\ #,##,##0.00', GREEN = "FFE3F5E9", RED = "FFFBE4E2", SOFT = "FFF1F5FB";
const TONE: Record<string, string> = { delivered: "FFD8F0E0", rto: "FFFBE4E2", ndr: "FFFDEBD3", cancelled: "FFE6E9EF", lost: "FFFBD5D1", ofd: "FFFFE9DA", transit: "FFDDE9FB", pickup: "FFFFF4CC" };
const R = (p: number) => p / 100;
type V = string | number | Date | null | { formula: string; result: number | string };
/** Text that Excel would run as a formula is kept as text. */
const safe = (v: V): V => (typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
/** Dates are written as the India calendar day, whatever the time zone of the reader. */
const D = (d: Date | null) => (d ? new Date(`${istYmd(d)}T00:00:00Z`) : null);
type H = { h: string; k?: "text" | "money" | "date" | "int" | "kg" | "pct"; w?: number };

function sheet(wb: Workbook, name: string, s: Snapshot, heads: H[], rows: V[][], o: { note?: string; totals?: boolean; freeze?: number; profit?: number } = {}): { ws: Worksheet; first: number; last: number } {
  const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 3, xSplit: o.freeze ?? 1 }] });
  ws.addRow([`Vishwaship · ${name}`]).font = { bold: true, size: 14, color: { argb: NAVY } };
  ws.addRow([`Period: ${s.period.from} to ${s.period.to} (${s.period.label}) · made ${s.madeAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" })} IST${o.note ? ` · ${o.note}` : ""}`]).font = { italic: true, color: { argb: "FF4B5872" } };
  const head = ws.addRow(heads.map((x) => x.h)); head.height = 32;
  head.eachCell((c) => { c.font = { bold: true, color: { argb: "FFFFFFFF" } }; c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } }; c.alignment = { wrapText: true, vertical: "middle" }; });
  heads.forEach((x, i) => { const c = ws.getColumn(i + 1); c.width = x.w ?? (x.k === "money" ? 15 : x.k === "date" ? 12 : x.k === "int" || x.k === "kg" || x.k === "pct" ? 11 : 20); if (x.k === "money") c.numFmt = INR; if (x.k === "date") c.numFmt = "dd-mmm-yyyy"; if (x.k === "text" || !x.k) c.numFmt = "@"; if (x.k === "kg") c.numFmt = "0.000"; if (x.k === "pct") c.numFmt = "0.0%"; });
  const first = 4;
  for (const r of rows) ws.addRow(r.map(safe));
  const last = first + rows.length - 1;
  if (o.profit != null && rows.length) for (let i = first; i <= last; i++) { const c = ws.getCell(i, o.profit + 1), v = c.value as { result?: number } | number | null, x = typeof v === "number" ? v : Number(v?.result ?? 0); if (x) c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: x < 0 ? RED : GREEN } }; }
  if (rows.length) ws.autoFilter = { from: { row: 3, column: 1 }, to: { row: last, column: heads.length } };
  if (o.totals && rows.length) {
    // SUBTOTAL follows the filter chosen in Excel
    const t = ws.addRow(heads.map((x, i) => (i === 0 ? "Total" : x.k === "money" || x.k === "int" ? { formula: `SUBTOTAL(109,${letter(i)}${first}:${letter(i)}${last})`, result: rows.reduce((a, r) => a + (typeof r[i] === "number" ? (r[i] as number) : Number((r[i] as { result?: number } | null)?.result ?? 0) || 0), 0) } : null)));
    t.font = { bold: true }; t.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: SOFT } }; c.border = { top: { style: "thin", color: { argb: NAVY } } }; });
  }
  return { ws, first, last };
}
const HEADS: H[] = COLS.map((c, i) => ({ h: c.head, k: c.kind, w: i === 0 ? 20 : i === 1 ? 26 : c.head === "Remarks" ? 46 : c.head === "Shipment Status" ? 18 : undefined }));
const cell = (l: Line, i: number, row: number): V => {
  const c = COLS[i], v = c.get(l);
  const x = v == null ? null : v instanceof Date ? D(v) : typeof v === "string" ? v : c.kind === "money" ? R(v) : c.kind === "kg" ? v / 1000 : c.kind === "pct" ? v / 100 : v;
  return c.f ? { formula: c.f.replaceAll("{r}", String(row)), result: (x ?? "") as number } : (x as V);
};
const PROFIT = COLS.findIndex((c) => c.head === "Gross Profit / Loss"), STATUS = COLS.findIndex((c) => c.head === "Shipment Status");
function orders(wb: Workbook, name: string, s: Snapshot, lines: Line[], note?: string) {
  const r = sheet(wb, name, s, HEADS, lines.map((l, i) => COLS.map((_, k) => cell(l, k, i + 4))), { note, totals: true, freeze: 2, profit: PROFIT });
  lines.forEach((l, i) => { r.ws.getCell(i + 4, STATUS + 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: TONE[l.group] } }; });
  return r;
}
const PARTY: H[] = [{ h: "Name", w: 28 }, { h: "ID" }, ...["Shipments", "Delivered", "Cancelled", "RTO", "Active"].map((h): H => ({ h, k: "int" })), { h: "Delivery %", k: "pct" }, { h: "RTO %", k: "pct" },
  ...["Charges incl. GST", "Net revenue excl. GST", "Courier cost excl. GST", "RTO cost", "Weight adjustment cost", "Other direct cost", "Wallet credits / refunds", "Gross profit"].map((h): H => ({ h, k: "money" })), { h: "Margin", k: "pct" }, { h: "Average profit per shipment", k: "money" }, { h: "Loss-making shipments", k: "int" }];
const party = (p: Party): V[] => [p.name, p.sub, p.shipments, p.delivered, p.cancelled, p.rto, p.active, p.deliveryPct == null ? null : p.deliveryPct / 100, p.rtoPct == null ? null : p.rtoPct / 100, R(p.chargedIncl), R(p.revenue), R(p.cost), R(p.rtoCost), R(p.weightCost), R(p.otherCost), R(p.refunds), R(p.gross), p.marginPct == null ? null : p.marginPct / 100, p.perShipment == null ? null : R(p.perShipment), p.losses];
const NA = "Not available";
const orNA = (p: number | null): V => (p == null ? NA : R(p));

export async function workbook(s: Snapshot, b: Balances, f: Finding[]): Promise<Buffer> {
  const wb = new (await import("exceljs")).default.Workbook(), from = istFrom(s.period.from), to = istTo(s.period.to), n = s.now, db = await getDb();
  wb.creator = "Vishwaship"; wb.created = s.madeAt; wb.calcProperties.fullCalcOnLoad = true;
  const [gst, cod, entries, disputes] = await Promise.all([gstPosition(from, to), codRows(from, to), customerWalletEntries(from, to),
    db.select().from(schema.weightDisputes).where(and(gte(schema.weightDisputes.createdAt, from), lte(schema.weightDisputes.createdAt, to)))]);
  const exec = wb.addWorksheet("Executive Summary"), pl = wb.addWorksheet("Profit & Loss Statement");

  // 3 to 11: the master list and its filtered copies
  const all = orders(wb, "All Orders", s, s.lines, "master list: every status, before any filter");
  const G: Array<[string, Group]> = [["Pickup & Manifest", "pickup"], ["In Transit", "transit"], ["Out for Delivery", "ofd"], ["Delivered Orders", "delivered"], ["NDR Orders", "ndr"], ["RTO Orders", "rto"], ["Cancelled Orders", "cancelled"], ["Lost & Damaged Orders", "lost"]];
  for (const [name, g] of G) orders(wb, name, s, s.lines.filter((l) => l.group === g), `${GROUPS[g].label}: a view of All Orders, do not add to it`);
  // 12, 13
  const bal = new Map(b.customers.rows.map((r) => [r.orgId, r.posted]));
  sheet(wb, "Customer-wise Profitability", s, [...PARTY, { h: `Wallet balance on ${b.asOf}`, k: "money" }, { h: "Outstanding", k: "money" }], byCustomer(s.lines).map((p) => [...party(p), R(bal.get(p.id) ?? 0), R(Math.max(0, -(bal.get(p.id) ?? 0)))]), { note: "gross profit: company expenses are not shared out", totals: true, profit: 16 });
  sheet(wb, "Courier-wise Profitability", s, [{ h: "View", w: 24 }, ...PARTY], [...byCourier(s.lines).map((p) => ["Courier", ...party(p)]), ...byPartner(s.lines).map((p) => ["Booking account", ...party(p)])], { note: "the same shipments seen two ways: filter one view, never add both", freeze: 2, profit: 17 });
  // 14, 15
  const EX: H[] = [{ h: "Date", k: "date" }, { h: "Category", w: 26 }, { h: "Expense name", w: 26 }, { h: "Vendor" }, { h: "Billing period", w: 24 }, { h: "Amount excl. GST", k: "money" }, { h: "GST", k: "money" }, { h: "GST claimable" }, { h: "Total incl. GST", k: "money" }, { h: "Counted in profit", k: "money" }, { h: "Payment" }, { h: "Invoice number" }, { h: "Comes from" }, { h: "Remarks", w: 30 }];
  const SRC: Record<string, string> = { manual: "Entered by staff", meta: "Meta ads (automatic)", meta_wa: "WhatsApp bill (automatic)", recurring: "Recurring", import: "File" };
  const exRow = (e: Snapshot["expenses"][number], i: number): V[] => { const ok = s.expenseGstCredit(e), r = i + 4; return [D(e.spentOn), e.category, e.title ?? "", e.vendor ?? "", e.billingPeriod ?? "", R(e.amountPaise), R(e.gstPaise), ok ? "Yes" : "No", { formula: `F${r}+G${r}`, result: R(e.amountPaise + e.gstPaise) }, { formula: `F${r}+IF(H${r}="Yes",0,G${r})`, result: R(e.amountPaise + (ok ? 0 : e.gstPaise)) }, [e.paymentStatus, e.paymentMethod].filter(Boolean).join(", "), e.invoiceNumber ?? "", SRC[e.source] ?? e.source, e.note ?? ""]; };
  const hand = s.expenses.filter((e) => e.source === "manual"), auto = s.expenses.filter((e) => e.source !== "manual");
  // no total row on these two: Profit & Loss adds whole columns, so new rows typed below are counted
  sheet(wb, "Operating Expenses", s, EX, auto.map(exRow), { note: "automatic, recurring and imported; gateway charges and commission are in Profit & Loss" });
  sheet(wb, "Manual Overhead Expenses", s, EX, hand.map(exRow), { note: "change or add rows here (fill column J): Profit & Loss follows" });
  // 16 to 19
  sheet(wb, "Courier Wallet Balances", s, [{ h: "Courier account", w: 28 }, { h: "Type" }, { h: `Money in the wallet ${b.asOf}`, k: "money" }, { h: "Last balance shown by partner", k: "money" }, { h: "Shown on", k: "date" }, { h: "Amount on hold", k: "money" }, { h: "Security deposit", k: "money" }, { h: "Credit limit", k: "money" }, { h: "Refund pending", k: "money" }, { h: "Recharged in period", k: "money" }, { h: "Deducted in period", k: "money" }, { h: "Returned in period", k: "money" }, { h: "Sync", w: 30 }],
    b.couriers.wallets.map((w) => [w.wallet.label, w.postpaid ? "Postpaid (minus = we owe)" : "Prepaid", orNA(w.fund.paise), w.shown ? R(w.shown.paise) : NA, D(w.shown?.at ?? null), orNA(w.hold), orNA(w.deposit), orNA(w.creditLimit), R(w.refundPending), R(w.recharged), R(w.deducted), R(w.returned), w.sync]), { note: "our money kept with couriers; a recharge is not an expense" });
  sheet(wb, "Courier Wallet Transactions", s, [{ h: "Date", k: "date" }, { h: "Courier account", w: 26 }, { h: "Type" }, { h: "AWB Number" }, { h: "Details", w: 44 }, { h: "Amount", k: "money" }, { h: "Balance after", k: "money" }], b.couriers.wallets.flatMap((w) => w.ledger.map((l): V[] => [D(l.at), w.wallet.label, l.kind.replace(/_/g, " "), l.awb ?? "", l.text, R(l.amountPaise), R(l.balancePaise)])));
  sheet(wb, "Customer Wallet Balances", s, [{ h: "Customer", w: 28 }, { h: "Customer ID" }, { h: `Balance on ${b.asOf}`, k: "money" }, { h: "Reserved for bookings", k: "money" }, { h: "We owe the customer", k: "money" }, { h: "Customer owes us", k: "money" }], b.customers.rows.map((r) => [r.name, r.merchantId, R(r.posted), R(r.held), R(Math.max(0, r.posted)), R(Math.max(0, -r.posted))]), { note: "customers' money: a liability, never profit", totals: true });
  sheet(wb, "Customer Wallet Transactions", s, [{ h: "Date", k: "date" }, { h: "Customer", w: 26 }, { h: "Type" }, { h: "AWB Number" }, { h: "Details", w: 44 }, { h: "Amount", k: "money" }, { h: "Balance after", k: "money" }, { h: "Transaction ID", w: 30 }], entries.map((e) => [D(e.at), e.customer, e.kind.replace(/_/g, " "), e.awb ?? "", e.memo, R(e.paise), R(e.balance), e.id]), { note: entries.length >= 20_000 ? "latest 20,000 rows" : undefined });
  // 20, 21
  sheet(wb, "GST Summary", s, [{ h: "Item", w: 52 }, { h: "Amount", k: "money" }, { h: "Where it comes from", w: 60 }], gst.items.map((i) => [i.label, orNA(i.paise), i.note]), { note: "working figures: the CA confirms them before filing" });
  sheet(wb, "GST Transaction Details", s, [{ h: "Direction" }, { h: "Document" }, { h: "Number", w: 22 }, { h: "Date", k: "date" }, { h: "Party", w: 28 }, { h: "GSTIN", w: 20 }, { h: "Taxable", k: "money" }, { h: "CGST", k: "money" }, { h: "SGST / UTGST", k: "money" }, { h: "IGST", k: "money" }, { h: "Total GST", k: "money" }, { h: "Input credit" }], gst.docs.map((d) => [d.side, d.kind, d.number, D(d.at), d.party, d.gstin, R(d.taxable), R(d.cgst), R(d.sgst), R(d.igst), R(d.cgst + d.sgst + d.igst), d.itc]), { note: "credit notes are minus" });
  // 22 to 25
  sheet(wb, "COD Reconciliation", s, [{ h: "AWB Number" }, { h: "Customer / Merchant Name", w: 26 }, { h: "Order ID" }, { h: "Courier" }, { h: "Delivered", k: "date" }, { h: "COD collected", k: "money" }, { h: "Received from courier", k: "money" }, { h: "Difference", k: "money" }, { h: "Received on", k: "date" }, { h: "Courier UTR" }, { h: "Paid to customer" }, { h: "Paid on", k: "date" }, { h: "Payout UTR" }], cod.map((c, i) => [c.awb, c.customer, c.order, c.courier, D(c.deliveredAt), R(c.cod), c.got == null ? null : R(c.got), { formula: `IF(G${i + 4}="","",G${i + 4}-F${i + 4})`, result: c.got == null ? "" : R(c.got - c.cod) }, D(c.gotOn), c.utr, c.paidOut ? "Paid" : c.got == null ? "Waiting for courier" : "To be paid", D(c.paidAt), c.payRef]), { note: "customers' money, not revenue", totals: true, freeze: 2 });
  const adj = new Set(["refund_credit", "refund_debit", "adjustment_credit", "adjustment_debit", "weight_reversal", "rto_credit", "courier_charge_refund", "store_deposit_refund"]);
  sheet(wb, "Refunds & Adjustments", s, [{ h: "AWB Number" }, { h: "Customer / Merchant Name", w: 26 }, { h: "Date", k: "date" }, { h: "Type" }, { h: "Reason", w: 46 }, { h: "Amount (+ to customer)", k: "money" }, { h: "Transaction ID", w: 30 }], entries.filter((e) => adj.has(e.kind)).map((e) => [e.awb ?? "", e.customer, D(e.at), e.kind.replace(/_/g, " "), e.memo, R(e.paise), e.id]), { totals: true, freeze: 2 });
  const L = new Map(s.lines.map((l) => [l.id, l])), S = schema.shipments, O = schema.orgs;
  const miss = disputes.some((d) => !L.has(d.shipmentId)) ? new Map((await db.select({ id: S.id, awb: S.awb, name: O.businessName }).from(S).innerJoin(O, eq(O.id, S.orgId)).where(inArray(S.id, disputes.map((d) => d.shipmentId)))).map((r) => [r.id, r])) : null;
  sheet(wb, "Weight Disputes", s, [{ h: "AWB Number" }, { h: "Customer / Merchant Name", w: 26 }, { h: "Raised", k: "date" }, { h: "Declared (kg)", k: "kg" }, { h: "Courier weight (kg)", k: "kg" }, { h: "Charged weight (kg)", k: "kg" }, { h: "Courier extra excl. GST", k: "money" }, { h: "Customer charge incl. GST", k: "money" }, { h: "Status" }, { h: "Result", w: 34 }], disputes.map((d) => [L.get(d.shipmentId)?.awb ?? miss?.get(d.shipmentId)?.awb ?? "", L.get(d.shipmentId)?.customer ?? miss?.get(d.shipmentId)?.name ?? "", D(d.createdAt), d.declaredGrams / 1000, d.carrierGrams / 1000, d.revisedChargeableGrams / 1000, d.courierExtraPaise == null ? null : R(d.courierExtraPaise), R(d.chargePaise), d.status, d.resolution ?? ""]), { totals: true, freeze: 2 });
  sheet(wb, "Financial Reconciliation", s, [{ h: "AWB Number" }, { h: "Customer / partner", w: 26 }, { h: "Check", w: 32 }, { h: "Details", w: 60 }, { h: "Amount", k: "money" }, { h: "Status" }, { h: "Note", w: 40 }], f.map((x) => [x.awb, x.who, CHECKS[x.check][0], x.detail, R(x.paise), x.status, x.note ?? ""]), { note: `${s.completeness.reconciled} of ${s.completeness.shipments} shipments reconciled` });

  // 2: Profit & Loss, all formulas
  const span = (c: string) => `'All Orders'!${c}${all.first}:${c}${Math.max(all.first, all.last)}`, live = (c: string) => `SUMIFS(${span(c)},${span("K")},"<>Cancelled")`, item = (l: typeof n.revenue, k: string) => l.find((i) => i.key === k)!.paise;
  const wa = R(item(n.revenue, "whatsapp")), early = n.revenue.find((i) => i.key === "cod")!.paise - s.lines.reduce((t, l) => t + (l.group === "cancelled" ? 0 : l.chCod.pre), 0);
  pl.columns = [{ width: 46 }, { width: 20 }, { width: 14 }, { width: 62 }]; pl.getColumn(2).numFmt = INR; pl.getColumn(3).numFmt = "0.0%";
  const line = (a: string, v: V, note = "", o: { bold?: boolean; head?: boolean } = {}) => { const r = pl.addRow([a, v, null, note]); if (o.bold || o.head) r.font = { bold: true, color: { argb: o.head ? "FFFFFFFF" : NAVY } }; if (o.head) r.eachCell({ includeEmpty: true }, (c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } }; }); if (o.bold) r.eachCell({ includeEmpty: true }, (c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: SOFT } }; }); return r.number; };
  const F = (formula: string, paise: number): V => ({ formula, result: R(paise) });
  pl.addRow(["Vishwaship · Profit & Loss Statement"]).font = { bold: true, size: 14, color: { argb: NAVY } };
  pl.addRow([`Period: ${s.period.from} to ${s.period.to} (${s.period.label}) · amounts before GST · ${s.basis === "delivery" ? "by delivery date" : "by booking date"}`]).font = { italic: true };
  line("A. BUSINESS REVENUE", null, "", { head: true });
  const r1 = line("Shipping service", F(live("R"), item(n.revenue, "shipping")));
  line("COD handling fee", F(`${live("AD")}+${R(early)}`, item(n.revenue, "cod")), `includes Early COD fees ${R(early).toFixed(2)}`);
  line("RTO service", F(live("X"), item(n.revenue, "rto"))); line("Weight adjustment", F(live("AB"), item(n.revenue, "weight")));
  line("WhatsApp service", wa); line("Online Store service", R(item(n.revenue, "store")));
  line("Other services", F(`SUM(${span("AF")})-${wa}+SUM(${span("AQ")})-SUM(${span("AG")})`, item(n.revenue, "other")), "other courier charges, AI calls, charges kept on cancelled shipments, input GST claimed on FoD weight");
  line("Less: recharge discounts", R(item(n.revenue, "discounts"))); const r2 = line("Less: credit notes and corrections", R(item(n.revenue, "credits")));
  const rev = line("TOTAL NET REVENUE (excl. GST)", F(`SUM(B${r1}:B${r2})`, n.netRevenue), "", { bold: true });
  line("B. DIRECT COSTS", null, "", { head: true });
  const d1 = line("Forward courier cost", F(live("O"), item(n.direct, "courier")));
  line("RTO courier cost", F(live("U"), item(n.direct, "co_rto"))); line("Weight adjustment cost", F(live("AA"), item(n.direct, "co_weight"))); line("Courier COD handling", F(live("AC"), item(n.direct, "co_cod")));
  line("Other direct shipment cost", F(`${live("AE")}+${live("AT")}`, item(n.direct, "co_other")));
  line("Cancelled, not returned by courier", F(`SUMIFS(${span("O")},${span("K")},"Cancelled")`, item(n.direct, "co_cancelled")));
  const d2 = line("Less: courier partner cashback", R(item(n.direct, "co_cashback")), "recharge cashback, in full on the day it came into the wallet");
  const dir = line("TOTAL DIRECT COSTS", F(`SUM(B${d1}:B${d2})`, n.directTotal), "", { bold: true });
  const gross = line("C. GROSS PROFIT", F(`B${rev}-B${dir}`, n.gross), "", { bold: true });
  line("D. OPERATING EXPENSES", null, "change them in the two expense sheets", { head: true });
  const cats = n.opex.filter((i) => i.key.startsWith("ex:")), col = (sh: string, c: string) => `'${sh}'!$${c}$4:$${c}$5000`, both = (c: string) => `SUMIFS(${col("Operating Expenses", "J")},${col("Operating Expenses", "B")},${c})+SUMIFS(${col("Manual Overhead Expenses", "J")},${col("Manual Overhead Expenses", "B")},${c})`;
  const e1 = pl.rowCount + 1;
  for (const c of cats) line(c.label, F(both(`$A${pl.rowCount + 1}`), c.paise));
  line("New rows typed in this file", F(`SUM(${col("Operating Expenses", "J")})+SUM(${col("Manual Overhead Expenses", "J")})${cats.length ? `-SUM(B${e1}:B${e1 + cats.length - 1})` : ""}`, 0), "a category that is not listed above");
  line("Payment gateway charges", R(item(n.opex, "gateway")), "estimated from the % in Provider rates"); const e2 = line("Sales commission", R(item(n.opex, "commission")));
  const op = line("TOTAL OPERATING EXPENSES", F(`SUM(B${e1}:B${e2})`, n.opexTotal), "", { bold: true });
  const net = line("E. NET PROFIT / LOSS BEFORE INCOME TAX", F(`B${gross}-B${op}`, n.net), "", { bold: true });
  for (const [r, v] of [[gross, n.grossPct], [net, n.netPct]] as const) pl.getCell(r, 3).value = { formula: `IF(B${rev}>0,B${r}/B${rev},"")`, result: v == null ? "" : v / 100 };
  pl.getCell(net, 2).fill = { type: "pattern", pattern: "solid", fgColor: { argb: n.net < 0 ? RED : GREEN } };
  line("Income tax provision", NA, "not set up: the CA works it out");
  pl.addRow([]);
  line("Gross profit that is final", R(n.finalGross), "finished shipments with a known courier cost, and income outside shipments"); line("Gross profit that is provisional", R(n.provisionalGross), `${n.provisionalShipments} shipment(s) still moving, or whose courier cost is an estimate`);
  pl.views = [{ state: "frozen", ySplit: 2, xSplit: 1 }];

  // 1: summary
  exec.columns = [{ width: 50 }, { width: 22 }, { width: 22 }, { width: 58 }]; [2, 3].forEach((i) => { exec.getColumn(i).numFmt = INR; });
  exec.addRow(["Vishwaship · Executive Summary"]).font = { bold: true, size: 16, color: { argb: NAVY } };
  exec.addRow([`Period: ${s.period.from} to ${s.period.to} (${s.period.label}) · made ${s.madeAt.toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST`]).font = { italic: true };
  const X = (a: string, v: V, prev: V = null, note = "") => { const r = exec.addRow([a, v, prev, note]); return r; }, H1 = (a: string, b2 = "Amount", c = "") => exec.addRow([a, b2, c, ""]).eachCell({ includeEmpty: true }, (c2) => { c2.font = { bold: true, color: { argb: "FFFFFFFF" } }; c2.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } }; });
  const P = (r: number, paise: number) => F(`'Profit & Loss Statement'!B${r}`, paise), old = (k: "netRevenue" | "directTotal" | "gross" | "opexTotal" | "net"): V => (s.before ? R(s.before[k]) : null);
  H1("Profit", "This period", s.beforePeriod ? `${s.beforePeriod.from} to ${s.beforePeriod.to}` : "");
  X("Net revenue (excl. GST)", P(rev, n.netRevenue), old("netRevenue")); X("Direct costs", P(dir, n.directTotal), old("directTotal")); X("Gross profit", P(gross, n.gross), old("gross")); X("Operating expenses", P(op, n.opexTotal), old("opexTotal")); X("Net profit / loss before income tax", P(net, n.net), old("net")).font = { bold: true };
  X("Provisional part of the gross profit", R(n.provisionalGross), null, `${n.provisionalShipments} shipment(s) not final`);
  H1("Money that is not profit", `On ${b.asOf}`);
  X("Courier wallets", orNA(b.couriers.total), null, "our money kept with couriers"); X("On hold with couriers", orNA(b.couriers.hold)); X("Security deposits with couriers", orNA(b.couriers.deposits)); X("Refund pending from couriers", R(b.couriers.refunds)); X("Owed to couriers", R(b.courierOwed));
  X("Customer wallets (we owe)", R(b.customers.liability), null, "customers' money"); X("Customers owe us", R(b.customers.owed));
  X("COD to receive from couriers (now)", R(b.cod.receivable), null, "customers' money, not revenue"); X("COD to pay to customers (now)", R(b.cod.payable), null, "customers' money, not revenue"); X("GST payable (estimate)", R(n.gst.payable), null, "from charges and costs; the CA confirms");
  H1("Shipments and data", "Count"); 
  for (const [a, v] of [["Shipments", s.completeness.shipments], ["Reconciled", s.completeness.reconciled], ["Final", s.completeness.final], ["Missing data", s.completeness.missing], ["Mismatch", s.completeness.mismatch], ["Loss-making", n.losses], ["Profitable", s.lines.filter((l) => result(l) === "Profitable").length]] as const) X(a, v).getCell(2).numFmt = "0";
  exec.views = [{ state: "frozen", ySplit: 2 }];
  return Buffer.from(await wb.xlsx.writeBuffer());
}

/** One report as CSV, amounts in rupees. */
export async function csvReport(kind: string, s: Snapshot, f: () => Promise<Finding[]>): Promise<string | null> {
  const flat = (rows: V[][]) => rows.map((r) => r.map((v) => (v instanceof Date ? v.toISOString().slice(0, 10) : v && typeof v === "object" ? v.result : v)));
  if (kind === "orders") return toCsv(COLS.map((c) => c.head), flat(s.lines.map((l) => COLS.map((_, i) => cell(l, i, 0)))));
  if (kind === "customers" || kind === "couriers" || kind === "partners") return toCsv(PARTY.map((h) => h.h), flat((kind === "customers" ? byCustomer : kind === "couriers" ? byCourier : byPartner)(s.lines).map(party)));
  if (kind === "expenses") return toCsv(["Date", "Category", "Name", "Vendor", "Amount excl. GST", "GST", "GST claimable", "Payment", "Invoice", "Source", "Remarks"], s.expenses.map((e) => [istYmd(e.spentOn), e.category, e.title, e.vendor, R(e.amountPaise), R(e.gstPaise), s.expenseGstCredit(e) ? "Yes" : "No", e.paymentStatus, e.invoiceNumber, e.source, e.note]));
  if (kind === "reconciliation") return toCsv(["AWB", "Customer / partner", "Check", "Details", "Amount", "Status", "Note"], (await f()).map((x) => [x.awb, x.who, CHECKS[x.check][0], x.detail, R(x.paise), x.status, x.note]));
  if (kind === "pnl") return toCsv(["Item", "Amount"], [...s.now.revenue, { label: "Net revenue", paise: s.now.netRevenue }, ...s.now.direct, { label: "Total direct costs", paise: s.now.directTotal }, { label: "Gross profit", paise: s.now.gross }, ...s.now.opex, { label: "Total operating expenses", paise: s.now.opexTotal }, { label: "Net profit before income tax", paise: s.now.net }].map((i) => [i.label, R(i.paise)]));
  return null;
}
