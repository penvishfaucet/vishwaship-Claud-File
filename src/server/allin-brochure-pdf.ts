import "server-only";
import { type Color, PDFDocument, type PDFFont, type PDFImage, type PDFPage, StandardFonts, rgb } from "pdf-lib";
import { ALLIN_SLABS, type AllinCard, type AllinSpeed } from "@/lib/allin";
import { BROCHURE_GUY, BROCHURE_RIDER } from "@/server/allin-brochure-images.generated";
import { CARRIER_LOGOS, VISHWASHIP_LOGO } from "@/server/labels/logos.generated";
import { latin, rupees } from "@/server/rate-chart-pdf";

/**
 * Flat All-in rate list as a colourful brochure (owner 2026-12-18, from three of the owner's own ad creatives):
 * A4 portrait, orange + navy, big bold headlines with an orange pill, the rider photo, every courier's one all-India
 * price per weight, and a features page (own online store, WhatsApp COD confirmation, AI NDR calling, Same Day
 * Delivery with Porter …) ending in a "Start Shipping Today" band. Standard PDF fonts only: amounts print as "Rs.".
 * Coordinates: helpers take the TOP of a box (y from the bottom of the page, as pdf-lib does).
 */
const W = 595.28, H = 841.89, M = 34;
const K = {
  navy: rgb(0.02, 0.11, 0.27), navy2: rgb(0.05, 0.2, 0.5), ink: rgb(0.06, 0.1, 0.2), mut: rgb(0.36, 0.41, 0.5),
  orange: rgb(0.99, 0.4, 0.09), orange2: rgb(1, 0.55, 0.15), orangeSoft: rgb(1, 0.94, 0.89), white: rgb(1, 1, 1),
  sky: rgb(0.86, 0.92, 0.99), skySoft: rgb(0.94, 0.96, 1), dot: rgb(0.7, 0.8, 0.95), line: rgb(0.87, 0.9, 0.95),
  row: rgb(0.965, 0.973, 0.988), shadow: rgb(0.78, 0.82, 0.9), yellow: rgb(1, 0.86, 0.3),
  green: rgb(0.1, 0.62, 0.34), greenSoft: rgb(0.88, 0.97, 0.91), purple: rgb(0.45, 0.28, 0.78), purpleSoft: rgb(0.94, 0.91, 1),
  teal: rgb(0.04, 0.55, 0.52), tealSoft: rgb(0.88, 0.97, 0.96), blue: rgb(0.13, 0.45, 0.9), blueSoft: rgb(0.9, 0.94, 1),
  red: rgb(0.88, 0.25, 0.3), redSoft: rgb(1, 0.92, 0.92),
};
const SPEED_TITLE: Record<AllinSpeed, string> = { surface: "Surface (Standard)", express: "Express (Air)" };
const kg = (g: number) => `${g / 1000} kg`;
const logoKey = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export interface BrochureModel {
  card: AllinCard; preparedFor: string; generatedAt: Date;
  /** Support line printed on the last page, e.g. "+91 99974 04427". */
  support?: string;
}

class Pen {
  page!: PDFPage;
  constructor(public f: { font: PDFFont; bold: PDFFont; ital: PDFFont; boldItal: PDFFont }) {}
  w(s: string, size: number, fo: PDFFont = this.f.font) { return fo.widthOfTextAtSize(latin(s), size); }
  t(s: string, x: number, y: number, size: number, o: { f?: PDFFont; c?: Color; op?: number } = {}) {
    this.page.drawText(latin(s), { x, y, size, font: o.f ?? this.f.font, color: o.c ?? K.ink, opacity: o.op });
  }
  tc(s: string, cx: number, y: number, size: number, o: { f?: PDFFont; c?: Color } = {}) { this.t(s, cx - this.w(s, size, o.f) / 2, y, size, o); }
  tr(s: string, xr: number, y: number, size: number, o: { f?: PDFFont; c?: Color } = {}) { this.t(s, xr - this.w(s, size, o.f), y, size, o); }
  rr(x: number, top: number, w: number, h: number, r: number, o: { fill?: Color; stroke?: Color; sw?: number; op?: number }) {
    r = Math.min(r, w / 2, h / 2);
    this.page.drawSvgPath(`M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`,
      { x, y: top, color: o.fill, borderColor: o.stroke, borderWidth: o.stroke ? o.sw ?? 0.7 : undefined, opacity: o.op, borderOpacity: o.op });
  }
  card(x: number, top: number, w: number, h: number, r: number, fill: Color = K.white, stroke: Color = K.line) {
    this.rr(x + 1.5, top - 3, w, h, r, { fill: K.shadow, op: 0.4 });
    this.rr(x, top, w, h, r, { fill, stroke, sw: 0.6 });
  }
  dot(cx: number, cy: number, r: number, c: Color, op?: number) { this.page.drawCircle({ x: cx, y: cy, size: r, color: c, opacity: op }); }
  svg(d: string, x: number, top: number, o: { fill?: Color; stroke?: Color; sw?: number; scale?: number; op?: number }) {
    this.page.drawSvgPath(d, { x, y: top, color: o.fill, borderColor: o.stroke, borderWidth: o.stroke ? o.sw ?? 1.5 : undefined, scale: o.scale, opacity: o.op, borderOpacity: o.op, borderLineCap: 1 });
  }
  wrap(s: string, max: number, size: number, fo: PDFFont = this.f.font) {
    const out: string[] = []; let cur = "";
    for (const wd of latin(s).split(/\s+/)) { const tt = cur ? `${cur} ${wd}` : wd; if (cur && this.w(tt, size, fo) > max) { out.push(cur); cur = wd; } else cur = tt; }
    if (cur) out.push(cur);
    return out;
  }
  /** Paragraph from its first baseline; returns the next baseline. */
  para(s: string, x: number, y: number, max: number, size: number, lh: number, o: { f?: PDFFont; c?: Color } = {}) {
    for (const l of this.wrap(s, max, size, o.f)) { this.t(l, x, y, size, o); y -= lh; }
    return y;
  }
  /** Pill with text; returns its width. */
  pill(s: string, x: number, top: number, size: number, o: { fill: Color; c: Color; f?: PDFFont; padX?: number; h?: number }) {
    const padX = o.padX ?? size * 0.9, h = o.h ?? size * 2, w = this.w(s, size, o.f ?? this.f.bold) + padX * 2;
    this.rr(x, top, w, h, h / 2, { fill: o.fill });
    this.t(s, x + padX, top - h / 2 - size * 0.35, size, { f: o.f ?? this.f.bold, c: o.c });
    return w;
  }
  /** Dot grid like the ads' background. */
  dots(x: number, top: number, cols: number, rows: number, gap: number, op = 0.55) {
    for (let i = 0; i < cols; i++) for (let j = 0; j < rows; j++) {
      const fade = 1 - (i + j) / (cols + rows);
      this.dot(x + i * gap, top - j * gap, 1.15, K.dot, op * fade);
    }
  }
  /** Three short "burst" strokes (the ads' highlight mark). */
  burst(x: number, y: number, s: number, c: Color = K.orange) {
    for (const [dx, dy, ex, ey] of [[0, 0, 0.5, -1], [0.75, 0.15, 1.35, -0.55], [1, 0.85, 1.6, 0.6]] as const) {
      this.page.drawLine({ start: { x: x + dx * s, y: y - dy * s }, end: { x: x + ex * s, y: y - ey * s }, thickness: s * 0.16, color: c, lineCap: 1 });
    }
  }
  /** Brush underline swoosh. */
  swoosh(x: number, y: number, w: number, c: Color = K.orange) {
    this.svg(`M 0 6 Q ${w * 0.45} -3 ${w} 2`, x, y, { stroke: c, sw: 3.2 });
  }
}

/** Simple line icons on a 24 x 24 grid. */
const ICON: Record<string, string> = {
  store: "M 2 9 L 4 3 H 20 L 22 9 Z M 4 9 V 21 H 20 V 9 M 9.5 21 V 14.5 H 14.5 V 21",
  whatsapp: "M 12 2.5 A 9.5 9.5 0 1 1 4.2 17.4 L 2.5 21.5 L 6.8 20.2 M 8.4 8 C 8.4 12.2 11.8 15.6 16 15.6",
  headset: "M 4 15 V 12 A 8 8 0 0 1 20 12 V 15 M 4 14 H 7 V 20 H 4 Z M 17 14 H 20 V 20 H 17 Z M 20 19 Q 20 22 15 22 H 13",
  clock: "M 12 2.5 A 9.5 9.5 0 1 1 11.99 2.5 M 12 6.5 V 12 L 15.5 14.5",
  truck: "M 1.5 5.5 H 14.5 V 16.5 H 1.5 Z M 14.5 9.5 H 18.5 L 22.5 13.5 V 16.5 H 14.5 M 6 19 A 2 2 0 1 0 6.01 19 M 18 19 A 2 2 0 1 0 18.01 19",
  wallet: "M 2.5 7 H 21.5 V 20.5 H 2.5 Z M 2.5 7 L 16.5 2.5 V 7 M 15.5 13.75 H 18.5",
  rupee: "M 6 4 H 18 M 6 8.5 H 18 M 9 4 A 4.5 4.5 0 0 1 9 13 H 6.5 L 15 21",
  globe: "M 12 2.5 A 9.5 9.5 0 1 1 11.99 2.5 M 2.5 12 H 21.5 M 12 2.5 Q 6.5 12 12 21.5 M 12 2.5 Q 17.5 12 12 21.5",
  box: "M 12 2.5 L 21 7 V 17 L 12 21.5 L 3 17 V 7 Z M 3 7 L 12 11.5 L 21 7 M 12 11.5 V 21.5",
  return: "M 9 4.5 L 4 9.5 L 9 14.5 M 4 9.5 H 15 A 5.5 5.5 0 0 1 15 20.5 H 10",
  chart: "M 3 21 H 21 M 6 17 V 11 M 11 17 V 6 M 16 17 V 13 M 20 17 V 8",
};
function icon(p: Pen, name: string, x: number, top: number, size: number, c: Color) {
  p.svg(ICON[name], x, top, { stroke: c, sw: 2.1 * (24 / size) * (size / 24), scale: size / 24 });
}
/** Coloured tile with an icon. */
function tile(p: Pen, name: string, x: number, top: number, s: number, c: Color, soft: Color) {
  p.rr(x, top, s, s, s * 0.28, { fill: soft });
  icon(p, name, x + s * 0.2, top - s * 0.2, s * 0.6, c);
}

export async function renderAllinBrochure(m: BrochureModel): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const planName = m.card.name || "Flat All-in";
  pdf.setTitle(latin(`${planName} Rate List - ${m.preparedFor}`)); pdf.setAuthor("Vishwaship"); pdf.setCreator("Vishwaship"); pdf.setCreationDate(m.generatedAt);
  const p = new Pen({ font: await pdf.embedFont(StandardFonts.Helvetica), bold: await pdf.embedFont(StandardFonts.HelveticaBold), ital: await pdf.embedFont(StandardFonts.HelveticaOblique), boldItal: await pdf.embedFont(StandardFonts.HelveticaBoldOblique) });
  const B = p.f.bold;
  const brand = await pdf.embedPng(Buffer.from(VISHWASHIP_LOGO.color, "base64"));
  const rider = await pdf.embedJpg(Buffer.from(BROCHURE_RIDER.jpg, "base64"));
  const guy = await pdf.embedJpg(Buffer.from(BROCHURE_GUY.jpg, "base64"));
  const logos = new Map<string, PDFImage>();
  const logo = async (k: string) => { const l = CARRIER_LOGOS[k]; if (!l) return null; if (!logos.has(k)) logos.set(k, await pdf.embedPng(Buffer.from(l.color, "base64"))); return { img: logos.get(k)!, ar: l.w / l.h }; };
  const card = m.card, cap = rupees(card.config.codCapPaise);
  const inCod = card.config.includeCod !== false, inRto = card.config.includeRto !== false;
  // what the plan includes, for the headline, the pill and the tiles (owner 2026-12-18: COD / RTO included or separate)
  const incl = inCod && inRto ? "COD + RTO" : inRto ? "RTO" : inCod ? "COD" : "";
  const pageTitle = incl === "COD + RTO" ? "Flat All-in Rates" : "Flat Rates";
  const issued = m.generatedAt.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "long", year: "numeric" });
  const brandAt = (cx: number, top: number, h: number) => { const w = (VISHWASHIP_LOGO.w / VISHWASHIP_LOGO.h) * h; p.page.drawImage(brand, { x: cx - w / 2, y: top - h, width: w, height: h }); };

  // couriers per speed, cheapest at 0.5 kg first; without per-courier prices: one "All couriers" row from the slab price
  const rowsFor = (sp: AllinSpeed) => {
    const list = Object.values(card.byCourier ?? {}).filter((co) => ALLIN_SLABS.some((g) => co.cells[String(g)]?.[sp] && card.cells[String(g)]?.[sp]))
      .map((co) => ({ name: co.name, cod: co.codPaise ?? null, prices: ALLIN_SLABS.map((g) => (card.cells[String(g)]?.[sp] ? co.cells[String(g)]?.[sp]?.pricePaise ?? null : null)), rto: ALLIN_SLABS.map((g) => co.cells[String(g)]?.[sp]?.rtoPaise ?? null) }));
    if (!list.length && ALLIN_SLABS.some((g) => card.cells[String(g)]?.[sp])) list.push({ name: "All couriers", cod: null, prices: ALLIN_SLABS.map((g) => card.cells[String(g)]?.[sp]?.pricePaise ?? null), rto: ALLIN_SLABS.map(() => null) });
    return list.sort((a, b) => (a.prices.find((x) => x != null) ?? 1e12) - (b.prices.find((x) => x != null) ?? 1e12)).slice(0, 8);
  };
  const speeds = (["surface", "express"] as const).filter((sp) => rowsFor(sp).length);
  const from = (sp: AllinSpeed) => Math.min(...rowsFor(sp).flatMap((r) => r.prices.filter((x): x is number => x != null)));

  const footer = (n: number) => {
    p.page.drawRectangle({ x: 0, y: 0, width: W, height: 4, color: K.orange });
    p.t(`vishwaship.com  ·  Prices in Rs. incl. 18% GST  ·  Issued ${issued}  ·  Rates follow courier partner prices and may change`, M, 14, 6.6, { c: K.mut });
    p.tr(`${n} / 3`, W - M, 14, 7, { f: B, c: K.mut });
  };

  /* ---------------- 1 · cover ---------------- */
  p.page = pdf.addPage([W, H]);
  // sky diagonal panel on the right, dot grids, soft orange glow
  p.page.drawSvgPath(`M ${W} 120 L ${W} ${H - 120} L ${W * 0.4} ${H - 120} Z`, { x: 0, y: H, color: K.sky });
  p.dots(18, H - 18, 12, 9, 9);
  p.dots(W - 120, 150, 12, 8, 9, 0.4);
  p.dot(W - 40, H - 30, 90, K.orange, 0.06);
  brandAt(W / 2, H - 34, 40);
  p.tc(`Prepared for ${m.preparedFor}`, W / 2, H - 92, 10.5, { f: B, c: K.orange });
  // headline
  let y = H - 150;
  p.t("ONE PRICE.", M, y, 34, { f: B, c: K.orange });
  y -= 48; p.t("All of India.", M - 1, y, 42, { f: p.f.boldItal, c: K.navy });
  const l3 = incl || "Lowest", l4 = incl ? "Included." : "Flat Rates.";
  y -= 46; p.t(l3, M - 1, y, 42, { f: B, c: K.navy });
  y -= 44; p.t(l4, M - 1, y, 42, { f: B, c: K.navy });
  p.swoosh(M + 120, y - 10, 140);
  p.burst(M + p.w(l4, 42, B) + 10, y + 14, 13);
  // rider photo on the right, cut on a diagonal like the ad
  const ph = 430, pw = ph * (BROCHURE_RIDER.w / BROCHURE_RIDER.h), px = W - pw, pb = 132;
  p.page.drawImage(rider, { x: px, y: pb, width: pw, height: ph });
  // diagonal cut at the lower left (the rider's face stays clear), like the ad
  p.page.drawSvgPath(`M 0 ${ph * 0.5} L 0 ${ph + 1} L ${pw * 0.34} ${ph + 1} Z`, { x: px - 0.5, y: pb + ph, color: K.white });
  // bullets
  y -= 46;
  p.page.drawRectangle({ x: M, y, width: 60, height: 2.4, color: K.orange });
  y -= 28;
  for (const b of ["Same price for every zone in India", inCod ? `COD charge included (COD up to Rs. ${cap})` : "Flat COD charge per courier - see the rate list", inRto ? "RTO (return) included - no surprise charges" : "RTO price fixed per courier and weight", "Many courier partners, one platform"]) {
    p.dot(M + 5, y + 4, 4.2, K.orange);
    y = p.para(b, M + 18, y, 205, 12.5, 15.5, { c: K.navy }) - 9;
  }
  // "starting at" price pills
  y -= 4;
  for (const sp of speeds) {
    const label = `${sp === "surface" ? "Surface" : "Express"} from`;
    p.rr(M, y + 14, 232, 40, 20, { fill: K.skySoft, stroke: K.line });
    p.t(label, M + 16, y - 10, 12, { f: B, c: K.navy });
    const price = `Rs. ${rupees(from(sp))}`;
    const pw2 = p.w(price, 17, B) + 28;
    p.rr(M + 232 - pw2, y + 14, pw2, 40, 20, { fill: K.orange });
    p.t(price, M + 232 - pw2 + 14, y - 12, 17, { f: B, c: K.white });
    y -= 50;
  }
  // call to action
  const cw = 230, cx = (W - cw) / 2;
  p.rr(cx + 2, 104, cw, 44, 22, { fill: K.shadow, op: 0.5 });
  p.rr(cx, 106, cw, 44, 22, { fill: K.orange });
  p.tc("Start Shipping  ->", W / 2, 78, 18, { f: B, c: K.white });
  p.burst(cx + cw + 6, 118, 12);
  p.page.drawRectangle({ x: M + 40, y: 49, width: 50, height: 1.6, color: K.orange });
  p.page.drawRectangle({ x: W - M - 90, y: 49, width: 50, height: 1.6, color: K.orange });
  p.tc("Reliable shipping for growing businesses", W / 2, 46, 12, { f: p.f.boldItal, c: K.navy });
  footer(1);

  /* ---------------- 2 · rates ---------------- */
  p.page = pdf.addPage([W, H]);
  p.dots(18, H - 60, 10, 6, 9, 0.45);
  p.dots(W - 110, 230, 11, 7, 9, 0.35);
  { const lh = 22, lw = (VISHWASHIP_LOGO.w / VISHWASHIP_LOGO.h) * lh; p.page.drawImage(brand, { x: M, y: H - 22 - lh, width: lw, height: lh }); }
  p.tr(`${planName.toUpperCase()} RATE LIST`, W - M, H - 36, 9, { f: B, c: K.orange });
  p.page.drawRectangle({ x: 0, y: H - 56, width: W, height: 3, color: K.orange });
  y = H - 100;
  p.t(pageTitle, M, y, 30, { f: B, c: K.navy });
  const pillW = p.pill(incl ? `${incl} Included` : "COD + RTO Separate", M + p.w(pageTitle, 30, B) + 12, y + 26, 13, { fill: K.orange, c: K.white, h: 32 });
  p.burst(M + p.w(pageTitle, 30, B) + 12 + pillW + 4, y + 30, 11);
  y -= 22;
  p.t(`${planName}  ·  One price for all of India  ·  Prepared for ${m.preparedFor}  ·  Rs. incl. GST`, M, y, 9.5, { c: K.mut });
  y -= 22;
  for (const sp of speeds) {
    const rows = rowsFor(sp), accent = sp === "surface" ? K.orange : K.navy2;
    const codCol = !inCod && rows.some((r) => r.cod != null);
    const head = 30, rh = inRto ? 27 : 36, colH = 24, nameW = codCol ? 138 : 150, cw2 = (W - 2 * M - nameW) / (ALLIN_SLABS.length + (codCol ? 1 : 0));
    const h = head + colH + rows.length * rh + 10;
    p.card(M, y, W - 2 * M, h, 14);
    p.rr(M, y, W - 2 * M, head + 8, 14, { fill: accent });
    p.page.drawRectangle({ x: M, y: y - head - 8, width: W - 2 * M, height: 9, color: K.white });
    icon(p, sp === "surface" ? "truck" : "clock", M + 14, y - 7, 17, K.white);
    p.t(SPEED_TITLE[sp], M + 38, y - 20, 13.5, { f: B, c: K.white });
    p.tr("one price per courier for all of India", W - M - 14, y - 20, 8.5, { c: K.white });
    let ry = y - head - 4;
    p.t("Courier", M + 14, ry - 14, 8.5, { f: B, c: K.mut });
    ALLIN_SLABS.forEach((g, i) => p.tc(`Up to ${kg(g)}`, M + nameW + cw2 * (i + 0.5), ry - 14, 8.5, { f: B, c: K.mut }));
    if (codCol) p.tc("COD charge", M + nameW + cw2 * (ALLIN_SLABS.length + 0.5), ry - 14, 8.5, { f: B, c: K.green });
    ry -= colH;
    const best = ALLIN_SLABS.map((_, i) => Math.min(...rows.map((r) => r.prices[i] ?? 1e12)));
    for (const [ri, r] of rows.entries()) {
      if (ri % 2 === 0) p.page.drawRectangle({ x: M + 6, y: ry - rh + 2, width: W - 2 * M - 12, height: rh - 2, color: K.row });
      const lg = await logo(logoKey(r.name));
      if (lg) { const lh = 13, lw = Math.min(46, lg.ar * lh), ih = lw / lg.ar; p.page.drawImage(lg.img, { x: M + 14, y: ry - rh / 2 - ih / 2 + 1, width: lw, height: ih }); }
      p.t(r.name, M + (lg ? 66 : 14), ry - rh / 2 - 2.5, 9.5, { f: B, c: K.navy });
      r.prices.forEach((v, i) => {
        const cx2 = M + nameW + cw2 * (i + 0.5);
        // RTO separate: the price on top, its RTO price small below it
        const py = inRto ? ry - rh / 2 - 3.5 : ry - 15;
        if (v == null) { p.tc("-", cx2, py, 10, { c: K.mut }); return; }
        if (v === best[i] && rows.length > 1) {
          p.rr(cx2 - 24, py + 14.5, 48, 21, 9, { fill: K.orange });
          p.tc(rupees(v), cx2, py, 11, { f: B, c: K.white });
        } else p.tc(rupees(v), cx2, py, 11, { f: B, c: K.navy });
        const rv = r.rto[i];
        if (!inRto && rv != null) p.tc(`RTO ${rupees(rv)}`, cx2, ry - 29, 7, { f: B, c: K.red });
      });
      if (codCol) p.tc(r.cod != null ? rupees(r.cod) : "-", M + nameW + cw2 * (ALLIN_SLABS.length + 0.5), inRto ? ry - rh / 2 - 3.5 : ry - 15, 11, { f: B, c: K.green });
      ry -= rh;
    }
    y -= h + 16;
  }
  p.rr(M, y + 4, 12, 12, 4, { fill: K.orange });
  p.t("Lowest price for that weight", M + 18, y - 5, 8.5, { c: K.mut });
  y -= 22;
  // three promise tiles
  const tw = (W - 2 * M - 24) / 3;
  const promises: Array<[string, string, string, Color, Color]> = [
    ["globe", "Same price, every zone", "Metro, North-East or Rest of India", K.blue, K.blueSoft],
    inCod ? ["rupee", "COD charge included", `On COD amounts up to Rs. ${cap}`, K.green, K.greenSoft] : ["rupee", "Flat COD charge", `Per courier, on COD up to Rs. ${cap} (table)`, K.green, K.greenSoft],
    inRto ? ["return", "RTO included", "No charge if a parcel comes back", K.red, K.redSoft] : ["return", "Fixed RTO price", "Shown under each price (in red)", K.red, K.redSoft],
  ];
  promises.forEach(([ic, t1, t2, c, soft], i) => {
    const x = M + i * (tw + 12);
    p.card(x, y, tw, 58, 12);
    tile(p, ic, x + 12, y - 11, 36, c, soft);
    p.t(t1, x + 56, y - 25, 9.6, { f: B, c: K.navy });
    p.para(t2, x + 56, y - 38, tw - 64, 7.6, 9.5, { c: K.mut });
  });
  y -= 76;
  // good to know
  const notes = [
    "Chargeable weight = higher of actual weight and volumetric weight (L x B x H in cm / 5000).",
    `COD above Rs. ${cap}: ${card.config.codExtraBps / 100}% of the extra COD amount is added.`,
    "Parcels above 10 kg are charged at your normal rates. Weight differences found by the courier are charged as per actual weight.",
    "The couriers available on your route are shown at booking. Rates follow courier partner prices and may change.",
  ];
  const lines = notes.flatMap((n) => p.wrap(n, W - 2 * M - 40, 8).map((l, i) => ({ l, first: i === 0 })));
  const nh = 30 + lines.length * 11.5;
  if (y - nh > 30) {
    p.rr(M, y, W - 2 * M, nh, 12, { fill: K.orangeSoft });
    p.page.drawRectangle({ x: M, y: y - nh + 8, width: 3.5, height: nh - 16, color: K.orange });
    p.t("Good to know", M + 16, y - 18, 10.5, { f: B, c: K.navy });
    let ny = y - 33;
    for (const { l, first } of lines) { if (first) p.dot(M + 20, ny + 2.8, 1.8, K.orange); p.t(l, M + 28, ny, 8, { c: K.ink }); ny -= 11.5; }
  }
  footer(2);

  /* ---------------- 3 · features ---------------- */
  p.page = pdf.addPage([W, H]);
  p.dots(18, H - 60, 10, 6, 9, 0.45);
  p.dot(W - 30, H - 40, 110, K.orange, 0.06);
  brandAt(W / 2, H - 26, 32);
  // cartoon on the right, headline on the left
  const gh = 190, gw = gh * (BROCHURE_GUY.w / BROCHURE_GUY.h), gx = W - M - gw, gtop = H - 80;
  p.rr(gx + 2, gtop - 3, gw, gh, 18, { fill: K.shadow, op: 0.5 });
  p.page.drawImage(guy, { x: gx, y: gtop - gh, width: gw, height: gh });
  // round the photo corners with white quarter masks
  for (const [cx3, cy3, sx, sy] of [[gx, gtop, 1, -1], [gx + gw, gtop, -1, -1], [gx, gtop - gh, 1, 1], [gx + gw, gtop - gh, -1, 1]] as const) {
    const r = 18;
    p.page.drawSvgPath(`M 0 0 L ${r * sx} 0 Q 0 0 0 ${-r * sy} Z`, { x: cx3, y: cy3, color: K.white });
  }
  p.burst(gx - 26, gtop - 20, 14);
  y = H - 122;
  p.t("More than", M, y, 32, { f: B, c: K.navy });
  y -= 14;
  p.pill("Shipping", M - 2, y, 32, { fill: K.orange, c: K.white, h: 52, padX: 20 });
  y -= 82;
  p.t("Everything your business needs,", M, y, 13, { f: B, c: K.navy });
  p.t("in one Vishwaship account.", M, y - 17, 13, { f: B, c: K.navy });
  p.swoosh(M + 40, y - 26, 120);
  y = gtop - gh - 26;
  const feats: Array<{ ic: string; c: Color; soft: Color; tag: string; t: string; s: string; logo?: string }> = [
    { ic: "store", c: K.purple, soft: K.purpleSoft, tag: "FREE OF COST", t: "Your Own Online Store", s: "Imagination yours, features ours, shipping also ours. Your logo, products and checkout - orders flow straight into shipping." },
    { ic: "whatsapp", c: K.green, soft: K.greenSoft, tag: "FEWER RTOs", t: "WhatsApp COD Confirmation", s: "Every COD buyer gets a WhatsApp message with your brand name. One tap to confirm or cancel - fake orders never ship." },
    { ic: "headset", c: K.orange, soft: K.orangeSoft, tag: "AI-POWERED", t: "NDR AI Calling", s: "Delivery failed? Our AI calls your buyer in Hindi or English, gets a new time or address and books the re-attempt." },
    { ic: "clock", c: K.teal, soft: K.tealSoft, tag: "SAME DAY", t: "Same Day Delivery with Porter", s: "Local deliveries in your city on the same day, booked from the same Vishwaship account. Available on request.", logo: "porter" },
    { ic: "truck", c: K.navy2, soft: K.blueSoft, tag: "ONE PLATFORM", t: "Many Courier Partners", s: "Delhivery, Xpressbees, Amazon, Ekart, Shadowfax, Blue Dart and more - compare and book from one dashboard." },
    { ic: "wallet", c: K.blue, soft: K.blueSoft, tag: "FAST COD", t: "COD Paid Twice a Week", s: "COD money reaches you every Wednesday and Saturday, with a Profit & Loss view of every order." },
  ];
  const fw = (W - 2 * M - 14) / 2, fh = 112;
  for (const [i, f] of feats.entries()) {
    const x = M + (i % 2) * (fw + 14), top = y - Math.floor(i / 2) * (fh + 14);
    p.card(x, top, fw, fh, 14);
    p.page.drawRectangle({ x: x + 14, y: top - 3.2, width: fw - 28, height: 3.2, color: f.c });
    tile(p, f.ic, x + 14, top - 16, 40, f.c, f.soft);
    p.pill(f.tag, x + 64, top - 18, 6.8, { fill: f.soft, c: f.c, h: 14 });
    if (f.logo) { const lg = await logo(f.logo); if (lg) { const lh = 14, lw = lg.ar * lh; p.page.drawImage(lg.img, { x: x + fw - 14 - lw, y: top - 33, width: lw, height: lh }); } }
    p.t(f.t, x + 64, top - 46, 11.2, { f: B, c: K.navy });
    p.para(f.s, x + 14, top - 70, fw - 28, 8.2, 10.6, { c: K.mut });
  }
  // band: Built for D2C brands + Start Shipping Today
  const by = y - 3 * (fh + 14) - 4;
  p.pill("Built for D2C Brands", (W - p.w("Built for D2C Brands", 14, B) - 32) / 2, by, 14, { fill: K.navy2, c: K.white, h: 30, padX: 16 });
  p.burst((W + p.w("Built for D2C Brands", 14, B) + 32) / 2 + 6, by + 4, 10);
  p.page.drawRectangle({ x: 0, y: 4, width: W, height: by - 44, color: K.navy });
  const band = (by - 44) / 2 + 4;
  p.t("Start Shipping Today  ->", M, band + 6, 22, { f: B, c: K.white });
  p.t(m.support ? `Call / WhatsApp ${m.support}  ·  Sign up free  ·  Recharge any amount` : "Sign up free  ·  Recharge any amount", M, band - 14, 9, { c: rgb(0.78, 0.84, 0.94) });
  const bw = 150;
  p.rr(W - M - bw, band + 18, bw, 34, 17, { fill: K.orange });
  p.tc("vishwaship.com", W - M - bw / 2, band - 4, 13, { f: B, c: K.white });
  p.page.drawRectangle({ x: 0, y: 0, width: W, height: 4, color: K.orange });
  p.tr("3 / 3", W - M, 10, 7, { f: B, c: rgb(0.78, 0.84, 0.94) });
  return pdf.save();
}
