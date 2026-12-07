import { drawBackdrop } from "@/server/rate-chart-backdrop";
import "server-only";
import { type Color, type PDFDocument, type PDFFont, type PDFImage, type PDFPage, rgb } from "pdf-lib";
import { CARRIER_LOGOS } from "@/server/labels/logos.generated";

/**
 * Feature pages at the end of the client Rate Chart PDFs (owner 2026-12-07): WhatsApp COD confirmation, NDR AI calling,
 * the client's own online store and the Profit & Loss dashboard, drawn as vector mock-ups (phone, call screen,
 * browser, dashboard) in the style of the Franchise Rate List page, then courier logos, more features and a call to
 * action. Standard PDF fonts only (no ₹ / emoji): amounts print as "Rs.".
 */

const W = 841.89, H = 595.28, M = 30;
const K = {
  ink: rgb(0.02, 0.11, 0.27), mut: rgb(0.36, 0.41, 0.5), faint: rgb(0.62, 0.66, 0.72), line: rgb(0.86, 0.89, 0.93),
  soft: rgb(0.965, 0.972, 0.985), white: rgb(1, 1, 1), orange: rgb(0.99, 0.4, 0.09), orangeSoft: rgb(1, 0.94, 0.89),
  navySoft: rgb(0.91, 0.93, 0.97), green: rgb(0.13, 0.64, 0.36), greenSoft: rgb(0.88, 0.96, 0.91),
  waHead: rgb(0.03, 0.37, 0.33), waBg: rgb(0.93, 0.9, 0.86), waOut: rgb(0.86, 0.97, 0.78), waBlue: rgb(0.2, 0.6, 0.95),
  phone: rgb(0.09, 0.1, 0.13), callBg: rgb(0.07, 0.12, 0.22), red: rgb(0.89, 0.23, 0.23), purple: rgb(0.42, 0.27, 0.72),
  purpleSoft: rgb(0.94, 0.91, 0.99), teal: rgb(0.05, 0.55, 0.5), tealSoft: rgb(0.89, 0.96, 0.95), shadow: rgb(0.8, 0.83, 0.88),
};

type Fonts = { font: PDFFont; bold: PDFFont; latin: (s: unknown) => string };

class Pen {
  constructor(public page: PDFPage, private f: Fonts) {}
  w(s: string, size: number, b = false) { return (b ? this.f.bold : this.f.font).widthOfTextAtSize(this.f.latin(s), size); }
  t(s: string, x: number, y: number, size: number, o: { b?: boolean; c?: Color; o?: number } = {}) {
    this.page.drawText(this.f.latin(s), { x, y, size, font: o.b ? this.f.bold : this.f.font, color: o.c ?? K.ink, opacity: o.o });
  }
  tc(s: string, cx: number, y: number, size: number, o: { b?: boolean; c?: Color } = {}) { this.t(s, cx - this.w(s, size, o.b) / 2, y, size, o); }
  tr(s: string, xr: number, y: number, size: number, o: { b?: boolean; c?: Color } = {}) { this.t(s, xr - this.w(s, size, o.b), y, size, o); }
  /** Rounded rectangle by its top-left corner. */
  rr(x: number, top: number, w: number, h: number, r: number, o: { fill?: Color; stroke?: Color; sw?: number; op?: number }) {
    r = Math.min(r, w / 2, h / 2);
    const d = `M ${r} 0 H ${w - r} Q ${w} 0 ${w} ${r} V ${h - r} Q ${w} ${h} ${w - r} ${h} H ${r} Q 0 ${h} 0 ${h - r} V ${r} Q 0 0 ${r} 0 Z`;
    this.page.drawSvgPath(d, { x, y: top, color: o.fill, borderColor: o.stroke, borderWidth: o.stroke ? o.sw ?? 0.7 : undefined, opacity: o.op, borderOpacity: o.op });
  }
  /** A card with a soft drop shadow. */
  card(x: number, top: number, w: number, h: number, r: number, fill: Color = K.white) {
    this.rr(x + 1.5, top - 2.5, w, h, r, { fill: K.shadow, op: 0.45 });
    this.rr(x, top, w, h, r, { fill, stroke: K.line, sw: 0.5 });
  }
  dot(cx: number, cy: number, r: number, c: Color, op?: number) { this.page.drawCircle({ x: cx, y: cy, size: r, color: c, opacity: op }); }
  ring(cx: number, cy: number, r: number, c: Color, sw: number, op?: number) { this.page.drawCircle({ x: cx, y: cy, size: r, borderColor: c, borderWidth: sw, borderOpacity: op }); }
  line(x1: number, y1: number, x2: number, y2: number, c: Color, th = 0.6) { this.page.drawLine({ start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: th, color: c }); }
  path(d: string, x: number, top: number, o: { fill?: Color; stroke?: Color; sw?: number; scale?: number }) {
    this.page.drawSvgPath(d, { x, y: top, color: o.fill, borderColor: o.stroke, borderWidth: o.stroke ? o.sw ?? 1.2 : undefined, scale: o.scale });
  }
  check(x: number, y: number, s: number, c: Color, th = 1.3) { this.path(`M 0 ${s * 0.55} L ${s * 0.38} ${s * 0.9} L ${s} ${s * 0.1}`, x, y + s, { stroke: c, sw: th }); }
  /** Word-wrap to a width. */
  wrap(s: string, max: number, size: number, b = false): string[] {
    const out: string[] = []; let cur = "";
    for (const wd of this.f.latin(s).split(/\s+/)) { const t = cur ? `${cur} ${wd}` : wd; if (cur && this.w(t, size, b) > max) { out.push(cur); cur = wd; } else cur = t; }
    if (cur) out.push(cur);
    return out;
  }
  /** Paragraph from the top; returns the y below it. */
  para(s: string, x: number, top: number, max: number, size: number, lh: number, o: { b?: boolean; c?: Color } = {}) {
    let y = top - size;
    for (const l of this.wrap(s, max, size, o.b)) { this.t(l, x, y, size, o); y -= lh; }
    return y + lh - size * 0.3;
  }
  /** A chat bubble from the top; returns its height. */
  bubble(x: number, top: number, w: number, parts: Array<{ s: string; b?: boolean }>, o: { fill: Color; size: number; c?: Color; time?: string; pad?: number }) {
    const pad = o.pad ?? 4.5, lh = o.size * 1.3;
    const lines = parts.flatMap((p) => this.wrap(p.s, w - pad * 2, o.size, p.b).map((l) => ({ l, b: p.b })));
    const h = pad * 2 + lines.length * lh + (o.time ? lh * 0.8 : 0) - o.size * 0.25;
    this.rr(x, top, w, h, 5, { fill: o.fill });
    let y = top - pad - o.size * 0.85;
    for (const { l, b } of lines) { this.t(l, x + pad, y, o.size, { b, c: o.c ?? K.ink }); y -= lh; }
    if (o.time) this.tr(o.time, x + w - pad, top - h + pad - 0.5, o.size * 0.75, { c: K.faint });
    return h;
  }
  chip(s: string, x: number, top: number, o: { fill: Color; c: Color; size?: number; dot?: Color }) {
    const size = o.size ?? 7.5, padX = 7, h = size + 8, dw = o.dot ? 9 : 0;
    const w = this.w(s, size, true) + padX * 2 + dw;
    this.rr(x, top, w, h, h / 2, { fill: o.fill });
    if (o.dot) this.dot(x + padX + 2.5, top - h / 2, 2.6, o.dot);
    this.t(s, x + padX + dw, top - h / 2 - size * 0.35, size, { b: true, c: o.c });
    return w;
  }
}

/** Slim header shared by the feature pages, like the rate pages' continuation header. */
function header(p: Pen, brand: PDFImage, title: string, kicker: string) {
  const lh = 20, lw = (brand.width / brand.height) * lh;
  p.page.drawImage(brand, { x: M, y: H - 16 - lh, width: lw, height: lh });
  p.tr(kicker, W - M, H - 28, 9, { b: true, c: K.orange });
  p.page.drawRectangle({ x: 0, y: H - 44, width: W, height: 2.5, color: K.orange });
  p.t(title, M, H - 76, 21, { b: true });
}

/** One feature column: mock-up area on top, then pill, headline, copy and ticks. Returns the mock-up box. */
function featureColumn(p: Pen, x: number, top: number, w: number, h: number, f: { pill: string; accent: Color; accentSoft: Color; head: string; body: string; ticks: string[] }) {
  p.card(x, top, w, h, 12);
  const mock = { x: x + 10, top: top - 10, w: w - 20, h: 282 };
  p.rr(mock.x, mock.top, mock.w, mock.h, 9, { fill: f.accentSoft });
  let y = mock.top - mock.h - 14;
  p.chip(f.pill, x + 16, y, { fill: f.accentSoft, c: f.accent, size: 7.5, dot: f.accent });
  y -= 30;
  y = p.para(f.head, x + 16, y, w - 32, 14.5, 17.5, { b: true }) - 8;
  y = p.para(f.body, x + 16, y, w - 32, 8.6, 12, { c: K.mut }) - 9;
  let tx = x + 16;
  for (const t of f.ticks) {
    const tw = p.w(t, 7.6, true) + 26;
    if (tx + tw > x + w - 12) { tx = x + 16; y -= 19; }
    p.rr(tx, y, tw, 15, 7.5, { fill: K.white, stroke: K.line, sw: 0.5 });
    p.dot(tx + 8.5, y - 7.5, 4.6, K.green);
    p.check(tx + 6.2, y - 9.6, 4.6, K.white, 1);
    p.t(t, tx + 17, y - 10.3, 7.6, { b: true });
    tx += tw + 6;
  }
  return mock;
}

/* ------------------------------ mock-ups ------------------------------ */

function phoneFrame(p: Pen, x: number, top: number, w: number, h: number, screen: Color) {
  p.rr(x + 2, top - 3, w, h, 20, { fill: K.shadow, op: 0.5 });
  p.rr(x, top, w, h, 20, { fill: K.phone });
  p.rr(x + 5, top - 5, w - 10, h - 10, 16, { fill: screen });
  p.rr(x + w / 2 - 18, top - 7, 36, 7, 3.5, { fill: K.phone }); // notch
  return { x: x + 5, top: top - 5, w: w - 10, h: h - 10 };
}

function codPhone(p: Pen, m: { x: number; top: number; w: number; h: number }) {
  const s = phoneFrame(p, m.x + 18, m.top - 8, 158, m.h - 16, K.waBg);
  // WhatsApp header
  p.rr(s.x, s.top, s.w, 36, 16, { fill: K.waHead });
  p.page.drawRectangle({ x: s.x, y: s.top - 36, width: s.w, height: 16, color: K.waHead });
  p.dot(s.x + 17, s.top - 22, 9, K.white);
  p.tc("V", s.x + 17, s.top - 25.5, 10, { b: true, c: K.orange });
  p.t("Vishwaship", s.x + 31, s.top - 20, 8, { b: true, c: K.white });
  p.dot(s.x + 31 + p.w("Vishwaship", 8, true) + 5, s.top - 17.2, 3, K.waBlue);
  p.check(s.x + 31 + p.w("Vishwaship", 8, true) + 3.4, s.top - 18.8, 3.2, K.white, 0.8);
  p.t("Business account", s.x + 31, s.top - 29, 5.8, { c: K.white });
  let y = s.top - 44;
  p.rr(s.x + s.w / 2 - 14, y, 28, 9, 4.5, { fill: K.white, op: 0.85 });
  p.tc("TODAY", s.x + s.w / 2, y - 6.5, 5, { b: true, c: K.mut });
  y -= 14;
  const bw = s.w - 26, bx = s.x + 6;
  y -= p.bubble(bx, y, bw, [{ s: "COD order confirmation", b: true }, { s: "Hi Priya, your order #YB20418 from Your Brand for Rs.1,299 (Cash on Delivery) is ready to ship. Please confirm." }], { fill: K.white, size: 6, time: "10:42" }) + 3;
  // buttons
  for (const [i, label] of ["Confirm order", "Cancel order"].entries()) {
    p.rr(bx, y, bw, 15, 4, { fill: K.white });
    if (i === 0) { p.check(bx + bw / 2 - p.w(label, 6.4, true) / 2 - 9, y - 10.5, 5.5, K.green, 1.2); }
    p.tc(label, bx + bw / 2 + (i === 0 ? 3 : 0), y - 10, 6.4, { b: true, c: i === 0 ? K.green : K.red });
    if (i === 0) {
      // tap: ring + cursor
      const cx = bx + bw - 13, cy = y - 7.5;
      p.ring(cx, cy, 7, K.orange, 1.2, 0.9); p.ring(cx, cy, 11, K.orange, 0.7, 0.4);
      p.path("M 0 0 L 0 15 L 4 11 L 7 17 L 9.5 16 L 6.5 10 L 11.5 10 Z", cx - 1, cy + 1, { fill: K.ink, stroke: K.white, sw: 0.8 });
    }
    y -= 18;
  }
  y -= 1;
  const ow = 74;
  const oh = p.bubble(s.x + s.w - ow - 6, y, ow, [{ s: "Confirm order" }], { fill: K.waOut, size: 6.2, time: "10:43" });
  const tk = s.x + s.w - 6 - 4.5 - p.w("10:43", 6.2 * 0.75) - 9;
  p.check(tk, y - oh + 4, 3.4, K.waBlue, 0.8); p.check(tk + 2.5, y - oh + 4, 3.4, K.waBlue, 0.8);
  y -= oh + 4;
  y -= p.bubble(bx, y, bw, [{ s: "Thank you! Your order is confirmed and will be shipped today." }], { fill: K.white, size: 6, time: "10:43" }) + 4;
  // input bar
  const ib = s.top - s.h + 22;
  if (y > ib) { p.rr(s.x + 5, ib, s.w - 30, 15, 7.5, { fill: K.white }); p.t("Message", s.x + 13, ib - 10, 6, { c: K.faint }); p.dot(s.x + s.w - 14, ib - 7.5, 7.5, K.waHead); }
}

function sideCards(p: Pen, x: number, top: number, w: number, items: Array<{ t: string; s: string; c: Color; soft: Color }>) {
  let y = top;
  for (const it of items) {
    p.card(x, y, w, 46, 9);
    p.dot(x + 20, y - 23, 11, it.soft);
    p.dot(x + 20, y - 23, 5, it.c);
    p.t(it.t, x + 38, y - 19, 8.6, { b: true });
    p.t(it.s, x + 38, y - 31, 7.2, { c: K.mut });
    y -= 58;
  }
}

function ndrCall(p: Pen, m: { x: number; top: number; w: number; h: number }) {
  const s = phoneFrame(p, m.x + 14, m.top - 8, 140, m.h - 16, K.callBg);
  p.tc("VISHWASHIP AI  ·  NDR CALL", s.x + s.w / 2, s.top - 26, 5.6, { b: true, c: K.faint });
  const cx = s.x + s.w / 2, cy = s.top - 70;
  p.ring(cx, cy, 36, K.orange, 0.8, 0.25); p.ring(cx, cy, 29, K.orange, 1, 0.45);
  p.dot(cx, cy, 22, K.orange);
  // bot face
  p.rr(cx - 10, cy + 7, 20, 15, 4, { fill: K.white });
  p.dot(cx - 4.5, cy - 0.5, 2, K.orange); p.dot(cx + 4.5, cy - 0.5, 2, K.orange);
  p.line(cx, cy + 7, cx, cy + 11, K.white, 1.2); p.dot(cx, cy + 12, 1.6, K.white);
  p.tc("Calling Rahul S.", cx, s.top - 122, 9.5, { b: true, c: K.white });
  p.tc("AWB 14829301  ·  00:38", cx, s.top - 133, 6.2, { c: K.faint });
  const bars = [4, 8, 13, 7, 16, 10, 5, 12, 18, 9, 14, 6, 11, 17, 8, 12, 5, 9];
  const bx0 = cx - bars.length * 2.5;
  bars.forEach((b, i) => p.rr(bx0 + i * 5, s.top - 160 + b / 2, 2.6, b, 1.3, { fill: i % 3 === 0 ? K.orange : K.green }));
  const by = s.top - s.h + 26;
  p.dot(cx - 30, by, 10, rgb(0.2, 0.25, 0.35)); p.dot(cx + 30, by, 10, rgb(0.2, 0.25, 0.35));
  p.dot(cx, by, 12, K.red);
  p.path("M 0 4 Q 6 -1 12 4 L 10 7 L 7.5 5.5 L 4.5 5.5 L 2 7 Z", cx - 6, by + 3.5, { fill: K.white });
}

function ndrLog(p: Pen, x: number, top: number, w: number) {
  let y = top;
  p.chip("Delivery failed  ·  Customer not available", x, y, { fill: K.orangeSoft, c: K.orange, size: 6.6, dot: K.orange });
  y -= 22;
  const ai = (s: string) => {
    const h = p.bubble(x + 14, y, w - 30, [{ s }], { fill: K.navySoft, size: 7 });
    p.dot(x + 6, y - 7, 6, K.orange); p.tc("AI", x + 6, y - 9.3, 5, { b: true, c: K.white });
    y -= h + 6;
  };
  const cu = (s: string) => { const bw = w - 44; y -= p.bubble(x + w - bw, y, bw, [{ s }], { fill: K.white, size: 7 }) + 6; };
  ai("Namaste Rahul ji, aapka parcel aaj deliver nahi ho paaya. Kya hum kal dobara bhej dein?");
  cu("Haan, kal 11 baje ke baad bhej dijiye.");
  ai("Done! Kal 11 AM ke baad re-attempt book ho gaya hai.");
  y -= 2;
  p.rr(x, y, w, 20, 10, { fill: K.greenSoft });
  p.dot(x + 11, y - 10, 5.5, K.green); p.check(x + 8.2, y - 12.6, 5.4, K.white, 1.1);
  p.t("NDR resolved  ·  Re-attempt booked", x + 21, y - 12.6, 7, { b: true, c: K.green });
}

function storeBrowser(p: Pen, m: { x: number; top: number; w: number; h: number }) {
  const x = m.x + 26, top = m.top - 22, w = m.w - 52, h = m.h - 44;
  p.card(x, top, w, h, 8);
  p.rr(x, top, w, 18, 8, { fill: K.soft });
  p.page.drawRectangle({ x, y: top - 18, width: w, height: 8, color: K.soft });
  [K.red, rgb(0.98, 0.75, 0.2), K.green].forEach((c, i) => p.dot(x + 10 + i * 8, top - 9, 2.6, c));
  p.rr(x + 44, top - 4, w - 88, 10, 5, { fill: K.white, stroke: K.line, sw: 0.4 });
  p.tc("www.yourbrand.com", x + w / 2, top - 11.6, 5.8, { c: K.mut });
  // nav
  const ny = top - 30;
  p.t("YOUR", x + 12, ny, 8.5, { c: K.ink }); p.t("BRAND", x + 12 + p.w("YOUR", 8.5) + 1, ny, 8.5, { b: true, c: K.orange });
  [0, 1, 2].forEach((i) => p.rr(x + w / 2 - 30 + i * 22, ny + 6, 16, 3.5, 1.7, { fill: K.line }));
  p.chip("Cart  ·  2", x + w - 52, ny + 8, { fill: K.navySoft, c: K.ink, size: 5.8 });
  // hero
  const hy = top - 40, hh = 58;
  p.rr(x + 10, hy, w - 20, hh, 6, { fill: K.orangeSoft });
  p.t("New collection", x + 20, hy - 20, 11.5, { b: true });
  p.t("Free shipping across India", x + 20, hy - 31, 6.6, { c: K.mut });
  p.rr(x + 20, hy - 37, 46, 13, 6.5, { fill: K.orange }); p.tc("Shop now", x + 43, hy - 46, 6.4, { b: true, c: K.white });
  p.dot(x + w - 52, hy - 29, 20, K.orange, 0.85); p.dot(x + w - 30, hy - 22, 12, K.ink, 0.85); p.dot(x + w - 70, hy - 44, 8, K.purple, 0.7);
  // products
  const py = hy - hh - 8, pw = (w - 20 - 18) / 4;
  const tones = [rgb(0.99, 0.86, 0.78), rgb(0.86, 0.9, 0.98), rgb(0.88, 0.96, 0.91), rgb(0.94, 0.9, 0.99)];
  ["899", "1,299", "649", "1,499"].forEach((pr, i) => {
    const px = x + 10 + i * (pw + 6);
    p.rr(px, py, pw, 50, 5, { fill: K.soft, stroke: K.line, sw: 0.4 });
    p.rr(px + 4, py - 4, pw - 8, 26, 4, { fill: tones[i] });
    p.rr(px + 5, py - 34, pw - 20, 3, 1.5, { fill: K.line });
    p.t(`Rs.${pr}`, px + 5, py - 45, 6.6, { b: true });
  });
  // checkout
  const cy = py - 58;
  p.rr(x + 10, cy, w - 20, 22, 6, { fill: K.navySoft });
  p.t("Checkout", x + 18, cy - 14, 7.4, { b: true });
  p.t("Pay with Razorpay", x + 64, cy - 14, 6.4, { c: K.mut });
  p.rr(x + w - 76, cy - 4, 58, 14, 7, { fill: K.orange }); p.tc("Pay Rs.2,198", x + w - 47, cy - 13.6, 6.4, { b: true, c: K.white });
  // floating badges
  const badge = (s: string, bx: number, by: number, c: Color) => {
    const bw = p.w(s, 6.8, true) + 22;
    p.card(bx, by, bw, 17, 8.5);
    p.dot(bx + 9, by - 8.5, 3.2, c);
    p.t(s, bx + 16, by - 11, 6.8, { b: true });
  };
  badge("Your logo & brand", m.x + 8, m.top - 54, K.orange);
  badge("1-click checkout", m.x + m.w - 92, m.top - 92, K.green);
  badge("Your Meta Pixel", m.x + 6, m.top - 168, K.waBlue);
  badge("Google Analytics", m.x + m.w - 98, m.top - 196, K.purple);
}

function pnlDashboard(p: Pen, m: { x: number; top: number; w: number; h: number }) {
  const x = m.x + 14, top = m.top - 14, w = m.w - 28, h = m.h - 28;
  p.card(x, top, w, h, 9);
  p.t("Profit & Loss", x + 12, top - 19, 10.5, { b: true });
  const cw = p.chip("This month", x + 12 + p.w("Profit & Loss", 10.5, true) + 8, top - 9, { fill: K.tealSoft, c: K.teal, size: 6 });
  void cw;
  p.tr("Sample figures", x + w - 12, top - 18, 6, { c: K.faint });
  // KPI tiles
  const kpis: Array<[string, string, Color, Color]> = [["Net sales", "Rs.4,82,300", K.ink, K.soft], ["Delivered", "1,284", K.ink, K.soft], ["RTO rate", "7.2%", K.orange, K.orangeSoft], ["Net profit", "Rs.1,93,800", K.green, K.greenSoft]];
  const kw = (w - 24 - 18) / 4;
  kpis.forEach(([l, v, c, bg], i) => {
    const kx = x + 12 + i * (kw + 6);
    p.rr(kx, top - 28, kw, 34, 6, { fill: bg });
    p.t(l, kx + 7, top - 39, 6, { c: K.mut });
    p.t(v, kx + 7, top - 53, 8.8, { b: true, c });
  });
  // bar chart: profit by month
  const gx = x + 12, gTop = top - 72, gw = 118, gh = 92;
  p.t("Profit by month", gx, gTop, 7, { b: true });
  const vals = [0.42, 0.55, 0.5, 0.68, 0.8, 1], months = ["Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const base = gTop - gh - 4, bw = 12, gap = (gw - bw * 6) / 5;
  [0.25, 0.5, 0.75, 1].forEach((g) => p.line(gx, base + g * (gh - 16), gx + gw, base + g * (gh - 16), K.line, 0.4));
  vals.forEach((v, i) => {
    const bh = v * (gh - 16), bx = gx + i * (bw + gap);
    p.rr(bx, base + bh, bw, bh, 2.5, { fill: i === vals.length - 1 ? K.green : rgb(0.7, 0.86, 0.77) });
    p.tc(months[i], bx + bw / 2, base - 9, 5.6, { c: K.mut });
  });
  // statement
  const sx = gx + gw + 16, sw = x + w - 12 - sx;
  let sy = gTop;
  p.t("Where your money goes", sx, sy, 7, { b: true });
  sy -= 13;
  const rows: Array<[string, string, string]> = [["+", "Net sales (delivered)", "4,82,300"], ["+", "Shipping & COD collected", "38,600"], ["-", "Product cost", "2,41,150"], ["-", "Packaging & overheads", "24,500"], ["-", "Shipping paid (incl. RTO)", "61,450"]];
  for (const [sg, l, v] of rows) {
    p.t(sg, sx, sy, 7, { b: true, c: sg === "+" ? K.green : K.red });
    p.t(l, sx + 9, sy, 6.6, { c: K.ink });
    p.tr(`Rs.${v}`, sx + sw, sy, 6.6, { c: K.ink });
    p.line(sx, sy - 4.5, sx + sw, sy - 4.5, K.line, 0.35);
    sy -= 13.5;
  }
  p.rr(sx - 4, sy + 9.5, sw + 8, 16, 5, { fill: K.greenSoft });
  p.t("=", sx, sy - 1, 7.5, { b: true, c: K.green });
  p.t("Net profit", sx + 9, sy - 1, 7.2, { b: true, c: K.green });
  p.tr("Rs.1,93,800", sx + sw, sy - 1, 7.2, { b: true, c: K.green });
}

/* ------------------------------ small icons (24 × 24, stroked) ------------------------------ */

const ICONS: Record<string, string[]> = {
  truck: ["M 2 5 H 14 V 16 H 2 Z", "M 14 9 H 18.5 L 22 12.5 V 16 H 14 Z", "M 4.5 18.5 A 2 2 0 1 0 8.5 18.5 A 2 2 0 1 0 4.5 18.5 Z", "M 15.5 18.5 A 2 2 0 1 0 19.5 18.5 A 2 2 0 1 0 15.5 18.5 Z"],
  pin: ["M 12 22 C 12 22 5 15 5 9.5 A 7 7 0 0 1 19 9.5 C 19 15 12 22 12 22 Z", "M 9.5 9.5 A 2.5 2.5 0 1 0 14.5 9.5 A 2.5 2.5 0 1 0 9.5 9.5 Z"],
  sheet: ["M 4 3 H 20 V 21 H 4 Z", "M 4 9 H 20", "M 4 15 H 20", "M 10 3 V 21"],
  plug: ["M 9 2 V 7", "M 15 2 V 7", "M 6 7 H 18 V 11 A 6 6 0 0 1 6 11 Z", "M 12 17 V 22"],
  wallet: ["M 3 6 H 19 A 2 2 0 0 1 21 8 V 19 H 3 Z", "M 3 6 L 15 2.5 V 6", "M 16 11.5 H 21 V 15.5 H 16 Z"],
  scale: ["M 12 3 V 21", "M 7 21 H 17", "M 4 7 H 20", "M 4 7 L 1.5 14 A 2.5 2.5 0 0 0 6.5 14 Z", "M 20 7 L 17.5 14 A 2.5 2.5 0 0 0 22.5 14 Z"],
  code: ["M 8 6 L 2 12 L 8 18", "M 16 6 L 22 12 L 16 18", "M 14 4 L 10 20"],
  shield: ["M 12 2 L 20 5 V 11 C 20 16 16.5 19.5 12 22 C 7.5 19.5 4 16 4 11 V 5 Z", "M 8.5 12 L 11 14.5 L 15.5 9.5"],
};
const icon = (p: Pen, key: string, x: number, top: number, s: number, c: Color) => { for (const d of ICONS[key] ?? []) p.path(d, x, top, { stroke: c, sw: 1.6, scale: s / 24 }); };

/* ------------------------------ pages ------------------------------ */

export async function drawShowcase(pdf: PDFDocument, f: Fonts, brand: PDFImage): Promise<PDFPage[]> {
  const pages: PDFPage[] = [];
  const colW = (W - 2 * M - 20) / 2, top = H - 92, colH = top - 52;

  // 1 · WhatsApp COD confirmation + NDR AI calling
  {
    const p = new Pen(pdf.addPage([W, H]), f); pages.push(p.page); drawBackdrop(p.page, brand, 1);
    header(p, brand, "More than shipping: tools that cut RTO and save you money", "INCLUDED WITH YOUR ACCOUNT");
    const a = featureColumn(p, M, top, colW, colH, {
      pill: "WHATSAPP COD CONFIRMATION", accent: K.green, accentSoft: K.greenSoft,
      head: "Stop fake COD orders before they ship.",
      body: "Every COD order gets an automatic WhatsApp message with your brand name. The buyer taps once: confirmed orders ship, cancelled ones never leave your warehouse - so you do not pay for a return.",
      ticks: ["Fewer RTOs", "Your brand name", "Every COD order"],
    });
    codPhone(p, a);
    sideCards(p, a.x + 196, a.top - 30, a.w - 208, [
      { t: "Sent automatically", s: "on every COD order", c: K.green, soft: K.white },
      { t: "Buyer taps once", s: "Confirm or cancel", c: K.waBlue, soft: K.white },
      { t: "Only real orders ship", s: "Less RTO, less loss", c: K.orange, soft: K.white },
    ]);
    const b = featureColumn(p, M + colW + 20, top, colW, colH, {
      pill: "NDR AI CALLING", accent: K.orange, accentSoft: K.orangeSoft,
      head: "Our AI calls your buyer when a delivery fails.",
      body: "Missed delivery? Our AI agent calls the buyer in Hindi or English within minutes, gets a new time or address and books the re-attempt for you - automatically. More parcels delivered, fewer returns.",
      ticks: ["Calls within minutes", "Hindi + English", "Re-attempt booked"],
    });
    ndrCall(p, b);
    ndrLog(p, b.x + 166, b.top - 26, b.w - 176);
  }

  // 2 · Own online store + Profit & Loss
  {
    const p = new Pen(pdf.addPage([W, H]), f); pages.push(p.page); drawBackdrop(p.page, brand, 2);
    header(p, brand, "Sell on your own website, and see your real profit", "GROW YOUR BRAND");
    const a = featureColumn(p, M, top, colW, colH, {
      pill: "YOUR OWN ONLINE STORE", accent: K.purple, accentSoft: K.purpleSoft,
      head: "We build your brand a complete website.",
      body: "Your logo, your products, your checkout. Connect your own payment gateway and marketing tools; orders flow straight into Vishwaship for shipping, and buyers get order emails from your brand.",
      ticks: ["1-click checkout", "Meta Pixel & Analytics", "Branded order emails"],
    });
    storeBrowser(p, a);
    const b = featureColumn(p, M + colW + 20, top, colW, colH, {
      pill: "PROFIT & LOSS", accent: K.teal, accentSoft: K.tealSoft,
      head: "Know your real profit on every order.",
      body: "Sales, product cost, packaging, shipping, COD charges and RTO in one clear statement - by day, month or order. See which orders make money and which lose it, without a spreadsheet.",
      ticks: ["Net profit per month", "RTO cost included", "Month vs month"],
    });
    pnlDashboard(p, b);
  }

  // 3 · Couriers, everything else, call to action
  {
    const p = new Pen(pdf.addPage([W, H]), f); pages.push(p.page); drawBackdrop(p.page, brand, 3);
    header(p, brand, "Everything you need to ship, in one account", "ONE ACCOUNT, ALL COURIERS");
    // courier logos
    let y = H - 104;
    p.card(M, y, W - 2 * M, 92, 12);
    p.t("India's leading courier partners, one dashboard", M + 18, y - 22, 11, { b: true });
    p.t("Compare live rates and book the best courier for every order.", M + 18, y - 35, 8, { c: K.mut });
    const keys = ["delhivery", "xpressbees", "ekart", "amazon-shipping", "blue-dart", "dtdc", "shadowfax", "ecom-express", "india-post", "tci-express"].filter((k) => CARRIER_LOGOS[k]);
    const slot = (W - 2 * M - 36) / keys.length;
    for (const [i, k] of keys.entries()) {
      const l = CARRIER_LOGOS[k];
      const img = await pdf.embedPng(Buffer.from(l.color, "base64"));
      const lh = 20, lw = Math.min(slot - 14, (l.w / l.h) * lh), ih = lw / (l.w / l.h);
      p.page.drawImage(img, { x: M + 18 + i * slot + (slot - lw) / 2, y: y - 70 - ih / 2, width: lw, height: ih });
    }
    // mini features
    y -= 108;
    const minis: Array<[string, string, string, Color, Color]> = [
      ["truck", "Doorstep pickup", "Pan-India, every day", K.orange, K.orangeSoft], ["pin", "Live tracking", "Your branded tracking page", K.waBlue, K.navySoft],
      ["sheet", "Bulk upload", "Excel to 500 orders", K.green, K.greenSoft], ["plug", "Store integrations", "Shopify, WooCommerce & more", K.purple, K.purpleSoft],
      ["wallet", "Fast COD remittance", "Paid twice a week", K.teal, K.tealSoft], ["scale", "Weight disputes", "We handle them for you", K.orange, K.orangeSoft],
      ["code", "API & webhooks", "Plug into any system", K.ink, K.navySoft], ["shield", "Secure & verified", "KYC-verified accounts", K.green, K.greenSoft],
    ];
    const mw = (W - 2 * M - 3 * 14) / 4, mh = 84;
    minis.forEach(([ic, t, s, c, soft], i) => {
      const mx = M + (i % 4) * (mw + 14), my = y - Math.floor(i / 4) * (mh + 14);
      p.card(mx, my, mw, mh, 10);
      p.rr(mx + 16, my - 22, 40, 40, 11, { fill: soft });
      icon(p, ic, mx + 24, my - 30, 24, c);
      p.t(t, mx + 68, my - 37, 10, { b: true });
      p.t(s, mx + 68, my - 51, 7.6, { c: K.mut });
    });
    // call to action
    const cy = y - 2 * (mh + 14) - 6, ch = cy - 52;
    p.rr(M, cy, W - 2 * M, ch, 14, { fill: K.ink });
    // decoration kept fully inside the band (pdf-lib cannot clip)
    p.dot(W - M - 240, cy - ch + 30, 22, K.orange, 0.16); p.dot(W - M - 290, cy - 24, 13, K.orange, 0.12);
    p.dot(W - M - 205, cy - 30, 6, K.orange, 0.3);
    p.t("Ready to ship at these rates?", M + 26, cy - ch / 2 + 6, 19, { b: true, c: K.white });
    p.t("Sign up free  ·  Recharge any amount  ·  24x7 WhatsApp support  ·  COD paid twice a week", M + 26, cy - ch / 2 - 12, 8.6, { c: rgb(0.8, 0.85, 0.93) });
    const bw = 136;
    p.rr(W - M - bw - 24, cy - ch / 2 + 14, bw, 28, 14, { fill: K.orange });
    p.tc("vishwaship.in", W - M - bw / 2 - 24, cy - ch / 2 - 4, 11, { b: true, c: K.white });
  }
  return pages;
}
