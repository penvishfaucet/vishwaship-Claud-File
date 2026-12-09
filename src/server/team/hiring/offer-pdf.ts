import "server-only";
import { PDFDocument, StandardFonts, rgb } from "pdf-lib";

/** Plain A4 letter from already-rendered template text. Standard fonts cannot draw "₹", so amounts are written "Rs.". */
export async function renderLetterPdf(a: { title: string; body: string; footer: string }): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(a.title); pdf.setCreator("Vishwaship internal portal");
  // fixed dates so the same approved terms always give the same bytes (and the same hash)
  pdf.setCreationDate(new Date(0)); pdf.setModificationDate(new Date(0));
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 56, size = 10.5, lead = 15;
  const clean = (s: string) => s.replace(/₹\s?/g, "Rs. ").replace(/[^\x09\x0A\x20-\x7E\xA0-\xFF]/g, "");
  let page = pdf.addPage([W, H]); let y = H - M;
  const newPage = () => { page = pdf.addPage([W, H]); y = H - M; };
  page.drawText("VISHWASHIP TECHNOLOGY SOLUTIONS", { x: M, y, size: 13, font: bold, color: rgb(0.02, 0.11, 0.27) }); y -= 8;
  page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 1.2, color: rgb(1, 0.4, 0.1) }); y -= 26;
  for (const para of clean(a.body).split("\n")) {
    const words = para.split(/\s+/).filter(Boolean);
    if (!words.length) { y -= lead * 0.6; continue; }
    const f = /^DRAFT/.test(para) ? bold : font;
    let line = "";
    const flush = () => { if (y < M + 30) newPage(); page.drawText(line, { x: M, y, size, font: f, color: rgb(0.1, 0.1, 0.15) }); y -= lead; line = ""; };
    for (const w of words) {
      const next = line ? `${line} ${w}` : w;
      if (f.widthOfTextAtSize(next, size) > W - 2 * M && line) { flush(); line = w; } else line = next;
    }
    if (line) flush();
  }
  for (const p of pdf.getPages()) p.drawText(clean(a.footer), { x: M, y: 30, size: 8, font, color: rgb(0.4, 0.45, 0.55) });
  return Buffer.from(await pdf.save({ useObjectStreams: false }));
}
