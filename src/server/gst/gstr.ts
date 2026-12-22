import "server-only";
import { stateName } from "@/lib/gst";
import { splitLines } from "./sections";
import type { DocLine } from "./posting";

/**
 * GSTR filing workbook for Vishwaship's CA (owner 2026-12-12): every outward document of the month laid out the way
 * GSTR-1 and GSTR-3B ask for it — B2B, B2CL, B2CS, CDNR, HSN summary (Table 12, B2B / B2C), documents issued
 * (Table 13), GSTR-3B 3.1(a) and 3.2 — plus a check that every sheet adds up to the outward register.
 * Built only from the posted documents (their stored GST split), so the return equals what was invoiced.
 */
type Doc = {
  kind: string; number: string; docDate: Date; taxablePaise: number; gstPaise: number; totalPaise: number; rateBps: number | null;
  lines: unknown; supplierState: string | null; originalNumber?: string | null; customer: string;
  tax: { recipientGstin: string | null; recipientName?: string | null; placeOfSupply: string | null; sac: string; cgstPaise: number; sgstPaise: number; utgstPaise: number; igstPaise: number };
};
type Bucket = { rate: number; taxable: number; cgst: number; sgst: number; igst: number };

const R = (p: number) => Math.round(p) / 100;
const dt = (d: Date) => new Date(d.getTime() + 5.5 * 3600_000).toLocaleDateString("en-GB", { day: "2-digit", month: "short", year: "numeric", timeZone: "UTC" }).replace(/ /g, "-");
const pos = (c: string | null) => (c ? `${c}-${stateName(c)}` : "");

/** A document's taxable value and tax per GST rate (one bucket for a single-rate document = its posted totals). */
export function rateBuckets(d: Pick<Doc, "taxablePaise" | "gstPaise" | "rateBps" | "lines" | "supplierState" | "tax">): Bucket[] {
  const t = d.tax;
  const whole = { taxable: d.taxablePaise, cgst: t.cgstPaise, sgst: t.sgstPaise + t.utgstPaise, igst: t.igstPaise };
  const lines = Array.isArray(d.lines) ? (d.lines as DocLine[]) : [];
  const split = splitLines(lines, { supplierState: d.supplierState, pos: t.placeOfSupply, rateBps: d.rateBps });
  const rates = [...new Set(split.map((l) => l.rate))];
  if (rates.length <= 1) return [{ rate: rates[0] ?? d.rateBps ?? (d.taxablePaise ? Math.round((d.gstPaise * 10_000) / d.taxablePaise) : 0), ...whole }];
  return rates.map((rate) => {
    const ls = split.filter((l) => l.rate === rate);
    const s = (k: "taxablePaise" | "cgstPaise" | "sgstPaise" | "utgstPaise" | "igstPaise") => ls.reduce((n, l) => n + l[k], 0);
    return { rate, taxable: s("taxablePaise"), cgst: s("cgstPaise"), sgst: s("sgstPaise") + s("utgstPaise"), igst: s("igstPaise") };
  });
}

/** Like rateBuckets, but per SAC too (GSTR-1 Table 12). Documents whose lines carry no SAC use the document's. */
export function sacBuckets(d: Parameters<typeof rateBuckets>[0]): Array<Bucket & { sac: string }> {
  const lines = Array.isArray(d.lines) ? (d.lines as DocLine[]) : [];
  const sacs = [...new Set(lines.map((l) => l.sac ?? d.tax.sac))];
  if (sacs.length <= 1) return rateBuckets(d).map((b) => ({ ...b, sac: sacs[0] ?? d.tax.sac }));
  const m = new Map<string, Bucket & { sac: string }>();
  for (const l of splitLines(lines, { supplierState: d.supplierState, pos: d.tax.placeOfSupply, rateBps: d.rateBps })) {
    const sac = l.sac ?? d.tax.sac, k = `${sac}|${l.rate}`, c = m.get(k) ?? { sac, rate: l.rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    c.taxable += l.taxablePaise; c.cgst += l.cgstPaise; c.sgst += l.sgstPaise + l.utgstPaise; c.igst += l.igstPaise; m.set(k, c);
  }
  return [...m.values()];
}

export async function gstrWorkbook(docs: Doc[], o: { period: string; gstin: string; name: string; supplierState: string; itc?: { taxable: number; cgst: number; sgst: number; igst: number; bills: number } }) {
  const ExcelJS = (await import("exceljs")).default;
  const wb = new ExcelJS.Workbook();
  wb.creator = "Vishwaship";
  const NAVY = "FF0B2C6A";
  const sheet = (name: string, headers: string[], widths: number[] = []) => {
    const ws = wb.addWorksheet(name, { views: [{ state: "frozen", ySplit: 1 }] });
    const h = ws.addRow(headers);
    h.font = { bold: true, color: { argb: "FFFFFFFF" } };
    h.eachCell((c) => { c.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY } }; c.alignment = { wrapText: true, vertical: "middle" }; });
    headers.forEach((_, i) => { ws.getColumn(i + 1).width = widths[i] ?? 16; });
    return ws;
  };
  const safe = (v: unknown) => (typeof v === "string" && /^[=+\-@]/.test(v) ? `'${v}` : v ?? "");
  const inv = docs.filter((d) => d.kind === "invoice"), notes = docs.filter((d) => d.kind !== "invoice");
  const reg = (d: Doc) => !!d.tax.recipientGstin;
  const inter = (d: Doc) => !!d.tax.placeOfSupply && d.tax.placeOfSupply !== o.supplierState;
  const sign = (d: Doc) => (d.kind === "credit_note" ? -1 : 1);
  const tot = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
  const add = (t: typeof tot, b: Bucket, s = 1) => { t.taxable += s * b.taxable; t.cgst += s * b.cgst; t.sgst += s * b.sgst; t.igst += s * b.igst; };

  // ---- read me ----
  const rm = sheet("Read me", ["GSTR filing workbook", ""], [34, 110]);
  for (const r of [
    ["Supplier", `${o.name} · GSTIN ${o.gstin}`], ["Return period", o.period], ["Documents", `${inv.length} invoices, ${notes.length} credit / debit notes`],
    ["", ""],
    ["b2b", "GSTR-1 Table 4A: invoices to registered customers (one row per invoice per GST rate)"],
    ["b2cl", "GSTR-1 Table 5: inter-state invoices above Rs. 1,00,000 to unregistered customers"],
    ["b2cs", "GSTR-1 Table 7: all other supplies to unregistered customers, net of their credit / debit notes, by place of supply and rate"],
    ["cdnr", "GSTR-1 Table 9B: credit / debit notes to registered customers"],
    ["hsn(b2b) / hsn(b2c)", "GSTR-1 Table 12: SAC-wise summary, split B2B / B2C (net of notes). UQC NA for services"],
    ["docs", "GSTR-1 Table 13: documents issued (number series)"],
    ["GSTR-3B", "Table 3.1(a) outward taxable supplies, Table 3.2 inter-state supplies to unregistered persons, Table 4 ITC (courier purchase register, verify with GSTR-2B)"],
    ["Check", "Every sheet must add up to the outward register: see the Check sheet"],
    ["", ""],
    ["Due dates", "GSTR-1 by the 11th of the next month (13th under QRMP, quarterly); GSTR-3B by the 20th (22nd / 24th under QRMP)"],
    ["Note", "Amounts are in rupees. All invoices are tax-inclusive charges already collected from customer wallets; GST is computed per charge line and posted, never rounded at the invoice."],
  ]) { const x = rm.addRow(r); x.getCell(1).font = { bold: true }; }

  // ---- b2b ----
  const b2b = sheet("b2b", ["GSTIN/UIN of Recipient", "Receiver Name", "Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Reverse Charge", "Applicable % of Tax Rate", "Invoice Type", "E-Commerce GSTIN", "Rate", "Taxable Value", "Integrated Tax", "Central Tax", "State/UT Tax", "Cess Amount"], [18, 30, 22, 13, 13, 20, 9, 9, 13, 12, 7, 14, 12, 12, 12, 9]);
  for (const d of inv.filter(reg)) for (const b of rateBuckets(d)) b2b.addRow([d.tax.recipientGstin, safe(d.tax.recipientName || d.customer), d.number, dt(d.docDate), R(d.totalPaise), pos(d.tax.placeOfSupply), "N", "", "Regular B2B", "", b.rate / 100, R(b.taxable), R(b.igst), R(b.cgst), R(b.sgst), 0]);

  // ---- b2cl ----
  const big = inv.filter((d) => !reg(d) && inter(d) && d.totalPaise > 100_000_00);
  const b2cl = sheet("b2cl", ["Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Integrated Tax", "Cess Amount", "E-Commerce GSTIN"], [22, 13, 13, 20, 9, 7, 14, 12, 9, 12]);
  for (const d of big) for (const b of rateBuckets(d)) b2cl.addRow([d.number, dt(d.docDate), R(d.totalPaise), pos(d.tax.placeOfSupply), "", b.rate / 100, R(b.taxable), R(b.igst), 0, ""]);

  // ---- b2cs (net of unregistered notes) ----
  const cs = new Map<string, Bucket & { pos: string | null }>();
  for (const d of docs.filter((x) => !reg(x) && !big.includes(x))) for (const b of rateBuckets(d)) {
    const k = `${d.tax.placeOfSupply}|${b.rate}`;
    const c = cs.get(k) ?? { pos: d.tax.placeOfSupply, rate: b.rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 };
    add(c, b, sign(d)); cs.set(k, c);
  }
  const b2cs = sheet("b2cs", ["Type", "Place Of Supply", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Integrated Tax", "Central Tax", "State/UT Tax", "Cess Amount", "E-Commerce GSTIN"], [7, 20, 9, 7, 14, 12, 12, 12, 9, 12]);
  for (const c of [...cs.values()].sort((a, b) => (a.pos ?? "").localeCompare(b.pos ?? "") || a.rate - b.rate)) b2cs.addRow(["OE", pos(c.pos), "", c.rate / 100, R(c.taxable), R(c.igst), R(c.cgst), R(c.sgst), 0, ""]);

  // ---- cdnr ----
  const cdnr = sheet("cdnr", ["GSTIN/UIN of Recipient", "Receiver Name", "Note Number", "Note Date", "Note Type", "Place Of Supply", "Reverse Charge", "Note Supply Type", "Note Value", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Integrated Tax", "Central Tax", "State/UT Tax", "Cess Amount", "Against invoice"], [18, 30, 22, 13, 8, 20, 9, 12, 12, 9, 7, 14, 12, 12, 12, 9, 22]);
  for (const d of notes.filter(reg)) for (const b of rateBuckets(d)) cdnr.addRow([d.tax.recipientGstin, safe(d.tax.recipientName || d.customer), d.number, dt(d.docDate), d.kind === "credit_note" ? "C" : "D", pos(d.tax.placeOfSupply), "N", "Regular B2B", R(d.totalPaise), "", b.rate / 100, R(b.taxable), R(b.igst), R(b.cgst), R(b.sgst), 0, d.originalNumber ?? ""]);

  // ---- hsn summary ----
  const hsn = (name: string, ds: Doc[]) => {
    const m = new Map<string, Bucket & { sac: string }>();
    for (const d of ds) for (const b of sacBuckets(d)) { const k = `${b.sac}|${b.rate}`; const c = m.get(k) ?? { sac: b.sac, rate: b.rate, taxable: 0, cgst: 0, sgst: 0, igst: 0 }; add(c, b, sign(d)); m.set(k, c); }
    const ws = sheet(name, ["HSN", "Description", "UQC", "Total Quantity", "Total Value", "Rate", "Taxable Value", "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount"], [10, 30, 7, 9, 14, 7, 14, 13, 13, 13, 9]);
    for (const c of m.values()) ws.addRow([c.sac, c.sac === "996812" ? "Courier services" : "Services", "NA", 0, R(c.taxable + c.cgst + c.sgst + c.igst), c.rate / 100, R(c.taxable), R(c.igst), R(c.cgst), R(c.sgst), 0]);
    return m;
  };
  hsn("hsn(b2b)", docs.filter(reg)); hsn("hsn(b2c)", docs.filter((d) => !reg(d)));

  // ---- docs issued ----
  const ds = sheet("docs", ["Nature of Document", "Sr. No. From", "Sr. No. To", "Total Number", "Cancelled"], [40, 24, 24, 12, 10]);
  for (const [label, kind] of [["Invoices for outward supply", "invoice"], ["Credit Note", "credit_note"], ["Debit Note", "debit_note"]] as const) {
    // one row per number series (documents issued before 22 Dec 2026 use the older, longer series)
    const all = docs.filter((d) => d.kind === kind).map((d) => d.number).sort();
    for (const series of [...new Set(all.map((n) => n.replace(/[^/]*$/, "")))]) { const nums = all.filter((n) => n.replace(/[^/]*$/, "") === series); ds.addRow([label, nums[0], nums[nums.length - 1], nums.length, 0]); }
  }

  // ---- GSTR-3B ----
  const net = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
  for (const d of docs) for (const b of rateBuckets(d)) add(net, b, sign(d));
  const g3 = sheet("GSTR-3B", ["Table", "Taxable value", "Integrated tax", "Central tax", "State/UT tax", "Cess"], [62, 16, 15, 15, 15, 9]);
  g3.addRow(["3.1(a) Outward taxable supplies (other than zero rated, nil rated and exempted)", R(net.taxable), R(net.igst), R(net.cgst), R(net.sgst), 0]).font = { bold: true };
  g3.addRow([]);
  g3.addRow(["3.2 Inter-state supplies to unregistered persons, by place of supply"]).font = { bold: true };
  for (const c of [...cs.values()].filter((x) => x.pos && x.pos !== o.supplierState)) g3.addRow([`   ${pos(c.pos)} @ ${c.rate / 100}%`, R(c.taxable), R(c.igst), "", "", ""]);
  for (const d of big) for (const b of rateBuckets(d)) g3.addRow([`   ${pos(d.tax.placeOfSupply)} (B2CL ${d.number})`, R(b.taxable), R(b.igst), "", "", ""]);
  g3.addRow([]);
  if (o.itc) {
    g3.addRow(["4(A)(5) All other ITC: courier / aggregator purchase bills recorded in Vishwaship (verify each with GSTR-2B before claiming)", R(o.itc.taxable), R(o.itc.igst), R(o.itc.cgst), R(o.itc.sgst), 0]).font = { bold: true };
    g3.addRow([`   ${o.itc.bills} purchase documents in Admin → Finance & GST → Courier purchases`]);
  }
  for (const c of [2, 3, 4, 5]) g3.getColumn(c).numFmt = "#,##0.00";

  // ---- check ----
  const reg1 = { taxable: 0, cgst: 0, sgst: 0, igst: 0 };
  for (const d of docs) { const s = sign(d); reg1.taxable += s * d.taxablePaise; reg1.cgst += s * d.tax.cgstPaise; reg1.sgst += s * (d.tax.sgstPaise + d.tax.utgstPaise); reg1.igst += s * d.tax.igstPaise; }
  const ck = sheet("Check", ["Figure", "Outward register", "GSTR sheets", "Difference"], [40, 18, 18, 14]);
  for (const k of ["taxable", "cgst", "sgst", "igst"] as const) ck.addRow([k === "taxable" ? "Taxable value" : k.toUpperCase() + (k === "sgst" ? " / UTGST" : ""), R(reg1[k]), R(net[k]), R(reg1[k] - net[k])]);
  ck.addRow([]);
  ck.addRow([Object.keys(reg1).every((k) => reg1[k as keyof typeof reg1] === net[k as keyof typeof net]) ? "OK: the return figures equal the invoices and notes issued." : "MISMATCH: contact the Vishwaship developer before filing."]).font = { bold: true };
  return { buffer: Buffer.from(await wb.xlsx.writeBuffer()), net, ok: Object.keys(reg1).every((k) => reg1[k as keyof typeof reg1] === net[k as keyof typeof net]) };
}
