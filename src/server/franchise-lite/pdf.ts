import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { rupeesInWords } from "@/lib/company";
import { type LiteReceiptData, type LiteSeller, printText, receiptTax } from "@/lib/franchise-lite";
import { gstinState, stateCodeOf, stateName } from "@/lib/gst";

const money = (p: number) => (p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const pct = (bps: number) => `${(bps / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}%`;

/**
 * The account's own bill to its customer (Franchise Lite). Only the amount the customer pays is on it: our price, the
 * margin and the name Vishwaship never appear. A seller with a GSTIN gives a tax invoice, one without a plain receipt.
 */
export async function receiptPdf(number: string, d: LiteReceiptData, seller: LiteSeller): Promise<Uint8Array> {
  const t = receiptTax(d, seller);
  const title = t.registered ? "TAX INVOICE" : "RECEIPT";
  const pdf = await PDFDocument.create();
  pdf.setTitle(`${title} ${number}`); pdf.setAuthor(seller.name); pdf.setProducer(""); pdf.setCreator("");
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 40, page = pdf.addPage([W, H]);
  const navy = rgb(0.02, 0.11, 0.27), ink = rgb(0.07, 0.1, 0.18), mut = rgb(0.36, 0.4, 0.47), line = rgb(0.84, 0.87, 0.92), soft = rgb(0.955, 0.965, 0.985), white = rgb(1, 1, 1);
  const clean = (s: string) => printText(s).replace(/[^\n\x20-\x7E\xA0-\xFF]/g, "");
  let y = 0;
  const text = (s: string, x: number, size = 9, f: PDFFont = font, color = ink) => page.drawText(clean(s).replace(/\n/g, " "), { x, y, size, font: f, color });
  const right = (s: string, x: number, size = 9, f: PDFFont = font, color = ink) => { const v = clean(s); page.drawText(v, { x: x - f.widthOfTextAtSize(v, size), y, size, font: f, color }); };
  const wrap = (s: string, width: number, size = 9, f: PDFFont = font) => {
    const out: string[] = [];
    for (const para of clean(s).split("\n")) {
      let cur = "";
      for (let w of para.split(/\s+/).filter(Boolean)) {
        while (f.widthOfTextAtSize(w, size) > width) { // a long word without spaces is cut, never run off the page
          let n = w.length; while (n > 1 && f.widthOfTextAtSize(w.slice(0, n), size) > width) n--;
          if (cur) { out.push(cur); cur = ""; }
          out.push(w.slice(0, n)); w = w.slice(n);
        }
        const v = cur ? `${cur} ${w}` : w;
        if (cur && f.widthOfTextAtSize(v, size) > width) { out.push(cur); cur = w; } else cur = v;
      }
      if (cur) out.push(cur);
    }
    return out;
  };

  // head: seller on the left, title on the right
  page.drawRectangle({ x: 0, y: H - 8, width: W, height: 8, color: navy });
  y = H - 48; right(title, W - M, 18, bold, navy);
  for (const l of wrap(seller.name, 320, 15, bold)) { text(l, M, 15, bold, navy); y -= 18; }
  const from = gstinState(seller.gstin) ?? stateCodeOf(seller.state);
  for (const l of [...wrap(seller.address, 320), ...(seller.gstin ? [`GSTIN: ${seller.gstin}`] : []), ...(from ? [`State: ${stateName(from)} (${from})`] : []), ...wrap([seller.phone, seller.email].filter(Boolean).join("  |  "), 320)]) { text(l, M, 9, l.startsWith("GSTIN") ? bold : font, l.startsWith("GSTIN") ? ink : mut); y -= 12; }

  // number, date
  y -= 10; page.drawRectangle({ x: M, y: y - 22, width: W - 2 * M, height: 32, color: soft });
  const facts: Array<[string, string]> = [[t.registered ? "INVOICE NO." : "RECEIPT NO.", number], ["DATE", new Date(`${d.date}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", day: "2-digit", month: "short", year: "numeric" })], ["PAYMENT", d.payment],
    ...(t.registered ? [["PLACE OF SUPPLY", t.pos ? `${stateName(t.pos)} (${t.pos})` : "-"] as [string, string]] : [])];
  facts.forEach(([k, v], i) => { const x = M + 10 + i * 128; text(k, x, 6.5, bold, mut); y -= 13; text(wrap(v, 122, 9, bold)[0] ?? "", x, 9, bold); y += 13; });
  y -= 44;

  // customer
  text("BILL TO", M, 7, bold, mut); y -= 14;
  for (const l of wrap(d.name, 400, 12, bold)) { text(l, M, 12, bold); y -= 14; }
  for (const l of [...wrap(d.address, 400), ...(d.phone ? [`Phone: ${d.phone}`] : []), ...(d.gstin ? [`GSTIN: ${d.gstin}`] : [])]) { text(l, M, 9, l.startsWith("GSTIN") ? bold : font); y -= 12; }

  // the one line
  y -= 14; page.drawRectangle({ x: M, y: y - 7, width: W - 2 * M, height: 21, color: navy });
  text("Description", M + 8, 9, bold, white); if (t.registered) { text("SAC", 330, 9, bold, white); right("Taxable value", 460, 9, bold, white); } right("Amount (Rs.)", W - M - 8, 9, bold, white);
  y -= 23;
  const desc = wrap(d.description, t.registered ? 270 : 380);
  desc.forEach((l, i) => { text(l, M + 8); if (!i) { if (t.registered) { text(d.sac, 330); right(money(t.taxablePaise), 460); } right(money(t.registered ? t.taxablePaise : t.totalPaise), W - M - 8); } y -= 12; });
  y -= 4; page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.8, color: line }); y -= 20;

  // totals
  const x0 = 340;
  const tax: Array<[string, number]> = t.registered ? [["Taxable value", t.taxablePaise], ...(t.igstPaise || (!t.cgstPaise && t.gstPaise) ? [[`IGST @ ${pct(t.rateBps)}`, t.igstPaise] as [string, number]]
    : t.gstPaise ? [[`CGST @ ${pct(t.rateBps / 2)}`, t.cgstPaise], [`${t.utgstPaise ? "UTGST" : "SGST"} @ ${pct(t.rateBps / 2)}`, t.sgstPaise + t.utgstPaise]] as Array<[string, number]> : [["GST @ 0%", 0] as [string, number]])] : [];
  const yT = y;
  for (const [k, v] of tax) { text(k, x0); right(money(v), W - M - 8); y -= 15; }
  if (tax.length) y -= 8;
  page.drawRectangle({ x: x0 - 8, y: y - 9, width: W - M - x0 + 8, height: 24, color: navy });
  text(t.registered ? "Total (incl. GST)" : "Total", x0, 10.5, bold, white); right(`Rs. ${money(t.totalPaise)}`, W - M - 8, 10.5, bold, white);
  const yEnd = y - 24;
  y = yT; text("AMOUNT IN WORDS", M, 7, bold, mut); y -= 13;
  for (const l of wrap(rupeesInWords(t.totalPaise), 270, 9, bold)) { text(l, M, 9, bold); y -= 12; }
  y = Math.min(y, yEnd) - 12;

  for (const [h, body] of [["NOTE", d.note], ["TERMS", seller.terms]] as const) if (body) {
    text(h, M, 7, bold, mut); y -= 12;
    for (const l of wrap(body, 330, 8.5)) { if (y < 110) break; text(l, M, 8.5); y -= 11; }
    y -= 8;
  }
  y = Math.max(90, Math.min(y, yEnd - 50)); right(`For ${wrap(seller.name, 200, 9, bold)[0] ?? ""}`, W - M, 9, bold);
  y -= 34; right("Authorised signatory", W - M, 8, font, mut);
  y = 28; text(`This is a computer-generated ${t.registered ? "invoice" : "receipt"}.${t.registered ? " Tax is not payable under reverse charge." : ""}`, M, 7.5, font, mut);
  return pdf.save();
}
