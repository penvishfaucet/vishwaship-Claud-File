import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFImage, type PDFPage } from "pdf-lib";
import { stateName } from "@/lib/gst";
import { rupeesInWords, termsList, type Company, businessName, legalNameLine } from "@/lib/company";
import type { DocRow } from "./reports";
import type { DocLine } from "./posting";
import { sections, splitLines } from "./sections";

/**
 * PDF of a posted Vishwaship tax invoice / credit note / debit note, from the stored document and its GST snapshot
 * (same content as the on-screen TaxInvoice). Standard PDF fonts cannot draw "₹", so amounts are printed as "Rs.".
 * Text is kept to the Latin-1 range.
 */
const TITLE: Record<string, string> = { invoice: "TAX INVOICE", credit_note: "CREDIT NOTE", debit_note: "DEBIT NOTE" };
const latin = (s: unknown) => String(s ?? "").replace(/₹/g, "Rs.").replace(/[—–]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/\r/g, "").replace(/[^\n\x20-\x7E\xA0-\xFF]/g, "");
const money = (p: number) => (p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (bps: number) => `${(bps / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;
const day = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "short", year: "numeric" });
export const pdfFileName = (number: string) => `${number.replace(/[\/\\:*?"<>|]+/g, "-")}.pdf`;

async function logo(pdf: PDFDocument): Promise<PDFImage | null> {
  try {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    return await pdf.embedPng(await readFile(join(process.cwd(), "public", "brand", "vishwaship-logo-on-dark.png")));
  } catch { return null; }
}

type Vish = Pick<Company, "legalName" | "gstin" | "address" | "email"> & Partial<Company>;

export async function documentPdf(doc: DocRow, current: Vish, o: { draft?: boolean } = {}): Promise<Uint8Array> {
  // an external document is downloaded as the original file that was uploaded, never redrawn
  if (doc.source === "external" && doc.fileKey) return new Uint8Array(await (await import("@/server/storage")).getPrivate(doc.fileKey));
  const vishwaship: Vish = doc.issuer ? { ...current, ...(doc.issuer as Partial<Company>) } : current;
  // a franchise's own invoice / note to its customer: the franchise is the supplier on the document
  const franchise = !!doc.supplierName;
  const co: Partial<Company> & Vish = franchise ? { legalName: doc.supplierName!, gstin: doc.supplierGstin ?? "", address: doc.supplierAddress ?? "", email: "" } : vishwaship;
  const t = doc.tax;
  const supGstin = t.supplierGstin ?? co.gstin ?? "";
  const supState = doc.supplierState ?? (supGstin ? supGstin.slice(0, 2) : co.stateCode) ?? null;
  const pos = t.placeOfSupply;
  const intra = t.cgstPaise + t.sgstPaise + t.utgstPaise > 0 || (!t.igstPaise && !!supState && supState === pos);
  const half = t.utgstPaise > 0 ? "UTGST" : "SGST";

  const pdf = await PDFDocument.create();
  const name = (franchise ? co.legalName : businessName(co as Company)) || "Vishwaship";
  pdf.setTitle(`${TITLE[doc.kind] ?? "Document"} ${doc.number}`); pdf.setAuthor(name); pdf.setCreationDate(doc.docDate);
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const img = franchise ? null : await logo(pdf);
  const W = 595.28, H = 841.89, M = 36;
  let page: PDFPage = pdf.addPage([W, H]), y = H - M;
  const navy = rgb(0.04, 0.17, 0.42), ink = rgb(0.07, 0.1, 0.18), mut = rgb(0.36, 0.4, 0.47), orange = rgb(0.91, 0.35, 0.05), line = rgb(0.86, 0.89, 0.93), soft = rgb(0.96, 0.97, 0.99);
  const text = (s: unknown, x: number, size = 9, f: PDFFont = font, color = ink) => page.drawText(latin(s).replace(/\n/g, " "), { x, y, size, font: f, color });
  const right = (s: unknown, xr: number, size = 9, f: PDFFont = font, color = ink) => { const v = latin(s); page.drawText(v, { x: xr - f.widthOfTextAtSize(v, size), y, size, font: f, color }); };
  const wrap = (s: unknown, width: number, size = 9, f: PDFFont = font) => {
    const out: string[] = [];
    for (const para of latin(s).split(/\n/)) {
      let cur = "";
      for (const w of para.split(/\s+/).filter(Boolean)) { const v = cur ? `${cur} ${w}` : w; if (f.widthOfTextAtSize(v, size) > width && cur) { out.push(cur); cur = w; } else cur = v; }
      out.push(cur);
    }
    return out.length ? out : [""];
  };
  const rule = (c = line, th = 0.7) => page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: th, color: c });
  const newPage = () => { page = pdf.addPage([W, H]); y = H - M; text(`${TITLE[doc.kind]} ${doc.number} (continued)`, M, 8, font, mut); y -= 16; };
  const need = (h: number) => { if (y - h < M + 24) newPage(); };

  // ---- navy band: logo (left), title (right), orange stripe under it ----
  const bandH = 74;
  page.drawRectangle({ x: 0, y: H - bandH, width: W, height: bandH, color: navy });
  page.drawRectangle({ x: 0, y: H - bandH - 4, width: W, height: 4, color: orange });
  if (img) { const h = 92, w = (img.width / img.height) * h; page.drawImage(img, { x: M - w * 0.045, y: H - bandH / 2 - h / 2, width: w, height: h }); }
  else { y = H - bandH / 2 - 6; text(co.legalName || "Vishwaship", M, 16, bold, rgb(1, 1, 1)); }
  y = H - 34; right(TITLE[doc.kind] ?? doc.kind, W - M, 20, bold, rgb(1, 1, 1));
  { const lbl = doc.kind === "invoice" ? "ORIGINAL FOR RECIPIENT" : "UNDER SECTION 34, CGST ACT", w = bold.widthOfTextAtSize(lbl, 7) + 14;
    page.drawRectangle({ x: W - M - w, y: H - 56, width: w, height: 13, color: orange }); y = H - 52; right(lbl, W - M - 7, 7, bold, rgb(1, 1, 1)); }

  if (o.draft) { y = H - 70; right("DRAFT - NOT A TAX INVOICE", W - M, 9, bold, rgb(1, 1, 1)); }

  // ---- supplier (left) and its GST ids (right) ----
  y = H - bandH - 24;
  const top = y;
  text(name, M, 14, bold, navy);
  if (!franchise && legalNameLine(co as Company)) { y -= 11; text(legalNameLine(co as Company), M, 8, font, mut); }
  y -= 13;
  for (const l of wrap(co.address, 300, 8.5).slice(0, 5)) { text(l, M, 8.5); y -= 11; }
  const contact = [co.phone, co.email, co.website].filter(Boolean).join("  |  ");
  if (contact) { text(contact, M, 8, font, mut); y -= 11; }
  const leftY = y;
  const ids: Array<[string, string]> = [["GSTIN", supGstin || "not set"]];
  if (co.pan || supGstin) ids.push(["PAN", co.pan || supGstin.slice(2, 12)]);
  if (supState) ids.push(["STATE", `${stateName(supState)} (${supState})`]);
  const ix = W - M - 190; y = top + 8;
  for (const [k, v] of ids) {
    page.drawRectangle({ x: ix, y: y - 14, width: 190, height: 15, color: rgb(1, 0.965, 0.94) });
    page.drawRectangle({ x: ix, y: y - 14, width: 2.5, height: 15, color: orange });
    y -= 10; text(k, ix + 8, 6.5, bold, mut); right(v, W - M - 6, 8.5, bold, navy); y -= 8;
  }
  y = Math.min(y, leftY) - 4; rule(); y -= 4;

  // ---- meta strip ----
  const meta: Array<[string, string]> = [
    [doc.kind === "invoice" ? "Invoice no." : "Note no.", doc.number], ["Date", day(doc.docDate)],
    ["Place of supply", pos ? `${stateName(pos)} (${pos})` : "-"], ["Reverse charge", "No"],
  ];
  if (doc.periodFrom && doc.periodTo) meta.push(["Service period", `${day(doc.periodFrom)} - ${day(doc.periodTo)}`]);
  if (doc.kind !== "invoice" && doc.originalNumber) meta.push(["Against invoice", doc.originalNumber]);
  const cw = (W - 2 * M) / Math.min(meta.length, 4);
  for (let r = 0; r < meta.length; r += 4) {
    page.drawRectangle({ x: M, y: y - 26, width: W - 2 * M, height: 26, color: soft });
    meta.slice(r, r + 4).forEach(([k, v], i) => { const x = M + 6 + i * cw; y -= 9; text(k.toUpperCase(), x, 6.5, bold, mut); y -= 10; text(v, x, 8.5, bold); y += 19; });
    y -= 28;
  }
  y -= 6;

  // ---- parties ----
  const colW = (W - 2 * M - 14) / 2, xR = M + colW + 14;
  const left: Array<[string, PDFFont, number]> = [["BILL TO", bold, 6.5], [t.recipientName ?? "-", bold, 10]];
  if (doc.merchantId) left.push([`Merchant ID: ${doc.merchantId}`, bold, 8]);
  for (const l of wrap(t.recipientAddress ?? "", colW - 12, 8)) left.push([l, font, 8]);
  left.push([`GSTIN: ${t.recipientGstin ?? "Unregistered"}`, bold, 8]);
  if (t.recipientState) left.push([`State: ${stateName(t.recipientState)} (${t.recipientState})`, font, 8]);
  const rightC: Array<[string, PDFFont, number]> = [["SUPPLY", bold, 6.5], [`SAC: ${t.sac}`, font, 8],
    [`Tax: ${intra ? `CGST + ${half} (same state)` : "IGST (inter-state)"}`, font, 8], [`GST period: ${t.taxPeriod}`, font, 8]];
  if (doc.reason) for (const l of wrap(`Reason: ${doc.reason}`, colW - 12, 8)) rightC.push([l, font, 8]);
  if (t.derived) for (const l of wrap("GST split worked out from current company and customer details (issued before GST snapshots).", colW - 12, 7)) rightC.push([l, font, 7]);
  const boxH = Math.max(left.length, rightC.length) * 11 + 10;
  page.drawRectangle({ x: M, y: y - boxH, width: colW, height: boxH, borderColor: line, borderWidth: 0.8 });
  page.drawRectangle({ x: xR, y: y - boxH, width: colW, height: boxH, borderColor: line, borderWidth: 0.8 });
  const y0 = y - 4;
  left.forEach(([s, f, z], i) => { y = y0 - 9 - i * 11; text(s, M + 6, z, f, z < 7 ? orange : ink); });
  rightC.forEach(([s, f, z], i) => { y = y0 - 9 - i * 11; text(s, xR + 6, z, f, z < 7 ? orange : ink); });
  y = y0 - boxH - 14;

  // ---- lines ----
  // intra: #, description, SAC, taxable, CGST, SGST, amount · inter: #, description, SAC, taxable, rate, IGST, amount
  const X = { n: M + 4, d: M + 22, sac: M + 262, tx: M + 360, a: M + 410, b: M + 465, amt: W - M - 4 };
  const header = () => {
    page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 18, color: navy });
    const w = rgb(1, 1, 1);
    text("#", X.n, 8, bold, w); text("Description", X.d, 8, bold, w); text("SAC", X.sac, 8, bold, w); right("Taxable", X.tx, 8, bold, w);
    if (intra) { right("CGST", X.a, 8, bold, w); right(half, X.b, 8, bold, w); } else { right("Rate", X.a, 8, bold, w); right("IGST", X.b, 8, bold, w); }
    right("Amount", X.amt, 8, bold, w); y -= 20;
  };
  header();
  const raw = (doc.lines as DocLine[] | null) ?? [];
  const lines = splitLines(raw.length ? raw : [{ description: doc.reason ?? TITLE[doc.kind], ref: doc.refId, taxablePaise: doc.taxablePaise, gstPaise: doc.gstPaise } as DocLine], { supplierState: supState, pos, rateBps: doc.rateBps });
  // a tax invoice: one entry per service (all AWBs in one, AWB-wise details in the annexure); notes keep their lines
  const secs = sections(lines);
  const awbCount = secs.filter((x) => x.service === "shipping").reduce((n, x) => n + x.awbs, 0);
  const rows = doc.kind === "invoice"
    ? secs.map((x) => ({ ...x, description: x.title, sub: x.service === "shipping" ? `${x.awbs} AWB${x.awbs === 1 ? "" : "s"} - ${x.note}` : `${x.items} item${x.items === 1 ? "" : "s"} - ${x.note}`, strong: true }))
    : lines.map((l) => ({ ...l, sub: l.awb ? `AWB ${l.awb}` : l.ref ?? "", strong: false }));
  rows.forEach((l, i) => {
    const desc = wrap(l.description, X.sac - X.d - 8, 8.5, l.strong ? bold : font);
    const sub = l.sub ? wrap(l.sub, X.sac - X.d - 8, 7) : [];
    const h = desc.length * 10 + sub.length * 9 + 6;
    if (y - h < M + 34) { newPage(); header(); }
    text(i + 1, X.n, 8); text(l.sac ?? t.sac, X.sac, 8); right(money(l.taxablePaise), X.tx, 8);
    if (intra) { right(money(l.cgstPaise), X.a, 8); right(money(l.sgstPaise + l.utgstPaise), X.b, 8); } else { right(pct(l.rate), X.a, 8); right(money(l.igstPaise), X.b, 8); }
    right(money(l.taxablePaise + l.gstPaise), X.amt, 8);
    desc.forEach((d, k) => { text(d, X.d, 8.5, l.strong ? bold : font, l.strong ? navy : ink); if (k < desc.length - 1) y -= 10; });
    for (const x of sub) { y -= 9; text(x, X.d, 7, font, mut); }
    y -= 6; rule(); y -= 10;
  });
  need(20);
  page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 18, color: soft });
  text("Total", X.d, 8.5, bold); right(money(doc.taxablePaise), X.tx, 8.5, bold);
  if (intra) { right(money(t.cgstPaise), X.a, 8.5, bold); right(money(t.sgstPaise + t.utgstPaise), X.b, 8.5, bold); } else right(money(t.igstPaise), X.b, 8.5, bold);
  right(money(doc.totalPaise), X.amt, 8.5, bold); y -= 26;
  if (doc.kind === "invoice" && awbCount > 0) {
    const app = (process.env.APP_URL ?? "https://vishwaship.in").replace(/\/+$/, "");
    need(30);
    page.drawRectangle({ x: M, y: y - 14, width: W - 2 * M, height: 26, color: rgb(1, 0.965, 0.94), borderColor: orange, borderWidth: 0.8 });
    text(`AWB-wise billing details of all ${awbCount} AWBs (charges, taxable value, CGST / SGST / IGST, amount debited):`, M + 8, 7.5, bold, navy); y -= 10;
    text(`Billing > Invoices > Download AWB details, or ${app}/api/portal/billing/gst/document/${doc.id}/awb`, M + 8, 7.5, font, orange); y -= 22;
  }

  // ---- totals (right) + amount in words, bank (left) ----
  const rates = [...new Set(lines.map((l) => l.rateBps ?? doc.rateBps).filter((r): r is number => r != null))];
  const one = rates.length === 1 ? rates[0] : null;
  const tots: Array<[string, number]> = [["Taxable value", doc.taxablePaise]];
  if (intra) { tots.push([`CGST${one != null ? ` @ ${pct(one / 2)}` : ""}`, t.cgstPaise], [`${half}${one != null ? ` @ ${pct(one / 2)}` : ""}`, t.sgstPaise + t.utgstPaise]); }
  else tots.push([`IGST${one != null ? ` @ ${pct(one)}` : ""}`, t.igstPaise]);
  const words = wrap(rupeesInWords(doc.totalPaise), 290, 8.5, bold);
  const bank = !franchise && co.bankAccountNo ? co : null;
  const bankLines = bank ? [bank.bankAccountName || name, [bank.bankName, bank.bankBranch].filter(Boolean).join(", "), `A/c no. ${bank.bankAccountNo}${bank.bankIfsc ? `   IFSC ${bank.bankIfsc}` : ""}`, bank.upiId ? `UPI ${bank.upiId}` : ""].filter(Boolean) as string[] : [];
  need(Math.max(tots.length * 14 + 22, 80 + words.length * 11 + (bankLines.length ? 18 + bankLines.length * 10 : 0)));
  const yS = y, tx0 = 360;
  tots.forEach(([k, v]) => { text(k, tx0, 9); right(`Rs. ${money(v)}`, W - M, 9); y -= 14; });
  y -= 6;
  page.drawRectangle({ x: tx0 - 6, y: y - 6, width: W - M - tx0 + 6, height: 20, color: navy });
  text(doc.kind === "invoice" ? "Invoice total" : "Note total", tx0, 10, bold, rgb(1, 1, 1)); right(`Rs. ${money(doc.totalPaise)}`, W - M - 2, 10, bold, rgb(1, 1, 1));
  const yT = y - 16;
  y = yS; text("AMOUNT IN WORDS", M, 6.5, bold, orange); y -= 11;
  for (const w of words) { text(w, M, 8.5, bold); y -= 11; }
  const st = doc.settlement as { walletPaise?: number; codPaise?: number; duePaise?: number } | null;
  if (st) {
    const parts = [st.walletPaise ? `Paid from prepaid wallet Rs. ${money(st.walletPaise)}` : "", st.codPaise ? `Adjusted from COD payout Rs. ${money(st.codPaise)}` : "", st.duePaise ? `Balance due Rs. ${money(st.duePaise)}` : "Balance due Rs. 0.00"].filter(Boolean);
    y -= 4; text("PAYMENT STATUS", M, 6.5, bold, orange); y -= 11; for (const w of wrap(parts.join("  |  "), 300, 8)) { text(w, M, 8); y -= 10; }
  }
  if (doc.irn) { y -= 4; text("IRN (Invoice Registration Portal)", M, 6.5, bold, orange); y -= 11; for (const w of [doc.irn.slice(0, 64), `Ack no. ${doc.irnAckNo ?? "-"}${doc.irnAckAt ? `, ${day(doc.irnAckAt)}` : ""}`]) { text(w, M, 7); y -= 9; } }
  if (bankLines.length) { y -= 6; text("BANK DETAILS", M, 6.5, bold, orange); y -= 11; for (const b of bankLines) { text(b, M, 8); y -= 10; } }
  y = Math.min(y, yT) - 10; rule(); y -= 14;

  // ---- terms (left) + signature (right) ----
  const terms = franchise ? [] : termsList(co.terms ?? "");
  const tl: string[] = [];
  terms.forEach((x, i) => wrap(`${i + 1}. ${x}`, 300, 7.5).forEach((w, k) => tl.push(k ? `    ${w}` : w)));
  need(Math.max(70, 14 + tl.length * 9.5));
  const yF = y;
  if (tl.length) { text("TERMS & CONDITIONS", M, 6.5, bold, orange); y -= 11; for (const l of tl) { text(l, M, 7.5, font, rgb(0.2, 0.25, 0.35)); y -= 9.5; } }
  const yE = y;
  y = yF; right(`For ${name}`, W - M, 9, bold); y -= 46;
  page.drawLine({ start: { x: W - M - 150, y: y + 10 }, end: { x: W - M, y: y + 10 }, thickness: 0.6, color: mut });
  right(franchise ? "Authorised Signatory" : co.signatory || "Authorised Signatory", W - M, 8.5);
  y = Math.min(yE, y) - 16;
  need(12);
  const note = `This is a computer-generated ${(TITLE[doc.kind] ?? "document").toLowerCase()} and does not need a physical signature.`;
  page.drawText(latin(note), { x: (W - font.widthOfTextAtSize(latin(note), 7)) / 2, y, size: 7, font, color: mut });

  // footer band on every page (with page numbers when there is more than one)
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    p.drawRectangle({ x: 0, y: 0, width: W, height: 22, color: navy });
    p.drawRectangle({ x: 0, y: 22, width: W, height: 2.5, color: orange });
    const l = latin(franchise ? co.legalName : "Thank you for shipping with Vishwaship"), r = latin([co.website, co.email].filter(Boolean).join("   |   ") + (pages.length > 1 ? `   |   Page ${i + 1} of ${pages.length}` : ""));
    p.drawText(l, { x: M, y: 8, size: 7.5, font: bold, color: rgb(1, 1, 1) });
    p.drawText(r, { x: W - M - font.widthOfTextAtSize(r, 7.5), y: 8, size: 7.5, font, color: rgb(1, 1, 1) });
  });
  return pdf.save();
}
