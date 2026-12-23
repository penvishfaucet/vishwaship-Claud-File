import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont, type PDFPage } from "pdf-lib";
import { AGREEMENT_SECTIONS, AGREEMENT_SUBTITLE, AGREEMENT_TITLE, AGREEMENT_VERSION, DECLARATIONS, type Party, partyRows } from "@/lib/client-agreement";
import { OPERATOR } from "@/lib/company";

export type Signature = {
  number: string; signedAt: Date; name: string; accountId: string; accountEmail: string; accountMobile: string;
  kycStatus: string; ip: string; device: string; textSha256: string;
};
export const istTime = (d: Date) => `${d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true })} IST`;

/** The agreement as a PDF: details, every clause, declarations and the signing record. Without `sig` it is a sample, or with `toRead` the client's own copy to read before accepting. */
export async function agreementPdf(party: Party, sig: Signature | null, toRead = false): Promise<Buffer> {
  const pdf = await PDFDocument.create();
  const when = sig?.signedAt ?? new Date(0);
  pdf.setTitle(`${AGREEMENT_TITLE}${sig ? ` ${sig.number}` : toRead ? " (not accepted yet)" : " (sample)"} - Vishwaship`); pdf.setAuthor(OPERATOR.name); pdf.setCreator("Vishwaship");
  pdf.setCreationDate(when); pdf.setModificationDate(when);
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 48, navy = rgb(0.02, 0.11, 0.27), ink = rgb(0.1, 0.12, 0.17), mut = rgb(0.36, 0.4, 0.47), orange = rgb(0.9, 0.33, 0.05), soft = rgb(0.96, 0.97, 0.99), line = rgb(0.84, 0.87, 0.92), white = rgb(1, 1, 1);
  const clean = (s: string) => s.replace(/₹\s?/g, "Rs. ").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7E]/g, "");
  let page: PDFPage = pdf.addPage([W, H]), y = H - M;
  const need = (h: number) => { if (y - h < M + 22) { page = pdf.addPage([W, H]); y = H - M; } };
  const wrap = (s: string, w: number, size: number, f: PDFFont) => {
    const out: string[] = []; let cur = "";
    for (let word of clean(s).split(/\s+/).filter(Boolean)) {
      // one very long word (an email, a hash): cut it so that it never runs off the page
      while (f.widthOfTextAtSize(word, size) > w) { let n = word.length; while (f.widthOfTextAtSize(word.slice(0, n), size) > w) n--; if (cur) { out.push(cur); cur = ""; } out.push(word.slice(0, n)); word = word.slice(n); }
      const next = cur ? `${cur} ${word}` : word;
      if (cur && f.widthOfTextAtSize(next, size) > w) { out.push(cur); cur = word; } else cur = next;
    }
    if (cur) out.push(cur); return out;
  };
  const para = (s: string, o: { x?: number; size?: number; f?: PDFFont; color?: typeof ink; gap?: number } = {}) => {
    const x = o.x ?? M, size = o.size ?? 9.5, f = o.f ?? font;
    for (const l of wrap(s, W - M - x, size, f)) { need(size + 4); y -= size; page.drawText(l, { x, y, size, font: f, color: o.color ?? ink }); y -= 3.6; }
    y -= o.gap ?? 0;
  };
  const heading = (s: string) => { need(48); y -= 8; para(s, { f: bold, size: 11, color: navy, gap: 2 }); };
  const item = (n: string, s: string) => { need(14); page.drawText(n, { x: M, y: y - 9.5, size: 9.5, font, color: mut }); para(s, { x: M + 22, gap: 2.5 }); };
  const table = (rows: Array<[string, string]>) => {
    for (const [k, v] of rows) {
      const ls = wrap(v, W - 2 * M - 158, 9, font), h = Math.max(1, ls.length) * 12 + 6;
      need(h);
      page.drawRectangle({ x: M, y: y - h, width: 146, height: h, color: soft }); page.drawRectangle({ x: M, y: y - h, width: W - 2 * M, height: h, borderColor: line, borderWidth: 0.6 });
      page.drawText(clean(k), { x: M + 6, y: y - 12, size: 8.5, font: bold, color: navy });
      ls.forEach((l, i) => page.drawText(l, { x: M + 152, y: y - 12 - i * 12, size: 9, font, color: ink }));
      y -= h;
    }
  };

  page.drawRectangle({ x: 0, y: H - 78, width: W, height: 78, color: navy }); page.drawRectangle({ x: 0, y: H - 82, width: W, height: 4, color: orange });
  page.drawText(clean(OPERATOR.name), { x: M, y: H - 34, size: 14, font: bold, color: white });
  page.drawText(`GSTIN ${OPERATOR.gstin}  |  Proprietor: ${clean(OPERATOR.proprietor)}`, { x: M, y: H - 50, size: 8.5, font, color: white });
  y = H - 60; for (const l of wrap(OPERATOR.address, W - 2 * M, 8, font).slice(0, 1)) page.drawText(l, { x: M, y: H - 63, size: 8, font, color: white });
  y = H - 104;
  para(AGREEMENT_TITLE, { f: bold, size: 18, color: navy }); para(AGREEMENT_SUBTITLE, { size: 10.5, color: mut, gap: 4 });
  if (!sig) para(toRead ? "COPY TO READ - NOT ACCEPTED YET." : "SAMPLE - NOT SIGNED. The client details below are only an example.", { f: bold, size: 10.5, color: orange, gap: 4 });
  table([["Agreement no.", sig?.number ?? "Given when signed"], ["Date", sig ? istTime(sig.signedAt) : "Date of signing"], ["Version", AGREEMENT_VERSION], ...partyRows(party)]);
  y -= 6;
  for (const s of AGREEMENT_SECTIONS) { heading(s.h); s.items.forEach((t, i) => item(`${i + 1}.`, t)); }
  // the declarations and the signing record stay together on one page
  if (sig) need(450);
  heading("Acceptance by the Client");
  DECLARATIONS.forEach((d) => item(sig ? "[x]" : "[ ]", d));

  if (sig) {
    heading("Signed electronically");
    table([
      ["For the Client", `${party.legalName}`], ["Accepted by", `${sig.name}`], ["Date and time", istTime(sig.signedAt)],
      ...(party.merchantId ? [["Merchant ID", party.merchantId] as [string, string]] : []), ["Vishwaship account", sig.accountId], ["Account login", [sig.accountEmail, sig.accountMobile].filter(Boolean).join("  |  ") || "-"], ["KYC when signed", sig.kycStatus],
      ["IP address", sig.ip], ["Device", sig.device], ["Agreement text SHA-256", sig.textSha256],
    ]);
    y -= 8;
    para(`For Vishwaship: issued by ${OPERATOR.name} (Proprietor: ${OPERATOR.proprietor}) through its platform.`, { size: 9, gap: 2 });
    para("Accepted electronically by the Client from its logged-in account. No physical signature is required (section 10A, Information Technology Act, 2000).", { size: 9, color: mut });
  }
  const pages = pdf.getPages();
  pages.forEach((p, i) => {
    p.drawLine({ start: { x: M, y: 38 }, end: { x: W - M, y: 38 }, thickness: 0.6, color: line });
    p.drawText(clean(`${sig ? sig.number : toRead ? "NOT ACCEPTED YET" : "SAMPLE"}  |  ${AGREEMENT_TITLE}  |  Version ${AGREEMENT_VERSION}`), { x: M, y: 26, size: 7.5, font, color: mut });
    const t = `Page ${i + 1} of ${pages.length}`; p.drawText(t, { x: W - M - font.widthOfTextAtSize(t, 7.5), y: 26, size: 7.5, font, color: mut });
  });
  return Buffer.from(await pdf.save());
}

export const SAMPLE_PARTY: Party = {
  merchantId: "123456", legalName: "Example Traders", tradeName: "Example Store", gstin: "", address: "Shop 1, Main Market, Haridwar, Uttarakhand - 249401",
  signatoryName: "Example Name", mobile: "9800000000", email: "owner@example.com",
};
export const pdfResponse = (pdf: Buffer, name: string, download: boolean) => new Response(new Uint8Array(pdf), { headers: {
  "content-type": "application/pdf", "content-disposition": `${download ? "attachment" : "inline"}; filename="${name}.pdf"`, "cache-control": "no-store", "x-content-type-options": "nosniff" } });
