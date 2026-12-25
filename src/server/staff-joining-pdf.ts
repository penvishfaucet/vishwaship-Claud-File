import "server-only";
import { PDFDocument, StandardFonts, rgb, type PDFFont } from "pdf-lib";
import { OPERATOR } from "@/lib/company";
import { agreementParts, JOINING_DECLARATION } from "@/lib/staff-joining";

export type StaffSignature = { number: string; signedAt: Date; name: string; employeeCode: string; login: string; mobile: string; ip: string; device: string; textSha256: string };
export const istTime = (d: Date) => `${d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true })} IST`;

/** The staff agreement on Vishwaship's letterhead, drawn from the exact text that is signed. Without `sig` it is a copy to read. */
export async function staffAgreementPdf(text: string, sig: StaffSignature | null): Promise<Buffer> {
  const pdf = await PDFDocument.create(), when = sig?.signedAt ?? new Date(0);
  pdf.setTitle(`Staff Agreement ${sig ? sig.number : "(not signed)"} - Vishwaship`); pdf.setAuthor(OPERATOR.name); pdf.setCreator("Vishwaship");
  pdf.setCreationDate(when); pdf.setModificationDate(when);
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const W = 595.28, H = 841.89, M = 48, navy = rgb(0.02, 0.11, 0.27), ink = rgb(0.1, 0.12, 0.17), mut = rgb(0.36, 0.4, 0.47), orange = rgb(0.9, 0.33, 0.05), soft = rgb(0.96, 0.97, 0.99), line = rgb(0.84, 0.87, 0.92), white = rgb(1, 1, 1);
  const clean = (s: string) => s.replace(/₹\s?/g, "Rs. ").replace(/[–—]/g, "-").replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[^\x20-\x7E]/g, "");
  let page = pdf.addPage([W, H]), y = H - M;
  const need = (h: number) => { if (y - h < M + 22) { page = pdf.addPage([W, H]); y = H - M; } };
  const wrap = (s: string, w: number, size: number, f: PDFFont) => {
    const out: string[] = []; let cur = "";
    for (let word of clean(s).split(/\s+/).filter(Boolean)) {
      // one very long word (an email, a hash) is cut so that it never runs off the page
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
  for (const l of wrap(OPERATOR.address, W - 2 * M, 8, font).slice(0, 1)) page.drawText(l, { x: M, y: H - 63, size: 8, font, color: white });
  y = H - 104;
  const p = agreementParts(text);
  para("Staff Agreement", { f: bold, size: 18, color: navy, gap: 4 });
  if (!sig) para("COPY TO READ - NOT SIGNED YET.", { f: bold, size: 10.5, color: orange, gap: 4 });
  if (sig) { table([["Agreement no.", sig.number], ["Signed on", istTime(sig.signedAt)]]); y -= 8; }
  p.intro.forEach((l) => para(l, { gap: 3 }));
  heading("APPOINTMENT TERMS"); table(p.terms); y -= 6;
  for (const s of p.sections) {
    heading(s.h);
    for (const t of s.items) {
      const m = /^(\d+\.\d+) (.*)$/.exec(t);
      if (m) { need(14); page.drawText(m[1], { x: M, y: y - 9.5, size: 9.5, font, color: mut }); para(m[2], { x: M + 28, gap: 2.5 }); } else para(t, { gap: 2.5 });
    }
  }
  if (sig) {
    need(290); // the declaration and the signing record stay together on one page
    heading("Signed electronically");
    para(`[x] ${JOINING_DECLARATION}`, { gap: 6 });
    table([["Staff Member", sig.name], ["Employee ID", sig.employeeCode], ["Login", [sig.login, sig.mobile].filter(Boolean).join("  |  ")], ["Date and time", istTime(sig.signedAt)], ["IP address", sig.ip], ["Device", sig.device], ["Agreement text SHA-256", sig.textSha256]]);
    y -= 8;
    para(`For the Company: issued by ${OPERATOR.name} (Proprietor: ${OPERATOR.proprietor}) through its platform.`, { size: 9, gap: 2 });
    para("Signed electronically by the Staff Member from their own login. No physical signature is required (section 10A, Information Technology Act, 2000).", { size: 9, color: mut });
  }
  const pages = pdf.getPages();
  pages.forEach((g, i) => {
    g.drawLine({ start: { x: M, y: 38 }, end: { x: W - M, y: 38 }, thickness: 0.6, color: line });
    g.drawText(`${sig ? sig.number : "NOT SIGNED YET"}  |  Staff Agreement  |  Confidential`, { x: M, y: 26, size: 7.5, font, color: mut });
    const t = `Page ${i + 1} of ${pages.length}`; g.drawText(t, { x: W - M - font.widthOfTextAtSize(t, 7.5), y: 26, size: 7.5, font, color: mut });
  });
  return Buffer.from(await pdf.save());
}
