import { drawBackdrop } from "@/server/rate-chart-backdrop";
import "server-only";
import { PDFDocument, type PDFFont, type PDFImage, type PDFPage, StandardFonts, rgb } from "pdf-lib";
import { type LabelLogo, VISHWASHIP_LOGO } from "@/server/labels/logos.generated";

/**
 * Printable Rate Chart PDF (A4 landscape): Vishwaship header, who it is prepared for, the zone legend, then one
 * table per section (Forward, RTO, Forward + RTO, Flat … or a zone-wise matrix), courier logos, page numbers.
 * Standard PDF fonts cannot draw "₹" or Hindi, so amounts print as plain rupees under an "Rs." heading.
 */
export interface ChartCell { v: number | null; sub?: string }
export interface ChartRow {
  /** First row of a courier block: its name (and logo). Following rows of the same courier leave it out. */
  group?: { name: string; sub?: string; logo?: LabelLogo | null };
  label: string;
  cells: ChartCell[];
  /** Right-most column (COD charges), shown on the first row of a group. */
  tail?: string;
}
export interface ChartSection {
  title: string; note: string;
  columns: Array<{ head: string; sub?: string }>;
  firstLabel: string; grouped: boolean; tailLabel?: string;
  rows: ChartRow[];
  accent?: "navy" | "orange" | "teal" | "purple";
  /** Show figures to the paisa (internal cost sheet) instead of rounded up to the rupee. */
  exact?: boolean;
}
export interface ChartModel {
  title: string; preparedFor: string; facts: string[];
  zones: Array<{ code: string; label: string }>;
  sections: ChartSection[];
  notes: string[];
  generatedAt: Date;
  /** Add the feature pages (WhatsApp COD confirmation, NDR AI calling, own store, P&L …) at the end. */
  showcase?: boolean;
}

const C = {
  ink: rgb(0.02, 0.11, 0.27), mut: rgb(0.36, 0.41, 0.5), line: rgb(0.85, 0.88, 0.93), soft: rgb(0.96, 0.97, 0.99),
  band: rgb(0.93, 0.95, 0.98), white: rgb(1, 1, 1), orange: rgb(0.99, 0.4, 0.09), orangeSoft: rgb(1, 0.95, 0.91),
  navy: rgb(0.02, 0.11, 0.27), teal: rgb(0.05, 0.55, 0.5), purple: rgb(0.42, 0.27, 0.72),
};
const ZONE_DOT = [rgb(0.05, 0.6, 0.53), rgb(0.15, 0.45, 0.85), rgb(0.42, 0.27, 0.72), rgb(0.99, 0.4, 0.09), rgb(0.85, 0.2, 0.25)];
export const latin = (s: unknown) => String(s ?? "").replace(/₹/g, "Rs.").replace(/[—–]/g, "-").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/[→]/g, "->").replace(/[^\x20-\x7E\xA0-\xFF]/g, "");
/** Paise → "1,234" (whole rupees) or "1,234.50". */
export const rupees = (p: number) => (p % 100 === 0 ? (p / 100).toLocaleString("en-IN") : (p / 100).toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

export async function renderRateChartPdf(m: ChartModel): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  pdf.setTitle(latin(`${m.title} - ${m.preparedFor}`)); pdf.setAuthor("Vishwaship"); pdf.setCreator("Vishwaship"); pdf.setCreationDate(m.generatedAt);
  const font = await pdf.embedFont(StandardFonts.Helvetica), bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const imgs = new Map<string, PDFImage>();
  const img = async (l: LabelLogo) => { if (!imgs.has(l.color)) imgs.set(l.color, await pdf.embedPng(Buffer.from(l.color, "base64"))); return imgs.get(l.color)!; };
  const brand = await img(VISHWASHIP_LOGO);
  for (const s of m.sections) for (const r of s.rows) if (r.group?.logo) await img(r.group.logo);

  const W = 841.89, H = 595.28, M = 30, FOOT = 34;
  let page: PDFPage = undefined as unknown as PDFPage, y = 0;
  const pages: PDFPage[] = [];
  const t = (s: unknown, x: number, yy: number, size = 9, f: PDFFont = font, color = C.ink) => page.drawText(latin(s), { x, y: yy, size, font: f, color });
  const w = (s: unknown, size: number, f: PDFFont = font) => f.widthOfTextAtSize(latin(s), size);
  const tr = (s: unknown, xr: number, yy: number, size = 9, f: PDFFont = font, color = C.ink) => t(s, xr - w(s, size, f), yy, size, f, color);
  const tc = (s: unknown, xc: number, yy: number, size = 9, f: PDFFont = font, color = C.ink) => t(s, xc - w(s, size, f) / 2, yy, size, f, color);
  const fit = (s: string, max: number, size: number, f: PDFFont = font) => { let x = latin(s); if (w(x, size, f) <= max) return x; while (x.length > 1 && w(`${x}..`, size, f) > max) x = x.slice(0, -1); return `${x.trimEnd()}..`; };
  const box = (x: number, yy: number, bw: number, bh: number, color = C.soft, border?: typeof C.line) => page.drawRectangle({ x, y: yy, width: bw, height: bh, color, ...(border ? { borderColor: border, borderWidth: 0.6 } : {}) });

  /** New page: slim header on later pages; the full header on the first. */
  const newPage = (first = false) => {
    page = pdf.addPage([W, H]); pages.push(page);
    drawBackdrop(page, brand, pages.length - 1);
    if (first) {
      const lh = 40, lw = (VISHWASHIP_LOGO.w / VISHWASHIP_LOGO.h) * lh;
      page.drawImage(brand, { x: M, y: H - 26 - lh, width: lw, height: lh });
      tr(m.title, W - M, H - 44, 22, bold, C.ink);
      tr(`Prepared for ${m.preparedFor}`, W - M, H - 62, 11, bold, C.orange);
      tr(`Issued ${m.generatedAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "long", year: "numeric" })}`, W - M, H - 76, 8, font, C.mut);
      page.drawRectangle({ x: 0, y: H - 96, width: W, height: 4, color: C.orange });
      y = H - 116;
    } else {
      const lh = 18, lw = (VISHWASHIP_LOGO.w / VISHWASHIP_LOGO.h) * lh;
      page.drawImage(brand, { x: M, y: H - 14 - lh, width: lw, height: lh });
      tr(`${m.title} · ${m.preparedFor}`, W - M, H - 26, 9, bold, C.ink);
      page.drawRectangle({ x: 0, y: H - 40, width: W, height: 2, color: C.orange });
      y = H - 58;
    }
  };

  newPage(true);
  // facts as pills
  let x = M;
  for (const f of m.facts) {
    const fw = w(f, 8.5, bold) + 18;
    if (x + fw > W - M) { x = M; y -= 22; }
    page.drawRectangle({ x, y: y - 6, width: fw, height: 18, color: C.band, borderColor: C.line, borderWidth: 0.5 });
    t(f, x + 9, y, 8.5, bold, C.ink); x += fw + 8;
  }
  y -= 30;
  // zone legend
  if (m.zones.length) {
    const gap = 8, zw = (W - 2 * M - gap * (m.zones.length - 1)) / m.zones.length;
    m.zones.forEach((z, i) => {
      const zx = M + i * (zw + gap);
      box(zx, y - 20, zw, 30, C.white, C.line);
      page.drawCircle({ x: zx + 12, y: y - 5, size: 4.5, color: ZONE_DOT[i % ZONE_DOT.length] });
      t(`Zone ${z.code}`, zx + 22, y - 1, 9, bold);
      t(fit(z.label, zw - 30, 7.5), zx + 22, y - 12, 7.5, font, C.mut);
    });
    y -= 38;
  }

  for (const s of m.sections) {
    const accent = C[s.accent ?? "navy"];
    const firstW = s.grouped ? 180 : 0, labelW = 78, tailW = s.tailLabel ? 104 : 0;
    const colsX0 = M + firstW + labelW, colsW = W - M - tailW - colsX0, cw = colsW / Math.max(1, s.columns.length);
    const rowH = s.rows.some((r) => r.cells.some((c) => c.sub)) ? 22 : 17;
    const tableHead = () => {
      box(M, y - 8, W - 2 * M, 24, C.band);
      if (s.grouped) t("Courier partner", M + 8, y + 1, 8, bold, C.mut);
      t(s.firstLabel, M + firstW + 8, y + 1, 8, bold, C.mut);
      s.columns.forEach((c, i) => {
        const cx = colsX0 + cw * i + cw / 2;
        tc(c.head, cx, y + (c.sub ? 4 : 1), 8.5, bold, C.ink);
        if (c.sub) tc(fit(c.sub, cw - 6, 6.5), cx, y - 5, 6.5, font, C.mut);
      });
      if (s.tailLabel) tr(s.tailLabel, W - M - 8, y + 1, 8, bold, C.mut);
      y -= 24;
    };
    const sectionHead = (contd = false) => {
      page.drawRectangle({ x: M, y: y - 6, width: W - 2 * M, height: 24, color: accent });
      t(`${s.title}${contd ? "  (continued)" : ""}`, M + 10, y + 1, 11.5, bold, C.white);
      if (!contd) tr(fit(s.note, W - 2 * M - w(s.title, 11.5, bold) - 40, 8), W - M - 10, y + 2, 8, font, C.white);
      y -= 30;
      tableHead();
    };
    // keep a section title with at least a few rows
    if (y - 30 - 24 - rowH * 3 < M + FOOT) newPage();
    sectionHead();
    let groupNo = -1, shadedUntil = -1;
    s.rows.forEach((r, ri) => {
      const next = s.rows.slice(ri + 1).findIndex((x) => x.group);
      const groupSize = r.group ? (next < 0 ? s.rows.length - ri : next + 1) : 1;
      const need = r.group ? rowH * Math.min(groupSize, 6) : rowH;
      if (y - need < M + FOOT) { newPage(); sectionHead(true); }
      if (r.group || !s.grouped) groupNo++;
      const shade = groupNo % 2 === 1;
      // a courier block is shaded in one piece (so its name / service line is never covered by the next row);
      // rows that continue on a new page are shaded one by one
      if (shade && ri > shadedUntil) {
        const fits = Math.max(1, Math.floor((y + 11 - (M + FOOT)) / rowH));
        const n = s.grouped && r.group ? Math.min(groupSize, fits) : 1;
        box(M, y - n * rowH + 11, W - 2 * M, n * rowH, C.soft);
        shadedUntil = ri + n - 1;
      }
      if (r.group && s.grouped) {
        page.drawLine({ start: { x: M, y: y + 11 }, end: { x: W - M, y: y + 11 }, thickness: 0.6, color: C.line });
        let nx = M + 8;
        if (r.group.logo) {
          const ratio = r.group.logo.w / r.group.logo.h, lw = Math.min(46, ratio * 11), ih = lw / ratio;
          page.drawImage(imgs.get(r.group.logo.color)!, { x: nx, y: y - 2 + (11 - ih) / 2, width: lw, height: ih });
          nx += lw + 6;
        }
        t(fit(r.group.name, M + firstW - nx - 4, 8.5, bold), nx, y + 1, 8.5, bold);
        if (r.group.sub) t(fit(r.group.sub, M + firstW - nx - 4, 6.5), nx, y - 7, 6.5, font, C.mut);
      }
      t(r.label, M + firstW + 8, y, 8.5, r.group || !s.grouped ? bold : font, r.group || !s.grouped ? C.ink : C.mut);
      r.cells.forEach((c, i) => {
        const cx = colsX0 + cw * i + cw / 2;
        if (c.v == null) tc("-", cx, y, 9, font, C.line);
        else tc(rupees(s.exact ? c.v : Math.ceil(c.v / 100) * 100), cx, y + (c.sub ? 2 : 0), 9.5, bold, C.ink); // whole rupees, never below the real price
        if (c.sub) tc(fit(c.sub, cw - 6, 6), cx, y - 7, 6, font, C.mut);
      });
      if (r.tail) tr(r.tail, W - M - 8, y, 8, font, C.ink);
      y -= rowH;
    });
    page.drawLine({ start: { x: M, y: y + 11 }, end: { x: W - M, y: y + 11 }, thickness: 0.6, color: C.line });
    y -= 18;
  }

  // notes
  if (m.notes.length) {
    const lines = m.notes.flatMap((n) => {
      const words = latin(n).split(/\s+/); const out: string[] = []; let cur = "";
      for (const wd of words) { const tt = cur ? `${cur} ${wd}` : wd; if (w(tt, 7.8) > W - 2 * M - 28 && cur) { out.push(cur); cur = wd; } else cur = tt; }
      if (cur) out.push(cur); return out.map((l, i) => ({ l, first: i === 0 }));
    });
    const need = 26 + lines.length * 11;
    if (y - need < M + FOOT) newPage();
    box(M, y - need + 14, W - 2 * M, need, C.orangeSoft);
    page.drawRectangle({ x: M, y: y - need + 14, width: 3, height: need, color: C.orange });
    t("Good to know", M + 14, y, 9.5, bold, C.ink); y -= 15;
    for (const { l, first } of lines) { if (first) page.drawCircle({ x: M + 17, y: y + 2.5, size: 1.6, color: C.orange }); t(l, M + 24, y, 7.8, font, C.ink); y -= 11; }
  }

  if (m.showcase) pages.push(...(await (await import("@/server/rate-chart-showcase")).drawShowcase(pdf, { font, bold, latin }, brand)));

  // footers
  pages.forEach((p, i) => {
    page = p;
    p.drawLine({ start: { x: M, y: M + 10 }, end: { x: W - M, y: M + 10 }, thickness: 0.5, color: C.line });
    t(`vishwaship.in  ·  Prices in Rs.${m.sections.every((x) => x.exact) ? "" : " (rounded up)"}, including GST unless stated  ·  Rates follow live courier prices and may change`, M, M - 2, 7, font, C.mut);
    tr(`Page ${i + 1} of ${pages.length}`, W - M, M - 2, 7.5, bold, C.mut);
  });
  return pdf.save();
}

