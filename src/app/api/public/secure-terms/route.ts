import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import { OPERATOR } from "@/lib/company";
import { SECURE_TERMS_DOC, SECURE_TERMS_VERSION } from "@/lib/secure";

/**
 * GET /api/public/secure-terms — Vishwaship Secure (Carrier's Risk) terms & conditions as a PDF (owner 2026-12-14).
 * Shown in the pop-up a customer accepts before a Secure booking. Built from the same text as the pop-up.
 */
export const dynamic = "force-static";

// the standard PDF fonts have no ₹ sign
const plain = (t: string) => t.replace(/₹/g, "Rs. ").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[—–]/g, "-").replace(/→/g, ">").replace(/[^\x20-\x7E]/g, "");

export async function GET() {
  const pdf = await PDFDocument.create();
  pdf.setTitle("Vishwaship Secure (Carrier's Risk) - Terms & Conditions");
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595, H = 842, M = 50, width = W - 2 * M;
  let page = pdf.addPage([W, H]), y = H - M;
  const need = (h: number) => { if (y - h < M) { page = pdf.addPage([W, H]); y = H - M; } };
  const wrap = (t: string, f: typeof font, size: number, w: number) => {
    const out: string[] = []; let line = "";
    for (const word of t.split(" ")) { const next = line ? `${line} ${word}` : word; if (f.widthOfTextAtSize(next, size) > w && line) { out.push(line); line = word; } else line = next; }
    if (line) out.push(line); return out;
  };
  const text = (t: string, o: { f?: typeof font; size?: number; indent?: number; color?: [number, number, number]; gap?: number } = {}) => {
    const f = o.f ?? font, size = o.size ?? 10, ind = o.indent ?? 0;
    for (const l of wrap(plain(t), f, size, width - ind)) { need(size + 4); page.drawText(l, { x: M + ind, y: y - size, size, font: f, color: rgb(...(o.color ?? [0.1, 0.1, 0.12])) }); y -= size + 4; }
    y -= o.gap ?? 0;
  };
  text("Vishwaship Secure (Carrier's Risk)", { f: bold, size: 18, color: [0.08, 0.5, 0.24] });
  text("Terms & Conditions - B2B shipment protection", { f: bold, size: 12, gap: 2 });
  text(`Version ${SECURE_TERMS_VERSION} - Vishwaship, Haridwar, Uttarakhand - vishwaship.in`, { size: 9, color: [0.4, 0.4, 0.45] });
  text(`Managed by ${OPERATOR.name} - GSTIN ${OPERATOR.gstin}`, { size: 9, color: [0.4, 0.4, 0.45], gap: 10 });
  for (const s of SECURE_TERMS_DOC) {
    need(30); y -= 4;
    text(s.h, { f: bold, size: 12, color: [0.08, 0.5, 0.24], gap: 2 });
    for (const it of s.items) {
      need(14); page.drawText("-", { x: M + 4, y: y - 10, size: 10, font });
      text(it, { indent: 16, gap: 2 });
    }
  }
  y -= 8;
  text("By choosing Vishwaship Secure on an order and clicking \"I accept\", the customer agrees to these terms. The acceptance (version, date, time and user) is recorded on the order.", { size: 9, color: [0.4, 0.4, 0.45] });
  const bytes = await pdf.save();
  return new Response(Buffer.from(bytes), { headers: { "content-type": "application/pdf", "content-disposition": `inline; filename="Vishwaship-Secure-Terms-${SECURE_TERMS_VERSION}.pdf"`, "cache-control": "public, max-age=3600" } });
}
